import { z } from "zod";

import { MemoryScopeV1Schema } from "./memory.js";

export const MEMORY_STALENESS_REPORT_SCHEMA_VERSION = "lemma.memory-staleness/v1" as const;

export const MEMORY_STALENESS_DRIFT_FIELDS = [
  "root_hash",
  "target",
  "build_sha",
  "viewport",
  "persona",
  "registry_fingerprint",
] as const;

export const MemoryStaleEntryV1Schema = z.object({
  id: z.string().min(1),
  from_status: z.enum(["candidate", "validated"]),
  drift: z.array(z.enum(MEMORY_STALENESS_DRIFT_FIELDS)).min(1),
  stale: z.literal(true),
  transitioned: z.boolean(),
}).passthrough();

/** Deterministic, read-only explanation of scope drift in current Test Memory. */
export const MemoryStalenessReportV1Schema = z.object({
  schema_version: z.literal(MEMORY_STALENESS_REPORT_SCHEMA_VERSION),
  generated_at: z.string().min(1),
  scope: MemoryScopeV1Schema,
  entry_count: z.number().int().nonnegative(),
  stale_count: z.number().int().nonnegative(),
  transitioned_count: z.number().int().nonnegative(),
  entries: z.array(MemoryStaleEntryV1Schema),
}).passthrough();

export type MemoryStaleEntryV1 = z.infer<typeof MemoryStaleEntryV1Schema>;
export type MemoryStalenessReportV1 = z.infer<typeof MemoryStalenessReportV1Schema>;
