import { createHash } from "node:crypto";

import { redactText, sanitizeUrl } from "../redaction.js";
import {
  MEMORY_CONTEXT_LINK_KINDS,
  MemoryContextV1Schema,
  type MemoryContextEntryV1,
  type MemoryContextLinkKind,
  type MemoryContextLinkV1,
  type MemoryContextRefV1,
  type MemoryContextV1,
} from "../schemas/memory-context.js";
import type { TestMemoryEntryV1, TestMemoryRecordV1 } from "../schemas/memory.js";
import { redactMemoryScope, type MemoryScopeContext } from "./policy.js";
import { canonicalMemoryJson, inspectMemorySync } from "./store.js";

export interface CompileMemoryContextOptions {
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
  /** Active run context. When supplied, scope drift fails closed. */
  scope?: MemoryScopeContext;
  /** Deterministic timestamp. Prefer this over `clock` in tests. */
  generatedAt?: string;
  /** Injected clock used when `generatedAt` is absent. */
  clock?: () => string;
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalMemoryJson(value), "utf8").digest("hex");
}

/** Re-run the LEM-008 engine on every string before it reaches the package. */
function redactString(value: string): string {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return redactText(sanitizeUrl(trimmed));
    } catch {
      // Fall through to text redaction.
    }
  }
  return redactText(value);
}

function redactNullable(value: string | null): string | null {
  if (value === null) return null;
  const redacted = redactString(value);
  return redacted.length === 0 ? null : redacted;
}

function redactRef(ref: TestMemoryEntryV1["source_refs"][number]): MemoryContextRefV1 {
  return { path: redactString(ref.path), sha256: ref.sha256 };
}

function redactLinks(entry: TestMemoryEntryV1): MemoryContextLinkV1[] {
  const source = entry as unknown as Record<string, unknown>;
  const links: MemoryContextLinkV1[] = [];
  for (const kind of MEMORY_CONTEXT_LINK_KINDS as readonly MemoryContextLinkKind[]) {
    const value = source[kind];
    if (value === undefined || value === null) continue;
    links.push({ kind, sha256: digest(value) });
  }
  return links.sort((left, right) => left.kind.localeCompare(right.kind));
}

function redactEntry(entry: TestMemoryEntryV1): MemoryContextEntryV1 {
  const base = {
    id: redactString(entry.id),
    authoritative: true as const,
    kind: entry.kind,
    created_at: redactString(entry.created_at),
    scope_digest: digest(redactMemoryScope(entry.scope)),
    title: redactString(entry.title),
    body: redactString(entry.body),
    tags: (entry.tags ?? []).map((tag) => redactString(tag)).filter((tag) => tag.length > 0),
    provenance: {
      source: entry.provenance.source,
      run_id: redactNullable(entry.provenance.run_id),
      actor: redactNullable(entry.provenance.actor),
      note: redactNullable(entry.provenance.note),
    },
    source_refs: entry.source_refs.map((ref) => redactRef(ref)),
    evidence_refs: entry.evidence_refs.map((ref) => redactRef(ref)),
    links: redactLinks(entry),
  };
  return { ...base, entry_digest: digest(base) };
}

function currentRecords(records: readonly TestMemoryRecordV1[]): TestMemoryRecordV1[] {
  const byId = new Map<string, TestMemoryRecordV1>();
  for (const record of records) byId.set(record.entry.id, record);
  return [...byId.values()].sort((left, right) => left.entry.id.localeCompare(right.entry.id));
}

/**
 * Compile a deterministic, redacted context package from verified Test Memory.
 * This is a read-only projection for later candidate proposals; it has no
 * authority to promote, score, gate, decide, suppress, or create evidence.
 */
export function compileMemoryContext(
  root: string,
  options: CompileMemoryContextOptions = {},
): MemoryContextV1 {
  const verification = inspectMemorySync(root, {
    ...(options.stateDirName !== undefined ? { stateDirName: options.stateDirName } : {}),
    ...(options.scope !== undefined ? { scope: options.scope } : {}),
  });
  const scopeIssues = options.scope
    ? verification.issues.filter((issue) => issue.path === "entry.scope").length
    : 0;
  const scopeMatched = options.scope ? scopeIssues === 0 : null;
  const usable = verification.ok && scopeIssues === 0;
  const current = usable ? currentRecords(verification.records) : [];

  const nonAuthoritative = { candidate: 0, stale: 0, retired: 0 };
  for (const record of current) {
    const status = record.entry.status;
    if (status === "candidate" || status === "stale" || status === "retired") {
      nonAuthoritative[status] += 1;
    }
  }

  const entries = current
    .filter((record) => record.entry.status === "validated")
    .map((record) => redactEntry(record.entry));

  const reasons: Array<"verification_failed" | "scope_mismatch" | "no_current_entries"> = [];
  if (!verification.ok) reasons.push("verification_failed");
  if (scopeIssues > 0) reasons.push("scope_mismatch");
  if (usable && current.length === 0) reasons.push("no_current_entries");

  const payload = {
    schema_version: "lemma.memory-context/v1" as const,
    status: !usable ? "unavailable" : current.length === 0 ? "empty" : "available",
    status_reasons: reasons,
    scope_digest: options.scope ? digest(redactMemoryScope(options.scope)) : null,
    memory_digest: verification.digest,
    verification: {
      ok: verification.ok,
      issue_count: verification.issues.length,
      scope_matched: scopeMatched,
    },
    entries,
    non_authoritative: nonAuthoritative,
    authority: {
      score: false,
      gate: false,
      severity: false,
      finding: false,
      decision: false,
      suppression: false,
      promotion: false,
      evidence_creation: false,
      phase_order: false,
      memory_write: false,
    },
  };

  return MemoryContextV1Schema.parse({
    ...payload,
    generated_at: options.generatedAt ?? options.clock?.() ?? new Date().toISOString(),
    context_digest: digest(payload),
  });
}
