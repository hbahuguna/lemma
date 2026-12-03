import { describe, expect, it } from "vitest";

import {
  CheckpointOrchestrator,
  ModelInvocationUnavailableError,
  StateStore,
  deriveCheckpointPlan,
} from "@testradius/core";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createAgentCheckpointDriver } from "../../src/index.js";

const APPROVAL = { approved: true as const, approved_by: "test", approved_at: "2026-01-01T00:00:00Z" };

function request(checkpointId: string) {
  const plan = deriveCheckpointPlan({ intent: "assess login", target: "/repo" });
  const checkpoint = plan.checkpoints.find((c) => c.id === checkpointId)!;
  return {
    run_id: "run-agent-221",
    plan,
    checkpoint,
    baseline: {
      run_id: "run-agent-221",
      status: "completed",
      decision: "review",
      findings: 0,
      blockers: 0,
      evidence_refs: [".lemma/evidence/run-agent-221/manifest.json"],
    },
    instruction: checkpoint.intent,
  };
}

describe("LEM-221 agent checkpoint driver", () => {
  it("adapts the strict-judge loop without exposing score, gate, or finding fields", async () => {
    const prompts: string[] = [];
    const harnessCalls: string[] = [];
    const driver = createAgentCheckpointDriver({}, {
      runHarness: (args) => {
        harnessCalls.push(args.join(" "));
        return Promise.resolve(JSON.stringify({ ok: true }));
      },
      askLlm: (prompt) => {
        prompts.push(prompt);
        return Promise.resolve('{"done":true,"summary":"checked evidence","fixes":[]}');
      },
      sendFinal: async () => {},
    });

    const response = await driver.invoke(request("investigate"));
    expect(prompts[0]).toContain("Checkpoint investigate");
    expect(harnessCalls).toEqual(["report"]);
    expect(harnessCalls.some((c) => c.startsWith("run "))).toBe(false);
    expect(Object.keys(response).sort()).toEqual(["commands", "decision", "evidence_refs", "summary"]);
    expect(response).not.toHaveProperty("score");
    expect(response).not.toHaveProperty("gate");
    expect(response).not.toHaveProperty("findings");
  });

  it("converts model failures into a typed, non-passing limitation", async () => {
    const driver = createAgentCheckpointDriver({}, {
      runHarness: () => Promise.resolve("ok"),
      askLlm: () => Promise.reject(new Error("provider failed")),
      sendFinal: async () => {},
    });
    await expect(driver.invoke(request("verify"))).rejects.toBeInstanceOf(ModelInvocationUnavailableError);
  });

  it("lets the core orchestrator drive the agent after the deterministic baseline", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-agent-checkpoints-"));
    try {
      const order: string[] = [];
      const driver = createAgentCheckpointDriver({}, {
        runHarness: (args) => {
          order.push(`harness:${args[0]}`);
          return Promise.resolve("{}");
        },
        askLlm: () => {
          order.push("model");
          return Promise.resolve('{"done":true,"summary":"ok","fixes":[]}');
        },
        sendFinal: async () => {},
      });
      const orchestrator = new CheckpointOrchestrator({
        store: new StateStore(dir),
        runDeterministic: () => {
          order.push("deterministic");
          return Promise.resolve({
            run_id: "run-agent-221",
            status: "completed",
            decision: "review",
            findings: 0,
            blockers: 0,
            evidence_refs: [],
          });
        },
        driver,
        gateRunner: ({ checkpoint }) => ({
          schema_version: "lemma.gate-result/v1",
          gate_id: "behavior",
          checkpoint_id: checkpoint.id,
          status: "pass",
          reasons: ["test gate"],
          evidence_refs: ["test:evidence"],
          evaluator: "test:gate",
          evaluated_at: "2026-01-01T00:00:00Z",
        }),
      });
      const result = await orchestrator.run({ intent: "assess login", target: "/repo", approval: APPROVAL });
      expect(order[0]).toBe("deterministic");
      expect(result.status).toBe("completed");
      expect(result.decision).toBe("review");
      expect(result.checkpoints.every((c) => c.driver?.invoked === true || c.checkpoint_id === "baseline")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
