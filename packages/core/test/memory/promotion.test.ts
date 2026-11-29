import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EvidenceStore,
  MemoryLifecycleError,
  MemoryPromotionError,
  MemoryValidationError,
  TEST_MEMORY_SCHEMA_VERSION,
  TestMemoryStore,
  buildJsonSchemas,
  canonicalMemoryJson,
  computeMemoryEntryHash,
  type MemoryScopeContext,
  type TestMemoryEntryInput,
  type TestMemoryProposalInput,
  type TestMemoryRecordV1,
} from "../../src/index.js";

const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const SHA = "e".repeat(64);
const RUN_ID = "20261129T000000Z-promotion";
const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
};
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-memory-promotion-"));
  tempRoots.push(root);
  return root;
}

function entryInput(id: string, overrides: Partial<TestMemoryEntryInput> = {}): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status: "candidate",
    scope: { ...scope },
    source_refs: [{ path: "src/index.ts", sha256: SHA }],
    evidence_refs: [],
    provenance: { source: "agent", run_id: RUN_ID, actor: "reviewer", note: null },
    title: "Observed route",
    body: "The route returned 200.",
    ...overrides,
  };
}

async function makeEvidence(root: string, runId = RUN_ID): Promise<{ path: string; sha256: string }> {
  const store = new EvidenceStore(root, runId);
  await store.init();
  const rel = await store.saveText("fact", "synthetic promotion evidence", "text", "promotion fixture", "check-1");
  const manifest = await store.finalize();
  const entry = manifest.evidence.find((item) => item.path === rel);
  if (!entry) throw new Error("evidence was not recorded");
  return { path: rel, sha256: entry.sha256 };
}

function asProposal(input: TestMemoryEntryInput): TestMemoryProposalInput {
  return { ...input, status: "candidate" };
}

function latest(records: TestMemoryRecordV1[], id: string): TestMemoryRecordV1 {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    if (record?.entry.id === id) return record;
  }
  throw new Error("missing record");
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-233 Test Memory lifecycle and evidence-backed promotion", () => {
  it("creates only candidates through the typed proposal port", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });

    const record = await store.propose(asProposal(entryInput("proposal-ok")));
    expect(record.entry.status).toBe("candidate");

    for (const status of ["validated", "stale", "retired"] as const) {
      try {
        await store.propose({ ...entryInput(`proposal-${status}`), status } as unknown as TestMemoryProposalInput);
        throw new Error(`proposal ${status} was accepted`);
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryLifecycleError);
        expect((error as MemoryLifecycleError).toPayload().error.details?.reason).toBe("proposal_must_be_candidate");
      }
    }
  });

  it("promotes a candidate only with verified manifest-backed evidence", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope });
    const ref = await makeEvidence(root);
    await store.propose(asProposal(entryInput("promote-ok", { evidence_refs: [ref] })));

    const promoted = await store.promote("promote-ok");
    expect(promoted.entry.status).toBe("validated");
    expect(promoted.transition).toMatchObject({
      from: "candidate",
      to: "validated",
      reason: "evidence_backed_promotion",
    });
    expect(promoted.supersedes).toMatch(/^[a-f0-9]{64}$/);

    const records = await store.read();
    expect(records).toHaveLength(2);
    expect(latest(records, "promote-ok").entry.status).toBe("validated");
    expect((await store.verify()).ok).toBe(true);
  });

  it("rejects promotion for missing, out-of-scope, unmanifested, mismatched, and tampered evidence", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    const ref = await makeEvidence(root);
    const cases: Array<[string, Partial<TestMemoryEntryInput>, string]> = [
      ["no-evidence", {}, "no_evidence_refs"],
      ["no-run", { provenance: { source: "agent", run_id: null, actor: null, note: null } }, "missing_or_invalid_run_id"],
      ["out-of-scope", { evidence_refs: [{ path: "../../etc/passwd", sha256: SHA }] }, "evidence_path_out_of_scope"],
      ["unmanifested", { evidence_refs: [{ path: ".lemma/evidence/20261129T000000Z-promotion/missing.txt", sha256: SHA }] }, "evidence_not_in_manifest"],
      ["bad-hash", { evidence_refs: [{ path: ref.path, sha256: SHA }] }, "evidence_hash_mismatch"],
    ];

    for (const [id, overrides, reason] of cases) {
      await store.propose(asProposal(entryInput(id, overrides)));
      try {
        await store.promote(id);
        throw new Error(`promotion ${id} was accepted`);
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryPromotionError);
        expect((error as MemoryPromotionError).toPayload().error.details?.reason).toBe(reason);
      }
    }

    await store.propose(asProposal(entryInput("tampered", { evidence_refs: [ref] })));
    await writeFile(path.join(root, ref.path), "tampered evidence", "utf8");
    try {
      await store.promote("tampered");
      throw new Error("tampered promotion was accepted");
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryPromotionError);
      expect((error as MemoryPromotionError).toPayload().error.details?.reason).toBe("evidence_verification_failed");
    }
  });

  it("records scope drift as stale and never silently reuses it", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope });
    const ref = await makeEvidence(root);
    await store.propose(asProposal(entryInput("drift", { evidence_refs: [ref] })));
    await store.promote("drift");

    const unchanged = await store.markStale("drift", scope);
    expect(unchanged.entry.status).toBe("validated");

    const drifted = await store.markStale("drift", { ...scope, build_sha: "def456" });
    expect(drifted.entry.status).toBe("stale");
    expect(drifted.transition).toMatchObject({ from: "validated", to: "stale", reason: "scope_drift" });
    expect(drifted.transition?.fields).toContain("build_sha");

    await expect(store.promote("drift")).rejects.toBeInstanceOf(MemoryLifecycleError);
    expect((await store.current()).get("drift")?.entry.status).toBe("stale");
    expect((await store.verify()).ok).toBe(true);
  });

  it("retires with an explicit reason and preserves history", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.propose(asProposal(entryInput("retire")));

    await expect(store.retire("retire", "   ")).rejects.toBeInstanceOf(MemoryLifecycleError);
    const retired = await store.retire("retire", " Superseded by new fixture. ");
    expect(retired.entry.status).toBe("retired");
    expect(retired.transition?.reason).toBe("Superseded by new fixture.");

    const records = await store.read();
    expect(records).toHaveLength(2);
    expect(records[0]?.entry.status).toBe("candidate");
    expect(records[1]?.entry.status).toBe("retired");
  });

  it("fails closed on an invalid append-only transition", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("invalid-transition"));

    const raw = await readFile(store.logPath, "utf8");
    const record = JSON.parse(raw.trim()) as TestMemoryRecordV1;
    const duplicate: TestMemoryRecordV1 = {
      schema_version: TEST_MEMORY_SCHEMA_VERSION,
      entry: { ...record.entry, status: "validated" },
      entry_hash: computeMemoryEntryHash({ ...record.entry, status: "validated" }),
    };
    await writeFile(store.logPath, `${raw.trim()}\n${JSON.stringify(duplicate)}\n`, "utf8");

    await expect(store.verify()).rejects.toBeInstanceOf(MemoryValidationError);
    await expect(store.promote("invalid-transition")).rejects.toBeInstanceOf(MemoryValidationError);
  });

  it("ships a generated JSON Schema with the additive transition fields", () => {
    const generated = buildJsonSchemas()["schemas/memory/test-memory.v1.schema.json"];
    const published = JSON.parse(
      readFileSync(
        new URL("../../../../schemas/memory/test-memory.v1.schema.json", import.meta.url),
        "utf8",
      ),
    ) as unknown;
    expect(published).toEqual(generated);

    const transitionDefs = JSON.stringify(generated);
    expect(transitionDefs).toContain("supersedes");
    expect(transitionDefs).toContain("transition");
    expect(canonicalMemoryJson({ a: 1, b: 2 })).toBe('{"a":1,"b":2}');
  });
});
