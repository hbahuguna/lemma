import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";

import { MemoryScopeError, MemoryValidationError } from "../errors.js";
import {
  TEST_MEMORY_SCHEMA_VERSION,
  TestMemoryEntryV1Schema,
  TestMemoryRecordV1Schema,
  type TestMemoryEntryInput,
  type TestMemoryRecordV1,
} from "../schemas/memory.js";
import { atomicWriteFile, withFileLock, type AtomicWriteOptions } from "../state.js";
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
  /** Active run context. When supplied, every entry must match it. */
  scope?: MemoryScopeContext;
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
  /** Crash-injection hook passed to the shared atomic-write primitive. */
  renameFn?: (oldPath: string, newPath: string) => Promise<void>;
}

export interface MemoryAppendOptions {
  renameFn?: (oldPath: string, newPath: string) => Promise<void>;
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

export class TestMemoryStore {
  readonly root: string;
  readonly logPath: string;
  private readonly clock: () => string;
  private readonly scope: MemoryScopeContext | undefined;
  private readonly renameFn: ((oldPath: string, newPath: string) => Promise<void>) | undefined;

  constructor(root: string, options: MemoryStoreOptions = {}) {
    this.root = root;
    this.logPath = resolveMemoryLogPath(root, options.stateDirName);
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.scope = options.scope;
    this.renameFn = options.renameFn;
  }

  async append(input: TestMemoryEntryInput, options: MemoryAppendOptions = {}): Promise<TestMemoryRecordV1> {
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

      if (this.scope) {
        const mismatches = validateMemoryScope(entry.scope, this.scope);
        if (mismatches.length > 0) {
          throw new MemoryScopeError(mismatches, { path: this.logPath });
        }
      }

      if (existing.records.some((record) => record.entry.id === entry.id)) {
        throw new MemoryValidationError("Duplicate Test Memory entry id", {
          id: entry.id,
          path: this.logPath,
        });
      }

      const record: TestMemoryRecordV1 = {
        schema_version: TEST_MEMORY_SCHEMA_VERSION,
        entry,
        entry_hash: computeMemoryEntryHash(entry),
      };
      const prefix = raw.length === 0 || raw.endsWith("\n") ? raw : `${raw}\n`;
      const atomicOptions: AtomicWriteOptions = {};
      const renameFn = options.renameFn ?? this.renameFn;
      if (renameFn) atomicOptions.renameFn = renameFn;
      await atomicWriteFile(this.logPath, `${prefix}${JSON.stringify(record)}\n`, atomicOptions);
      return record;
    });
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
  const seenIds = new Set<string>();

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
    if (scope && validateMemoryScope(record.entry.scope, scope).length > 0) {
      issues.push({ line: lineNumber, path: "entry.scope", message: "Scope does not match run context" });
    }
    if (seenIds.has(record.entry.id)) {
      issues.push({ line: lineNumber, path: "entry.id", message: "Duplicate entry id" });
    } else {
      seenIds.add(record.entry.id);
    }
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
