import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { deriveCheckpointPlan, EXIT_CODES, ModelInvocationUnavailableError } from "@testradius/core";

import { createCliCheckpointDriver, readDriverConfig } from "../src/checkpoint-driver.js";
import { coreCommandSpecs, createCommandRegistry, dispatch, type CliIO } from "../src/index.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-orchestrate-driver-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeIo(): { io: CliIO; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { io: { stdout: (t) => stdout.push(t), stderr: (t) => stderr.push(t) }, stdout, stderr };
}

function parseSingleJson(stdout: string[]): Record<string, unknown> {
  expect(stdout).toHaveLength(1);
  return JSON.parse(stdout[0] ?? "{}") as Record<string, unknown>;
}

async function writeBridge(dir: string, body: string): Promise<string> {
  const script = path.join(dir, "driver.sh");
  await writeFile(script, `#!/bin/sh\ncat >/dev/null\n${body}\n`, "utf8");
  await chmod(script, 0o755);
  return script;
}

function driverRequest() {
  const plan = deriveCheckpointPlan({ intent: "Assess release readiness", target: "." });
  const checkpoint = plan.checkpoints[1]!;
  return {
    run_id: "run-test",
    plan,
    checkpoint,
    baseline: {
      run_id: "run-test",
      status: "completed",
      decision: "hold",
      findings: 0,
      blockers: 0,
      evidence_refs: [],
    },
    instruction: checkpoint.intent,
  };
}

describe("LEM-228 CLI agent-backed checkpoint driver", () => {
  it("resolves explicit command and opt-in API configurations", () => {
    expect(readDriverConfig({
      driver: "/fake/driver",
      "driver-arg": ["--model", "fake-model"],
      "driver-timeout-ms": "42",
    }, {})).toEqual({
      kind: "command",
      command: "/fake/driver",
      args: ["--model", "fake-model"],
      timeoutMs: 42,
    });

    expect(readDriverConfig({}, {
      LEMMA_LLM_API_KEY: "fake-key-NOT-REAL",
      LEMMA_LLM_BASE_URL: "https://llm.test/v1",
      LEMMA_LLM_MODEL: "fake-model",
    })).toEqual({
      kind: "api",
      apiKey: "fake-key-NOT-REAL",
      baseUrl: "https://llm.test/v1",
      model: "fake-model",
      timeoutMs: 30_000,
    });

    expect(readDriverConfig({}, {})).toBeNull();
    expect(() => readDriverConfig({ "driver-timeout-ms": "0" }, {})).toThrow();
  });

  it("uses a command bridge as the bounded model port", async () => {
    await withTempDir(async (dir) => {
      const script = await writeBridge(dir, `printf '%s\\n' '{"done":true,"summary":"checkpoint ok"}'`);
      const { io, stderr } = makeIo();
      const driver = createCliCheckpointDriver({
        config: { kind: "command", command: script, args: [], timeoutMs: 5_000 },
        io,
        runHarness: () => Promise.resolve(JSON.stringify({ ok: true, report: "stub report" })),
      });
      expect(driver).not.toBeNull();

      const response = await driver!.invoke(driverRequest());
      // The driver never owns the decision; it only reports bounded progress.
      expect(response.decision).toBe("continue");
      expect((response.commands ?? []).length).toBeGreaterThan(0);
      expect(stderr.join("")).toContain("checkpoint ok");
    });
  });

  it("uses an opt-in OpenAI-compatible API without leaking the key", async () => {
    const fakeKey = "fake-key-NOT-REAL";
    let authorization = "";
    const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
      authorization = String((init?.headers as Record<string, string>)?.authorization ?? "");
      expect(url).toBe("https://llm.test/v1/chat/completions");
      return Promise.resolve(new Response(JSON.stringify({
        choices: [{ message: { content: '{"done":true,"summary":"api ok"}' } }],
      }), { status: 200, headers: { "content-type": "application/json" } }));
    }) as typeof fetch;

    const { io, stderr } = makeIo();
    const driver = createCliCheckpointDriver({
      config: { kind: "api", apiKey: fakeKey, baseUrl: "https://llm.test/v1", model: "fake-model", timeoutMs: 5_000 },
      io,
      runHarness: () => Promise.resolve(JSON.stringify({ ok: true, report: "stub report" })),
      fetchImpl,
    });

    const response = await driver!.invoke(driverRequest());
    expect(authorization).toBe(`Bearer ${fakeKey}`);
    expect(response.decision).toBe("continue");
    expect(stderr.join("")).not.toContain(fakeKey);
  });

  it("degrades a failing bridge to model_invocation_unavailable without copying secrets", async () => {
    await withTempDir(async (dir) => {
      const script = await writeBridge(dir, `printf '%s\\n' 'Bearer fake-secret-NOT-REAL' >&2\nexit 1`);
      const { io } = makeIo();
      const driver = createCliCheckpointDriver({
        config: { kind: "command", command: script, args: [], timeoutMs: 5_000 },
        io,
        runHarness: () => Promise.resolve(JSON.stringify({ ok: true, report: "stub report" })),
      });

      await expect(driver!.invoke(driverRequest())).rejects.toBeInstanceOf(ModelInvocationUnavailableError);
      try {
        await driver!.invoke(driverRequest());
      } catch (error) {
        expect(JSON.stringify(error)).not.toContain("fake-secret-NOT-REAL");
      }
    });
  });

  it("completes model-required checkpoints through an explicit bridge", async () => {
    await withTempDir(async (root) => {
      await writeFile(path.join(root, "package.json"), '{"name":"demo","private":true}\n', "utf8");
      const script = await writeBridge(root, `printf '%s\\n' '{"done":true,"summary":"checkpoint reviewed"}'`);
      const { io, stdout } = makeIo();
      const code = await dispatch([
        "orchestrate",
        "--target", root,
        "--root", root,
        "--intent", "Assess release readiness",
        "--approve",
        "--approved-by", "operator",
        "--driver", script,
        "--driver-arg", "trace",
      ], createCommandRegistry(coreCommandSpecs()), io);

      expect(code).toBe(EXIT_CODES.pass);
      const payload = parseSingleJson(stdout);
      expect(payload.status).toBe("completed");
      expect(payload.decision).not.toBe("hold");
      expect(payload.driver).toEqual({ configured: true, kind: "command" });
      expect((payload.limitations as string[]).includes("model_invocation_unavailable")).toBe(false);
      const checkpoints = payload.checkpoints as Array<{
        checkpoint_id: string;
        status: string;
        gates: Array<{ gate_id: string; status: string }>;
      }>;
      expect(checkpoints.map((c) => c.checkpoint_id)).toEqual(["baseline", "investigate", "verify"]);
      expect(checkpoints.every((c) => c.status === "completed")).toBe(true);
      for (const checkpoint of checkpoints) {
        expect(checkpoint.gates.map((g) => g.gate_id)).toEqual([
          "behavior",
          "evidence_integrity",
          "adversarial_review",
          "human_signoff",
        ]);
      }
    });
  });

  it("keeps the fail-closed default when no driver is configured", async () => {
    await withTempDir(async (root) => {
      await writeFile(path.join(root, "package.json"), '{"name":"demo","private":true}\n', "utf8");
      const { io, stdout } = makeIo();
      const code = await dispatch([
        "orchestrate",
        "--target", root,
        "--root", root,
        "--intent", "Assess release readiness",
        "--approve",
        "--approved-by", "operator",
      ], createCommandRegistry(coreCommandSpecs()), io);

      expect(code).toBe(EXIT_CODES.policyThresholdFailed);
      const payload = parseSingleJson(stdout);
      expect(payload.status).toBe("blocked");
      expect(payload.decision).toBe("hold");
      expect(payload.driver).toEqual({ configured: false, kind: null });
      expect((payload.limitations as string[]).includes("model_invocation_unavailable")).toBe(true);
    });
  });
});
