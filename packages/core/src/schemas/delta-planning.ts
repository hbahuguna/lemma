import { z } from "zod";

export const DELTA_TEST_PLAN_SCHEMA_VERSION = "lemma.delta-test-plan/v1" as const;

export const DELTA_REPLAN_REASONS = [
  "missing_baseline",
  "ambiguous_baseline",
  "invalid_baseline",
  "stale_baseline",
  "no_change_signals",
] as const;

export const DELTA_COVERAGE_GAP_REASONS = [
  "not_selected_delta",
  "full_replan_required",
  "no_change_signals",
] as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const PlanIdSchema = z.string().regex(/^[a-f0-9]{16}$/);

export const DeltaTestPlanCoverageGapV1Schema = z.object({
  scenario_id: NonEmptyString,
  reason: z.enum(DELTA_COVERAGE_GAP_REASONS),
}).passthrough();

/**
 * Core-owned delta plan. `plan` carries only the selected scenarios with
 * results cleared; retained scenarios are explicit coverage gaps, never passes.
 */
export const DeltaTestPlanV1Schema = z.object({
  schema_version: z.literal(DELTA_TEST_PLAN_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  root: NonEmptyString,
  plan_id: PlanIdSchema,
  baseline_version: z.number().int().positive().nullable(),
  current_plan_digest: Sha256Schema,
  changed_files: z.array(NonEmptyString),
  changed_routes: z.array(NonEmptyString),
  ignored_signal_count: z.number().int().nonnegative(),
  full_replan_required: z.boolean(),
  reasons: z.array(z.enum(DELTA_REPLAN_REASONS)),
  selected_scenario_ids: z.array(NonEmptyString),
  retained_scenario_ids: z.array(NonEmptyString),
  added_scenario_ids: z.array(NonEmptyString),
  updated_scenario_ids: z.array(NonEmptyString),
  removed_scenario_ids: z.array(NonEmptyString),
  coverage_gaps: z.array(DeltaTestPlanCoverageGapV1Schema),
  plan: z.record(z.unknown()),
}).passthrough();

export type DeltaReplanReason = (typeof DELTA_REPLAN_REASONS)[number];
export type DeltaCoverageGapReason = (typeof DELTA_COVERAGE_GAP_REASONS)[number];
export type DeltaTestPlanCoverageGapV1 = z.infer<typeof DeltaTestPlanCoverageGapV1Schema>;
export type DeltaTestPlanV1 = z.infer<typeof DeltaTestPlanV1Schema>;
