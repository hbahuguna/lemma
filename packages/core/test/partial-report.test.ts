import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EvidenceStore,
  PHASE_ORDER,
  PhaseStatus,
  RunStatus,
  TestMemoryStore,
  createRunState,
  normalizePhase,
  buildPartialReport,
  type MemoryScopeContext,
  type TestMemoryProposalInput,
} from "../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-partial-report";
const SEED = 123;
const CLOCK = "2026-11-29T00:00:00.000Z";
const SCOPE: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
  registry_fingerprint: "b".repeat(64),
};
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-partial-report-"));
  tempRoots.push(root);
  return root;
}

async function makeEvidence(root: string): Promise<{ path: string; sha256: string }> {
  const store = new EvidenceStore(root, RUN_ID);
  await store.init();
  const rel = await store.saveText("checkpoint", "synthetic partial-report evidence", "text", "checkpoint fixture", "check-1");
  const manifest = await store.finalize();
  const match = manifest.evidence.find((item) => item.path === rel);
  if (!match) throw new Error("evidence was not recorded");
  return { path: rel, sha256: match.sha256 };
}

function partialState(statuses: Record<string, PhaseStatus>) {
  const state = createRunState({
    run_id: RUN_ID,
    target: SCOPE.target,
    seed: SEED,
    status: RunStatus.HALTED,
    halted_reason: "Run timed out after 1ms",
  });
  state.phases = PHASE_ORDER.map((name) => normalizePhase({
    name,
    title: name,
    status: statuses[name] ?? PhaseStatus.SKIPPED,
  }));
  return state;
}

async function checkpoint(
  root: string,
  id: string,
  status: "completed" | "interrupted",
  evidenceRefs: Array<{ path: string; sha256: string }>,
): Promise<void> {
  const store = new TestMemoryStore(root, { clock: () => CLOCK, scope: SCOPE });
  const entry: TestMemoryProposalInput = {
    id,
    kind: "checkpoint",
    status: "candidate",
    scope: { ...SCOPE },
    source_refs: [{ path: `browser/${id}`, sha256: SHA }],
    evidence_refs: evidenceRefs,
    provenance: { source: "core", run_id: RUN_ID, actor: "test", note: null },
    title: `Checkpoint ${id}`,
    body: "Synthetic browser checkpoint fixture.",
    checkpoint: {
      run_id: RUN_ID,
      route_key: id === "completed-checkpoint" ? "/checkout" : "/settings",
      viewport_key: id === "completed-checkpoint" ? "desktop" : "mobile",
      status,
      seed_digest: createHash("sha256").update(String(SEED), "utf8").digest("hex"),
      evidence_paths: evidenceRefs.map((ref) => ref.path),
      detail: null,
    },
  };
  const proposed = await store.propose(entry);
  if (status === "completed") await store.promote(proposed.entry.id);
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-244 evidence-backed partial report", () => {
  it("names phase state and carries verified browser checkpoint evidence from the ledger", async () => {
    const root = await makeRoot();
    const evidence = await makeEvidence(root);
    await checkpoint(root, "completed-checkpoint", "completed", [evidence]);
    await checkpoint(root, "interrupted-checkpoint", "interrupted", []);

    const state = partialState({
      risk_analysis: PhaseStatus.COMPLETED,
      test_planning: PhaseStatus.COMPLETED,
      execution: PhaseStatus.HALTED,
    });
    const partial = await buildPartialReport(root, state, { reason: "timeout", generatedAt: CLOCK });

    expect(partial.schema_version).toBe("lemma.partial-report/v1");
    expect(partial.reason).toBe("timeout");
    expect(partial.phases.completed).toEqual(["risk_analysis", "test_planning"]);
    expect(partial.phases.interrupted).toEqual(["execution"]);
    expect(partial.phases.not_started).toEqual(["evidence_collection", "confidence_scoring"]);
    expect(partial.viewports).toHaveLength(2);
    expect(partial.viewports[0]).toMatchObject({
      route_key: "/checkout",
      viewport_key: "desktop",
      status: "completed",
      counts_as_pass: true,
    });
    expect(partial.viewports[0]?.evidence).toEqual([evidence]);
    expect(partial.viewports[1]).toMatchObject({
      route_key: "/settings",
      viewport_key: "mobile",
      status: "interrupted",
      counts_as_pass: false,
    });
    expect(partial.viewports[1]?.evidence).toEqual([]);
    expect(partial.checkpoint_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(partial.resume).toMatchObject({ allowed: false, reason: "halted" });
  });

  it("degrades to an empty viewport list when no browser checkpoints exist", async () => {
    const root = await makeRoot();
    const state = partialState({ risk_analysis: PhaseStatus.HALTED });
    const partial = await buildPartialReport(root, state, { reason: "timeout", generatedAt: CLOCK });
    expect(partial.viewports).toEqual([]);
    expect(partial.checkpoint_digest).toBeNull();
    expect(partial.resume).toMatchObject({ allowed: false, reason: "halted" });
  });
});
