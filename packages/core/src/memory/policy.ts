import type { z } from "zod";

import { redactText, redactUnknown, sanitizeUrl } from "../redaction.js";
import type { CoverageLinkV1Schema } from "../schemas/coverage.js";
import type {
  TestGapLinkV1Schema,
  TestSuppressionLinkV1Schema,
} from "../schemas/gaps-suppressions.js";
import type { FailureSignatureLinkV1Schema } from "../schemas/signatures.js";
import type { TestPlanLinkV1Schema } from "../schemas/plan-versions.js";
import type { TestSelectorLinkV1Schema } from "../schemas/selector-registry.js";
import type { InteractionRecipeLinkV1Schema } from "../schemas/interaction-recipes.js";
import type { BrowserCheckpointLinkV1Schema } from "../schemas/browser-checkpoints.js";
import type {
  MemoryRefV1Schema,
  MemoryScopeV1Schema,
  TestMemoryEntryInput,
} from "../schemas/memory.js";

export interface MemoryScopeContext {
  root_hash: string;
  target: string;
  build_sha: string | null;
  viewport: string | null;
  persona: string | null;
  /** LEM-021 registry fingerprint. Optional for legacy entries and direct core callers. */
  registry_fingerprint?: string | null | undefined;
}

export const MEMORY_SCOPE_FIELDS = [
  "root_hash",
  "target",
  "build_sha",
  "viewport",
  "persona",
  "registry_fingerprint",
] as const;

function redactNullable(value: string | null): string | null {
  return value === null ? null : redactText(value);
}

type MemoryScopeInput = z.input<typeof MemoryScopeV1Schema>;
type CoverageLinkInput = z.input<typeof CoverageLinkV1Schema>;
type TestGapLinkInput = z.input<typeof TestGapLinkV1Schema>;
type TestSuppressionLinkInput = z.input<typeof TestSuppressionLinkV1Schema>;
type FailureSignatureLinkInput = z.input<typeof FailureSignatureLinkV1Schema>;
type TestPlanLinkInput = z.input<typeof TestPlanLinkV1Schema>;
type TestSelectorLinkInput = z.input<typeof TestSelectorLinkV1Schema>;
type InteractionRecipeLinkInput = z.input<typeof InteractionRecipeLinkV1Schema>;
type BrowserCheckpointLinkInput = z.input<typeof BrowserCheckpointLinkV1Schema>;

/** Normalize a scope through the LEM-008 engine before comparing or persisting. */
export function redactMemoryScope(scope: MemoryScopeContext): MemoryScopeInput {
  return {
    root_hash: redactText(scope.root_hash),
    target: redactText(sanitizeUrl(scope.target)),
    build_sha: redactNullable(scope.build_sha),
    viewport: redactNullable(scope.viewport),
    persona: redactNullable(scope.persona),
    registry_fingerprint: redactNullable(scope.registry_fingerprint ?? null),
  };
}

function redactRef(ref: z.input<typeof MemoryRefV1Schema>): z.input<typeof MemoryRefV1Schema> {
  return { ...ref, path: redactText(ref.path) };
}

function redactMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) out[key] = redactUnknown(value, key);
  return out;
}

const COVERAGE_LINK_FIELDS = [
  "feature_id", "test_id", "evidence_paths", "finding_ids", "decision",
] as const;
const GAP_LINK_FIELDS = [
  "reason", "owner", "detail", "unblock_action", "check_id",
] as const;
const SUPPRESSION_LINK_FIELDS = [
  "fingerprint", "owner", "reason", "evidence_paths", "expires_at", "invalidation_triggers",
] as const;
const SIGNATURE_LINK_FIELDS = [
  "fingerprint", "title", "owner", "reason", "finding_ids", "evidence_paths",
] as const;
const PLAN_LINK_FIELDS = [
  "plan_id", "version", "previous_version", "plan_digest", "intent", "profile",
  "title", "scenario_ids", "scenario_count", "snapshot",
] as const;
const SELECTOR_LINK_FIELDS = [
  "semantic_id", "feature_id", "selector_hint", "origin", "approval",
] as const;
const SELECTOR_APPROVAL_FIELDS = [
  "owner", "reason", "evidence_paths", "expires_at", "invalidation_triggers",
] as const;
const RECIPE_LINK_FIELDS = [
  "semantic_id", "feature_id", "kind", "route", "action", "selector_hint",
  "selector_digest", "selector_origin", "approval_entry_id", "step_digest",
  "value_digest", "source_ref",
] as const;
const RECIPE_SOURCE_REF_FIELDS = ["path", "line", "sha256"] as const;
const CHECKPOINT_LINK_FIELDS = [
  "run_id", "route_key", "viewport_key", "status", "seed_digest", "evidence_paths", "detail",
] as const;

function redactPassthroughFields(
  link: Record<string, unknown>,
  knownFields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(link)) {
    if (!knownFields.includes(key)) out[key] = redactUnknown(value, key);
  }
  return out;
}

function redactCoverageLink(link: CoverageLinkInput): CoverageLinkInput {
  return {
    ...redactPassthroughFields(link, COVERAGE_LINK_FIELDS),
    feature_id: redactText(link.feature_id),
    test_id: redactText(link.test_id),
    evidence_paths: link.evidence_paths.map((value) => redactText(value)),
    finding_ids: link.finding_ids.map((value) => redactText(value)),
    decision: redactText(link.decision),
  };
}

function redactGapLink(link: TestGapLinkInput): TestGapLinkInput {
  return {
    ...redactPassthroughFields(link, GAP_LINK_FIELDS),
    reason: link.reason,
    owner: redactText(link.owner),
    detail: redactText(link.detail),
    unblock_action: redactText(link.unblock_action),
    check_id: redactNullable(link.check_id),
  };
}

function redactSuppressionLink(link: TestSuppressionLinkInput): TestSuppressionLinkInput {
  return {
    ...redactPassthroughFields(link, SUPPRESSION_LINK_FIELDS),
    fingerprint: redactText(link.fingerprint),
    owner: redactText(link.owner),
    reason: redactText(link.reason),
    evidence_paths: link.evidence_paths.map((value) => redactText(value)),
    expires_at: redactNullable(link.expires_at),
    invalidation_triggers: link.invalidation_triggers.map((value) => redactText(value)),
  };
}

function redactSignatureLink(link: FailureSignatureLinkInput): FailureSignatureLinkInput {
  return {
    ...redactPassthroughFields(link, SIGNATURE_LINK_FIELDS),
    fingerprint: redactText(link.fingerprint),
    title: redactText(link.title),
    owner: redactText(link.owner),
    reason: redactText(link.reason),
    finding_ids: link.finding_ids.map((value) => redactText(value)),
    evidence_paths: link.evidence_paths.map((value) => redactText(value)),
  };
}

function redactPlanLink(link: TestPlanLinkInput): TestPlanLinkInput {
  return {
    ...redactPassthroughFields(link, PLAN_LINK_FIELDS),
    plan_id: redactText(link.plan_id),
    version: link.version,
    previous_version: link.previous_version === null ? null : Number(link.previous_version),
    plan_digest: redactText(link.plan_digest),
    intent: redactText(link.intent),
    profile: redactText(link.profile),
    title: redactText(link.title),
    scenario_ids: link.scenario_ids.map((value) => redactText(value)),
    scenario_count: Number(link.scenario_count),
    snapshot: redactUnknown(link.snapshot) as Record<string, unknown>,
  };
}

function redactSelectorLink(link: TestSelectorLinkInput): TestSelectorLinkInput {
  const approval = link.approval === null ? null : {
    ...redactPassthroughFields(link.approval, SELECTOR_APPROVAL_FIELDS),
    owner: redactText(link.approval.owner),
    reason: redactText(link.approval.reason),
    evidence_paths: link.approval.evidence_paths.map((value) => redactText(value)),
    expires_at: redactNullable(link.approval.expires_at),
    invalidation_triggers: link.approval.invalidation_triggers.map((value) => redactText(value)),
  };
  return {
    ...redactPassthroughFields(link, SELECTOR_LINK_FIELDS),
    semantic_id: redactText(link.semantic_id),
    feature_id: redactNullable(link.feature_id),
    selector_hint: redactText(link.selector_hint),
    origin: link.origin,
    approval,
  };
}

function redactRecipeLink(link: InteractionRecipeLinkInput): InteractionRecipeLinkInput {
  return {
    ...redactPassthroughFields(link, RECIPE_LINK_FIELDS),
    semantic_id: redactText(link.semantic_id),
    feature_id: redactNullable(link.feature_id),
    kind: link.kind,
    route: redactText(link.route),
    action: link.action,
    selector_hint: redactText(link.selector_hint),
    selector_digest: redactText(link.selector_digest),
    selector_origin: link.selector_origin,
    approval_entry_id: redactNullable(link.approval_entry_id),
    step_digest: redactText(link.step_digest),
    value_digest: redactNullable(link.value_digest),
    source_ref: {
      ...redactPassthroughFields(link.source_ref, RECIPE_SOURCE_REF_FIELDS),
      path: redactText(link.source_ref.path),
      line: Number(link.source_ref.line),
      sha256: redactText(link.source_ref.sha256),
    },
  };
}

function redactCheckpointLink(link: BrowserCheckpointLinkInput): BrowserCheckpointLinkInput {
  return {
    ...redactPassthroughFields(link, CHECKPOINT_LINK_FIELDS),
    run_id: redactText(link.run_id),
    route_key: redactText(link.route_key),
    viewport_key: redactText(link.viewport_key),
    status: link.status,
    seed_digest: redactText(link.seed_digest),
    evidence_paths: link.evidence_paths.map((value) => redactText(value)),
    detail: redactNullable(link.detail),
  };
}

/**
 * Apply the shared LEM-008 engine to every free-text field before hashing,
 * validation, or persistence. Identifiers and hashes are redacted defensively
 * but their shape is preserved; arbitrary metadata goes through `redactUnknown`.
 */
export function redactMemoryEntryInput(input: TestMemoryEntryInput): TestMemoryEntryInput {
  const result: TestMemoryEntryInput = {
    ...input,
    id: redactText(input.id),
    scope: redactMemoryScope(input.scope),
    source_refs: input.source_refs.map(redactRef),
    evidence_refs: input.evidence_refs.map(redactRef),
    provenance: {
      ...input.provenance,
      actor: redactNullable(input.provenance.actor),
      note: redactNullable(input.provenance.note),
    },
    title: redactText(input.title),
    body: redactText(input.body),
  };
  if (input.tags !== undefined) result.tags = input.tags.map((tag) => redactText(tag));
  if (input.metadata !== undefined) result.metadata = redactMetadata(input.metadata);
  if (input.coverage !== undefined) result.coverage = redactCoverageLink(input.coverage);
  if (input.gap !== undefined) result.gap = redactGapLink(input.gap);
  if (input.suppression !== undefined) result.suppression = redactSuppressionLink(input.suppression);
  if (input.signature !== undefined) result.signature = redactSignatureLink(input.signature);
  if (input.plan_version !== undefined) result.plan_version = redactPlanLink(input.plan_version);
  if (input.selector !== undefined) result.selector = redactSelectorLink(input.selector);
  if (input.recipe !== undefined) result.recipe = redactRecipeLink(input.recipe);
  if (input.checkpoint !== undefined) result.checkpoint = redactCheckpointLink(input.checkpoint);
  return result;
}

/** Returns the machine-readable field names that disagree with the run context. */
export function validateMemoryScope(
  scope: MemoryScopeContext,
  context: MemoryScopeContext,
): string[] {
  const entry = redactMemoryScope(scope);
  const expected = redactMemoryScope(context);
  return MEMORY_SCOPE_FIELDS.filter((field) => entry[field] !== expected[field]);
}
