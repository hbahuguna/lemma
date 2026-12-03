import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { EXIT_CODES } from "@testradius/core";

import { runCommandWithDeps, type RunCommandDeps } from "../src/commands.js";
import type { CliIO } from "../src/index-types.js";

const CLOCK = "2026-11-29T00:00:00.000Z";
const SECRET = "fake-timeout-secret-44332211";
const tempRoots: string[] = [];

function makeIo(): { io: CliIO; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: { stdout: (text: string) => stdout.push(text), stderr: (text: string) => stderr.push(text) },
    stdout,
    stderr,
  };
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-run-timeout-"));
  tempRoots.push(root);
  return root;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-244 run timeout progress and partial report", () => {
  it("streams phase progress to stderr and emits one halted JSON report with a partial section", async () => {
    const root = await makeRoot();
    const { io, stdout, stderr } = makeIo();
    const controller = new AbortController();
    const deps: RunCommandDeps = {
      signal: controller.signal,
      handlers: {
        risk_analysis: () => {
          controller.abort(`timeout after ${SECRET}`);
        },
      },
    };

    const result = await runCommandWithDeps([
      "run",
      "--target", root,
      "--root", root,
      "--seed", "123",
      "--clock-mode", "frozen",
      "--frozen-clock", CLOCK,
      "--timeout-ms", "100000",
      "--no-browser",
    ], io, deps);

    const report = asRecord(result.stdoutJson);
    expect(result.exitCode).toBe(EXIT_CODES.killSwitchHalt);
    expect(stdout).toEqual([]);
    expect(report.status).toBe("halted");
    expect(asRecord(report.decision).decision).toBe("hold");

    const progress = stderr.join("");
    expect(progress).toContain("[lemma] phase_started risk_analysis");
    expect(progress).toContain("[lemma] run_halted");
    expect(progress).toContain("[lemma] run_timed_out");
    expect(progress).toContain("[lemma] phase_skipped test_planning");
    expect(progress).not.toContain(SECRET);

    const partial = asRecord(report.partial);
    expect(partial.schema_version).toBe("lemma.partial-report/v1");
    expect(partial.reason).toBe("timeout");
    expect(asRecord(partial.phases).interrupted).toContain("risk_analysis");
    expect(asRecord(partial.phases).not_started).toEqual([
      "test_planning",
      "execution",
      "evidence_collection",
      "confidence_scoring",
    ]);
    expect(asRecord(partial.resume).allowed).toBe(false);
    expect(asRecord(partial.resume).reason).toBe("halted");
    expect(JSON.stringify(report)).not.toContain(SECRET);

    const events = (await readFile(path.join(root, ".lemma", "events.jsonl"), "utf8")).split("\n").filter(Boolean);
    const parsed = events.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed.some((event) => event.event === "run_timed_out")).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain(SECRET);
  });

  it("suppresses progress on --quiet but keeps the partial report in JSON", async () => {
    const root = await makeRoot();
    const { io, stderr } = makeIo();
    const controller = new AbortController();
    const result = await runCommandWithDeps([
      "run",
      "--target", root,
      "--root", root,
      "--seed", "123",
      "--clock-mode", "frozen",
      "--frozen-clock", CLOCK,
      "--no-browser",
      "--quiet",
    ], io, {
      signal: controller.signal,
      handlers: { risk_analysis: () => controller.abort("timeout") },
    });

    expect(result.exitCode).toBe(EXIT_CODES.killSwitchHalt);
    expect(stderr).toEqual([]);
    expect(asRecord(asRecord(result.stdoutJson).partial).schema_version).toBe("lemma.partial-report/v1");
  });

  it("rejects a non-positive --timeout-ms without running", async () => {
    const root = await makeRoot();
    const { io } = makeIo();
    await expect(runCommandWithDeps([
      "run",
      "--target", root,
      "--root", root,
      "--timeout-ms", "0",
    ], io)).rejects.toMatchObject({ name: "CliUsageError" });
  });
});
