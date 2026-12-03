import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  PLAN_VERSION_DIFF_SCHEMA_VERSION,
  recordPlanVersion,
  type MemoryScopeContext,
  type TestPlan,
} from "@testradius/core";

import { main, type CliIO } from "../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-plan-diff-cli";
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const SECRET = 'api_key = "fake-plan-cli-key-97531864"';
const tempRoots: string[] = [];

const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
};

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-plan-diff-cli-"));
  tempRoots.push(root);
  return root;
}

function makeIo(): { io: CliIO; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: { stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) },
    stdout,
    stderr,
  };
}

function parseSingleJson(stdout: string[]): Record<string, unknown> {
  expect(stdout).toHaveLength(1);
  const text = stdout[0] ?? "";
  expect(text.endsWith("\n")).toBe(true);
  return JSON.parse(text) as Record<string, unknown>;
}

function makePlan(step: string): TestPlan {
  return {
    schema_version: "lemma.test_plan/v1",
    intent: "browser",
    label: "Browser assessment",
    profile: "browser",
    title: "Comprehensive browser test plan",
    objective: `Verify login with ${SECRET}`,
    target: { kind: "url", raw: "https://example.test/", resolved: "https://example.test/" },
    source_facts: {
      target_root: SHA, source_files: 2, test_files: 1, markup_files: 1,
      ci_files: 1, manifests: 1, has_markup: true, has_manifest: true,
    },
    scope_notes: [],
    scenarios: [{
      id: "login-route",
      title: "Login route",
      category: "authentication",
      priority: "P0",
      objective: "Load login",
      preconditions: [],
      steps: ["Open login", step],
      expected_result: "Login form is visible",
      automation: "automated",
      check_hints: [],
      check_ids: [],
      result: null,
    }],
    summary: {
      total: 1, passed: 0, failed: 0, blocked: 0, skipped: 0, error: 0,
      planned_not_run: 1, coverage_gaps: 0, executed: 0, executed_pct: 0,
    },
  };
}

async function seedPlans(root: string): Promise<string> {
  const plan1 = makePlan("initial state");
  const plan2 = { ...plan1, scenarios: [{ ...plan1.scenarios[0]!, steps: ["Open login", "changed state"] }] };
  const v1 = await recordPlanVersion(root, plan1, {
    scope, runId: RUN_ID, generatedAt: FIXED_CLOCK,
  });
  await recordPlanVersion(root, plan2, {
    scope, runId: RUN_ID, generatedAt: FIXED_CLOCK,
  });
  return v1.plan_version!.plan_id;
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-239 memory plan diff command", () => {
  it("prints a deterministic hashed diff for two plan versions", async () => {
    const root = await makeRoot();
    const planId = await seedPlans(root);
    const { io, stdout, stderr } = makeIo();
    const code = await main([
      "memory", "plan", "diff", "--root", root, "--plan-id", planId,
    ], io);

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    const payload = parseSingleJson(stdout);
    expect(payload.schema_version).toBe(PLAN_VERSION_DIFF_SCHEMA_VERSION);
    expect(payload.from_version).toBe(1);
    expect(payload.to_version).toBe(2);
    expect((payload.changes as Array<{ path: string; expected: string | null; actual: string | null }>)
      .some((change) => change.path === "plan.scenarios[0].steps[1]")).toBe(true);
    expect(stdout.join("")).not.toContain("initial state");
    expect(stdout.join("")).not.toContain("changed state");
    expect(stdout.join("")).not.toContain(SECRET);

    const second = makeIo();
    const secondCode = await main([
      "memory", "plan", "diff", "--root", root, "--plan-id", planId,
    ], second.io);
    expect(secondCode).toBe(0);
    expect(second.stdout).toEqual(stdout);
  });

  it("accepts explicit versions and fails closed on missing versions or flags", async () => {
    const root = await makeRoot();
    const planId = await seedPlans(root);

    const explicit = makeIo();
    expect(await main([
      "memory", "plan", "diff", "--root", root, "--plan-id", planId,
      "--from", "1", "--to", "2",
    ], explicit.io)).toBe(0);
    expect((parseSingleJson(explicit.stdout).from_version)).toBe(1);

    const unknown = makeIo();
    expect(await main([
      "memory", "plan", "diff", "--root", root, "--plan-id", planId,
      "--from", "1", "--to", "99",
    ], unknown.io)).not.toBe(0);
    const unknownPayload = parseSingleJson(unknown.stdout);
    expect(unknownPayload.ok).toBe(false);

    const missingId = makeIo();
    expect(await main([
      "memory", "plan", "diff", "--root", root,
    ], missingId.io)).not.toBe(0);
    expect(parseSingleJson(missingId.stdout).ok).toBe(false);
  });
});
