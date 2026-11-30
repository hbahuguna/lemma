import { z } from "zod";

import { BrowserCheckpointLinkV1Schema } from "./browser-checkpoints.js";
import { CoverageLinkV1Schema } from "./coverage.js";
import { TestGapLinkV1Schema, TestSuppressionLinkV1Schema } from "./gaps-suppressions.js";
import { InteractionRecipeLinkV1Schema } from "./interaction-recipes.js";
import {
  MemoryProvenanceV1Schema,
  MemoryRefV1Schema,
  MemoryScopeV1Schema,
  TEST_MEMORY_KINDS,
} from "./memory.js";
import { TestPlanLinkV1Schema } from "./plan-versions.js";
import { TestSelectorLinkV1Schema } from "./selector-registry.js";
import { FailureSignatureLinkV1Schema } from "./signatures.js";

export const MEMORY_PROPOSAL_SCHEMA_VERSION = "lemma.memory-proposal/v1" as const;
export const MEMORY_PROPOSAL_RESULT_SCHEMA_VERSION = "lemma.memory-proposal-result/v1" as const;

export const MEMORY_PROPOSAL_REASONS = [
  "invalid_json",
  "forbidden_authority_field",
  "schema_invalid",
  "scope_mismatch",
  "core_validation_failed",
  "duplicate_entry",
  "memory_verification_failed",
  "proposal_rejected",
] as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * LLM-shaped candidate input. `status` and all authority fields are absent by
 * construction; core assigns `candidate` after validation and redaction.
 */
export const MemoryProposalV1Schema = z.object({
  schema_version: z.literal(MEMORY_PROPOSAL_SCHEMA_VERSION),
  id: NonEmptyString,
  kind: z.enum(TEST_MEMORY_KINDS),
  scope: MemoryScopeV1Schema,
  source_refs: z.array(MemoryRefV1Schema),
  evidence_refs: z.array(MemoryRefV1Schema),
  provenance: MemoryProvenanceV1Schema,
  title: NonEmptyString,
  body: z.string(),
  tags: z.array(z.string()).optional(),
  metadata: z.record(z.unknown()).optional(),
  coverage: CoverageLinkV1Schema.optional(),
  gap: TestGapLinkV1Schema.optional(),
  suppression: TestSuppressionLinkV1Schema.optional(),
  signature: FailureSignatureLinkV1Schema.optional(),
  plan_version: TestPlanLinkV1Schema.optional(),
  selector: TestSelectorLinkV1Schema.optional(),
  recipe: InteractionRecipeLinkV1Schema.optional(),
  checkpoint: BrowserCheckpointLinkV1Schema.optional(),
}).strict();

/** Typed acceptance or rejection metadata; never a decision or finding. */
export const MemoryProposalResultV1Schema = z.object({
  schema_version: z.literal(MEMORY_PROPOSAL_RESULT_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  accepted: z.boolean(),
  status: z.literal("candidate").nullable(),
  entry_id: NonEmptyString.nullable(),
  entry_hash: Sha256Schema.nullable(),
  proposal_digest: Sha256Schema.nullable(),
  reasons: z.array(z.enum(MEMORY_PROPOSAL_REASONS)),
  field_paths: z.array(NonEmptyString),
  redacted: z.boolean(),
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

export type MemoryProposalReason = (typeof MEMORY_PROPOSAL_REASONS)[number];
export type MemoryProposalV1 = z.infer<typeof MemoryProposalV1Schema>;
export type MemoryProposalResultV1 = z.infer<typeof MemoryProposalResultV1Schema>;
