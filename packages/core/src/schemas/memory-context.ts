import { z } from "zod";

export const MEMORY_CONTEXT_SCHEMA_VERSION = "lemma.memory-context/v1" as const;

export const MEMORY_CONTEXT_STATUSES = ["available", "empty", "unavailable"] as const;
export const MEMORY_CONTEXT_REASONS = [
  "verification_failed",
  "scope_mismatch",
  "no_current_entries",
] as const;
export const MEMORY_CONTEXT_LINK_KINDS = [
  "coverage",
  "gap",
  "suppression",
  "signature",
  "plan_version",
  "selector",
  "recipe",
  "checkpoint",
] as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Redacted, hash-only projection of one source or evidence reference. */
export const MemoryContextRefV1Schema = z.object({
  path: NonEmptyString,
  sha256: Sha256Schema,
}).strict();

/** Hashed link presence; link bodies are never copied into the package. */
export const MemoryContextLinkV1Schema = z.object({
  kind: z.enum(MEMORY_CONTEXT_LINK_KINDS),
  sha256: Sha256Schema,
}).strict();

/** A current validated entry re-redacted for LLM consumption. */
export const MemoryContextEntryV1Schema = z.object({
  id: NonEmptyString,
  authoritative: z.literal(true),
  kind: z.enum([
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
  ]),
  created_at: NonEmptyString,
  scope_digest: Sha256Schema,
  title: NonEmptyString,
  body: z.string(),
  tags: z.array(NonEmptyString),
  provenance: z.object({
    source: z.enum(["core", "agent", "human"]),
    run_id: NonEmptyString.nullable(),
    actor: NonEmptyString.nullable(),
    note: z.string().nullable(),
  }).strict(),
  source_refs: z.array(MemoryContextRefV1Schema),
  evidence_refs: z.array(MemoryContextRefV1Schema),
  links: z.array(MemoryContextLinkV1Schema),
  entry_digest: Sha256Schema,
}).strict();

/**
 * Core-owned context for later candidate proposals. It carries no authority to
 * score, gate, decide, promote, suppress, close gaps, create evidence, or write
 * memory, and it never contains raw artifact bytes.
 */
export const MemoryContextV1Schema = z.object({
  schema_version: z.literal(MEMORY_CONTEXT_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  status: z.enum(MEMORY_CONTEXT_STATUSES),
  status_reasons: z.array(z.enum(MEMORY_CONTEXT_REASONS)),
  scope_digest: Sha256Schema.nullable(),
  memory_digest: Sha256Schema,
  context_digest: Sha256Schema,
  verification: z.object({
    ok: z.boolean(),
    issue_count: z.number().int().nonnegative(),
    scope_matched: z.boolean().nullable(),
  }).strict(),
  entries: z.array(MemoryContextEntryV1Schema),
  non_authoritative: z.object({
    candidate: z.number().int().nonnegative(),
    stale: z.number().int().nonnegative(),
    retired: z.number().int().nonnegative(),
  }).strict(),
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

export type MemoryContextStatus = (typeof MEMORY_CONTEXT_STATUSES)[number];
export type MemoryContextReason = (typeof MEMORY_CONTEXT_REASONS)[number];
export type MemoryContextLinkKind = (typeof MEMORY_CONTEXT_LINK_KINDS)[number];
export type MemoryContextRefV1 = z.infer<typeof MemoryContextRefV1Schema>;
export type MemoryContextLinkV1 = z.infer<typeof MemoryContextLinkV1Schema>;
export type MemoryContextEntryV1 = z.infer<typeof MemoryContextEntryV1Schema>;
export type MemoryContextV1 = z.infer<typeof MemoryContextV1Schema>;
