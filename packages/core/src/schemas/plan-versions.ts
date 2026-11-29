import { z } from "zod";

export const TEST_PLAN_LINK_SCHEMA_VERSION = "lemma.test-plan/v1" as const;
export const PLAN_VERSION_DIFF_SCHEMA_VERSION = "lemma.memory.plan-diff/v1" as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const PlanIdSchema = z.string().regex(/^[a-f0-9]{16}$/);

/**
 * Additive link on a `plan` Test Memory entry. The snapshot is stored after
 * LEM-008 redaction; its hash is the plan version's content identity.
 */
export const TestPlanLinkV1Schema = z.object({
  plan_id: PlanIdSchema,
  version: z.number().int().positive(),
  previous_version: z.number().int().positive().nullable(),
  plan_digest: Sha256Schema,
  intent: NonEmptyString,
  profile: NonEmptyString,
  title: NonEmptyString,
  scenario_ids: z.array(NonEmptyString),
  scenario_count: z.number().int().nonnegative(),
  snapshot: z.record(z.unknown()),
}).passthrough();

export const PlanVersionDiffFieldV1Schema = z.object({
  path: NonEmptyString,
  expected: NonEmptyString.nullable(),
  actual: NonEmptyString.nullable(),
}).passthrough();

/** Read-only, hashed comparison of two redacted plan snapshots. */
export const PlanVersionDiffV1Schema = z.object({
  schema_version: z.literal(PLAN_VERSION_DIFF_SCHEMA_VERSION),
  ok: z.literal(true),
  root: NonEmptyString,
  plan_id: PlanIdSchema,
  from_version: z.number().int().positive(),
  to_version: z.number().int().positive(),
  from_digest: Sha256Schema,
  to_digest: Sha256Schema,
  scenario_changes: z.number().int().nonnegative(),
  changes: z.array(PlanVersionDiffFieldV1Schema),
}).passthrough();

export type TestPlanLinkV1 = z.infer<typeof TestPlanLinkV1Schema>;
export type PlanVersionDiffFieldV1 = z.infer<typeof PlanVersionDiffFieldV1Schema>;
export type PlanVersionDiffV1 = z.infer<typeof PlanVersionDiffV1Schema>;
