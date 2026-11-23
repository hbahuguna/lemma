import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  CHECKPOINT_PLAN_SCHEMA,
  CheckpointOrchestrator,
  LIMITATION_APPROVAL_UNAVAILABLE,
  StateError,
  StateStore,
  assertCheckpointPlanMatch,
  assertCheckpointResumeContext,
  buildReport,
  deriveCheckpointPlan,
  parseCheckpointPlan,
  type DeterministicRunSummary,
  type GateRunner,
} from "../../src/index.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-cp-plan-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const target = { raw: ".", kind: "directory", resolved: "/repo" };
const APPROVAL = { approved: true as const, approved_by: "test", approved_at: "2026-01-01T00:00:00Z" };

function baseline(overrides: Partial<DeterministicRunSummary> = {}): DeterministicRunSummary {
  return {
    run_id: "run-222",
    status: "completed",
    decision: "ship",
    findings: 0,
    blockers: 0,
    evidence_refs: [".lemma/evidence/run-222/manifest.json"],
    ...overrides,
  };
}

function passingGate(): GateRunner {
  return ({ checkpoint }) => ({
    schema_version: "lemma.gate-result/v1",
    gate_id: "behavior",
    checkpoint_id: checkpoint.id,
    status: "pass",
    reasons: ["ok"],
    evidence_refs: ["test:evidence"],
    evaluator: "test:gate",
    evaluated_at: "2026-01-01T00:00:00Z",
  });
}

describe("LEM-222 checkpoint plan and resume", () => {
  it("defines a zod-first plan with required fields, stable identity, and additive optional fields", () => {
    const plan = deriveCheckpointPlan({ intent: "verify", target: "/repo" });
    expect(plan.schema_version).toBe(CHECKPOINT_PLAN_SCHEMA);
    expect(plan.checkpoints[0]).toMatchObject({
      id: "baseline",
      order: 1,
      gate_id: "behavior",
      owner_persona_ids: [],
      owner_check_ids: [],
      allowed_commands: [],
      requires_signoff: false,
    });
    expect(plan.checkpoints[0]?.gate_spec.kind).toBe("behavior");
    expect(plan.checkpoints[0]?.budget).toEqual({});
    expect(plan.checkpoints[0]?.retry_policy).toEqual({ max_attempts: 0, on: [] });
    expect(plan.checkpoints[0]?.scope).toEqual({ in_scope: [], out_of_scope: [], notes: [] });

    const withAdditive = parseCheckpointPlan({
      ...plan,
      extra_top_level: "ok",
      checkpoints: plan.checkpoints.map((c, i) => i === 0 ? { ...c, extra_checkpoint: true } : c),
    });
    expect((withAdditive as Record<string, unknown>).extra_top_level).toBe("ok");
    expect((withAdditive.checkpoints[0] as Record<string, unknown>).extra_checkpoint).toBe(true);

    expect(() => parseCheckpointPlan({ ...plan, checkpoints: [{ ...plan.checkpoints[0], id: "" }] })).toThrow();
  });

  it("writes plan atomically and requires explicit approval before execution", async () => {
    await withTempDir(async (dir) => {
      let deterministicCalls = 0;
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => {
          deterministicCalls += 1;
          return Promise.resolve(baseline());
        },
        gateRunner: passingGate(),
      });
      const result = await orchestrator.run({ intent: "assess", target });
      expect(deterministicCalls).toBe(0);
      expect(result.status).toBe("blocked");
      expect(result.decision).toBe("hold");
      expect(result.limitations).toContain(LIMITATION_APPROVAL_UNAVAILABLE);
      expect(result.approval).toBeNull();

      const plan = JSON.parse(await readFile(result.artifacts.plan, "utf8")) as { schema_version: string };
      expect(plan.schema_version).toBe(CHECKPOINT_PLAN_SCHEMA);
      const stored = JSON.parse(await readFile(result.artifacts.results, "utf8")) as { checkpoint_plan?: unknown; plan: unknown };
      expect(stored.plan).toBeTruthy();
    });
  });

  it("attaches checkpoint_plan additively to reports", () => {
    const plan = deriveCheckpointPlan({ intent: "verify", target: "/repo" });
    const report = buildReport(
      {
        run_id: "r1",
        status: "completed",
        intent: "verify",
        target: { raw: ".", kind: "directory", resolved: "/repo", source: "cli" },
        started_at: "2026-01-01T00:00:00Z",
        completed_at: "2026-01-01T00:00:00Z",
        findings: [],
        invalid_findings: [],
        blockers: [],
        checks: [],
        risks: [],
        personas: [],
        phases: [],
        inventory: {},
        options: { checkpoint_plan: plan },
        kill_switch: { armed: false, triggered: false, threshold: "critical", reason: "", finding_id: "", manual: false, triggered_at: null },
        confidence: { score: 100, band: "high", level: "high", decision: "ship", limitations: [] },
        evidence_dir: ".lemma/evidence/r1",
        halted_reason: null,
        error: "",
      } as unknown as Parameters<typeof buildReport>[0],
      { id: "default", name: "Default", version: "1", phases: [] },
      {},
      "2026-01-01T00:00:00Z",
        );
    const reportObj = report as Record<string, unknown>;
    expect((reportObj.checkpoint_plan as Record<string, unknown>).schema_version).toBe(CHECKPOINT_PLAN_SCHEMA);
  });

  it("resumes at the exact checkpoint and rejects mismatches with typed errors", async () => {
    await withTempDir(async (dir) => {
      const plan = deriveCheckpointPlan({ intent: "assess", target: "/repo" });
      const resumeContext = { seed: 1, clock_mode: "frozen", run_size: "small", execution_mode: "deterministic", registry_fingerprint: "fp" };
      let calls = 0;
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline({ run_id: "run-resume" })),
        driver: { invoke: (req) => { calls += 1; return Promise.resolve({ summary: req.checkpoint.id, commands: [], decision: "continue", evidence_refs: [] }); } },
        gateRunner: ({ checkpoint }) => {
          if (checkpoint.id === "investigate") {
            return { schema_version: "lemma.gate-result/v1", gate_id: "behavior", checkpoint_id: checkpoint.id, status: "blocked", reasons: ["stop"], evidence_refs: ["test:evidence"], evaluator: "test", evaluated_at: "2026-01-01T00:00:00Z" };
          }
          return { schema_version: "lemma.gate-result/v1", gate_id: "behavior", checkpoint_id: checkpoint.id, status: "pass", reasons: ["ok"], evidence_refs: ["test:evidence"], evaluator: "test", evaluated_at: "2026-01-01T00:00:00Z" };
        },
      });

      const first = await orchestrator.run({ intent: "assess", target, runId: "run-resume", plan, approval: APPROVAL, resumeContext });
      expect(first.checkpoints.map((c) => c.status)).toEqual(["completed", "blocked", "skipped"]);
      expect(calls).toBe(1);

      const mismatchedPlan = deriveCheckpointPlan({ intent: "different", target: "/repo" });
      await expect(orchestrator.run({ intent: "assess", target, runId: "run-resume", plan: mismatchedPlan, approval: APPROVAL, resume: true, resumeContext })).rejects.toBeInstanceOf(StateError);

      await expect(orchestrator.run({ intent: "assess", target, runId: "run-resume", plan, approval: APPROVAL, resume: true, resumeContext: { ...resumeContext, seed: 2 } })).rejects.toBeInstanceOf(StateError);

      calls = 0;
      const resumed = await new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline({ run_id: "run-resume" })),
        driver: { invoke: (req) => { calls += 1; return Promise.resolve({ summary: req.checkpoint.id, commands: [], decision: "continue", evidence_refs: [] }); } },
        gateRunner: passingGate(),
      }).run({ intent: "assess", target, runId: "run-resume", plan, approval: APPROVAL, resume: true, resumeContext });
      expect(calls).toBe(2); // investigate + verify; baseline already completed
      expect(resumed.checkpoints[0]?.status).toBe("completed");
      expect(resumed.status).toBe("completed");
    });
  });

  it("never auto-resumes halted runs", async () => {
    await withTempDir(async (dir) => {
      const plan = deriveCheckpointPlan({ intent: "assess", target: "/repo" });
      const store = new StateStore(dir);
      await store.ensure();
      await import("node:fs/promises").then((fs) => fs.writeFile(store.killPath, "halt", "utf8"));
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline({ run_id: "run-halted" })),
        driver: { invoke: () => Promise.resolve({ summary: "no", commands: [], decision: "continue", evidence_refs: [] }) },
        gateRunner: passingGate(),
      });
      const halted = await orchestrator.run({ intent: "assess", target, runId: "run-halted", plan, approval: APPROVAL });
      expect(halted.status).toBe("halted");
      await expect(orchestrator.run({ intent: "assess", target, runId: "run-halted", plan, approval: APPROVAL, resume: true })).rejects.toBeInstanceOf(StateError);
    });
  });

  it("exposes plan identity and context mismatch helpers", () => {
    const plan = deriveCheckpointPlan({ intent: "a", target: "/repo" });
    const same = deriveCheckpointPlan({ intent: "a", target: "/repo" });
    expect(() => assertCheckpointPlanMatch(plan, same)).not.toThrow();
    expect(() => assertCheckpointPlanMatch(plan, deriveCheckpointPlan({ intent: "b", target: "/repo" }))).toThrow(StateError);
    const ctx = { seed: 1, clock_mode: "frozen", run_size: "small", execution_mode: "deterministic", registry_fingerprint: "fp" };
    expect(() => assertCheckpointResumeContext(ctx, { ...ctx })).not.toThrow();
    expect(() => assertCheckpointResumeContext(ctx, { ...ctx, execution_mode: "test" })).toThrow(StateError);
  });
});
