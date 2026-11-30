import { z } from "zod";

import { GAP_SUPPRESSION_ISSUE_CODES } from "./gaps-suppressions.js";

export const SCORE_EXPLANATION_SCHEMA_VERSION = "lemma.score-explanation/v1" as const;

export const SCORE_EXPLANATION_REASONS = [
  ...GAP_SUPPRESSION_ISSUE_CODES,
  "invalid_report",
  "memory_verification_failed",
  "gap_evidence_unverified",
  "coverage_unverified",
  "scope_mismatch",
] as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const CitationIdSchema = z.string().regex(/^[a-f0-9]{16}$/);

const AuthoritySchema = z.object({
  score: z.literal(false),
  gate: z.literal(false),
  severity: z.literal(false),
  finding: z.literal(false),
  decision: z.literal(false),
  suppression: z.literal(false),
  promotion: z.literal(false),
  evidence_creation: z.literal(false),
  phase_order: z.literal(false),
  memory_write: z.literal(false),
}).strict();

/** Additive projection of the authoritative report confidence block. */
export const ScoreProjectionV1Schema = z.object({
  source: z.literal("report.confidence"),
  score: z.number(),
  band: NonEmptyString,
  coverage: z.number(),
  rationale: NonEmptyString,
  limitations: z.array(NonEmptyString),
}).strict();

/** A gap becomes a claim only when its own evidence passes the promotion gate. */
export const ScoreExplanationGapClaimV1Schema = z.object({
  entry_id: NonEmptyString,
  reason: z.enum(["blocked", "skipped", "errored", "refused"]),
  owner: NonEmptyString,
  detail: NonEmptyString,
  unblock_action: NonEmptyString,
  check_id: z.string().nullable(),
  counts_as_pass: z.literal(false),
  citation_ids: z.array(CitationIdSchema).min(1),
}).strict();

/** Non-scored description of the evidence needed before a gap can close. */
export const ScoreExplanationCounterfactualV1Schema = z.object({
  gap_entry_id: NonEmptyString,
  check_id: z.string().nullable(),
  evidence_need: z.literal("manifest_verified_rerun_evidence"),
  unblock_action: NonEmptyString,
  citation_ids: z.array(CitationIdSchema).min(1),
  scored: z.literal(false),
}).strict();

export const ScoreExplanationIssueV1Schema = z.object({
  path: NonEmptyString,
  code: z.enum(SCORE_EXPLANATION_REASONS),
  entry_id: NonEmptyString.nullable(),
}).strict();

export const ScoreExplanationV1Schema = z.object({
  schema_version: z.literal(SCORE_EXPLANATION_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  status: z.enum(["available", "unavailable"]),
  run_id: z.string().nullable(),
  memory_digest: Sha256Schema,
  score_projection: ScoreProjectionV1Schema.nullable(),
  gap_claims: z.array(ScoreExplanationGapClaimV1Schema),
  counterfactuals: z.array(ScoreExplanationCounterfactualV1Schema),
  coverage_citation_ids: z.array(CitationIdSchema),
  issues: z.array(ScoreExplanationIssueV1Schema),
  projection_only: z.literal(true),
  authority: AuthoritySchema,
  explanation_digest: Sha256Schema,
}).strict();

export type ScoreExplanationAuthority = z.infer<typeof AuthoritySchema>;
export type ScoreExplanationCounterfactualV1 = z.infer<typeof ScoreExplanationCounterfactualV1Schema>;
export type ScoreExplanationGapClaimV1 = z.infer<typeof ScoreExplanationGapClaimV1Schema>;
export type ScoreExplanationIssueV1 = z.infer<typeof ScoreExplanationIssueV1Schema>;
export type ScoreExplanationReason = (typeof SCORE_EXPLANATION_REASONS)[number];
export type ScoreExplanationV1 = z.infer<typeof ScoreExplanationV1Schema>;
export type ScoreProjectionV1 = z.infer<typeof ScoreProjectionV1Schema>;
