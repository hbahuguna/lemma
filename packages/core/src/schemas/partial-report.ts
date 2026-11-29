import { z } from "zod";

import { BROWSER_CHECKPOINT_STATUSES, BrowserCheckpointLedgerV1Schema } from "./browser-checkpoints.js";

export const PARTIAL_REPORT_SCHEMA_VERSION = "lemma.partial-report/v1" as const;

export const PARTIAL_REPORT_REASONS = ["timeout", "interrupt", "halt"] as const;
export const PARTIAL_RESUME_REASONS = [
  "ready",
  "complete",
  "halted",
  "context_mismatch",
  "empty",
  "unavailable",
] as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const PartialPhaseSetV1Schema = z.object({
  completed: z.array(NonEmptyString),
  interrupted: z.array(NonEmptyString),
  not_started: z.array(NonEmptyString),
}).passthrough();

export const PartialViewportV1Schema = z.object({
  route_key: NonEmptyString,
  viewport_key: NonEmptyString,
  status: z.enum(BROWSER_CHECKPOINT_STATUSES),
  counts_as_pass: z.boolean(),
  evidence: z.array(z.object({
    path: NonEmptyString,
    sha256: Sha256Schema,
  }).passthrough()),
}).passthrough();

export const PartialResumeTargetV1Schema = z.object({
  route_key: NonEmptyString,
  viewport_key: NonEmptyString,
}).passthrough();

export const PartialResumeV1Schema = z.object({
  allowed: z.boolean(),
  reason: z.enum(PARTIAL_RESUME_REASONS),
  completed: z.array(PartialResumeTargetV1Schema),
  pending: z.array(PartialResumeTargetV1Schema),
}).passthrough();

/** Additive report section describing what a timed/interrupted run actually completed. */
export const PartialReportV1Schema = z.object({
  schema_version: z.literal(PARTIAL_REPORT_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  run_id: NonEmptyString,
  reason: z.enum(PARTIAL_REPORT_REASONS),
  phases: PartialPhaseSetV1Schema,
  viewports: z.array(PartialViewportV1Schema),
  checkpoint_digest: Sha256Schema.nullable(),
  resume: PartialResumeV1Schema,
}).passthrough();

export type PartialReportReason = (typeof PARTIAL_REPORT_REASONS)[number];
export type PartialResumeReason = (typeof PARTIAL_RESUME_REASONS)[number];
export type PartialReportV1 = z.infer<typeof PartialReportV1Schema>;
export type PartialResumeV1 = z.infer<typeof PartialResumeV1Schema>;
export type PartialViewportV1 = z.infer<typeof PartialViewportV1Schema>;

/** Schema guard used by the optional browser checkpoint ledger adapter. */
export const PartialLedgerV1Schema = BrowserCheckpointLedgerV1Schema;
