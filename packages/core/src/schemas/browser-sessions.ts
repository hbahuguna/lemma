import { z } from "zod";

export const BROWSER_SESSION_SCHEMA_VERSION = "lemma.browser-session/v1" as const;
export const BROWSER_PROFILE_CLEANUP_SCHEMA_VERSION = "lemma.browser-profile-cleanup/v1" as const;

export const BROWSER_SESSION_STATUSES = ["active", "closing", "closed", "failed"] as const;
export const BROWSER_PROFILE_STALE_REASONS = [
  "process_exited",
  "halted_run",
  "interrupted_run",
  "unknown_run",
  "no_ledger",
  "tampered_marker",
  "invalid_marker",
  "active_process",
  "closed_session",
  "outside_root",
] as const;
export const BROWSER_PROFILE_DISPOSITIONS = ["stale", "active", "ambiguous"] as const;
export const BROWSER_PROFILE_CLEANUP_ACTIONS = ["removed", "preserved", "skipped"] as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Redacted marker written into an owned Chrome user-data dir. */
export const BrowserSessionV1Schema = z.object({
  schema_version: z.literal(BROWSER_SESSION_SCHEMA_VERSION),
  run_id: NonEmptyString,
  profile_name: NonEmptyString,
  session_id: NonEmptyString,
  pid: z.number().int().positive(),
  seed_digest: Sha256Schema,
  scope_digest: Sha256Schema,
  status: z.enum(BROWSER_SESSION_STATUSES),
  created_at: NonEmptyString,
  updated_at: NonEmptyString,
  marker_digest: Sha256Schema,
}).passthrough();

export const BrowserProfileEntryV1Schema = z.object({
  profile_name: NonEmptyString,
  run_id: NonEmptyString,
  pid: z.number().int().positive(),
  marker_digest: Sha256Schema,
  disposition: z.enum(BROWSER_PROFILE_DISPOSITIONS),
  reason: z.enum(BROWSER_PROFILE_STALE_REASONS),
  remove_allowed: z.boolean(),
  counts_as_pass: z.literal(false),
}).passthrough();

/** Read-only view of which owned profiles are stale, active, or ambiguous. */
export const BrowserProfileStalenessV1Schema = z.object({
  schema_version: z.literal("lemma.browser-profile-staleness/v1"),
  generated_at: NonEmptyString,
  profile_root_digest: Sha256Schema,
  scanned: z.number().int().nonnegative(),
  entries: z.array(BrowserProfileEntryV1Schema),
}).passthrough();

export const BrowserProfileCleanupEntryV1Schema = z.object({
  profile_name: NonEmptyString,
  run_id: NonEmptyString,
  action: z.enum(BROWSER_PROFILE_CLEANUP_ACTIONS),
  reason: z.enum(BROWSER_PROFILE_STALE_REASONS),
}).passthrough();

/** Machine-readable result of an allowlisted stale-profile cleanup. */
export const BrowserProfileCleanupV1Schema = z.object({
  schema_version: z.literal(BROWSER_PROFILE_CLEANUP_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  profile_root_digest: Sha256Schema,
  scanned: z.number().int().nonnegative(),
  removed: z.array(BrowserProfileCleanupEntryV1Schema),
  preserved: z.array(BrowserProfileCleanupEntryV1Schema),
  skipped: z.array(BrowserProfileCleanupEntryV1Schema),
}).passthrough();

export const BROWSER_PROFILE_STALENESS_SCHEMA_VERSION = "lemma.browser-profile-staleness/v1" as const;

export type BrowserSessionV1 = z.infer<typeof BrowserSessionV1Schema>;
export type BrowserProfileStalenessV1 = z.infer<typeof BrowserProfileStalenessV1Schema>;
export type BrowserProfileCleanupV1 = z.infer<typeof BrowserProfileCleanupV1Schema>;
export type BrowserProfileDisposition = (typeof BROWSER_PROFILE_DISPOSITIONS)[number];
export type BrowserProfileStaleReason = (typeof BROWSER_PROFILE_STALE_REASONS)[number];
