import { z } from "zod";

export const BROWSER_TRACE_FACTS_SCHEMA_VERSION = "lemma.browser-trace-facts/v1" as const;
export const BROWSER_TRACE_REPLAY_SCHEMA_VERSION = "lemma.browser-trace-replay/v1" as const;

export const BROWSER_TRACE_REPLAY_OUTCOMES = ["equal", "drift", "tampered", "missing", "ambiguous"] as const;
export const BROWSER_TRACE_REPLAY_REASONS = [
  "evidence_tampered",
  "hash_mismatch",
  "signature_invalid",
  "artifact_missing",
  "seed_drift",
  "scope_drift",
  "viewport_drift",
  "trace_drift",
  "step_added",
  "step_missing",
  "action_drift",
  "target_drift",
  "outcome_drift",
  "profile_not_checked",
  "profile_missing",
  "profile_invalid",
  "profile_tampered",
  "profile_run_mismatch",
  "halted_run",
  "run_interrupted",
  "resume_not_allowed",
] as const;
export const BROWSER_TRACE_PROFILE_STATUSES = [
  "not_checked",
  "ok",
  "missing",
  "invalid",
  "tampered",
] as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Redacted canonical facts derived from a browser trace; no raw body is retained. */
export const BrowserTraceStepFactV1Schema = z.object({
  step_id: NonEmptyString,
  action_digest: Sha256Schema,
  target_digest: Sha256Schema,
  outcome_digest: Sha256Schema,
}).strict();

export const BrowserTraceFactsV1Schema = z.object({
  schema_version: z.literal(BROWSER_TRACE_FACTS_SCHEMA_VERSION),
  run_id: NonEmptyString,
  seed_digest: Sha256Schema,
  scope_digest: Sha256Schema,
  viewport_digest: Sha256Schema,
  trace_digest: Sha256Schema,
  steps: z.array(BrowserTraceStepFactV1Schema),
}).strict();

export const BrowserTraceReplayDiffV1Schema = z.object({
  path: NonEmptyString,
  reason: z.enum(BROWSER_TRACE_REPLAY_REASONS),
  recorded_digest: Sha256Schema.nullable(),
  replayed_digest: Sha256Schema.nullable(),
}).strict();

export const BrowserTraceReplayV1Schema = z.object({
  schema_version: z.literal(BROWSER_TRACE_REPLAY_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  run_id: NonEmptyString,
  ok: z.boolean(),
  equal: z.boolean(),
  outcome: z.enum(BROWSER_TRACE_REPLAY_OUTCOMES),
  recorded_digest: Sha256Schema,
  replayed_digest: Sha256Schema,
  evidence: z.object({
    verified: z.boolean(),
    checked: z.number().int().nonnegative(),
    tampered: z.boolean(),
    affected_count: z.number().int().nonnegative(),
  }).strict(),
  profile: z.object({
    profile_name: NonEmptyString.nullable(),
    marker_status: z.enum(BROWSER_TRACE_PROFILE_STATUSES),
    run_id_match: z.boolean().nullable(),
    removed: z.boolean(),
    resurrection_attempted: z.literal(false),
  }).strict(),
  steps: z.object({
    recorded: z.number().int().nonnegative(),
    replayed: z.number().int().nonnegative(),
    matched: z.number().int().nonnegative(),
    gaps: z.number().int().nonnegative(),
  }).strict(),
  diffs: z.array(BrowserTraceReplayDiffV1Schema),
  coverage: z.object({
    compared: z.number().int().nonnegative(),
    gaps: z.number().int().nonnegative(),
    counts_as_pass: z.literal(false),
  }).strict(),
  authority: z.object({
    score: z.literal(false),
    gate: z.literal(false),
    finding: z.literal(false),
    decision: z.literal(false),
    evidence: z.literal(false),
    resume: z.literal(false),
    browser_launch: z.literal(false),
    profile_write: z.literal(false),
  }).strict(),
}).strict();

export type BrowserTraceFactsV1 = z.infer<typeof BrowserTraceFactsV1Schema>;
export type BrowserTraceStepFactV1 = z.infer<typeof BrowserTraceStepFactV1Schema>;
export type BrowserTraceReplayV1 = z.infer<typeof BrowserTraceReplayV1Schema>;
export type BrowserTraceReplayReason = (typeof BROWSER_TRACE_REPLAY_REASONS)[number];
