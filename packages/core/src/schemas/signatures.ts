import { z } from "zod";

export const FAILURE_SIGNATURE_LINK_SCHEMA_VERSION = "lemma.failure-signature/v1" as const;
export const FAILURE_SIGNATURE_CATALOG_SCHEMA_VERSION = "lemma.failure-signature-catalog/v1" as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** LEM-045 finding fingerprints are truncated SHA-256 digests. */
export const FindingFingerprintSchema = z.string().regex(/^[a-f0-9]{16,64}$/);

/** Additive triage annotation stored on a `signature` Test Memory entry. */
export const FailureSignatureLinkV1Schema = z.object({
  fingerprint: FindingFingerprintSchema,
  title: NonEmptyString,
  owner: NonEmptyString,
  reason: NonEmptyString,
  finding_ids: z.array(NonEmptyString).min(1),
  evidence_paths: z.array(NonEmptyString).min(1),
}).passthrough();

export const FailureSignatureEvidenceV1Schema = z.object({
  path: NonEmptyString,
  sha256: Sha256Schema,
}).passthrough();

export const FAILURE_SIGNATURE_ISSUE_CODES = [
  "invalid_signature",
  "signature_not_validated",
  "missing_evidence",
  "evidence_verification_failed",
  "finding_not_found",
  "duplicate_signature_entry",
] as const;

export const FailureSignatureIssueV1Schema = z.object({
  path: NonEmptyString,
  code: z.enum(FAILURE_SIGNATURE_ISSUE_CODES),
  entry_id: NonEmptyString.nullable(),
}).passthrough();

export const FailureSignatureRecordV1Schema = z.object({
  fingerprint: FindingFingerprintSchema,
  title: NonEmptyString,
  owner: NonEmptyString.nullable(),
  reason: NonEmptyString.nullable(),
  finding_ids: z.array(NonEmptyString),
  finding_evidence_paths: z.array(NonEmptyString),
  evidence: z.array(FailureSignatureEvidenceV1Schema),
  memory_entry_ids: z.array(NonEmptyString),
  occurrence_count: z.number().int().positive(),
  validated: z.boolean(),
  triage_deduped: z.literal(true),
  severity_override_allowed: z.literal(false),
}).passthrough();

/** Read-only triage view; findings and evidence remain in their original store. */
export const FailureSignatureCatalogV1Schema = z.object({
  schema_version: z.literal(FAILURE_SIGNATURE_CATALOG_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  finding_count: z.number().int().nonnegative(),
  signature_count: z.number().int().nonnegative(),
  duplicate_count: z.number().int().nonnegative(),
  signatures: z.array(FailureSignatureRecordV1Schema),
  issues: z.array(FailureSignatureIssueV1Schema),
}).passthrough();

export type FailureSignatureLinkV1 = z.infer<typeof FailureSignatureLinkV1Schema>;
export type FailureSignatureEvidenceV1 = z.infer<typeof FailureSignatureEvidenceV1Schema>;
export type FailureSignatureIssueCode = (typeof FAILURE_SIGNATURE_ISSUE_CODES)[number];
export type FailureSignatureIssueV1 = z.infer<typeof FailureSignatureIssueV1Schema>;
export type FailureSignatureRecordV1 = z.infer<typeof FailureSignatureRecordV1Schema>;
export type FailureSignatureCatalogV1 = z.infer<typeof FailureSignatureCatalogV1Schema>;
