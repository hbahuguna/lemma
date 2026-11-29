import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  DELTA_TEST_PLAN_SCHEMA_VERSION,
  buildDeltaTestPlan,
  inspectMemorySync,
  planIdentity,
  recordPlanVersion,
  type MemoryScopeContext,
  type TestPlan,
} from "../../src/index.js";

const SHA = "a".repeat(64);
const OTHER_SHA = "d".repeat(64);
const RUN_ID = "20261129T000000Z-delta-planning";
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const SECRET = 'api_key = "fake-delta-plan-key-11223344"';
const tempRoots: string[] = [];

const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
};

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-delta-planning-"));
  tempRoots.push(root);
  return root;
}

function scenario(id: string, route: string, file: string, objective: string) {
  return {
    id,
    title: `${id} title`,
    category: "navigation",
    priority: "P0" as const,
    objective,
    preconditions: [],
    steps: [`Open ${route}`, `Verify ${id}`],
    expected_result: `${id} is visible`,
    automation: "automated" as const,
    check_hints: [`route:${route}`, `file:${file}`],
    check_ids: [],
    result: null,
  };
}

function makePlan(): TestPlan {
  return {
    schema_version: "lemma.test_plan/v1",
    intent: "browser",
    label: "Browser assessment",
    profile: "browser",
    title: "Comprehensive browser test plan",
    objective: `Verify routes with ${SECRET}`,
    target: { kind: "url", raw: "https://example.test/", resolved: "https://example.test/" },
    source_facts: {
      target_root: SHA, source_files: 3, test_files: 1, markup_files: 2,
      ci_files: 1, manifests: 1, has_markup: true, has_manifest: true,
    },
    scope_notes: ["Synthetic delta fixture"],
    scenarios: [
      scenario("checkout", "/checkout", "src/pages/Checkout.tsx", "Verify checkout"),
      scenario("login", "/login", "src/pages/Login.tsx", "Verify login"),
      scenario("search", "/search", "src/pages/Search.tsx", "Verify search"),
    ],
    summary: {
      total: 3, passed: 0, failed: 0, blocked: 0, skipped: 0, error: 0,
      planned_not_run: 3, coverage_gaps: 3, executed: 0, executed_pct: 0,
    },
  };
}

async function seedBaseline(root: string, plan: TestPlan): Promise<void> {
  await recordPlanVersion(root, plan, {
    scope, runId: RUN_ID, generatedAt: FIXED_CLOCK,
  });
}

function scenarioIds(deltaPlan: Record<string, unknown>): string[] {
  return (deltaPlan.scenarios as Array<{ id: string }>).map((item) => item.id);
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-240 delta test planning", () => {
  it("selects impacted and added scenarios and records retained coverage gaps", async () => {
    const root = await makeRoot();
    const baseline = makePlan();
    await seedBaseline(root, baseline);
    const current = {
      ...baseline,
      scenarios: [...baseline.scenarios, scenario("cart", "/cart", "src/pages/Cart.tsx", "Verify cart")],
    };
    const original = JSON.stringify(current);
    const digestBefore = inspectMemorySync(root).digest;

    const delta = await buildDeltaTestPlan(root, current, {
      changedFiles: ["./src/pages/Login.tsx"],
      changedRoutes: ["/cart"],
    }, { scope, generatedAt: FIXED_CLOCK });
    const again = await buildDeltaTestPlan(root, current, {
      changedFiles: ["./src/pages/Login.tsx"],
      changedRoutes: ["/cart"],
    }, { scope, generatedAt: FIXED_CLOCK });

    expect(JSON.stringify(current)).toBe(original);
    expect(JSON.stringify(delta)).toBe(JSON.stringify(again));
    expect(delta.schema_version).toBe(DELTA_TEST_PLAN_SCHEMA_VERSION);
    expect(delta.baseline_version).toBe(1);
    expect(delta.current_plan_digest).toBe(planIdentity(current).plan_digest);
    expect(delta.full_replan_required).toBe(false);
    expect(delta.reasons).toEqual([]);
    expect(delta.changed_files).toEqual(["src/pages/Login.tsx"]);
    expect(delta.changed_routes).toEqual(["/cart"]);
    expect(delta.selected_scenario_ids).toEqual(["cart", "login"]);
    expect(delta.retained_scenario_ids).toEqual(["checkout", "search"]);
    expect(delta.added_scenario_ids).toEqual(["cart"]);
    expect(delta.updated_scenario_ids).toEqual([]);
    expect(delta.coverage_gaps).toEqual([
      { scenario_id: "checkout", reason: "not_selected_delta" },
      { scenario_id: "search", reason: "not_selected_delta" },
    ]);
    expect(scenarioIds(delta.plan)).toEqual(["login", "cart"]);
    expect((delta.plan.scenarios as Array<{ result: unknown }>).every((item) => item.result === null)).toBe(true);
    expect((delta.plan.summary as { planned_not_run: number }).planned_not_run).toBe(2);
    expect(inspectMemorySync(root).digest).toBe(digestBefore);
    expect(JSON.stringify(delta)).not.toContain(SECRET);
  });

  it("selects updated scenarios alongside file/route impact", async () => {
    const root = await makeRoot();
    const baseline = makePlan();
    await seedBaseline(root, baseline);
    const current = {
      ...baseline,
      scenarios: baseline.scenarios.map((item) => item.id === "search"
        ? { ...item, objective: "Updated search objective" }
        : item),
    };

    const delta = await buildDeltaTestPlan(root, current, {
      changedFiles: ["src/pages/Checkout.tsx"],
    }, { scope, generatedAt: FIXED_CLOCK });

    expect(delta.updated_scenario_ids).toEqual(["search"]);
    expect(delta.selected_scenario_ids).toEqual(["checkout", "search"]);
    expect(delta.retained_scenario_ids).toEqual(["login"]);
    expect(delta.full_replan_required).toBe(false);
  });

  it("forces full replan on stale baseline without reusing prior results", async () => {
    const root = await makeRoot();
    const current = makePlan();
    await seedBaseline(root, current);
    const driftedScope: MemoryScopeContext = { ...scope, root_hash: OTHER_SHA };

    const delta = await buildDeltaTestPlan(root, current, {
      changedRoutes: ["/login"],
    }, { scope: driftedScope, generatedAt: FIXED_CLOCK });

    expect(delta.full_replan_required).toBe(true);
    expect(delta.reasons).toContain("stale_baseline");
    expect(delta.selected_scenario_ids).toEqual(["checkout", "login", "search"]);
    expect(delta.retained_scenario_ids).toEqual([]);
    expect(delta.coverage_gaps).toEqual([
      { scenario_id: "checkout", reason: "full_replan_required" },
      { scenario_id: "login", reason: "full_replan_required" },
      { scenario_id: "search", reason: "full_replan_required" },
    ]);
    expect((delta.plan.scenarios as Array<{ result: unknown }>).every((item) => item.result === null)).toBe(true);
  });

  it("forces full replan with no trusted baseline or usable change signals", async () => {
    const root = await makeRoot();
    const current = makePlan();

    const delta = await buildDeltaTestPlan(root, current, {
      changedFiles: ["../outside.ts"],
      changedRoutes: [`https://example.test/checkout?${SECRET}`],
    }, { scope, generatedAt: FIXED_CLOCK });

    expect(delta.baseline_version).toBe(null);
    expect(delta.full_replan_required).toBe(true);
    expect(delta.reasons).toEqual(["missing_baseline"]);
    expect(delta.changed_files).toEqual([]);
    expect(delta.changed_routes).toEqual(["/checkout"]);
    expect(delta.ignored_signal_count).toBe(1);
    expect(delta.coverage_gaps.every((gap) => gap.reason === "full_replan_required")).toBe(true);
    expect(JSON.stringify(delta)).not.toContain(SECRET);

    const noSignals = await buildDeltaTestPlan(root, current, {}, {
      scope, generatedAt: FIXED_CLOCK,
    });
    expect(noSignals.reasons).toEqual(["missing_baseline", "no_change_signals"]);
    expect(noSignals.coverage_gaps.every((gap) => gap.reason === "no_change_signals")).toBe(true);
  });
});
