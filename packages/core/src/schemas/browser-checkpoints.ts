import { z } from "zod";

export const BROWSER_CHECKPOINT_SCHEMA_VERSION = "lemma.browser-checkpoint/v1" as const;
export const BROWSER_CHECKPOINT_LEDGER_SCHEMA_VERSION = "lemma.browser-checkpoint-ledger/v1" as const;
export const BROWSER_RESUME_PLAN_SCHEMA_VERSION = "lemma.browser-resume-plan/v1" as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const BROWSER_CHECKPOINT_STATUSES = [
  "completed",
  "interrupted",
  "not_started",
  "halted",
] as const;
export const BROWSER_RUN_STATUSES = ["completed", "interrupted", "halted"] as const;
export const BROWSER_RESUME_REASONS = [
  "ready",
  "complete",
  "halted",
  "context_mismatch",
  "empty",
] as const;
export const BROWSER_CHECKPOINT_ISSUE_CODES = [
  "invalid_link",
  "conflicting_checkpoint",
  "seed_mismatch",
  "scope_mismatch",
  "evidence_verification_failed",
] as const;

/** Redacted scope copy embedded in a derived browser checkpoint ledger. */
export const BrowserCheckpointScopeV1Schema = z.object({
  root_hash: Sha256Schema,
  target: NonEmptyString,
  build_sha: z.string().nullable(),
  viewport: z.string().nullable(),
  persona: z.string().nullable(),
  registry_fingerprint: NonEmptyString.nullable(),
}).passthrough();

/** Additive link stored on a `checkpoint` Test Memory entry. */
export const BrowserCheckpointLinkV1Schema = z.object({
  run_id: NonEmptyString,
  route_key: NonEmptyString,
  viewport_key: NonEmptyString,
  status: z.enum(BROWSER_CHECKPOINT_STATUSES),
  seed_digest: Sha256Schema,
  evidence_paths: z.array(NonEmptyString),
  detail: z.string().nullable(),
}).passthrough();

export const BrowserCheckpointIssueV1Schema = z.object({
  path: NonEmptyString,
  code: z.enum(BROWSER_CHECKPOINT_ISSUE_CODES),
  entry_id: NonEmptyString.nullable(),
}).passthrough();

export const BrowserEvidenceRefV1Schema = z.object({
  path: NonEmptyString,
  sha256: Sha256Schema,
}).passthrough();

export const BrowserCheckpointRecordV1Schema = z.object({
  entry_id: NonEmptyString,
  run_id: NonEmptyString,
  route_key: NonEmptyString,
  viewport_key: NonEmptyString,
  status: z.enum(BROWSER_CHECKPOINT_STATUSES),
  counts_as_pass: z.boolean(),
  evidence: z.array(BrowserEvidenceRefV1Schema),
  seed_digest: Sha256Schema,
}).passthrough();

/** Built on demand from verified checkpoint entries in Test Memory. */
export const BrowserCheckpointLedgerV1Schema = z.object({
  schema_version: z.literal(BROWSER_CHECKPOINT_LEDGER_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  run_id: NonEmptyString,
  run_status: z.enum(BROWSER_RUN_STATUSES),
  seed_digest: Sha256Schema,
  scope: BrowserCheckpointScopeV1Schema,
  checkpoint_digest: Sha256Schema,
  routes: z.array(BrowserCheckpointRecordV1Schema),
  issues: z.array(BrowserCheckpointIssueV1Schema),
}).passthrough();

export const BrowserResumeTargetV1Schema = z.object({
  route_key: NonEmptyString,
  viewport_key: NonEmptyString,
}).passthrough();

/** Read-only resume decision derived from a verified checkpoint ledger. */
export const BrowserResumePlanV1Schema = z.object({
  schema_version: z.literal(BROWSER_RESUME_PLAN_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  run_id: NonEmptyString,
  resume: z.boolean(),
  reason: z.enum(BROWSER_RESUME_REASONS),
  seed_digest: Sha256Schema,
  registry_fingerprint: NonEmptyString.nullable(),
  completed: z.array(BrowserResumeTargetV1Schema),
  pending: z.array(BrowserResumeTargetV1Schema),
}).passthrough();

export type BrowserCheckpointStatus = (typeof BROWSER_CHECKPOINT_STATUSES)[number];
export type BrowserRunStatus = (typeof BROWSER_RUN_STATUSES)[number];
export type BrowserResumeReason = (typeof BROWSER_RESUME_REASONS)[number];
export type BrowserCheckpointLinkV1 = z.infer<typeof BrowserCheckpointLinkV1Schema>;
export type BrowserEvidenceRefV1 = z.infer<typeof BrowserEvidenceRefV1Schema>;
export type BrowserCheckpointIssueV1 = z.infer<typeof BrowserCheckpointIssueV1Schema>;
export type BrowserCheckpointRecordV1 = z.infer<typeof BrowserCheckpointRecordV1Schema>;
export type BrowserCheckpointLedgerV1 = z.infer<typeof BrowserCheckpointLedgerV1Schema>;
export type BrowserResumeTargetV1 = z.infer<typeof BrowserResumeTargetV1Schema>;
export type BrowserResumePlanV1 = z.infer<typeof BrowserResumePlanV1Schema>;
