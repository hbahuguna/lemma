import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EvidenceStore,
  MemoryValidationError,
  PLAN_VERSION_DIFF_SCHEMA_VERSION,
  TestMemoryStore,
  diffPlanVersions,
  planIdentity,
  recordPlanVersion,
  type MemoryScopeContext,
  type TestMemoryEntryInput,
  type TestPlan,
} from "../../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-plan-versions";
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const SECRET = 'api_key = "fake-plan-api-key-24681357"';
const tempRoots: string[] = [];

const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
};

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-plan-versions-"));
  tempRoots.push(root);
  return root;
}

function makePlan(stepSuffix: string): TestPlan {
  return {
    schema_version: "lemma.test_plan/v1",
    intent: "browser",
    label: "Browser assessment",
    profile: "browser",
    title: "Comprehensive browser test plan",
    objective: `Verify checkout with ${SECRET}`,
    target: { kind: "url", raw: "https://example.test/", resolved: "https://example.test/" },
    source_facts: {
      target_root: SHA, source_files: 3, test_files: 1, markup_files: 2,
      ci_files: 1, manifests: 1, has_markup: true, has_manifest: true,
    },
    scope_notes: ["Synthetic fixture"],
    scenarios: [{
      id: "checkout-route",
      title: "Checkout route",
      category: "navigation",
      priority: "P0",
      objective: "Load checkout",
      preconditions: ["Authenticated"],
      steps: ["Open checkout", `Confirm ${stepSuffix}`],
      expected_result: "Checkout is visible",
      automation: "automated",
      check_hints: ["checkout"],
      check_ids: [],
      result: null,
    }],
    summary: {
      total: 1, passed: 0, failed: 0, blocked: 0, skipped: 0, error: 0,
      planned_not_run: 1, coverage_gaps: 0, executed: 0, executed_pct: 0,
    },
  };
}

async function makeEvidence(root: string): Promise<{ path: string; sha256: string }> {
  const evidence = new EvidenceStore(root, RUN_ID);
  await evidence.init();
  const rel = await evidence.saveText("plan", "synthetic plan evidence", "text", "fixture", "check-1");
  const manifest = await evidence.finalize();
  const record = manifest.evidence.find((item) => item.path === rel);
  if (!record) throw new Error("evidence was not recorded");
  return { path: rel, sha256: record.sha256 };
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-239 plan versions", () => {
  it("assigns core-owned versions and emits hashed field-level diffs", async () => {
    const root = await makeRoot();
    const plan1 = makePlan("initial state");
    const plan2 = { ...plan1, scenarios: [{ ...plan1.scenarios[0]!, steps: ["Open checkout", "Confirm changed state", "Verify receipt"] }] };
    const original = JSON.stringify([plan1, plan2]);

    const v1 = await recordPlanVersion(root, plan1, {
      scope, runId: RUN_ID, generatedAt: FIXED_CLOCK,
    });
    const v2 = await recordPlanVersion(root, plan2, {
      scope, runId: RUN_ID, generatedAt: FIXED_CLOCK,
    });
    const repeat = await recordPlanVersion(root, plan2, {
      scope, runId: RUN_ID, generatedAt: FIXED_CLOCK,
    });

    expect(JSON.stringify([plan1, plan2])).toBe(original);
    expect(v1.id).toMatch(/:v1$/);
    expect(v2.id).toMatch(/:v2$/);
    expect(repeat.id).toBe(v2.id);
    expect(v1.plan_version?.version).toBe(1);
    expect(v1.plan_version?.previous_version).toBe(null);
    expect(v2.plan_version?.version).toBe(2);
    expect(v2.plan_version?.previous_version).toBe(1);
    expect(v2.plan_version?.plan_id).toBe(v1.plan_version?.plan_id);
    expect(v2.plan_version?.plan_digest).not.toBe(v1.plan_version?.plan_digest);
    expect(v2.plan_version?.scenario_ids).toEqual(["checkout-route"]);
    expect(planIdentity(plan1).plan_id).toBe(v1.plan_version?.plan_id);

    const diff = diffPlanVersions(root, v1.plan_version!.plan_id, 1, 2, { scope });
    const again = diffPlanVersions(root, v1.plan_version!.plan_id, 1, 2, { scope });
    expect(JSON.stringify(diff)).toBe(JSON.stringify(again));
    expect(diff.schema_version).toBe(PLAN_VERSION_DIFF_SCHEMA_VERSION);
    expect(diff.from_digest).toBe(v1.plan_version?.plan_digest);
    expect(diff.to_digest).toBe(v2.plan_version?.plan_digest);
    expect(diff.scenario_changes).toBeGreaterThan(0);
    expect(diff.changes.some((change) => change.path === "plan.scenarios[0].steps[2]")).toBe(true);
    expect(diff.changes.every((change) =>
      (change.expected === null || change.expected.startsWith("sha256:"))
      && (change.actual === null || change.actual.startsWith("sha256:")))).toBe(true);
    expect(JSON.stringify(diff)).not.toContain("initial state");
    expect(JSON.stringify(diff)).not.toContain("changed state");
    expect(JSON.stringify(diff)).not.toContain(SECRET);
  });

  it("redacts before persistence and supports evidence-backed validation", async () => {
    const root = await makeRoot();
    const ref = await makeEvidence(root);
    const plan = makePlan("redacted");
    const entry = await recordPlanVersion(root, plan, {
      scope, runId: RUN_ID, generatedAt: FIXED_CLOCK, evidenceRefs: [ref],
    });

    expect(entry.status).toBe("validated");
    expect(entry.evidence_refs).toEqual([ref]);
    expect(entry.plan_version?.plan_digest).toBe(
      planIdentity(plan).plan_digest,
    );
    expect(JSON.stringify(entry)).not.toContain(SECRET);
    const stored = await readFile(path.join(root, ".lemma/memory/entries.ndjson"), "utf8");
    expect(stored).not.toContain(SECRET);
  });

  it("keeps legacy plan entries valid and fails closed on bad memory or versions", async () => {
    const root = await makeRoot();
    const legacyInput: TestMemoryEntryInput = {
      id: "plan-legacy",
      kind: "plan",
      status: "candidate",
      scope: { ...scope },
      source_refs: [],
      evidence_refs: [],
      provenance: { source: "core", run_id: RUN_ID, actor: "fixture", note: null },
      title: "Legacy plan",
      body: "No version link.",
    };
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope });
    await store.append(legacyInput);
    const planId = planIdentity(makePlan("legacy")).plan_id;
    await recordPlanVersion(root, makePlan("legacy"), {
      scope, runId: RUN_ID, generatedAt: FIXED_CLOCK,
    });

    expect(() => diffPlanVersions(root, planId, 1, 2, { scope })).toThrow(MemoryValidationError);

    const logPath = path.join(root, ".lemma/memory/entries.ndjson");
    const raw = await readFile(logPath, "utf8");
    await writeFile(logPath, `${raw.slice(0, -2)}X}\n`, "utf8");
    expect(() => diffPlanVersions(root, planId, 1, 1, { scope })).toThrow(MemoryValidationError);
  });
});
