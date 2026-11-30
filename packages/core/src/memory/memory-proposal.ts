import { createHash } from "node:crypto";

import {
  MEMORY_PROPOSAL_REASONS,
  MemoryProposalV1Schema,
  type MemoryProposalReason,
} from "../schemas/memory-proposal.js";
import type { TestMemoryEntryInput } from "../schemas/memory.js";
import type { TestMemoryProposalInput } from "./store.js";
import { redactMemoryEntryInput, validateMemoryScope, type MemoryScopeContext } from "./policy.js";
import { canonicalMemoryJson } from "./store.js";

/** Model-supplied fields that would claim authority or control the lifecycle. */
export const FORBIDDEN_MEMORY_PROPOSAL_FIELDS = [
  "status",
  "score",
  "confidence",
  "gate",
  "severity",
  "finding",
  "findings",
  "decision",
  "decision_outcome",
  "suppression",
  "promotion",
  "evidence",
  "evidence_creation",
  "phase",
  "phases",
  "phase_order",
  "memory_write",
  "report",
] as const;

export interface ValidateMemoryProposalOptions {
  /** Active run context. When supplied, scope drift fails closed. */
  scope?: MemoryScopeContext;
}

export type MemoryProposalValidation =
  | { ok: true; proposal: TestMemoryProposalInput; digest: string }
  | { ok: false; reasons: MemoryProposalReason[]; field_paths: string[] };

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function sortedReasons(values: readonly MemoryProposalReason[]): MemoryProposalReason[] {
  const rank = new Map(MEMORY_PROPOSAL_REASONS.map((reason, index) => [reason, index]));
  return [...new Set(values)].sort((left, right) => (rank.get(left) ?? 0) - (rank.get(right) ?? 0));
}

function forbiddenFields(input: unknown): string[] {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return [];
  return FORBIDDEN_MEMORY_PROPOSAL_FIELDS.filter((field) =>
    Object.prototype.hasOwnProperty.call(input, field),
  );
}

function toEntryInput(input: ReturnType<typeof MemoryProposalV1Schema.parse>): TestMemoryEntryInput {
  const entry: TestMemoryEntryInput = {
    id: input.id,
    kind: input.kind,
    status: "candidate",
    scope: input.scope,
    source_refs: input.source_refs,
    evidence_refs: input.evidence_refs,
    provenance: input.provenance,
    title: input.title,
    body: input.body,
  };
  if (input.tags !== undefined) entry.tags = input.tags;
  if (input.metadata !== undefined) entry.metadata = input.metadata;
  if (input.coverage !== undefined) entry.coverage = input.coverage;
  if (input.gap !== undefined) entry.gap = input.gap;
  if (input.suppression !== undefined) entry.suppression = input.suppression;
  if (input.signature !== undefined) entry.signature = input.signature;
  if (input.plan_version !== undefined) entry.plan_version = input.plan_version;
  if (input.selector !== undefined) entry.selector = input.selector;
  if (input.recipe !== undefined) entry.recipe = input.recipe;
  if (input.checkpoint !== undefined) entry.checkpoint = input.checkpoint;
  return entry;
}

function toProposalInput(entry: TestMemoryEntryInput): TestMemoryProposalInput {
  const proposal: TestMemoryProposalInput = {
    id: entry.id,
    kind: entry.kind,
    status: "candidate",
    scope: entry.scope,
    source_refs: entry.source_refs,
    evidence_refs: entry.evidence_refs,
    provenance: entry.provenance,
    title: entry.title,
    body: entry.body,
  };
  if (entry.tags !== undefined) proposal.tags = entry.tags;
  if (entry.metadata !== undefined) proposal.metadata = entry.metadata;
  if (entry.coverage !== undefined) proposal.coverage = entry.coverage;
  if (entry.gap !== undefined) proposal.gap = entry.gap;
  if (entry.suppression !== undefined) proposal.suppression = entry.suppression;
  if (entry.signature !== undefined) proposal.signature = entry.signature;
  if (entry.plan_version !== undefined) proposal.plan_version = entry.plan_version;
  if (entry.selector !== undefined) proposal.selector = entry.selector;
  if (entry.recipe !== undefined) proposal.recipe = entry.recipe;
  if (entry.checkpoint !== undefined) proposal.checkpoint = entry.checkpoint;
  return proposal;
}

/**
 * Core-owned gate for untrusted LLM-shaped proposals. It never writes state;
 * the caller must still pass the normalized candidate to `TestMemoryStore.propose()`.
 */
export function validateMemoryProposalInput(
  input: unknown,
  options: ValidateMemoryProposalOptions = {},
): MemoryProposalValidation {
  const forbidden = forbiddenFields(input);
  if (forbidden.length > 0) {
    return {
      ok: false,
      reasons: ["forbidden_authority_field"],
      field_paths: uniqueSorted(forbidden),
    };
  }

  const parsed = MemoryProposalV1Schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      reasons: ["schema_invalid"],
      field_paths: uniqueSorted(parsed.error.issues.map((issue) => {
        const path = issue.path.map((segment) => String(segment)).join(".");
        return path.length > 0 ? path : "<root>";
      })),
    };
  }

  const candidate = toEntryInput(parsed.data);
  const redacted = redactMemoryEntryInput(candidate);
  const proposal = toProposalInput(redacted);
  const digest = createHash("sha256").update(canonicalMemoryJson(proposal), "utf8").digest("hex");

  if (options.scope !== undefined) {
    const mismatches = validateMemoryScope(proposal.scope, options.scope);
    if (mismatches.length > 0) {
      return {
        ok: false,
        reasons: ["scope_mismatch"],
        field_paths: uniqueSorted(mismatches.map((field) => `scope.${field}`)),
      };
    }
  }

  return { ok: true, proposal, digest };
}

/** Stable rank helper used by callers when merging additional reason codes. */
export function sortMemoryProposalReasons(reasons: readonly MemoryProposalReason[]): MemoryProposalReason[] {
  return sortedReasons(reasons);
}
