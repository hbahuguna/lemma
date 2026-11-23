import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  CheckpointOrchestrator,
  StateStore,
  deriveCheckpointPlan,
  type DeterministicRunSummary,
  type GateResult,
  type GateRunner,
  type TestIntegrityGatePort,
} from "../../src/index.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-behavior-gate-"));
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
    run_id: "run-223",
    status: "completed",
    decision: "ship",
    findings: 0,
    blockers: 0,
    evidence_refs: [".lemma/evidence/run-223/manifest.json"],
    ...overrides,
  };
}

function passBehavior(): GateRunner {
  return ({ checkpoint }) => ({
    schema_version: "lemma.gate-result/v1",
    gate_id: "behavior",
    checkpoint_id: checkpoint.id,
    status: "pass",
    reasons: ["ok"],
    evidence_refs: ["deterministic:baseline"],
    evaluator: "test:behavior",
    evaluated_at: "2026-01-01T00:00:00Z",
  });
}

function integrityPort(result: { capture?: Partial<GateResult["status"]> | "pass" | "blocked" | "fail"; verify?: "pass" | "blocked" | "fail"; reasons?: string[] } = {}): TestIntegrityGatePort {
  const cap = result.capture ?? "pass";
  const ver = result.verify ?? "pass";
  const reasons = result.reasons ?? ["ok"];
  const mk = (status: "pass" | "blocked" | "fail") => ({ status, reasons: status === "pass" ? reasons : ["integrity violation"], evidence_refs: ["deterministic:baseline"], evaluator: "test:integrity" });
  return {
    capture: () => Promise.resolve(mk(typeof cap === "string" ? cap : "pass")),
    verify: () => Promise.resolve(mk(ver)),
  };
}

describe("LEM-223 behavior gate and gate order", () => {
  it("emits typed gate results in fixed order and behavior cannot be disabled", async () => {
    await withTempDir(async (dir) => {
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline()),
        driver: { invoke: () => Promise.resolve({ summary: "ok", commands: [], decision: "continue", evidence_refs: [] }) },
        gateRunner: passBehavior(),
        testIntegrity: integrityPort(),
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(result.status).toBe("completed");
      for (const cp of result.checkpoints) {
        expect(cp.gates.length).toBeGreaterThan(0);
        const ids = cp.gates.map((g) => g.gate_id);
        expect(ids[0]).toBe("behavior");
        expect(ids).toEqual(["behavior", "evidence_integrity", "adversarial_review", "human_signoff"]);
        for (const g of cp.gates) {
          expect(["pass", "fail", "blocked"]).toContain(g.status);
          expect(g.gate_id).toBeTruthy();
          expect(Array.isArray(g.evidence_refs)).toBe(true);
          expect(Array.isArray(g.reasons)).toBe(true);
          expect(g.evaluator).toBeTruthy();
        }
      }
    });
  });

  it("a failing behavior gate blocks the checkpoint, skips later checkpoints, prevents next model step, and forces hold", async () => {
    await withTempDir(async (dir) => {
      const calls: string[] = [];
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline({ decision: "review" })),
        driver: { invoke: (req) => { calls.push(req.checkpoint.id); return Promise.resolve({ summary: "ok", commands: [], decision: "continue", evidence_refs: [] }); } },
        gateRunner: ({ checkpoint }) => ({
          schema_version: "lemma.gate-result/v1",
          gate_id: "behavior",
          checkpoint_id: checkpoint.id,
          status: checkpoint.id === "investigate" ? "fail" : "pass",
          reasons: [checkpoint.id === "investigate" ? "target test failed" : "ok"],
          evidence_refs: ["test:evidence"],
          evaluator: "test:behavior",
          evaluated_at: "2026-01-01T00:00:00Z",
        }),
        testIntegrity: integrityPort(),
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(result.status).toBe("blocked");
      expect(result.decision).toBe("hold");
      expect(calls).toEqual(["investigate"]);
      expect(result.checkpoints[0]?.status).toBe("completed");
      expect(result.checkpoints[1]?.status).toBe("blocked");
      expect(result.checkpoints[1]?.gates.some((g) => g.gate_id === "behavior" && g.status === "fail")).toBe(true);
      expect(result.checkpoints[2]?.status).toBe("skipped");
    });
  });

  it("blocked test integrity baseline fails the evidence integrity gate and holds", async () => {
    await withTempDir(async (dir) => {
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline()),
        driver: { invoke: () => Promise.resolve({ summary: "ok", commands: [], decision: "continue", evidence_refs: [] }) },
        gateRunner: passBehavior(),
        testIntegrity: integrityPort({ capture: "blocked", verify: "blocked" }),
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(result.status).toBe("blocked");
      expect(result.decision).toBe("hold");
      const integrityGate = result.checkpoints[1]?.gates.find((g) => g.gate_id === "evidence_integrity");
      expect(integrityGate?.status).toBe("blocked");
    });
  });

  it("kill switch retains precedence over gates and halted run stays halted", async () => {
    await withTempDir(async (dir) => {
      const calls: string[] = [];
      const store = new StateStore(dir);
      await store.ensure();
      await writeFile(store.killPath, "halt", "utf8");
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => Promise.resolve(baseline()),
        driver: { invoke: (req) => { calls.push(req.checkpoint.id); return Promise.resolve({ summary: "ok", commands: [], decision: "continue", evidence_refs: [] }); } },
        gateRunner: passBehavior(),
        testIntegrity: integrityPort(),
      });
      const result = await orchestrator.run({ intent: "assess", target, approval: APPROVAL });
      expect(result.status).toBe("halted");
      expect(result.decision).toBe("hold");
      expect(calls).toEqual([]);
      await expect(orchestrator.run({ intent: "assess", target, runId: result.run_id, approval: APPROVAL, resume: true })).rejects.toThrow();
    });
  });
});
