import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  buildJsonSchemas,
  buildCoverageLedger,
  EvidenceStore,
  SUMMARY_CITATION_RESULT_SCHEMA_VERSION,
  SummaryCitationResultV1Schema,
  TestMemoryStore,
  summaryCitationId,
  type CheckpointDefinition,
  type CheckpointDriverRequest,
  type TestMemoryEntryInput,
} from "@testradius/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  agentStatePath,
  createAgentCheckpointDriver,
  createSummaryCitationGate,
  ManagerSession,
  managerStatePath,
  runStrictJudgeLoop,
} from "../src/index.js";

const CLOCK = "2026-11-30T03:04:05.000Z";
const RUN_ID = "20261130T030405Z-summary-citations";
const SHA = "b".repeat(64);
const SECRET = 'api_key = "fake-summary-api-key-1234567890"';
const REPORT = {
  decision: { decision: "ship", rationale: "synthetic" },
  findings: [{ id: "finding-1", severity: "medium" }],
};
const SCOPE = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "build-summary-citations",
  viewport: "desktop",
  persona: "functional",
} as const;
const tempRoots: string[] = [];
type MemoryRef = TestMemoryEntryInput["evidence_refs"][number];

function entryInput(id: string, overrides: Partial<TestMemoryEntryInput> = {}): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status: "candidate",
    scope: { ...SCOPE },
    source_refs: [{ path: "src/index.ts", sha256: SHA }],
    evidence_refs: [],
    provenance: { source: "agent", run_id: RUN_ID, actor: "reviewer", note: null },
    title: "Synthetic entry",
    body: "Synthetic body.",
    ...overrides,
  };
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-summary-citations-"));
  tempRoots.push(root);
  return root;
}

async function makeEvidence(root: string): Promise<MemoryRef> {
  const evidence = new EvidenceStore(root, RUN_ID, {});
  await evidence.init();
  const rel = await evidence.saveText("fact", "synthetic summary evidence", "text", "fixture", "check-1");
  const manifest = await evidence.finalize();
  const record = (manifest.evidence as Array<{ path: string; sha256: string }>)
    .find((item) => item.path === rel);
  if (!record) throw new Error("evidence was not recorded");
  return { path: record.path, sha256: record.sha256 };
}

async function seedValidatedCoverage(root: string, ref: MemoryRef): Promise<void> {
  const store = new TestMemoryStore(root, { clock: () => CLOCK });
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
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-249 evidence citations in LLM summaries", () => {
  it("accepts only opaque tokens backed by validated coverage evidence", async () => {
    const root = await makeRoot();
    const ref = await makeEvidence(root);
    await seedValidatedCoverage(root, ref);
    const gate = createSummaryCitationGate({
      root,
      citations: [ref],
      report: REPORT,
      scope: SCOPE,
      clock: () => CLOCK,
    });
    const token = summaryCitationId(ref);
    const summary = `Checkout behavior is verified by signed evidence. [cite:${token}]`;

    const first = gate.verify(summary);
    const second = gate.verify(summary);

    expect(SummaryCitationResultV1Schema.safeParse(first).success).toBe(true);
    expect(first.schema_version).toBe(SUMMARY_CITATION_RESULT_SCHEMA_VERSION);
    expect(first).toMatchObject({
      accepted: true,
      sentence_count: 1,
      cited_sentence_count: 1,
      reasons: [],
      citation_ids: [token],
      generated_at: CLOCK,
    });
    expect(first.authority).toEqual({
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
    });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(first)).not.toContain(ref.path);
    expect(JSON.stringify(first)).not.toContain("synthetic summary evidence");
  });

  it("reports uncited, unknown, malformed, and secret-bearing prose by sentence index only", async () => {
    const root = await makeRoot();
    const ref = await makeEvidence(root);
    await seedValidatedCoverage(root, ref);
    const gate = createSummaryCitationGate({
      root,
      citations: [ref],
      report: REPORT,
      clock: () => CLOCK,
    });
    const token = summaryCitationId(ref);

    const uncited = gate.verify("Checkout behavior is verified by signed evidence.");
    expect(uncited).toMatchObject({ accepted: false, reasons: ["missing_citation"], sentence_indices: [0] });

    const unknown = gate.verify(`Checkout behavior is verified. [cite:${"0".repeat(16)}]`);
    expect(unknown.reasons).toEqual(expect.arrayContaining(["unknown_citation"]));
    expect(unknown.sentence_indices).toContain(0);
    expect(JSON.stringify(unknown)).not.toContain(ref.path);

    const malformed = gate.verify("Checkout behavior is verified. [cite:nope]");
    expect(malformed.reasons).toEqual(expect.arrayContaining(["invalid_citation"]));

    const secret = gate.verify(`Checkout is verified. [cite:${token}] ${SECRET}`);
    expect(secret.reasons).toContain("secret_in_summary");
    expect(secret.sentence_indices).toContain(0);
    expect(JSON.stringify(secret)).not.toContain(SECRET);
    expect(gate.blockedText(secret)).toContain("secret_in_summary");
    expect(gate.blockedText(secret)).not.toContain(SECRET);
  });

  it("fails closed when coverage evidence is tampered", async () => {
    const root = await makeRoot();
    const ref = await makeEvidence(root);
    await seedValidatedCoverage(root, ref);
    const gate = createSummaryCitationGate({
      root,
      citations: [ref],
      report: REPORT,
      clock: () => CLOCK,
    });
    const token = summaryCitationId(ref);

    await writeFile(path.join(root, ref.path), "tampered evidence", "utf8");

    const result = gate.verify(`Checkout behavior is verified. [cite:${token}]`);
    expect(result.accepted).toBe(false);
    expect(result.reasons).toContain("coverage_unverified");
    expect(JSON.stringify(result)).not.toContain("tampered evidence");
  });

  it("withholds uncited model summaries before sendFinal or persisted agent state", async () => {
    const root = await makeRoot();
    const ref = await makeEvidence(root);
    await seedValidatedCoverage(root, ref);
    const gate = createSummaryCitationGate({
      root,
      citations: [ref],
      report: REPORT,
      clock: () => CLOCK,
    });
    const emitted: string[] = [];
    const runOutput = JSON.stringify({
      run_id: RUN_ID,
      status: "completed",
      decision: { decision: "ship" },
      confidence: { score: 0.9, coverage: 0.9 },
      checks: [{ id: "static.repo_manifest", status: "passed" }],
      findings: [],
    });

    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const state = await runStrictJudgeLoop({
        goal: "Verify checkout",
        cwd: root,
        stateKey: "summary-citations-loop",
        initialArgs: ["report"],
        maxIterations: 2,
        minHarnessRuns: 1,
        summaryCitationGate: gate,
      }, {
        runHarness: () => Promise.resolve(runOutput),
        askLlm: () => Promise.resolve(JSON.stringify({
          done: true,
          summary: `Checkout is fully verified. ${SECRET}`,
          fixes: [],
        })),
        sendFinal: (text) => { emitted.push(text); return Promise.resolve(); },
      });

      const output = emitted.join("\n");
      expect(output).toContain("[summary withheld:");
      expect(output).not.toContain(SECRET);
      expect(state.limitations?.some((value) => value.includes("summary_citations_invalid"))).toBe(true);

      const persisted = await readFile(
        agentStatePath(root, "summary-citations-loop"),
        "utf8",
      );
      expect(persisted).not.toContain(SECRET);
      for (const call of [...stdout.mock.calls, ...stderr.mock.calls]) {
        expect(String(call[0])).not.toContain(SECRET);
      }
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("keeps a cited model summary and blocks the same prose in manager and checkpoint paths", async () => {
    const root = await makeRoot();
    const ref = await makeEvidence(root);
    await seedValidatedCoverage(root, ref);
    const gate = createSummaryCitationGate({
      root,
      citations: [ref],
      report: REPORT,
      clock: () => CLOCK,
    });
    const token = summaryCitationId(ref);
    const cited = `Checkout behavior is verified by signed evidence. [cite:${token}]`;
    const uncited = `Checkout is fully verified. ${SECRET}`;
    const runOutput = JSON.stringify({
      run_id: RUN_ID,
      status: "completed",
      decision: { decision: "ship" },
      confidence: { score: 0.9, coverage: 0.9 },
      checks: [{ id: "static.repo_manifest", status: "passed" }],
      findings: [],
    });

    const acceptedEmitted: string[] = [];
    await runStrictJudgeLoop({
      goal: "Verify checkout",
      cwd: root,
      stateKey: "summary-citations-accepted",
      initialArgs: ["report"],
      maxIterations: 2,
      minHarnessRuns: 1,
      summaryCitationGate: gate,
    }, {
      runHarness: () => Promise.resolve(runOutput),
      askLlm: () => Promise.resolve(JSON.stringify({ done: true, summary: cited, fixes: [] })),
      sendFinal: (text) => { acceptedEmitted.push(text); return Promise.resolve(); },
    });
    expect(acceptedEmitted.join("\n")).toContain(cited);

    const sinkMessages: Array<{ type: string; text: string }> = [];
    const manager = new ManagerSession({
      cwd: root,
      goal: "Verify checkout",
      stateKey: "summary-citations-manager",
      determinism: { seed: 7, clockMode: "frozen", frozenClock: CLOCK },
      initialArgs: ["report"],
      maxIterations: 2,
      minHarnessRuns: 1,
      summaryCitationGate: gate,
      sink: (message) => { sinkMessages.push({ type: message.type, text: message.text }); },
    });
    const managerState = await manager.run({
      runHarness: () => Promise.resolve(runOutput),
      askLlm: () => Promise.resolve(JSON.stringify({ done: true, summary: uncited, fixes: [] })),
      sendFinal: () => Promise.resolve(),
    });

    const summaryText = sinkMessages
      .filter((message) => message.type === "summary")
      .map((message) => message.text)
      .join("\n");
    expect(summaryText).toContain("[summary withheld:");
    expect(summaryText).not.toContain(SECRET);
    expect(JSON.stringify(managerState)).not.toContain(SECRET);
    expect(await readFile(managerStatePath(root), "utf8")).not.toContain(SECRET);

    const checkpoint: CheckpointDefinition = {
      id: "checkout",
      order: 1,
      title: "Checkout summary",
      intent: "Review checkout",
      gate_id: "behavior",
      requires_model: true,
      owner_persona_ids: ["functional"],
      owner_check_ids: ["check-1"],
      allowed_commands: ["report"],
      gate_spec: { id: "behavior", kind: "behavior", required: true },
      budget: {},
      retry_policy: { max_attempts: 1, on: [] },
      requires_signoff: false,
      scope: { in_scope: [], out_of_scope: [], notes: [] },
    };
    const request: CheckpointDriverRequest = {
      run_id: RUN_ID,
      plan: {
        schema_version: "lemma.checkpoint-plan/v1",
        plan_id: "plan-summary-citations",
        intent: "Review checkout",
        target: "https://example.test/",
        checkpoints: [checkpoint],
      },
      checkpoint,
      baseline: {
        run_id: RUN_ID,
        status: "completed",
        decision: "hold",
        findings: 0,
        blockers: 0,
        evidence_refs: [],
      },
      instruction: "Produce a cited summary.",
    };
    const checkpointFinal: string[] = [];
    const driver = createAgentCheckpointDriver({
      cwd: root,
      stateKeyPrefix: "summary-citations-checkpoint",
      summaryCitationGate: gate,
    }, {
      runHarness: () => Promise.resolve(runOutput),
      askLlm: () => Promise.resolve(JSON.stringify({ done: true, summary: uncited, fixes: [] })),
      sendFinal: (text) => { checkpointFinal.push(text); return Promise.resolve(); },
    });
    const response = await driver.invoke(request);

    expect(checkpointFinal.join("\n")).toContain("[summary withheld:");
    expect(response.summary).not.toContain(SECRET);
  });

  it("publishes the generated schema and keeps verification in core", async () => {
    const schemas = buildJsonSchemas();
    const rel = "schemas/memory/summary-citation-result.v1.schema.json";
    expect(Object.keys(schemas)).toContain(rel);
    expect((await readFile(path.join(process.cwd(), rel), "utf8")).length).toBeGreaterThan(0);

    const ledger = buildCoverageLedger("unused-root", { clock: () => CLOCK });
    expect(ledger.entry_count).toBe(0);

    const coreSource = await readFile(
      new URL("../../core/src/memory/summary-citations.ts", import.meta.url),
      "utf8",
    );
    expect(coreSource).not.toContain("@testradius/agent");
    expect(coreSource).not.toContain("playwright");
    expect(coreSource).not.toContain("askLlm");
  });
});
