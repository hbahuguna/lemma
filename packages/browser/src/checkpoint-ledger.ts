import { createHash } from "node:crypto";

import {
  BROWSER_CHECKPOINT_LEDGER_SCHEMA_VERSION,
  BROWSER_RESUME_PLAN_SCHEMA_VERSION,
  BrowserCheckpointLedgerV1Schema,
  BrowserCheckpointLinkV1Schema,
  BrowserCheckpointScopeV1Schema,
  BrowserResumePlanV1Schema,
  MemoryValidationError,
  TestMemoryStore,
  canonicalMemoryJson,
  inspectMemorySync,
  redactText,
  validateMemoryScope,
  validatePromotionEvidence,
  type BrowserCheckpointIssueV1,
  type BrowserCheckpointLinkV1,
  type BrowserCheckpointRecordV1,
  type BrowserEvidenceRefV1,
  type BrowserResumeReason,
  type BrowserResumeTargetV1,
  type MemoryScopeContext,
  type TestMemoryEntryV1,
  type TestMemoryProposalInput,
  type TestMemoryRecordV1,
} from "@testradius/core";

import { normalizeRoute } from "./checks.js";

export interface BrowserCheckpointInput {
  runId: string;
  route: string;
  viewport: string;
  status: BrowserCheckpointLinkV1["status"];
  seed: string;
  scope: MemoryScopeContext;
  evidenceRefs?: readonly { path: string; sha256: string }[];
  sourcePath?: string;
  detail?: string | null;
  generatedAt?: string;
  stateDirName?: string;
}

export interface BrowserCheckpointLedgerOptions {
  runId?: string | undefined;
  seed?: string | undefined;
  scope?: MemoryScopeContext | undefined;
  generatedAt?: string | undefined;
  stateDirName?: string | undefined;
}

export interface BrowserResumePlanOptions {
  runId: string;
  seed: string;
  scope: MemoryScopeContext;
  generatedAt?: string | undefined;
  stateDirName?: string | undefined;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function canonicalRoute(route: string): string {
  const normalized = normalizeRoute(redactText(route));
  try {
    return new URL(normalized).pathname.replace(/\/+$/, "") || "/";
  } catch {
    return normalized.split(/[?#]/, 1)[0]?.replace(/\/+$/, "") || "/";
  }
}

function canonicalViewport(viewport: string): string {
  const value = redactText(viewport).trim().toLowerCase();
  if (/^\d+x\d+$/.test(value)) return value;
  const known = new Set(["desktop", "tablet", "mobile"]);
  if (known.has(value)) return value;
  return value.replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "unknown";
}

function issue(
  path: string,
  code: BrowserCheckpointIssueV1["code"],
  entryId: string | null = null,
): BrowserCheckpointIssueV1 {
  return { path, code, entry_id: entryId };
}

/** Append one core-validated checkpoint entry for a route/viewport pair. */
export async function recordBrowserCheckpoint(
  root: string,
  input: BrowserCheckpointInput,
): Promise<TestMemoryRecordV1> {
  if (input.status === "completed" && (input.evidenceRefs ?? []).length === 0) {
    throw new MemoryValidationError("Completed browser checkpoints require evidence", {
      field: "evidence_refs",
    });
  }
  const stateDirName = input.stateDirName ?? ".lemma";
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const runId = redactText(input.runId);
  const routeKey = canonicalRoute(input.route);
  const viewportKey = canonicalViewport(input.viewport);
  const seedDigest = sha256(redactText(input.seed));
  const evidenceRefs = (input.evidenceRefs ?? []).map((ref) => ({
    path: redactText(ref.path),
    sha256: redactText(ref.sha256),
  }));
  const id = `browser-checkpoint-${sha256(canonicalMemoryJson({
    runId, routeKey, viewportKey, status: input.status, generatedAt,
  })).slice(0, 16)}`;
  const sourcePath = redactText(input.sourcePath ?? `browser/${runId}/${routeKey}/${viewportKey}`);
  const sourceSha = sha256(canonicalMemoryJson({
    sourcePath, runId, routeKey, viewportKey, status: input.status, generatedAt,
  }));
  const checkpoint: BrowserCheckpointLinkV1 = {
    run_id: runId,
    route_key: routeKey,
    viewport_key: viewportKey,
    status: input.status,
    seed_digest: seedDigest,
    evidence_paths: evidenceRefs.map((ref) => ref.path),
    detail: input.detail === undefined || input.detail === null ? null : input.detail,
  };
  const entry: TestMemoryProposalInput = {
    id,
    kind: "checkpoint",
    status: "candidate",
    scope: { ...input.scope },
    source_refs: [{ path: sourcePath, sha256: sourceSha }],
    evidence_refs: evidenceRefs,
    provenance: {
      source: "core",
      run_id: runId,
      actor: "browser-checkpoint-ledger",
      note: null,
    },
    title: `Browser checkpoint ${routeKey} ${viewportKey}`,
    body: `Recorded ${input.status} checkpoint for ${routeKey} on ${viewportKey}.`,
    checkpoint,
  };
  const store = new TestMemoryStore(root, {
    clock: () => generatedAt,
    scope: input.scope,
    stateDirName,
  });
  const proposed = await store.propose(entry);
  if (input.status !== "completed") return proposed;
  return store.promote(id);
}

function evidenceRefsFor(entry: TestMemoryEntryV1): BrowserEvidenceRefV1[] {
  return entry.evidence_refs.map((ref) => ({
    path: redactText(ref.path),
    sha256: redactText(ref.sha256),
  }));
}

function routeKeyFor(link: BrowserCheckpointLinkV1): string {
  return `${redactText(link.route_key)}|${redactText(link.viewport_key)}`;
}

/** Build a deterministic ledger from verified checkpoint entries in Test Memory. */
export function buildBrowserCheckpointLedger(
  root: string,
  options: BrowserCheckpointLedgerOptions = {},
): ReturnType<typeof BrowserCheckpointLedgerV1Schema.parse> {
  const stateDirName = options.stateDirName ?? ".lemma";
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const verification = inspectMemorySync(root, { stateDirName });
  if (!verification.ok) {
    throw new MemoryValidationError("Browser checkpoint ledger requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }

  const latestById = new Map<string, TestMemoryEntryV1>();
  for (const record of verification.records) {
    latestById.set(redactText(record.entry.id), record.entry);
  }
  const entries = [...latestById.values()]
    .filter((entry) => entry.kind === "checkpoint")
    .filter((entry) => options.runId === undefined || entry.checkpoint?.run_id === options.runId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const issues: BrowserCheckpointIssueV1[] = [];

  if (entries.length === 0) {
    if (options.runId === undefined || options.seed === undefined || options.scope === undefined) {
      throw new MemoryValidationError("No browser checkpoints found", { field: "checkpoint" });
    }
    return BrowserCheckpointLedgerV1Schema.parse({
      schema_version: BROWSER_CHECKPOINT_LEDGER_SCHEMA_VERSION,
      generated_at: generatedAt,
      run_id: redactText(options.runId),
      run_status: "interrupted",
      seed_digest: sha256(redactText(options.seed)),
      scope: BrowserCheckpointScopeV1Schema.parse({
        ...options.scope,
        registry_fingerprint: options.scope.registry_fingerprint ?? null,
      }),
      checkpoint_digest: sha256(canonicalMemoryJson([])),
      routes: [],
      issues: [],
    });
  }

  const links = new Map<string, BrowserCheckpointLinkV1>();
  for (const entry of entries) {
    const parsed = BrowserCheckpointLinkV1Schema.safeParse(entry.checkpoint);
    if (!parsed.success) {
      issues.push(issue(`entries.${entry.id}.checkpoint`, "invalid_link", entry.id));
      continue;
    }
    links.set(entry.id, parsed.data);
  }
  const validEntries = entries.filter((entry) => links.has(entry.id));
  if (validEntries.length === 0) {
    throw new MemoryValidationError("No valid browser checkpoint links found", {
      issues: issues.length,
    });
  }

  const firstEntry = validEntries[0]!;
  const firstLink = links.get(firstEntry.id)!;
  const runId = redactText(options.runId ?? firstLink.run_id);
  const seedDigest = redactText(firstLink.seed_digest);
  const seedDigests = new Set([...links.values()].map((link) => redactText(link.seed_digest)));
  if (seedDigests.size > 1) issues.push(issue("seed_digest", "seed_mismatch"));

  const scope = BrowserCheckpointScopeV1Schema.parse({
    root_hash: firstEntry.scope.root_hash,
    target: firstEntry.scope.target,
    build_sha: firstEntry.scope.build_sha,
    viewport: firstEntry.scope.viewport,
    persona: firstEntry.scope.persona,
    registry_fingerprint: firstEntry.scope.registry_fingerprint ?? null,
  });
  for (const entry of validEntries) {
    for (const field of validateMemoryScope(entry.scope, scope)) {
      issues.push(issue(`entries.${entry.id}.scope.${field}`, "scope_mismatch", entry.id));
    }
  }

  const groups = new Map<string, TestMemoryEntryV1[]>();
  for (const entry of validEntries) {
    const key = routeKeyFor(links.get(entry.id)!);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }

  const routes: BrowserCheckpointRecordV1[] = [];
  for (const [key, group] of groups) {
    const latest = group[group.length - 1]!;
    const link = links.get(latest.id)!;
    const conflicting = new Set(group.map((entry) => links.get(entry.id)!.status)).size > 1;
    if (conflicting) issues.push(issue(`routes.${key}`, "conflicting_checkpoint", latest.id));

    let evidenceOk = true;
    if (link.status === "completed") {
      if (latest.evidence_refs.length === 0 || latest.status !== "validated") {
        evidenceOk = false;
      } else {
        try {
          validatePromotionEvidence(root, latest, { stateDirName });
        } catch {
          evidenceOk = false;
        }
      }
      if (!evidenceOk) {
        issues.push(issue(`entries.${latest.id}.evidence_refs`, "evidence_verification_failed", latest.id));
      }
    }

    routes.push({
      entry_id: redactText(latest.id),
      run_id: redactText(link.run_id),
      route_key: redactText(link.route_key),
      viewport_key: redactText(link.viewport_key),
      status: link.status,
      counts_as_pass: link.status === "completed" && evidenceOk && !conflicting,
      evidence: evidenceRefsFor(latest),
      seed_digest: redactText(link.seed_digest),
    });
  }

  routes.sort((a, b) => a.route_key.localeCompare(b.route_key) || a.viewport_key.localeCompare(b.viewport_key));
  issues.sort((a, b) => a.path.localeCompare(b.path) || a.code.localeCompare(b.code));
  const allCompleted = routes.length > 0
    && routes.every((record) => record.status === "completed" && record.counts_as_pass)
    && issues.length === 0;
  const runStatus = routes.some((record) => record.status === "halted")
    ? "halted"
    : allCompleted ? "completed" : "interrupted";

  return BrowserCheckpointLedgerV1Schema.parse({
    schema_version: BROWSER_CHECKPOINT_LEDGER_SCHEMA_VERSION,
    generated_at: generatedAt,
    run_id: runId,
    run_status: runStatus,
    seed_digest: seedDigest,
    scope,
    checkpoint_digest: sha256(canonicalMemoryJson(routes)),
    routes,
    issues,
  });
}

/** Derive a read-only resume decision. Halted or changed contexts never resume. */
export function buildBrowserResumePlan(
  root: string,
  options: BrowserResumePlanOptions,
): ReturnType<typeof BrowserResumePlanV1Schema.parse> {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const ledger = buildBrowserCheckpointLedger(root, {
    runId: options.runId,
    seed: options.seed,
    scope: options.scope,
    generatedAt,
    stateDirName: options.stateDirName,
  });
  const seedDigest = sha256(redactText(options.seed));
  const scopeMismatch = validateMemoryScope(ledger.scope, options.scope).length > 0
    || ledger.issues.some((item) => item.code === "seed_mismatch"
      || item.code === "scope_mismatch"
      || item.code === "invalid_link");
  const completed: BrowserResumeTargetV1[] = ledger.routes
    .filter((record) => record.counts_as_pass)
    .map((record) => ({ route_key: record.route_key, viewport_key: record.viewport_key }));
  const pending: BrowserResumeTargetV1[] = ledger.routes
    .filter((record) => !record.counts_as_pass)
    .map((record) => ({ route_key: record.route_key, viewport_key: record.viewport_key }));

  let reason: BrowserResumeReason = "ready";
  if (ledger.run_status === "halted") reason = "halted";
  else if (ledger.seed_digest !== seedDigest || scopeMismatch) reason = "context_mismatch";
  else if (ledger.routes.length === 0) reason = "empty";
  else if (pending.length === 0) reason = "complete";

  return BrowserResumePlanV1Schema.parse({
    schema_version: BROWSER_RESUME_PLAN_SCHEMA_VERSION,
    generated_at: generatedAt,
    run_id: redactText(options.runId),
    resume: reason === "ready",
    reason,
    seed_digest: seedDigest,
    registry_fingerprint: ledger.scope.registry_fingerprint,
    completed,
    pending,
  });
}
