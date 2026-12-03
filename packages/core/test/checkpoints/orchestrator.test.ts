import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  CheckpointOrchestrator,
  LIMITATION_INVALID_GATE_RESULT,
  LIMITATION_MODEL_UNAVAILABLE,
  StateStore,
  deriveCheckpointPlan,
  makeDeterminism,
  resetDeterminism,
  setDeterminism,
  type CheckpointDriver,
  type CheckpointDriverRequest,
  type CheckpointDriverResponse,
  type DeterministicRunSummary,
  type GateRunner,
} from "../../src/index.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-checkpoints-"));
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
    run_id: "run-221",
    status: "completed",
    decision: "ship",
    findings: 0,
    blockers: 0,
    evidence_refs: [".lemma/evidence/run-221/manifest.json"],
    ...overrides,
  };
}

function passingGate(): GateRunner {
  return ({ checkpoint }) => ({
    schema_version: "lemma.gate-result/v1",
    gate_id: "behavior",
    checkpoint_id: checkpoint.id,
    status: "pass",
    reasons: ["deterministic baseline clean"],
    evidence_refs: ["deterministic:baseline"],
    evaluator: "test:gate",
    evaluated_at: "2026-01-01T00:00:00Z",
  });
}

function recordingDriver(calls: string[]): CheckpointDriver {
  return {
    invoke(request: CheckpointDriverRequest): Promise<CheckpointDriverResponse> {
      calls.push(request.checkpoint.id);
      return Promise.resolve({ summary: `step ${request.checkpoint.id}`, commands: [], decision: "continue", evidence_refs: [] });
    },
  };
}

describe("LEM-221 core-owned checkpoint orchestrator", () => {
  it("keeps the checkpoint module free of host SDK and LLM imports", () => {
    const source = readFileSync(new URL("../../src/checkpoints/orchestrator.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from\s+["']@testradius\/(?:agent|cli|browser|cloud|pro|adapters-)/);
    expect(source).not.toMatch(/from\s+["'](?:playwright|@playwright\/test|@anthropic-ai\/|@opencode-ai\/|@openai\/codex)/);
  });

  it("derives stable, ordered checkpoint ids without clock or model input", () => {
    const a = deriveCheckpointPlan({ intent: "verify login flow", target: "/repo" });
    const b = deriveCheckpointPlan({ intent: "verify login flow", target: "/repo" });
    expect(a).toEqual(b);
    expect(a.checkpoints.map((c) => c.id)).toEqual(["baseline", "investigate", "verify"]);
    expect(a.checkpoints.map((c) => c.order)).toEqual([1, 2, 3]);
    expect(a.checkpoints.every((c) => c.gate_id === "behavior")).toBe(true);
    expect(a.checkpoints[0]?.requires_model).toBe(false);
  });

  it("runs the deterministic harness before any model step", async () => {
    await withTempDir(async (dir) => {
      const order: string[] = [];
      const store = new StateStore(dir);
      const orchestrator = new CheckpointOrchestrator({
        store,
        runDeterministic: () => {
          order.push("deterministic");
          return Promise.resolve(baseline());
        },
        driver: {
          invoke() {
            order.push("model");
            return Promise.resolve({ summary: "ok", commands: [] });
          },
        },
        gateRunner: passingGate(),
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(order[0]).toBe("deterministic");
      expect(order.filter((v) => v === "model")).toHaveLength(2);
      expect(result.status).toBe("completed");
      expect(result.decision).toBe("ship");
      expect(result.checkpoints.every((c) => c.gate?.status === "pass")).toBe(true);
    });
  });

  it("records a typed limitation and holds when no model port is installed", async () => {
    await withTempDir(async (dir) => {
      let deterministicCalls = 0;
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => {
          deterministicCalls += 1;
          return Promise.resolve(baseline());
        },
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(deterministicCalls).toBe(1);
      expect(result.status).toBe("blocked");
      expect(result.decision).toBe("hold");
      expect(result.limitations).toContain(LIMITATION_MODEL_UNAVAILABLE);
      expect(result.checkpoints[1]?.status).toBe("blocked");
      expect(result.checkpoints[1]?.driver).toBeNull();
      expect(result.checkpoints[2]?.status).toBe("skipped");
      const stored = JSON.parse(await readFile(result.artifacts.results, "utf8")) as { decision: string };
      expect(stored.decision).toBe("hold");
    });
  });

  it("never requests checkpoint N+1 before gate N passes", async () => {
    await withTempDir(async (dir) => {
      const calls: string[] = [];
      const gateEvents: string[] = [];
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline()),
        driver: recordingDriver(calls),
        gateRunner: ({ checkpoint }) => {
          gateEvents.push(checkpoint.id);
          return {
            schema_version: "lemma.gate-result/v1",
            gate_id: "behavior",
            checkpoint_id: checkpoint.id,
            status: checkpoint.id === "baseline" ? "pass" : "blocked",
            reasons: ["injected gate block"],
            evidence_refs: ["test:evidence"],
            evaluator: "test:gate",
            evaluated_at: "2026-01-01T00:00:00Z",
          };
        },
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(calls).toEqual(["investigate"]);
      expect(gateEvents).toEqual(["baseline", "investigate"]);
      expect(result.status).toBe("blocked");
      expect(result.decision).toBe("hold");
      expect(result.checkpoints.map((c) => c.status)).toEqual(["completed", "blocked", "skipped"]);
    });
  });

  it("rejects a fabricated pass from a gate runner", async () => {
    await withTempDir(async (dir) => {
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline()),
        driver: recordingDriver([]),
        gateRunner: ({ checkpoint }) => ({
          schema_version: "lemma.gate-result/v1",
          gate_id: "behavior",
          checkpoint_id: checkpoint.id,
          status: "pass",
          reasons: ["unsupported pass"],
          evidence_refs: [],
          evaluator: "test:gate",
          evaluated_at: "2026-01-01T00:00:00Z",
        }),
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(result.limitations).toContain(LIMITATION_INVALID_GATE_RESULT);
      expect(result.decision).toBe("hold");
      expect(result.checkpoints[0]?.gate).toBeNull();
    });
  });

  it("lets the kill switch stop the checkpoint sequence before any model step", async () => {
    await withTempDir(async (dir) => {
      const calls: string[] = [];
      const killStore = new StateStore(dir);
      await killStore.ensure();
      await writeFile(killStore.killPath, "operator halt\n");
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline()),
        driver: recordingDriver(calls),
        gateRunner: passingGate(),
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(result.status).toBe("halted");
      expect(result.decision).toBe("hold");
      expect(calls).toEqual([]);
    });
  });

  it("is stable across repeated seeded runs with the same plan", async () => {
    await withTempDir(async (dir) => {
      const plan = deriveCheckpointPlan({ intent: "assess", target: "/repo" });
      const previous = setDeterminism(makeDeterminism({
        seed: 1234,
        clockMode: "frozen",
        frozenClock: "2026-01-01T00:00:00Z",
      }));
      try {
        const runOnce = async () => {
          const orchestrator = new CheckpointOrchestrator({
            store: new StateStore(dir),
            runDeterministic: () => Promise.resolve(baseline({ run_id: "run-fixed" })),
            driver: recordingDriver([]),
            gateRunner: passingGate(),
          });
          return orchestrator.run({ intent: "assess", target, runId: "run-fixed", plan, approval: APPROVAL });
        };
        const first = await runOnce();
        const second = await runOnce();
        expect(second.plan.checkpoints.map((c) => c.id)).toEqual(first.plan.checkpoints.map((c) => c.id));
        expect(second.checkpoints.map((c) => c.checkpoint_id)).toEqual(first.checkpoints.map((c) => c.checkpoint_id));
        expect(second.checkpoints.map((c) => c.started_at)).toEqual(first.checkpoints.map((c) => c.started_at));
      } finally {
        resetDeterminism(previous);
      }
    });
  });
});
