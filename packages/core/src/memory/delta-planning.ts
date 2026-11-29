import { createHash } from "node:crypto";
import path from "node:path";

import { MemoryValidationError } from "../errors.js";
import { redactText, redactUnknown } from "../redaction.js";
import { TestPlanSchema } from "../schemas/report.js";
import {
  DELTA_REPLAN_REASONS,
  DELTA_TEST_PLAN_SCHEMA_VERSION,
  DeltaTestPlanV1Schema,
  type DeltaReplanReason,
  type DeltaTestPlanCoverageGapV1,
  type DeltaTestPlanV1,
} from "../schemas/delta-planning.js";
import type { MemoryScopeContext } from "./policy.js";
import { canonicalMemoryJson } from "./store.js";
import { listPlanVersions, planIdentity } from "./plan-versions.js";
import { detectStaleMemory } from "./staleness.js";
import type { TestPlan, TestPlanScenario } from "../test-plan.js";

export interface DeltaPlanningInput {
  /** Changed repository-relative paths from an untrusted caller. */
  changedFiles?: readonly string[];
  /** Changed routes or route hints from an untrusted caller. */
  changedRoutes?: readonly string[];
}

export interface DeltaPlanningOptions {
  /** Active run context used for LEM-237 staleness detection. */
  scope: MemoryScopeContext;
  /** Override the plan id derived from the current plan. */
  planId?: string;
  /** Pin a baseline version instead of the latest active version. */
  baselineVersion?: number;
  /** Injected clock for `generated_at`. */
  generatedAt?: string;
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
}

interface SignalSets {
  files: Set<string>;
  routes: Set<string>;
  ignored: number;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeFile(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = redactText(value).trim().replace(/^\.\//, "");
  if (!cleaned || path.posix.isAbsolute(cleaned) || /^[A-Za-z]:/.test(cleaned)) return null;
  if (cleaned.split("/").includes("..")) return null;
  return path.posix.normalize(cleaned) || null;
}

function normalizeRoute(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = redactText(value).trim();
  if (!cleaned) return null;
  try {
    let route: string;
    if (/^https?:\/\//i.test(cleaned)) {
      route = new URL(cleaned).pathname;
    } else if (cleaned.startsWith("/")) {
      route = new URL(cleaned, "https://local.invalid").pathname;
    } else {
      route = cleaned;
    }
    const normalized = route.replace(/\/+$/, "");
    return normalized.length > 0 ? normalized : "/";
  } catch {
    return null;
  }
}

function collectSignals(input: DeltaPlanningInput): SignalSets {
  const files = new Set<string>();
  const routes = new Set<string>();
  let ignored = 0;
  for (const raw of input.changedFiles ?? []) {
    const normalized = normalizeFile(raw);
    if (normalized) files.add(normalized);
    else ignored += 1;
  }
  for (const raw of input.changedRoutes ?? []) {
    const normalized = normalizeRoute(raw);
    if (normalized) routes.add(normalized);
    else ignored += 1;
  }
  return { files, routes, ignored };
}

function hintsFor(scenario: TestPlanScenario): SignalSets {
  const files = new Set<string>();
  const routes = new Set<string>();
  let ignored = 0;
  for (const raw of scenario.check_hints) {
    const hint = redactText(raw).trim();
    if (hint.startsWith("file:")) {
      const value = normalizeFile(hint.slice(5));
      if (value) files.add(value);
      else ignored += 1;
    } else if (hint.startsWith("route:")) {
      const value = normalizeRoute(hint.slice(6));
      if (value) routes.add(value);
      else ignored += 1;
    }
  }
  return { files, routes, ignored };
}

function intersects(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const value of a) if (b.has(value)) return true;
  return false;
}

function scenarioDigest(scenario: TestPlanScenario): string {
  return sha256(canonicalMemoryJson(scenario));
}

function parsePlan(value: unknown): TestPlan | null {
  const parsed = TestPlanSchema.safeParse(value);
  return parsed.success ? parsed.data as unknown as TestPlan : null;
}

function emptyPlan(plan: TestPlan, scenarios: readonly TestPlanScenario[]): TestPlan {
  const total = scenarios.length;
  return {
    ...plan,
    scope_notes: [...plan.scope_notes, "Delta plan: selected scenarios have results cleared; no prior pass is reused."],
    scenarios: scenarios.map((scenario) => ({
      ...scenario,
      result: null,
      check_ids: [...scenario.check_ids],
      steps: [...scenario.steps],
      check_hints: [...scenario.check_hints],
      preconditions: [...scenario.preconditions],
    })),
    summary: {
      total,
      passed: 0,
      failed: 0,
      blocked: 0,
      skipped: 0,
      error: 0,
      planned_not_run: total,
      coverage_gaps: total,
      executed: 0,
      executed_pct: 0,
    },
  };
}

function orderedReasons(reasons: readonly DeltaReplanReason[]): DeltaReplanReason[] {
  const present = new Set(reasons);
  return DELTA_REPLAN_REASONS.filter((reason) => present.has(reason));
}

/**
 * Build a bounded delta plan from verified plan history and explicit change
 * signals. This is read-only: no memory, state, finding, score, gate, or
 * decision is mutated. Every carried scenario is a coverage gap, never a pass.
 */
export async function buildDeltaTestPlan(
  root: string,
  currentPlan: unknown,
  input: DeltaPlanningInput,
  options: DeltaPlanningOptions,
): Promise<DeltaTestPlanV1> {
  const stateDirName = options.stateDirName ?? ".lemma";
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const identity = planIdentity(currentPlan);
  const planId = options.planId ?? identity.plan_id;
  const current = parsePlan(redactUnknown(currentPlan));
  if (!current) {
    throw new MemoryValidationError("Invalid current test plan", { plan_id: planId });
  }

  const signals = collectSignals(input);
  const versions = listPlanVersions(root, planId, { stateDirName });
  const active = versions.filter((version) => version.status === "candidate" || version.status === "validated");
  const reasons: DeltaReplanReason[] = [];

  let baseline = active.at(-1);
  if (options.baselineVersion !== undefined) {
    const pinned = active.filter((version) => version.version === options.baselineVersion);
    if (pinned.length === 0) reasons.push("missing_baseline");
    else if (pinned.length > 1) reasons.push("ambiguous_baseline");
    else baseline = pinned[0];
  } else if (active.length === 0) {
    reasons.push("missing_baseline");
  } else if (new Set(active.map((version) => version.version)).size !== active.length) {
    reasons.push("ambiguous_baseline");
  } else if (versions.at(-1)?.status === "stale" || versions.at(-1)?.status === "retired") {
    reasons.push("stale_baseline");
  }

  if (baseline && !reasons.includes("missing_baseline") && !reasons.includes("ambiguous_baseline")) {
    const stale = await detectStaleMemory(root, options.scope, { stateDirName });
    if (stale.entries.some((entry) => entry.id === baseline.entry_id)) reasons.push("stale_baseline");
  }

  const baselinePlan = baseline ? parsePlan(baseline.link.snapshot) : null;
  if (baseline && !baselinePlan) reasons.push("invalid_baseline");
  if (signals.files.size === 0 && signals.routes.size === 0) reasons.push("no_change_signals");

  const currentScenarios = current.scenarios;
  const currentById = new Map(currentScenarios.map((scenario) => [scenario.id, scenario]));
  const added: string[] = [];
  const updated: string[] = [];
  const impacted: string[] = [];
  const removed: string[] = [];

  if (baselinePlan && reasons.length === 0) {
    const baselineById = new Map(baselinePlan.scenarios.map((scenario) => [scenario.id, scenario]));
    for (const scenario of currentScenarios) {
      const previous = baselineById.get(scenario.id);
      if (!previous) {
        added.push(scenario.id);
        continue;
      }
      if (scenarioDigest(previous) !== scenarioDigest(scenario)) updated.push(scenario.id);
      const hints = hintsFor(scenario);
      if (intersects(hints.files, signals.files) || intersects(hints.routes, signals.routes)) {
        impacted.push(scenario.id);
      }
    }
    for (const id of baselineById.keys()) if (!currentById.has(id)) removed.push(id);
  }

  if (
    reasons.length === 0
    && baselinePlan !== null
    && added.length === 0
    && updated.length === 0
    && impacted.length === 0
  ) {
    // A trusted baseline with no matching impact is not a reason to shrink coverage.
    reasons.push("no_change_signals");
  }
  const fullReplan = reasons.length > 0;

  const selectedIds = fullReplan
    ? currentScenarios.map((scenario) => scenario.id)
    : [...new Set([...added, ...updated, ...impacted])].sort();
  const selectedSet = new Set(selectedIds);
  const retainedIds = currentScenarios
    .map((scenario) => scenario.id)
    .filter((id) => !selectedSet.has(id));
  const selectedScenarios = currentScenarios.filter((scenario) => selectedSet.has(scenario.id));
  const gapReason = reasons.includes("no_change_signals") ? "no_change_signals" : "full_replan_required";
  const coverageGaps: DeltaTestPlanCoverageGapV1[] = fullReplan
    ? currentScenarios.map((scenario) => ({ scenario_id: scenario.id, reason: gapReason }))
    : retainedIds.map((scenarioId) => ({ scenario_id: scenarioId, reason: "not_selected_delta" }));

  return DeltaTestPlanV1Schema.parse({
    schema_version: DELTA_TEST_PLAN_SCHEMA_VERSION,
    generated_at: generatedAt,
    root,
    plan_id: planId,
    baseline_version: baseline?.version ?? null,
    current_plan_digest: identity.plan_digest,
    changed_files: [...signals.files].sort(),
    changed_routes: [...signals.routes].sort(),
    ignored_signal_count: signals.ignored,
    full_replan_required: fullReplan,
    reasons: orderedReasons(reasons),
    selected_scenario_ids: [...selectedIds].sort(),
    retained_scenario_ids: [...retainedIds].sort(),
    added_scenario_ids: [...new Set(added)].sort(),
    updated_scenario_ids: [...new Set(updated)].sort(),
    removed_scenario_ids: [...new Set(removed)].sort(),
    coverage_gaps: coverageGaps.sort((a, b) => a.scenario_id.localeCompare(b.scenario_id)),
    plan: redactUnknown(emptyPlan(current, selectedScenarios)) as Record<string, unknown>,
  });
}
