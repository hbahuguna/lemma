import { z } from "zod";

export const TEST_GAP_SCHEMA_VERSION = "lemma.test-gap/v1" as const;
export const TEST_SUPPRESSION_SCHEMA_VERSION = "lemma.test-suppression/v1" as const;
export const GAPS_SUPPRESSIONS_LEDGER_SCHEMA_VERSION = "lemma.gaps-suppressions-ledger/v1" as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const IsoTimestampSchema = z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
  message: "must be an ISO-8601 timestamp",
});

export const GAP_REASONS = ["blocked", "skipped", "errored", "refused"] as const;

/** Additive link stored on a `gap` Test Memory entry. */
export const TestGapLinkV1Schema = z.object({
  reason: z.enum(GAP_REASONS),
  owner: NonEmptyString,
  detail: NonEmptyString,
  unblock_action: NonEmptyString,
  check_id: z.string().nullable(),
}).passthrough();

/** Additive link stored on a `suppression` Test Memory entry. */
export const TestSuppressionLinkV1Schema = z.object({
  fingerprint: NonEmptyString,
  owner: NonEmptyString,
  reason: NonEmptyString,
  evidence_paths: z.array(NonEmptyString).min(1),
  expires_at: IsoTimestampSchema.nullable(),
  invalidation_triggers: z.array(NonEmptyString),
}).passthrough().refine(
  (link) => link.expires_at !== null || link.invalidation_triggers.length > 0,
  { message: "requires expires_at or at least one invalidation trigger" },
);

export const LedgerEvidenceRefV1Schema = z.object({
  path: NonEmptyString,
  sha256: Sha256Schema,
}).passthrough();

export const GAP_SUPPRESSION_ISSUE_CODES = [
  "invalid_gap",
  "gap_not_validated",
  "invalid_suppression",
  "suppression_not_validated",
  "missing_evidence",
  "evidence_verification_failed",
  "invalid_expiry",
  "legacy_incomplete",
  "expired",
  "invalidated",
  "duplicate_fingerprint",
] as const;

export const GapSuppressionIssueV1Schema = z.object({
  path: NonEmptyString,
  code: z.enum(GAP_SUPPRESSION_ISSUE_CODES),
  entry_id: NonEmptyString.nullable(),
}).passthrough();

export const GapRecordV1Schema = z.object({
  entry_id: NonEmptyString,
  reason: z.enum(GAP_REASONS),
  owner: NonEmptyString,
  detail: NonEmptyString,
  unblock_action: NonEmptyString,
  check_id: z.string().nullable(),
  counts_as_pass: z.literal(false),
  validated: z.boolean(),
}).passthrough();

export const SUPPRESSION_STATUSES = ["active", "expired", "invalidated", "missing_evidence"] as const;

export const SuppressionRecordV1Schema = z.object({
  entry_id: NonEmptyString,
  fingerprint: NonEmptyString,
  owner: NonEmptyString,
  reason: NonEmptyString,
  evidence: z.array(LedgerEvidenceRefV1Schema),
  expires_at: IsoTimestampSchema.nullable(),
  invalidation_triggers: z.array(NonEmptyString),
  status: z.enum(SUPPRESSION_STATUSES),
  severity_override_allowed: z.literal(false),
  validated: z.boolean(),
  source: z.enum(["memory", "legacy"]),
}).passthrough();

/** Built on demand from verified memory and the read-only LEM-069 store. */
export const GapsSuppressionsLedgerV1Schema = z.object({
  schema_version: z.literal(GAPS_SUPPRESSIONS_LEDGER_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  now: NonEmptyString,
  entry_count: z.number().int().nonnegative(),
  gap_count: z.number().int().nonnegative(),
  suppression_count: z.number().int().nonnegative(),
  gaps: z.array(GapRecordV1Schema),
  suppressions: z.array(SuppressionRecordV1Schema),
  issues: z.array(GapSuppressionIssueV1Schema),
}).passthrough();

export type TestGapLinkV1 = z.infer<typeof TestGapLinkV1Schema>;
export type TestSuppressionLinkV1 = z.infer<typeof TestSuppressionLinkV1Schema>;
export type LedgerEvidenceRefV1 = z.infer<typeof LedgerEvidenceRefV1Schema>;
export type GapSuppressionIssueCode = (typeof GAP_SUPPRESSION_ISSUE_CODES)[number];
export type GapSuppressionIssueV1 = z.infer<typeof GapSuppressionIssueV1Schema>;
export type GapRecordV1 = z.infer<typeof GapRecordV1Schema>;
export type SuppressionRecordV1 = z.infer<typeof SuppressionRecordV1Schema>;
export type GapsSuppressionsLedgerV1 = z.infer<typeof GapsSuppressionsLedgerV1Schema>;
