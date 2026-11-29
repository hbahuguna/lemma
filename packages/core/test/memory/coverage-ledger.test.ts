import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  COVERAGE_LEDGER_SCHEMA_VERSION,
  EvidenceStore,
  MemoryValidationError,
  TestMemoryStore,
  buildCoverageLedger,
  inspectMemorySync,
  type CoverageLedgerV1,
  type MemoryRefV1Schema,
  type TestMemoryEntryInput,
} from "../../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-coverage-ledger";
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const SECRET = 'api_key = "fake-memory-api-key-1234567890"';
const REPORT = {
  decision: { decision: "ship", rationale: "synthetic" },
  findings: [{ id: "finding-1", severity: "medium" }],
};
type MemoryRefInput = z.input<typeof MemoryRefV1Schema>;

const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-coverage-ledger-"));
  tempRoots.push(root);
  return root;
}

function entryInput(id: string, overrides: Partial<TestMemoryEntryInput> = {}): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status: "candidate",
    scope: {
      root_hash: SHA,
      target: "https://example.test/",
      build_sha: "abc123",
      viewport: "desktop",
      persona: "functional",
    },
    source_refs: [{ path: "src/index.ts", sha256: SHA }],
    evidence_refs: [],
    provenance: { source: "agent", run_id: RUN_ID, actor: "reviewer", note: null },
    title: "Synthetic entry",
    body: "Synthetic body.",
    ...overrides,
  };
}

async function makeEvidence(root: string): Promise<MemoryRefInput> {
  const evidence = new EvidenceStore(root, RUN_ID);
  await evidence.init();
  const rel = await evidence.saveText("fact", "synthetic coverage evidence", "text", "fixture", "check-1");
  const manifest = await evidence.finalize();
  const records = manifest.evidence as Array<{ path: string; sha256: string }>;
  const record = records.find((item) => item.path === rel);
  if (!record) throw new Error("evidence was not recorded");
  return { path: rel, sha256: String(record.sha256) };
}

function issueCodes(ledger: CoverageLedgerV1): string[] {
  return ledger.issues.map((issue) => issue.code);
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-235 coverage ledger", () => {
  it("builds a deterministic feature-grouped ledger for fully linked validated entries", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    const ref = await makeEvidence(root);
    await store.append(entryInput("test-1", {
      kind: "test_case",
      status: "validated",
      evidence_refs: [ref],
    }));
    await store.append(entryInput("coverage-1", {
      kind: "coverage",
      status: "validated",
      evidence_refs: [ref],
      coverage: {
        feature_id: "checkout",
        test_id: "test-1",
        evidence_paths: [ref.path],
        finding_ids: ["finding-1"],
        decision: "ship",
      },
    }));

    const first = buildCoverageLedger(root, { report: REPORT, clock: () => FIXED_CLOCK });
    const second = buildCoverageLedger(root, { report: REPORT, clock: () => FIXED_CLOCK });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.schema_version).toBe(COVERAGE_LEDGER_SCHEMA_VERSION);
    expect(first.generated_at).toBe(FIXED_CLOCK);
    expect(first.entry_count).toBe(2);
    expect(first.validated_count).toBe(1);
    expect(first.issues).toEqual([]);
    expect(first.coverage).toEqual([{
      entry_id: "coverage-1",
      feature_id: "checkout",
      test_id: "test-1",
      test_status: "validated",
      evidence: [ref],
      finding_ids: ["finding-1"],
      decision: "ship",
      validated: true,
    }]);

    const verification = inspectMemorySync(root);
    expect(verification.ok).toBe(true);
    expect(verification.records.some((record) => record.entry.kind === "coverage")).toBe(true);
    expect(JSON.stringify(first)).not.toContain("score");
    expect(JSON.stringify(first)).not.toContain("gate");
  });

  it("redacts coverage link fields before hashing and persistence", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    const ref = await makeEvidence(root);
    await store.append(entryInput("test-2", {
      kind: "test_case",
      status: "validated",
      evidence_refs: [ref],
    }));
    await store.append(entryInput("coverage-2", {
      kind: "coverage",
      status: "candidate",
      evidence_refs: [ref],
      coverage: {
        feature_id: SECRET,
        test_id: "test-2",
        evidence_paths: [ref.path],
        finding_ids: [SECRET],
        decision: SECRET,
      },
    }));

    const stored = await readFile(path.join(root, ".lemma/memory/entries.ndjson"), "utf8");
    expect(stored).not.toContain(SECRET);
    const ledger = buildCoverageLedger(root, { report: REPORT, clock: () => FIXED_CLOCK });
    expect(JSON.stringify(ledger)).not.toContain(SECRET);
    expect(ledger.coverage[0]?.validated).toBe(false);
  });

  it("reports broken links as typed issues and never counts them as validated coverage", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("coverage-3", {
      kind: "coverage",
      status: "candidate",
      coverage: {
        feature_id: "checkout",
        test_id: "missing-test",
        evidence_paths: ["missing-evidence"],
        finding_ids: ["missing-finding"],
        decision: "ship",
      },
    }));
    const ledger = buildCoverageLedger(root, {
      report: { decision: { decision: "hold" }, findings: [] },
      clock: () => FIXED_CLOCK,
    });

    expect(ledger.validated_count).toBe(0);
    expect(ledger.coverage).toHaveLength(1);
    expect(ledger.coverage[0]).toMatchObject({ test_status: "missing", evidence: [], validated: false });
    expect(issueCodes(ledger)).toEqual(expect.arrayContaining([
      "test_not_found",
      "evidence_missing",
      "finding_not_found",
      "decision_mismatch",
      "coverage_not_validated",
    ]));
  });

  it("keeps candidate test links visible but not validated", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    const ref = await makeEvidence(root);
    await store.append(entryInput("test-4", {
      kind: "test_case",
      status: "candidate",
      evidence_refs: [ref],
    }));
    await store.append(entryInput("coverage-4", {
      kind: "coverage",
      status: "candidate",
      evidence_refs: [ref],
      coverage: {
        feature_id: "checkout",
        test_id: "test-4",
        evidence_paths: [ref.path],
        finding_ids: ["finding-1"],
        decision: "ship",
      },
    }));

    const ledger = buildCoverageLedger(root, { report: REPORT, clock: () => FIXED_CLOCK });
    expect(ledger.coverage[0]).toMatchObject({ test_status: "candidate", validated: false });
    expect(issueCodes(ledger)).toEqual(expect.arrayContaining(["test_not_validated", "coverage_not_validated"]));
  });

  it("fails closed on tampered memory and on an invalid report", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("plain-5"));
    const ledger = buildCoverageLedger(root, { report: "not-an-object", clock: () => FIXED_CLOCK });
    expect(ledger.coverage).toEqual([]);
    expect(ledger.entry_count).toBe(1);

    const logPath = path.join(root, ".lemma/memory/entries.ndjson");
    const raw = await readFile(logPath, "utf8");
    await writeFile(logPath, `${raw.slice(0, -2)}X}\n`, "utf8");
    expect(() => buildCoverageLedger(root, { report: REPORT, clock: () => FIXED_CLOCK })).toThrow(MemoryValidationError);
  });

  it("keeps legacy records without coverage valid", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("legacy-6"));

    expect(inspectMemorySync(root).ok).toBe(true);
    const ledger = buildCoverageLedger(root, { clock: () => FIXED_CLOCK });
    expect(ledger.coverage).toEqual([]);
    expect(issueCodes(ledger)).toEqual([]);
  });
});
