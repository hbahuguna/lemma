import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EMPTY_MEMORY_DIGEST,
  TestMemoryStore,
  diffMemorySnapshots,
  diffReportMemoryDigest,
  inspectMemorySync,
  type TestMemoryEntryInput,
} from "../../src/index.js";

const SHA = "a".repeat(64);
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-memory-diff-"));
  tempRoots.push(root);
  return root;
}

function expectHashed(value: unknown): void {
  expect(typeof value).toBe("string");
  expect(value as string).toMatch(/^sha256:[a-f0-9]{64}$/);
}

function entryInput(id: string): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status: "candidate",
    scope: {
      root_hash: SHA,
      target: "https://example.test/",
      build_sha: null,
      viewport: null,
      persona: null,
    },
    source_refs: [{ path: "src/index.ts", sha256: SHA }],
    evidence_refs: [],
    provenance: { source: "agent", run_id: null, actor: null, note: null },
    title: "Observed route",
    body: "The route returned 200.",
  };
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-234 memory snapshot diffs", () => {
  it("emits hashed field-level diffs for changed, added, and removed entries", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("changed"));
    await store.append(entryInput("removed"));
    const before = inspectMemorySync(root);

    await store.retire("changed", "Superseded by a new fixture.");
    await store.append(entryInput("added"));
    const afterInspection = inspectMemorySync(root);
    const after = {
      ...afterInspection,
      records: afterInspection.records.filter((record) => record.entry.id !== "removed"),
    };
    const diffs = diffMemorySnapshots(before, after);

    const statusDiff = diffs.find((diff) => diff.path === "entries.changed.status");
    expect(statusDiff).toBeDefined();
    expectHashed(statusDiff?.expected);
    expectHashed(statusDiff?.actual);
    const removedDiff = diffs.find((diff) => diff.path === "entries.removed");
    expect(removedDiff?.actual).toBeNull();
    expectHashed(removedDiff?.expected);
    const addedDiff = diffs.find((diff) => diff.path === "entries.added");
    expect(addedDiff?.expected).toBeNull();
    expectHashed(addedDiff?.actual);
  });

  it("treats a legacy report digest as equal only to the empty snapshot", () => {
    expect(diffReportMemoryDigest(undefined, EMPTY_MEMORY_DIGEST)).toEqual([]);
    expect(diffReportMemoryDigest(undefined, "b".repeat(64))).toEqual([{
      path: "determinism.proof.memory_digest",
      expected: null,
      actual: "b".repeat(64),
      legacy: true,
    }]);
    expect(diffReportMemoryDigest("c".repeat(64), "c".repeat(64))).toEqual([]);
    expect(diffReportMemoryDigest("c".repeat(64), "b".repeat(64))).toEqual([{
      path: "determinism.proof.memory_digest",
      expected: "c".repeat(64),
      actual: "b".repeat(64),
    }]);
  });
});
