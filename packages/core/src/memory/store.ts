import { createHash } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";

import {
  MemoryLifecycleError,
  MemoryScopeError,
  MemoryValidationError,
} from "../errors.js";
import {
  TEST_MEMORY_SCHEMA_VERSION,
  TestMemoryEntryV1Schema,
  TestMemoryRecordV1Schema,
  type TestMemoryEntryInput,
  type TestMemoryEntryV1,
  type TestMemoryRecordV1,
  type TestMemoryStatus,
} from "../schemas/memory.js";
import { atomicWriteFile, withFileLock, type AtomicWriteOptions } from "../state.js";
import {
  isAllowedMemoryTransition,
  validatePromotionEvidence,
} from "./lifecycle.js";
import {
  redactMemoryEntryInput,
  validateMemoryScope,
  type MemoryScopeContext,
} from "./policy.js";

export const MEMORY_LOG_RELATIVE_PATH = ".lemma/memory/entries.ndjson";

/** Resolve the append-only memory log for a checkout and state directory name. */
export function resolveMemoryLogPath(root: string, stateDirName = ".lemma"): string {
  return path.join(root, stateDirName, "memory", "entries.ndjson");
}

export interface MemoryIssue {
  line: number;
  path: string;
  message: string;
}

export interface MemoryVerification {
  ok: boolean;
  entry_count: number;
  issues: MemoryIssue[];
  digest: string;
  records: TestMemoryRecordV1[];
}

export interface MemoryStoreOptions {
  /** Injected clock. Tests pass a deterministic provider. */
  clock?: () => string;
  /** Active run context. When supplied, every new entry must match it. */
  scope?: MemoryScopeContext;
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
  /** Crash-injection hook passed to the shared atomic-write primitive. */
  renameFn?: (oldPath: string, newPath: string) => Promise<void>;
}

export interface MemoryAppendOptions {
  renameFn?: (oldPath: string, newPath: string) => Promise<void>;
}

export interface MemoryPromotionOptions extends MemoryAppendOptions {
  signingKey?: Uint8Array | Buffer | string;
}

export interface TestMemoryProposalInput extends Omit<TestMemoryEntryInput, "status"> {
  status?: "candidate";
}

interface MemoryTransitionRequest {
  to: TestMemoryStatus;
  reason: string;
  fields?: string[];
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = canonicalize(source[key]);
    return sorted;
  }
  return value;
}

/** Deterministic JSON used for entry hashes and the snapshot digest. */
export function canonicalMemoryJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function computeMemoryEntryHash(entry: unknown): string {
  return createHash("sha256").update(canonicalMemoryJson(entry), "utf8").digest("hex");
}

function zodIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; message: string }>,
  line: number,
): MemoryIssue[] {
  return issues.map((issue) => ({ line, path: issue.path.join("."), message: issue.message }));
}

/** Convert a parsed entry back to an input without explicit `undefined` optionals. */
function toEntryInput(entry: TestMemoryEntryV1): TestMemoryEntryInput {
  const input: TestMemoryEntryInput = {
    id: entry.id,
    kind: entry.kind,
    status: entry.status,
    scope: entry.scope,
    source_refs: entry.source_refs,
    evidence_refs: entry.evidence_refs,
    provenance: entry.provenance,
    created_at: entry.created_at,
    title: entry.title,
    body: entry.body,
  };
  if (entry.tags !== undefined) input.tags = entry.tags;
  if (entry.metadata !== undefined) input.metadata = entry.metadata;
  if (entry.coverage !== undefined) input.coverage = entry.coverage;
  if (entry.gap !== undefined) input.gap = entry.gap;
  if (entry.suppression !== undefined) input.suppression = entry.suppression;
  if (entry.signature !== undefined) input.signature = entry.signature;
  if (entry.plan_version !== undefined) input.plan_version = entry.plan_version;
  if (entry.selector !== undefined) input.selector = entry.selector;
  if (entry.recipe !== undefined) input.recipe = entry.recipe;
  if (entry.checkpoint !== undefined) input.checkpoint = entry.checkpoint;
  return input;
}

export class TestMemoryStore {
  readonly root: string;
  readonly logPath: string;
  private readonly clock: () => string;
  private readonly scope: MemoryScopeContext | undefined;
  private readonly stateDirName: string;
  private readonly renameFn: ((oldPath: string, newPath: string) => Promise<void>) | undefined;

  constructor(root: string, options: MemoryStoreOptions = {}) {
    this.root = root;
    this.stateDirName = options.stateDirName ?? ".lemma";
    this.logPath = resolveMemoryLogPath(root, this.stateDirName);
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.scope = options.scope;
    this.renameFn = options.renameFn;
  }

  /** Core-owned proposal port: an agent/human may only propose a candidate. */
  async propose(input: TestMemoryProposalInput, options: MemoryAppendOptions = {}): Promise<TestMemoryRecordV1> {
    if (input.status !== undefined && input.status !== "candidate") {
      throw new MemoryLifecycleError("proposal_must_be_candidate", {
        requested_status: input.status,
      });
    }
    return this.append({ ...input, status: "candidate" }, options);
  }

  async append(input: TestMemoryEntryInput, options: MemoryAppendOptions = {}): Promise<TestMemoryRecordV1> {
    return this.appendRecord(input, undefined, options);
  }

  /** Promote a candidate only after evidence verification succeeds. */
  async promote(id: string, options: MemoryPromotionOptions = {}): Promise<TestMemoryRecordV1> {
    const current = await this.currentRecord(id);
    if (!current) throw new MemoryLifecycleError("entry_not_found", { id });
    if (current.entry.status !== "candidate") {
      throw new MemoryLifecycleError("promotion_requires_candidate", {
        id,
        status: current.entry.status,
      });
    }
    if (this.scope) {
      const mismatches = validateMemoryScope(current.entry.scope, this.scope);
      if (mismatches.length > 0) throw new MemoryScopeError(mismatches, { id, path: this.logPath });
    }

    const evidenceOptions: { stateDirName: string; signingKey?: Uint8Array | Buffer | string } = {
      stateDirName: this.stateDirName,
    };
    if (options.signingKey !== undefined) evidenceOptions.signingKey = options.signingKey;
    validatePromotionEvidence(this.root, current.entry, evidenceOptions);

    const next = toEntryInput(current.entry);
    next.status = "validated";
    return this.appendRecord(next, { to: "validated", reason: "evidence_backed_promotion" }, options);
  }

  /** Record scope drift as a new append-only status record. */
  async markStale(
    id: string,
    context: MemoryScopeContext,
    options: MemoryAppendOptions = {},
  ): Promise<TestMemoryRecordV1> {
    const current = await this.currentRecord(id);
    if (!current) throw new MemoryLifecycleError("entry_not_found", { id });
    const mismatches = validateMemoryScope(current.entry.scope, context);
    if (mismatches.length === 0) return current;
    if (current.entry.status !== "candidate" && current.entry.status !== "validated") {
      throw new MemoryLifecycleError("stale_transition_not_allowed", {
        id,
        status: current.entry.status,
      });
    }
    const next = toEntryInput(current.entry);
    next.status = "stale";
    return this.appendRecord(next, { to: "stale", reason: "scope_drift", fields: mismatches }, options);
  }

  /** Explicit, reason-bearing retirement that preserves history. */
  async retire(id: string, reason: string, options: MemoryAppendOptions = {}): Promise<TestMemoryRecordV1> {
    const current = await this.currentRecord(id);
    if (!current) throw new MemoryLifecycleError("entry_not_found", { id });
    const trimmed = reason.trim();
    if (!trimmed) throw new MemoryLifecycleError("retire_reason_required", { id });
    if (!isAllowedMemoryTransition(current.entry.status, "retired")) {
      throw new MemoryLifecycleError("retire_transition_not_allowed", {
        id,
        status: current.entry.status,
      });
    }
    const next = toEntryInput(current.entry);
    next.status = "retired";
    return this.appendRecord(next, { to: "retired", reason: trimmed }, options);
  }

  /** Latest record per id after full verification. */
  async current(): Promise<Map<string, TestMemoryRecordV1>> {
    const byId = new Map<string, TestMemoryRecordV1>();
    for (const record of await this.read()) byId.set(record.entry.id, record);
    return byId;
  }

  /** Non-throwing inspection used by `verify()` and by append's fail-closed check. */
  inspect(): Promise<MemoryVerification> {
    return this.readRaw().then((raw) => this.inspectRaw(raw));
  }

  /** Typed, fail-closed verification. Callers must not read unverified memory. */
  async verify(): Promise<MemoryVerification> {
    const result = await this.inspect();
    if (!result.ok) {
      throw new MemoryValidationError("Test Memory verification failed", {
        issues: result.issues,
        path: this.logPath,
      });
    }
    return result;
  }

  async read(): Promise<TestMemoryRecordV1[]> {
    return (await this.verify()).records;
  }

  async digest(): Promise<string> {
    return (await this.inspect()).digest;
  }

  private async currentRecord(id: string): Promise<TestMemoryRecordV1 | undefined> {
    const records = await this.read();
    for (let index = records.length - 1; index >= 0; index -= 1) {
      if (records[index]?.entry.id === id) return records[index];
    }
    return undefined;
  }

  private async appendRecord(
    input: TestMemoryEntryInput,
    transition: MemoryTransitionRequest | undefined,
    options: MemoryAppendOptions,
  ): Promise<TestMemoryRecordV1> {
    return withFileLock(this.logPath, async () => {
      const raw = await this.readRaw();
      const existing = this.inspectRaw(raw);
      if (!existing.ok) {
        throw new MemoryValidationError("Cannot append to invalid Test Memory", {
          issues: existing.issues,
          path: this.logPath,
        });
      }

      const createdAt = input.created_at ?? this.clock();
      const redacted = redactMemoryEntryInput(input);
      const candidate = {
        ...redacted,
        schema_version: TEST_MEMORY_SCHEMA_VERSION,
        created_at: createdAt,
      };
      const parsedEntry = TestMemoryEntryV1Schema.safeParse(candidate);
      if (!parsedEntry.success) {
        throw new MemoryValidationError("Invalid Test Memory entry", {
          issues: zodIssues(parsedEntry.error.issues, existing.entry_count + 1),
        });
      }
      const entry = parsedEntry.data;
      const previous = [...existing.records].reverse().find((record) => record.entry.id === entry.id);

      if (!transition) {
        if (this.scope) {
          const mismatches = validateMemoryScope(entry.scope, this.scope);
          if (mismatches.length > 0) throw new MemoryScopeError(mismatches, { path: this.logPath });
        }
        if (previous) {
          throw new MemoryValidationError("Duplicate Test Memory entry id", {
            id: entry.id,
            path: this.logPath,
          });
        }
      } else {
        if (!previous) throw new MemoryLifecycleError("entry_not_found", { id: entry.id });
        const from = previous.entry.status;
        if (!isAllowedMemoryTransition(from, transition.to)) {
          throw new MemoryLifecycleError("transition_not_allowed", {
            id: entry.id,
            from,
            to: transition.to,
          });
        }
        const expected = { ...previous.entry, status: transition.to };
        if (canonicalMemoryJson(entry) !== canonicalMemoryJson(expected)) {
          throw new MemoryLifecycleError("entry_mutated_by_transition", { id: entry.id });
        }
      }

      const record: TestMemoryRecordV1 = {
        schema_version: TEST_MEMORY_SCHEMA_VERSION,
        entry,
        entry_hash: computeMemoryEntryHash(entry),
      };
      if (transition && previous) {
        record.supersedes = previous.entry_hash;
        record.transition = {
          from: previous.entry.status,
          to: transition.to,
          reason: transition.reason,
          at: this.clock(),
          ...(transition.fields ? { fields: [...transition.fields] } : {}),
        };
      }

      const prefix = raw.length === 0 || raw.endsWith("\n") ? raw : `${raw}\n`;
      const atomicOptions: AtomicWriteOptions = {};
      const renameFn = options.renameFn ?? this.renameFn;
      if (renameFn) atomicOptions.renameFn = renameFn;
      await atomicWriteFile(this.logPath, `${prefix}${JSON.stringify(record)}\n`, atomicOptions);
      return record;
    });
  }

  private async readRaw(): Promise<string> {
    try {
      return await fs.readFile(this.logPath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return "";
      const message = error instanceof Error ? error.message : String(error);
      throw new MemoryValidationError("Failed to read Test Memory log", {
        path: this.logPath,
        reason: message,
      });
    }
  }

  private inspectRaw(raw: string): MemoryVerification {
    return inspectMemoryRaw(raw, this.scope);
  }
}

export const EMPTY_MEMORY_DIGEST = createHash("sha256")
  .update(canonicalMemoryJson([]), "utf8")
  .digest("hex");

/** Non-throwing inspection of raw NDJSON, shared by async and sync callers. */
export function inspectMemoryRaw(raw: string, scope?: MemoryScopeContext): MemoryVerification {
  const lines = raw.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const records: TestMemoryRecordV1[] = [];
  const issues: MemoryIssue[] = [];
  const lastById = new Map<string, TestMemoryRecordV1>();

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const lineNumber = index + 1;
    if (line.trim().length === 0) {
      issues.push({ line: lineNumber, path: "line", message: "Blank lines are not valid entries" });
      continue;
    }

    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      issues.push({ line: lineNumber, path: "record", message: `Invalid JSON: ${message}` });
      continue;
    }

    const parsed = TestMemoryRecordV1Schema.safeParse(value);
    if (!parsed.success) {
      issues.push(...zodIssues(parsed.error.issues, lineNumber));
      continue;
    }

    const record = parsed.data;
    if (computeMemoryEntryHash(record.entry) !== record.entry_hash) {
      issues.push({ line: lineNumber, path: "entry_hash", message: "Entry hash mismatch" });
    }
    // Stale/retired records intentionally preserve a drifted scope; they are
    // historical facts, not active memory that must match the run context.
    const scopeRelevant = record.entry.status !== "stale" && record.entry.status !== "retired";
    if (scope && scopeRelevant && validateMemoryScope(record.entry.scope, scope).length > 0) {
      issues.push({ line: lineNumber, path: "entry.scope", message: "Scope does not match run context" });
    }
    const previous = lastById.get(record.entry.id);
    if (previous) {
      const transition = record.transition;
      const valid =
        transition !== undefined &&
        record.supersedes === previous.entry_hash &&
        transition.from === previous.entry.status &&
        transition.to === record.entry.status &&
        isAllowedMemoryTransition(transition.from, transition.to) &&
        canonicalMemoryJson({ ...previous.entry, status: transition.to }) === canonicalMemoryJson(record.entry);
      if (!valid) {
        issues.push({ line: lineNumber, path: "transition", message: "Invalid lifecycle transition" });
      }
    }
    lastById.set(record.entry.id, record);
    records.push(record);
  }

  const digest = createHash("sha256")
    .update(canonicalMemoryJson(records.map((record) => record.entry)), "utf8")
    .digest("hex");
  return { ok: issues.length === 0, entry_count: records.length, issues, digest, records };
}

/** Synchronous verification for report building and replay. */
export function inspectMemorySync(
  root: string,
  options: { stateDirName?: string; scope?: MemoryScopeContext } = {},
): MemoryVerification {
  const logPath = resolveMemoryLogPath(root, options.stateDirName);
  let raw: string;
  try {
    raw = readFileSync(logPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return inspectMemoryRaw("", options.scope);
    const message = error instanceof Error ? error.message : String(error);
    throw new MemoryValidationError("Failed to read Test Memory log", {
      path: logPath,
      reason: message,
    });
  }
  return inspectMemoryRaw(raw, options.scope);
}

/** Canonical SHA-256 of the verified memory snapshot; empty log has a stable digest. */
export function digestMemorySync(
  root: string,
  options: { stateDirName?: string; scope?: MemoryScopeContext } = {},
): string {
  return inspectMemorySync(root, options).digest;
}

export async function verifyMemory(
  root: string,
  options?: MemoryStoreOptions,
): Promise<MemoryVerification> {
  return new TestMemoryStore(root, options).verify();
}
