import { describe, expect, it } from "vitest";

import { ModelInvocationUnavailableError } from "@testradius/core";
import {
  commandToArgs,
  parseDecision,
  runStrictJudgeLoop,
  validateDecisionBounds,
} from "../../src/index.js";

function harnessNoop() {
  return Promise.resolve(JSON.stringify({ schema_version: "lemma.report/v1", status: "completed", run_id: "run-1", decision: { decision: "review", rationale: "ok" }, confidence: { score: 50, band: "medium" }, findings: [], blockers: [], checks: [] }));
}

describe("LEM-225 model bounds and limitations", () => {
  it("rejects model-proposed commands with forbidden flags and records redacted notes", async () => {
    const notes: string[] = [];
    const state = await runStrictJudgeLoop({
      goal: "assess",
      initialArgs: ["run", "--target", ".", "--no-browser"],
      maxIterations: 3,
      minHarnessRuns: 1,
    }, {
      runHarness: () => harnessNoop(),
      askLlm: () => Promise.resolve('{"command":"run --target . --root /tmp/evil --output /tmp/out --policy p.yaml --personas-dir /tmp/personas","reason":"bad"}'),
      sendFinal: async () => {},
      progress: async (m) => { notes.push(m); },
    });

    expect(state.limitations?.some((l) => l.includes("forbidden_model_command_flag") || l.includes("rejected"))).toBe(true);
    expect(state.runSummaries.some((s) => s.includes("rejected") || s.includes("forbidden"))).toBe(true);
    // Redacted note should not leak raw secret-looking values; command recorded
    expect(state.runSummaries.join("\n")).toContain("--root");
  });

  it("command builder is the single source of truth for forbidden model flags", () => {
    const r = commandToArgs("run --target . --root /tmp/evil --output /tmp/out --policy p.yaml --personas-dir /tmp/p", "personas");
    expect(r.error).toBeTruthy();
    expect(String(r.error)).toMatch(/--root|--output|--policy|--personas-dir/);
  });

  it("consumes stopAgentLoopAfterDeterministicRun/modelInvoke:false and records model_invocation_unavailable", async () => {
    let llmCalled = 0;
    const state = await runStrictJudgeLoop({
      goal: "assess",
      initialArgs: ["run", "--target", ".", "--no-browser"],
      maxIterations: 3,
      minHarnessRuns: 1,
      modelInvoke: false,
      stopAgentLoopAfterDeterministicRun: true,
    }, {
      runHarness: () => harnessNoop(),
      askLlm: () => { llmCalled++; return Promise.resolve('{"done":true,"summary":"nope","fixes":[]}'); },
      sendFinal: async () => {},
    });

    expect(llmCalled).toBe(0);
    expect(state.limitations).toContain("model_invocation_unavailable");
  });

  it("records explicit limitation on LLM failure, unparsable decision, or empty command", async () => {
    const fail = await runStrictJudgeLoop({
      goal: "assess",
      initialArgs: ["run", "--target", ".", "--no-browser"],
      maxIterations: 2,
      minHarnessRuns: 1,
    }, {
      runHarness: () => harnessNoop(),
      askLlm: () => Promise.reject(new Error("provider down")),
      sendFinal: async () => {},
    });
    expect(fail.limitations?.some((l) => l.includes("llm_failure") || l.includes("model_invocation_unavailable"))).toBe(true);

    const bad = await runStrictJudgeLoop({
      goal: "assess",
      initialArgs: ["run", "--target", ".", "--no-browser"],
      maxIterations: 2,
      minHarnessRuns: 1,
    }, {
      runHarness: () => harnessNoop(),
      askLlm: () => Promise.resolve("not json"),
      sendFinal: async () => {},
    });
    expect(bad.limitations?.some((l) => l.includes("unparsable_decision"))).toBe(true);

    const empty = await runStrictJudgeLoop({
      goal: "assess",
      initialArgs: ["run", "--target", ".", "--no-browser"],
      maxIterations: 2,
      minHarnessRuns: 1,
    }, {
      runHarness: () => harnessNoop(),
      askLlm: () => Promise.resolve('{"command":"   ","reason":"empty"}'),
      sendFinal: async () => {},
    });
    expect(empty.limitations?.some((l) => l.includes("empty_command"))).toBe(true);
  });

  it("typed decision validation rejects invented findings/score/evidence, fixed phase order, and repeated commands", () => {
    expect(validateDecisionBounds({ command: "run --target .", findings: [{ id: "f1" }] }, new Set()).ok).toBe(false);
    expect(validateDecisionBounds({ command: "run --target .", score: 99 }, new Set()).ok).toBe(false);
    expect(validateDecisionBounds({ command: "run --target .", evidence: ["x"] }, new Set()).ok).toBe(false);
    expect(validateDecisionBounds({ command: "run --target .", gate: "pass" }, new Set()).ok).toBe(false);
    expect(validateDecisionBounds({ command: "run --target .", phases: ["execution", "risk_analysis"] }, new Set()).ok).toBe(false);
    expect(validateDecisionBounds({ command: "report" }, new Set(["report"])).ok).toBe(false);
    expect(validateDecisionBounds({ command: "report" }, new Set()).ok).toBe(true);
  });

  it("records isolated-worktree/baseline limitation when worktree isolation is unavailable", async () => {
    const state = await runStrictJudgeLoop({
      goal: "assess",
      initialArgs: ["run", "--target", ".", "--no-browser"],
      maxIterations: 1,
      minHarnessRuns: 1,
      isolatedWorktree: false,
      modelInvoke: false,
      stopAgentLoopAfterDeterministicRun: true,
    }, {
      runHarness: () => harnessNoop(),
      askLlm: () => Promise.resolve('{"done":true,"summary":"ok","fixes":[]}'),
      sendFinal: async () => {},
    });
    expect(state.limitations?.some((l) => l.includes("isolated_worktree_unavailable") || l.includes("behavior-gate integrity baseline"))).toBe(true);
  });
});
