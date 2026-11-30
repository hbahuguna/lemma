import { z } from "zod";

export const SUMMARY_CITATION_RESULT_SCHEMA_VERSION = "lemma.summary-citation-result/v1" as const;

export const SUMMARY_CITATION_REASONS = [
  "missing_citation",
  "unknown_citation",
  "invalid_citation",
  "secret_in_summary",
  "coverage_unverified",
  "no_validated_coverage",
  "invalid_summary",
] as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const CitationIdSchema = z.string().regex(/^[a-f0-9]{16}$/);

/** Untrusted reference supplied by the caller; core derives the opaque token. */
export const SummaryCitationCandidateV1Schema = z.object({
  path: NonEmptyString,
  sha256: Sha256Schema,
}).strict();

/** Typed verification metadata. It is never a gate, score, finding, or decision. */
export const SummaryCitationResultV1Schema = z.object({
  schema_version: z.literal(SUMMARY_CITATION_RESULT_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  accepted: z.boolean(),
  sentence_count: z.number().int().nonnegative(),
  cited_sentence_count: z.number().int().nonnegative(),
  reasons: z.array(z.enum(SUMMARY_CITATION_REASONS)),
  sentence_indices: z.array(z.number().int().nonnegative()),
  citation_ids: z.array(CitationIdSchema),
  digest: Sha256Schema,
  authority: z.object({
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
  }).strict(),
}).strict();

export type SummaryCitationCandidateV1 = z.infer<typeof SummaryCitationCandidateV1Schema>;
export type SummaryCitationReason = (typeof SUMMARY_CITATION_REASONS)[number];
export type SummaryCitationResultV1 = z.infer<typeof SummaryCitationResultV1Schema>;
export type SummaryCitationAuthority = SummaryCitationResultV1["authority"];
