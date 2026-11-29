import { z } from "zod";

export const TEST_COVERAGE_SCHEMA_VERSION = "lemma.test-coverage/v1" as const;
export const COVERAGE_LEDGER_SCHEMA_VERSION = "lemma.coverage-ledger/v1" as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Additive link stored on a versioned Test Memory entry. */
export const CoverageLinkV1Schema = z.object({
  feature_id: NonEmptyString,
  test_id: NonEmptyString,
  evidence_paths: z.array(NonEmptyString).min(1),
  finding_ids: z.array(NonEmptyString),
  decision: NonEmptyString,
}).passthrough();

export const CoverageEvidenceRefV1Schema = z.object({
  path: NonEmptyString,
  sha256: Sha256Schema,
}).passthrough();

export const COVERAGE_ISSUE_CODES = [
  "invalid_link",
  "test_not_found",
  "test_not_validated",
  "evidence_missing",
  "evidence_verification_failed",
  "finding_not_found",
  "decision_missing",
  "decision_mismatch",
  "coverage_not_validated",
  "invalid_report",
  "report_not_supplied",
] as const;

export const CoverageIssueV1Schema = z.object({
  path: NonEmptyString,
  code: z.enum(COVERAGE_ISSUE_CODES),
  entry_id: NonEmptyString.nullable(),
}).passthrough();

export const CoverageRecordV1Schema = z.object({
  entry_id: NonEmptyString,
  feature_id: NonEmptyString,
  test_id: NonEmptyString,
  test_status: z.enum(["candidate", "validated", "stale", "retired", "missing"]),
  evidence: z.array(CoverageEvidenceRefV1Schema),
  finding_ids: z.array(NonEmptyString),
  decision: NonEmptyString,
  validated: z.boolean(),
}).passthrough();

/** Built on demand from verified memory; never persisted as a second store. */
export const CoverageLedgerV1Schema = z.object({
  schema_version: z.literal(COVERAGE_LEDGER_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  entry_count: z.number().int().nonnegative(),
  validated_count: z.number().int().nonnegative(),
  coverage: z.array(CoverageRecordV1Schema),
  issues: z.array(CoverageIssueV1Schema),
}).passthrough();

export type CoverageLinkV1 = z.infer<typeof CoverageLinkV1Schema>;
export type CoverageEvidenceRefV1 = z.infer<typeof CoverageEvidenceRefV1Schema>;
export type CoverageIssueCode = (typeof COVERAGE_ISSUE_CODES)[number];
export type CoverageIssueV1 = z.infer<typeof CoverageIssueV1Schema>;
export type CoverageRecordV1 = z.infer<typeof CoverageRecordV1Schema>;
export type CoverageLedgerV1 = z.infer<typeof CoverageLedgerV1Schema>;
