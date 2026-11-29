import { MemoryScopeError, MemoryValidationError } from "../errors.js";
import type { RunStateDomain } from "../models.js";
import { redactText } from "../redaction.js";
import {
  MEMORY_STALENESS_REPORT_SCHEMA_VERSION,
  MemoryStalenessReportV1Schema,
  type MemoryStaleEntryV1,
  type MemoryStalenessReportV1,
} from "../schemas/staleness.js";
import type { TestMemoryRecordV1 } from "../schemas/memory.js";

import { redactMemoryScope, validateMemoryScope, type MemoryScopeContext } from "./policy.js";
import { TestMemoryStore } from "./store.js";

export interface StalenessOptions {
  /** Injected clock for generated_at and appended transitions. */
  generatedAt?: string;
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
}

export interface MemoryScopeFromRunStateOptions {
  /** Source/root hash; required because run state does not derive one. */
  rootHash: string;
  buildSha?: string | null;
  viewport?: string | null;
  persona?: string | null;
  /** Explicit LEM-021 fingerprint wins over the fingerprint stored in run state. */
  registryFingerprint?: string | null;
}

type ActiveMemoryStatus = "candidate" | "validated";

interface StaleCandidate {
  id: string;
  from_status: ActiveMemoryStatus;
  drift: MemoryStaleEntryV1["drift"];
}

function stringOption(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isActiveStatus(status: string): status is ActiveMemoryStatus {
  return status === "candidate" || status === "validated";
}

function staleCandidates(
  records: readonly TestMemoryRecordV1[],
  context: MemoryScopeContext,
): StaleCandidate[] {
  const result: StaleCandidate[] = [];
  for (const record of records) {
    const entry = record.entry;
    if (!isActiveStatus(entry.status)) continue;
    const mismatches = validateMemoryScope(entry.scope, context);
    if (mismatches.length === 0) continue;
    result.push({
      id: redactText(entry.id),
      from_status: entry.status,
      drift: mismatches as MemoryStaleEntryV1["drift"],
    });
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

async function verifiedStore(
  root: string,
  generatedAt: string,
  stateDirName: string,
): Promise<TestMemoryStore> {
  const store = new TestMemoryStore(root, { clock: () => generatedAt, stateDirName });
  const verification = await store.verify();
  if (!verification.ok) {
    throw new MemoryValidationError("Staleness check requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }
  return store;
}

function reportFor(
  generatedAt: string,
  context: MemoryScopeContext,
  entryCount: number,
  entries: MemoryStaleEntryV1[],
): MemoryStalenessReportV1 {
  return MemoryStalenessReportV1Schema.parse({
    schema_version: MEMORY_STALENESS_REPORT_SCHEMA_VERSION,
    generated_at: generatedAt,
    scope: redactMemoryScope(context),
    entry_count: entryCount,
    stale_count: entries.length,
    transitioned_count: entries.filter((entry) => entry.transitioned).length,
    entries,
  });
}

/**
 * Read-only drift report for current Test Memory entries.
 *
 * Only `candidate` and `validated` entries are active; historical `stale` and
 * `retired` records are intentionally ignored. The report exposes field names,
 * never drifted values.
 */
export async function detectStaleMemory(
  root: string,
  context: MemoryScopeContext,
  options: StalenessOptions = {},
): Promise<MemoryStalenessReportV1> {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const store = await verifiedStore(root, generatedAt, options.stateDirName ?? ".lemma");
  const current = await store.current();
  const entries = staleCandidates([...current.values()], context).map((candidate) => ({
    ...candidate,
    stale: true as const,
    transitioned: false,
  }));
  return reportFor(generatedAt, context, current.size, entries);
}

/**
 * Append-only sweep that marks every drifted active entry `stale`.
 *
 * Uses the shared lifecycle so transitions are hashed, locked, and replayable.
 * Existing stale/retired history is never rewritten.
 */
export async function sweepStaleMemory(
  root: string,
  context: MemoryScopeContext,
  options: StalenessOptions = {},
): Promise<MemoryStalenessReportV1> {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const stateDirName = options.stateDirName ?? ".lemma";
  const store = await verifiedStore(root, generatedAt, stateDirName);
  const current = await store.current();
  const entries: MemoryStaleEntryV1[] = [];
  for (const candidate of staleCandidates([...current.values()], context)) {
    await store.markStale(candidate.id, context);
    entries.push({ ...candidate, stale: true, transitioned: true });
  }
  return reportFor(generatedAt, context, current.size, entries);
}

/**
 * Derive a Test Memory scope from run state without inventing values.
 *
 * `rootHash` is required because the run state deliberately does not persist a
 * source-tree digest. Registry fingerprint follows the LEM-021 precedence used
 * by resume guards.
 */
export function memoryScopeFromRunState(
  state: Pick<RunStateDomain, "target" | "options">,
  options: MemoryScopeFromRunStateOptions,
): MemoryScopeContext {
  const rootHash = options.rootHash;
  if (!rootHash) throw new MemoryScopeError(["root_hash"]);
  const target = stringOption(state.target as unknown as Record<string, unknown>, "resolved")
    ?? stringOption(state.target as unknown as Record<string, unknown>, "raw");
  if (!target) throw new MemoryScopeError(["target"]);
  const registryFingerprint = options.registryFingerprint !== undefined
    ? options.registryFingerprint
    : stringOption(state.options ?? {}, "registry_fingerprint")
      ?? stringOption(state.options ?? {}, "plugin_registry_fingerprint");

  return {
    root_hash: rootHash,
    target,
    build_sha: options.buildSha ?? stringOption(state.options ?? {}, "build_sha"),
    viewport: options.viewport ?? stringOption(state.options ?? {}, "viewport"),
    persona: options.persona ?? stringOption(state.options ?? {}, "persona"),
    registry_fingerprint: registryFingerprint,
  };
}
