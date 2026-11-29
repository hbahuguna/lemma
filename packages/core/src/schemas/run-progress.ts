import { z } from "zod";

export const RUN_PROGRESS_SCHEMA_VERSION = "lemma.run-progress/v1" as const;

export const RUN_PROGRESS_EVENTS = [
  "phase_started",
  "phase_completed",
  "phase_skipped",
  "phase_halted",
  "run_timed_out",
  "run_halted",
  "run_completed",
] as const;

const NonEmptyString = z.string().min(1);

/** One deterministic progress line. Messages are fixed, redacted strings only. */
export const RunProgressV1Schema = z.object({
  schema_version: z.literal(RUN_PROGRESS_SCHEMA_VERSION),
  run_id: NonEmptyString,
  sequence: z.number().int().positive(),
  event: z.enum(RUN_PROGRESS_EVENTS),
  phase: z.string().nullable(),
  message: NonEmptyString,
  at: NonEmptyString,
  reason: z.string().nullable(),
}).passthrough();

export type RunProgressEvent = (typeof RUN_PROGRESS_EVENTS)[number];
export type RunProgressV1 = z.infer<typeof RunProgressV1Schema>;
