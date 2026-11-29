import { z } from "zod";

export const TEST_SELECTOR_SCHEMA_VERSION = "lemma.test-selector/v1" as const;
export const SELECTOR_REGISTRY_SCHEMA_VERSION = "lemma.selector-registry/v1" as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const IsoTimestampSchema = z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
  message: "must be an ISO-8601 timestamp",
});

export const SELECTOR_ORIGINS = ["source_stable", "source_heuristic", "approved_fallback"] as const;
export const SELECTOR_STATUSES = ["source", "approved_fallback", "blocked_fallback"] as const;

export const SELECTOR_ISSUE_CODES = [
  "invalid_link",
  "missing_selector",
  "duplicate_semantic_id",
  "unknown_semantic_id",
  "missing_approval",
  "approval_not_validated",
  "approval_not_human",
  "invalid_approval",
  "evidence_missing",
  "evidence_verification_failed",
  "expired",
  "invalidated",
  "duplicate_approval",
] as const;

export const SelectorEvidenceRefV1Schema = z.object({
  path: NonEmptyString,
  sha256: Sha256Schema,
}).passthrough();

/** Human approval required before a heuristic or live-DOM fallback is usable. */
export const SelectorApprovalV1Schema = z.object({
  owner: NonEmptyString,
  reason: NonEmptyString,
  evidence_paths: z.array(NonEmptyString).min(1),
  expires_at: IsoTimestampSchema.nullable(),
  invalidation_triggers: z.array(NonEmptyString),
}).passthrough().refine(
  (approval) => approval.expires_at !== null || approval.invalidation_triggers.length > 0,
  { message: "requires expires_at or at least one invalidation trigger" },
);

/** Additive link stored on a `selector` Test Memory entry. */
export const TestSelectorLinkV1Schema = z.object({
  semantic_id: NonEmptyString,
  feature_id: NonEmptyString.nullable(),
  selector_hint: NonEmptyString,
  origin: z.enum(SELECTOR_ORIGINS),
  approval: SelectorApprovalV1Schema.nullable(),
}).passthrough().refine(
  (link) => link.origin !== "approved_fallback" || link.approval !== null,
  { message: "approved_fallback requires approval" },
);

export const SelectorIssueV1Schema = z.object({
  path: NonEmptyString,
  code: z.enum(SELECTOR_ISSUE_CODES),
  entry_id: NonEmptyString.nullable(),
}).passthrough();

export const SelectorRecordV1Schema = z.object({
  entry_id: NonEmptyString.nullable(),
  semantic_id: NonEmptyString,
  feature_id: NonEmptyString.nullable(),
  kind: NonEmptyString,
  route: z.string(),
  label_digest: Sha256Schema,
  selector_hint: NonEmptyString,
  selector_digest: Sha256Schema,
  origin: z.enum(SELECTOR_ORIGINS),
  status: z.enum(SELECTOR_STATUSES),
  approval: SelectorApprovalV1Schema.nullable(),
  evidence: z.array(SelectorEvidenceRefV1Schema),
  source_ref: z.object({ path: NonEmptyString, line: z.number().int().positive() }).nullable(),
  validated: z.boolean(),
  usable: z.boolean(),
}).passthrough();

/** Built on demand from verified source inventory and Test Memory. */
export const SelectorRegistryV1Schema = z.object({
  schema_version: z.literal(SELECTOR_REGISTRY_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  registry_fingerprint: Sha256Schema,
  feature_count: z.number().int().nonnegative(),
  entry_count: z.number().int().nonnegative(),
  validated_count: z.number().int().nonnegative(),
  usable_count: z.number().int().nonnegative(),
  registry: z.array(SelectorRecordV1Schema),
  issues: z.array(SelectorIssueV1Schema),
}).passthrough();

export type SelectorOrigin = (typeof SELECTOR_ORIGINS)[number];
export type SelectorStatus = (typeof SELECTOR_STATUSES)[number];
export type SelectorIssueCode = (typeof SELECTOR_ISSUE_CODES)[number];
export type SelectorEvidenceRefV1 = z.infer<typeof SelectorEvidenceRefV1Schema>;
export type SelectorApprovalV1 = z.infer<typeof SelectorApprovalV1Schema>;
export type TestSelectorLinkV1 = z.infer<typeof TestSelectorLinkV1Schema>;
export type SelectorIssueV1 = z.infer<typeof SelectorIssueV1Schema>;
export type SelectorRecordV1 = z.infer<typeof SelectorRecordV1Schema>;
export type SelectorRegistryV1 = z.infer<typeof SelectorRegistryV1Schema>;
