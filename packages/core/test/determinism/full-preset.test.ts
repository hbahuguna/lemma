import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  Orchestrator,
  StateStore,
  createDefaultPhaseHandlers,
  RELEASE_CONFIDENCE,
  buildReport,
  normalizeReplayReport,
  replayReport,
  createStepPlanner,
  LLMStepPlanner,
} from "../../src/index.js";

async function makeTempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "lemma-det-full-"));
}

const SIGNING_KEY = "lemma-test-deterministic-signing-key";

describe("LEM-226 deterministic preset and replay normalization", () => {
  const prevKey = process.env.LEMMA_EVIDENCE_SIGNING_KEY;
  afterEach(() => {
    if (prevKey === undefined) delete process.env.LEMMA_EVIDENCE_SIGNING_KEY;
    else process.env.LEMMA_EVIDENCE_SIGNING_KEY = prevKey;
  });

  it("AC1: deterministic preset sets seed+frozen clock and routes timestamps through injected clock", async () => {
    process.env.LEMMA_EVIDENCE_SIGNING_KEY = SIGNING_KEY;
    const root = await makeTempDir();
    try {
      await mkdir(path.join(root, "src"), { recursive: true });
      await writeFile(path.join(root, "src", "index.ts"), "export const x = 1;\n", "utf8");
      const store = new StateStore(root);
      const orch = new Orchestrator({ store, handlers: createDefaultPhaseHandlers({ noBrowser: true }) });
      const state = await orch.run({
        target: root,
        intent: "Assess release readiness of the target.",
        noBrowser: true,
        seed: 7,
        clockMode: "frozen",
        frozenClock: "2026-01-01T00:00:00Z",
      });
      expect(state.seed).toBe(7);
      expect(state.clock_mode).toBe("frozen");
      const report = buildReport(state, RELEASE_CONFIDENCE, {}, "2026-01-01T00:00:00Z", { root }) as any;
      expect(report.determinism.seed).toBe(7);
      expect(report.determinism.clock_mode).toBe("frozen");
      // Deterministic run timestamps should be routed through injected clock
      expect(report.started_at).toBe("2026-01-01T00:00:00Z");
      expect(report.completed_at).toBe("2026-01-01T00:00:00Z");
      expect(report.generated_at).toBe("2026-01-01T00:00:00Z");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("AC2: volatile normalization removes only documented volatile fields and never hides key fields", () => {
    const report = {
      schema_version: "lemma.report/v1",
      generated_at: "2026-01-01T00:00:00Z",
      status: "completed",
      decision: { decision: "review", rationale: "r" },
      confidence: { score: 50, band: "medium", gate: { status: "warn" } },
      findings: [{ id: "f1", severity: "high", title: "t" }],
      checks: [{ id: "c1", status: "passed", weight: 1 }],
      blockers: [{ id: "b1" }],
      coverage: { counts: { passed: 1, failed: 0 } },
      evidence: { timing_ms: 123, wall_clock_ms: 456 },
      nested: { duration_ms: 10, keep: "yes" },
    };
    const normalized = normalizeReplayReport(report) as any;
    expect(normalized.generated_at).toBe("[volatile]");
    expect(normalized.evidence.timing_ms).toBe("[volatile]");
    expect(normalized.evidence.wall_clock_ms).toBe("[volatile]");
    expect(normalized.nested.duration_ms).toBe("[volatile]");
    expect(normalized.nested.keep).toBe("yes");
    // Never hide key fields
    expect(normalized.decision).toEqual({ decision: "review", rationale: "r" });
    expect(normalized.confidence.score).toBe(50);
    expect(normalized.confidence.gate.status).toBe("warn");
    expect(normalized.findings).toHaveLength(1);
    expect(normalized.checks[0].weight).toBe(1);
    expect(normalized.blockers).toHaveLength(1);
    expect(normalized.coverage.counts.passed).toBe(1);
  });

  it("AC3: LLMStepPlanner is explicit opt-in and records provider, model, temperature; temperature 0 not represented as deterministic", async () => {
    // env key presence alone must not enable LLM planner
    const prev = process.env.ASSAY_LLM_API_KEY;
    process.env.ASSAY_LLM_API_KEY = "test-key";
    try {
      const planner = createStepPlanner();
      expect(planner).not.toBeInstanceOf(LLMStepPlanner);
    } finally {
      if (prev === undefined) delete process.env.ASSAY_LLM_API_KEY;
      else process.env.ASSAY_LLM_API_KEY = prev;
    }

    // explicit opt-in
    const llm = createStepPlanner({ explicitOptIn: true, apiKey: "test-key", provider: "test-provider", model: "test-model", temperature: 0 });
    expect(llm).toBeInstanceOf(LLMStepPlanner);

    // records metadata and temperature 0 not represented as deterministic
    const planner = new LLMStepPlanner({
      explicitOptIn: true,
      apiKey: "k",
      provider: "test-provider",
      model: "test-model",
      temperature: 0,
      fetchImpl: async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ title: "T", steps: [{ step_number: 1, name: "N", action: "assert_visible", target: "body" }] }) } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } }) as any,
    });
    const plan = await planner.plan("check body", "http://example.test");
    expect(plan.source).toBe("llm");
    expect(plan.planner?.provider).toBe("test-provider");
    expect(plan.planner?.model).toBe("test-model");
    expect(plan.planner?.temperature).toBe(0);
    expect(plan.planner?.deterministic).toBe(false);
  });

  it("AC5: two deterministic runs on same fixture produce byte-identical reports after documented normalization", async () => {
    process.env.LEMMA_EVIDENCE_SIGNING_KEY = SIGNING_KEY;

    async function runOnce(): Promise<any> {
      const root = await makeTempDir();
      try {
        await mkdir(path.join(root, "src"), { recursive: true });
        await writeFile(path.join(root, "src", "index.ts"), "export const ok = true;\n", "utf8");
        const store = new StateStore(root);
      const orch = new Orchestrator({ store, handlers: createDefaultPhaseHandlers({ noBrowser: true }) });
        const state = await orch.run({
          target: root,
          intent: "Assess release readiness of the target.",
          noBrowser: true,
          seed: 42,
          clockMode: "frozen",
          frozenClock: "2026-01-01T00:00:00Z",
        });
        const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });
        return { report, root, state };
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }

    const a = await runOnce();
    const b = await runOnce();
    const na = normalizeReplayReport(a.report);
    const nb = normalizeReplayReport(b.report);
    expect(JSON.stringify(na)).toBe(JSON.stringify(nb));
  });
});
