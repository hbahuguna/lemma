import { createHash } from "node:crypto";

import { canonicalMemoryJson, EMPTY_MEMORY_DIGEST, type MemoryVerification } from "./store.js";

export interface MemoryFieldDiff {
  path: string;
  expected: string | null;
  actual: string | null;
  /** True when a legacy report omitted `determinism.proof.memory_digest`. */
  legacy?: boolean;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalMemoryJson(value), "utf8").digest("hex");
}

/** Hashed summaries keep field-level diffs useful without printing values. */
export function memoryValueSummary(value: unknown): string | null {
  if (value === undefined) return null;
  return `sha256:${sha256(value)}`;
}

const summary = memoryValueSummary;

function flatten(value: unknown, base: string, out: Map<string, unknown>): void {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.set(base, []);
      return;
    }
    value.forEach((item, index) => flatten(item, `${base}[${index}]`, out));
    return;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    if (keys.length === 0) {
      out.set(base, {});
      return;
    }
    for (const key of keys) flatten(record[key], base ? `${base}.${key}` : key, out);
    return;
  }
  out.set(base, value);
}

/** Field-level, hashed diff of two arbitrary canonical snapshots. */
export function diffCanonicalSnapshots(
  expected: unknown,
  actual: unknown,
  base: string,
): MemoryFieldDiff[] {
  const expectedFields = new Map<string, unknown>();
  const actualFields = new Map<string, unknown>();
  flatten(expected, "", expectedFields);
  flatten(actual, "", actualFields);
  const paths = [...new Set([...expectedFields.keys(), ...actualFields.keys()])].sort();
  const diffs: MemoryFieldDiff[] = [];
  for (const fieldPath of paths) {
    const before = expectedFields.get(fieldPath);
    const after = actualFields.get(fieldPath);
    if (canonicalMemoryJson(before) === canonicalMemoryJson(after)) continue;
    diffs.push({
      path: base ? `${base}.${fieldPath}` : fieldPath,
      expected: memoryValueSummary(before),
      actual: memoryValueSummary(after),
    });
  }
  return diffs;
}

function currentById(verification: MemoryVerification): Map<string, MemoryVerification["records"][number]> {
  const byId = new Map<string, MemoryVerification["records"][number]>();
  for (const record of verification.records) byId.set(record.entry.id, record);
  return byId;
}

/** Compare two verified snapshots by current entry id and field path. */
export function diffMemorySnapshots(
  expected: MemoryVerification,
  actual: MemoryVerification,
): MemoryFieldDiff[] {
  const expectedById = currentById(expected);
  const actualById = currentById(actual);
  const ids = [...new Set([...expectedById.keys(), ...actualById.keys()])].sort();
  const diffs: MemoryFieldDiff[] = [];

  for (const id of ids) {
    const expectedRecord = expectedById.get(id);
    const actualRecord = actualById.get(id);
    if (!expectedRecord || !actualRecord) {
      diffs.push({
        path: `entries.${id}`,
        expected: summary(expectedRecord),
        actual: summary(actualRecord),
      });
      continue;
    }

    const expectedFields = new Map<string, unknown>();
    const actualFields = new Map<string, unknown>();
    flatten(expectedRecord.entry, "", expectedFields);
    flatten(actualRecord.entry, "", actualFields);
    const paths = [...new Set([...expectedFields.keys(), ...actualFields.keys()])].sort();
    for (const fieldPath of paths) {
      const before = expectedFields.get(fieldPath);
      const after = actualFields.get(fieldPath);
      if (canonicalMemoryJson(before) === canonicalMemoryJson(after)) continue;
      diffs.push({
        path: `entries.${id}.${fieldPath}`,
        expected: summary(before),
        actual: summary(after),
      });
    }
  }
  return diffs;
}

/**
 * Compare a report's memory digest with a store. A legacy report with no digest
 * is equal only to the canonical empty snapshot, matching `lemma replay`.
 */
export function diffReportMemoryDigest(reportDigest: unknown, actualDigest: string): MemoryFieldDiff[] {
  const reported = typeof reportDigest === "string" ? reportDigest : null;
  const expected = reported ?? EMPTY_MEMORY_DIGEST;
  if (expected === actualDigest) return [];
  return [{
    path: "determinism.proof.memory_digest",
    expected: reported,
    actual: actualDigest,
    ...(reported === null ? { legacy: true } : {}),
  }];
}
