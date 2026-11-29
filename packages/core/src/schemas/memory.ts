import { z } from "zod";

import { CoverageLinkV1Schema } from "./coverage.js";
import {
  TestGapLinkV1Schema,
  TestSuppressionLinkV1Schema,
} from "./gaps-suppressions.js";
import { FailureSignatureLinkV1Schema } from "./signatures.js";
import { TestPlanLinkV1Schema } from "./plan-versions.js";
import { TestSelectorLinkV1Schema } from "./selector-registry.js";
import { InteractionRecipeLinkV1Schema } from "./interaction-recipes.js";
import { BrowserCheckpointLinkV1Schema } from "./browser-checkpoints.js";

export const TEST_MEMORY_SCHEMA_VERSION = "lemma.test-memory/v1" as const;

export const TEST_MEMORY_KINDS = [
  "plan",
  "test_case",
  "coverage",
  "fact",
  "gap",
  "suppression",
  "signature",
  "selector",
  "recipe",
  "checkpoint",
] as const;

export const TEST_MEMORY_STATUSES = [
  "candidate",
  "validated",
  "stale",
  "retired",
] as const;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const MemoryScopeV1Schema = z.object({
  root_hash: Sha256Schema,
  target: z.string().min(1),
  build_sha: z.string().nullable(),
  viewport: z.string().nullable(),
  persona: z.string().nullable(),
  registry_fingerprint: z.string().min(1).nullable().optional(),
}).passthrough();

export const MemoryRefV1Schema = z.object({
  path: z.string().min(1),
  sha256: Sha256Schema,
}).passthrough();

export const MemoryProvenanceV1Schema = z.object({
  source: z.enum(["core", "agent", "human"]),
  run_id: z.string().min(1).nullable(),
  actor: z.string().min(1).nullable(),
  note: z.string().nullable(),
}).passthrough();

const MemoryEntryBaseV1Schema = z.object({
  schema_version: z.literal(TEST_MEMORY_SCHEMA_VERSION),
  id: z.string().min(1),
  status: z.enum(TEST_MEMORY_STATUSES),
  scope: MemoryScopeV1Schema,
  source_refs: z.array(MemoryRefV1Schema),
  evidence_refs: z.array(MemoryRefV1Schema),
  provenance: MemoryProvenanceV1Schema,
  created_at: z.string().min(1),
  title: z.string().min(1),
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
}).passthrough();

export const TestMemoryEntryV1Schema = z.discriminatedUnion("kind", [
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("plan") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("test_case") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("coverage") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("fact") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("gap") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("suppression") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("signature") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("selector") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("recipe") }),
  MemoryEntryBaseV1Schema.extend({ kind: z.literal("checkpoint") }),
]);

export const MemoryTransitionV1Schema = z.object({
  from: z.enum(TEST_MEMORY_STATUSES),
  to: z.enum(TEST_MEMORY_STATUSES),
  reason: z.string().min(1),
  fields: z.array(z.string()).optional(),
  at: z.string().min(1),
}).passthrough();

export const TestMemoryRecordV1Schema = z.object({
  schema_version: z.literal(TEST_MEMORY_SCHEMA_VERSION),
  entry: TestMemoryEntryV1Schema,
  entry_hash: Sha256Schema,
  supersedes: Sha256Schema.optional(),
  transition: MemoryTransitionV1Schema.optional(),
}).strict();

export type TestMemoryKind = (typeof TEST_MEMORY_KINDS)[number];
export type TestMemoryStatus = (typeof TEST_MEMORY_STATUSES)[number];
export type TestMemoryEntryV1 = z.infer<typeof TestMemoryEntryV1Schema>;
export type TestMemoryRecordV1 = z.infer<typeof TestMemoryRecordV1Schema>;
export type MemoryTransitionV1 = z.infer<typeof MemoryTransitionV1Schema>;

/**
 * Caller-supplied fields. `schema_version` is added by the store; `created_at`
 * is supplied by the injected clock unless explicitly provided by a test.
 */
export interface TestMemoryEntryInput {
  id: string;
  kind: TestMemoryKind;
  status: TestMemoryStatus;
  scope: z.input<typeof MemoryScopeV1Schema>;
  source_refs: Array<z.input<typeof MemoryRefV1Schema>>;
  evidence_refs: Array<z.input<typeof MemoryRefV1Schema>>;
  provenance: z.input<typeof MemoryProvenanceV1Schema>;
  created_at?: string;
  title: string;
  body: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  coverage?: z.input<typeof CoverageLinkV1Schema>;
  gap?: z.input<typeof TestGapLinkV1Schema>;
  suppression?: z.input<typeof TestSuppressionLinkV1Schema>;
  signature?: z.input<typeof FailureSignatureLinkV1Schema>;
  plan_version?: z.input<typeof TestPlanLinkV1Schema>;
  selector?: z.input<typeof TestSelectorLinkV1Schema>;
  recipe?: z.input<typeof InteractionRecipeLinkV1Schema>;
  checkpoint?: z.input<typeof BrowserCheckpointLinkV1Schema>;
}
