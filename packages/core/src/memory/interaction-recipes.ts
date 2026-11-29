import { createHash } from "node:crypto";

import type { FeatureInventory, SourceFeature } from "../feature-discovery.js";
import { redactText } from "../redaction.js";
import {
  INTERACTION_RECIPE_PROPOSAL_SCHEMA_VERSION,
  InteractionRecipeLinkV1Schema,
  InteractionRecipeProposalV1Schema,
  type InteractionRecipeCandidateV1,
  type InteractionRecipeLinkV1,
  type InteractionRecipeProposalV1,
  type InteractionRecipeSkipV1,
  type RecipeAction,
  type RecipeSkipReason,
} from "../schemas/interaction-recipes.js";

import type { MemoryScopeContext } from "./policy.js";
import { buildSelectorRegistry, semanticIdForFeature } from "./selector-registry.js";
import {
  canonicalMemoryJson,
  inspectMemorySync,
  TestMemoryStore,
  type TestMemoryProposalInput,
} from "./store.js";

export interface InteractionRecipeProposalOptions {
  /** Active run context copied onto each candidate entry. */
  scope: MemoryScopeContext;
  /** Run id recorded in candidate provenance. */
  runId: string;
  /** Injected clock for `generated_at` and entry `created_at`. */
  generatedAt?: string;
  /** Injected clock for registry approval expiry classification. */
  now?: string;
  /** Actor recorded in candidate provenance. Defaults to the core generator. */
  actor?: string;
  /** Observed signals that invalidate memory-backed selector approvals. */
  observedInvalidationTriggers?: readonly string[];
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
}

const ACTION_BY_KIND: Readonly<Record<string, RecipeAction | null>> = {
  route: "navigate",
  button: "click",
  link: "click",
  input: "fill",
  select: "select",
  toggle: "toggle",
  tab: "click",
  accordion: "click",
  slider: "fill",
  form: null,
};

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function actionForKind(kind: string): RecipeAction | null {
  return ACTION_BY_KIND[kind] ?? null;
}

function skip(semanticId: string, reason: RecipeSkipReason): InteractionRecipeSkipV1 {
  return { semantic_id: semanticId, reason };
}

function sourceRefFor(
  feature: SourceFeature,
  selectorHint: string,
  labelDigest: string,
): { path: string; line: number; sha256: string } {
  const path = redactText(feature.source.path);
  const line = feature.source.line;
  return {
    path,
    line,
    sha256: sha256(canonicalMemoryJson({ path, line, selectorHint, labelDigest })),
  };
}

function reasonFromSelectorIssues(
  semanticId: string,
  issues: readonly { path: string; code: string }[],
): RecipeSkipReason | null {
  const path = `features.${semanticId}`;
  for (const item of issues) {
    if (item.path !== path) continue;
    if (item.code === "duplicate_semantic_id") return "duplicate_semantic_id";
    if (item.code === "missing_selector") return "missing_selector";
    if (item.code === "unknown_semantic_id") return "unsupported_kind";
  }
  return null;
}

function recipeId(semanticId: string, registryFingerprint: string): string {
  return `recipe-${semanticId}-${registryFingerprint.slice(0, 12)}`;
}

/**
 * Convert usable selector-registry records into deterministic Test Memory
 * candidate proposals. This generator never promotes a candidate, fabricates
 * evidence, or modifies an existing memory record.
 */
export async function proposeInteractionRecipes(
  root: string,
  inventory: FeatureInventory,
  options: InteractionRecipeProposalOptions,
): Promise<InteractionRecipeProposalV1> {
  const stateDirName = options.stateDirName ?? ".lemma";
  const generatedAt = options.generatedAt ?? options.now ?? new Date().toISOString();
  const registry = buildSelectorRegistry(root, inventory, {
    now: options.now ?? generatedAt,
    generatedAt,
    scope: options.scope,
    stateDirName,
    ...(options.observedInvalidationTriggers !== undefined
      ? { observedInvalidationTriggers: options.observedInvalidationTriggers }
      : {}),
  });

  const featureBySemantic = new Map<string, SourceFeature>();
  for (const feature of inventory.features) {
    const semanticId = semanticIdForFeature(feature);
    if (!featureBySemantic.has(semanticId)) featureBySemantic.set(semanticId, feature);
  }

  const verification = inspectMemorySync(root, { stateDirName });
  const existingRecipeSemantics = new Set<string>();
  for (const record of verification.records) {
    const entry = record.entry;
    if (entry.kind !== "recipe") continue;
    const parsed = InteractionRecipeLinkV1Schema.safeParse(entry.recipe);
    if (parsed.success) existingRecipeSemantics.add(redactText(parsed.data.semantic_id));
  }

  const candidates: InteractionRecipeCandidateV1[] = [];
  const skips: InteractionRecipeSkipV1[] = [];
  const recordSemantics = new Set(registry.registry.map((record) => redactText(record.semantic_id)));
  const store = new TestMemoryStore(root, {
    clock: () => generatedAt,
    scope: options.scope,
    stateDirName,
  });
  const actor = redactText(options.actor ?? "core-recipe-generator");
  const runId = redactText(options.runId);

  for (const record of registry.registry) {
    const semanticId = redactText(record.semantic_id);
    if (existingRecipeSemantics.has(semanticId)) {
      skips.push(skip(semanticId, "duplicate_recipe"));
      continue;
    }
    const selectorIssueReason = reasonFromSelectorIssues(semanticId, registry.issues);
    if (selectorIssueReason) {
      skips.push(skip(semanticId, selectorIssueReason));
      continue;
    }
    const feature = featureBySemantic.get(semanticId);
    if (!feature) {
      skips.push(skip(semanticId, "invalid_feature"));
      continue;
    }
    const action = actionForKind(record.kind);
    if (action === null) {
      skips.push(skip(semanticId, "unsupported_kind"));
      continue;
    }
    if (record.status === "blocked_fallback") {
      skips.push(skip(semanticId, "blocked_fallback"));
      continue;
    }
    if (!record.validated || !record.usable) {
      skips.push(skip(semanticId, "unusable_selector"));
      continue;
    }
    if (record.origin !== "source_stable" && record.origin !== "approved_fallback") {
      skips.push(skip(semanticId, "unusable_selector"));
      continue;
    }

    const sourceRef = sourceRefFor(feature, record.selector_hint, record.label_digest);
    const optionHint = redactText(feature.option_hint ?? "").trim();
    const recipe: InteractionRecipeLinkV1 = {
      semantic_id: semanticId,
      feature_id: redactText(feature.id),
      kind: record.kind as InteractionRecipeLinkV1["kind"],
      route: redactText(record.route),
      action,
      selector_hint: redactText(record.selector_hint),
      selector_digest: sha256(redactText(record.selector_hint)),
      selector_origin: record.origin,
      approval_entry_id: record.origin === "approved_fallback" ? record.entry_id : null,
      step_digest: sha256(canonicalMemoryJson({
        kind: record.kind,
        route: record.route,
        action,
        labelDigest: record.label_digest,
      })),
      value_digest: action === "select" && optionHint ? sha256(optionHint) : null,
      source_ref: sourceRef,
    };
    const id = recipeId(semanticId, registry.registry_fingerprint);
    const entry: TestMemoryProposalInput = {
      id,
      kind: "recipe",
      scope: { ...options.scope },
      source_refs: [{ path: sourceRef.path, sha256: sourceRef.sha256 }],
      evidence_refs: [],
      provenance: { source: "core", run_id: runId, actor, note: null },
      title: `Source-backed interaction recipe ${semanticId}`,
      body: `Candidate ${action} recipe generated from a source-backed selector.`,
      recipe,
    };
    const proposed = await store.propose(entry);
    candidates.push({
      entry_id: redactText(proposed.entry.id),
      semantic_id: semanticId,
      action,
      selector_origin: record.origin,
    });
  }

  for (const semanticId of featureBySemantic.keys()) {
    if (recordSemantics.has(semanticId) || skips.some((item) => item.semantic_id === semanticId)) continue;
    skips.push(skip(semanticId, reasonFromSelectorIssues(semanticId, registry.issues) ?? "missing_selector"));
  }

  candidates.sort((a, b) => a.semantic_id.localeCompare(b.semantic_id));
  skips.sort((a, b) => a.semantic_id.localeCompare(b.semantic_id) || a.reason.localeCompare(b.reason));

  return InteractionRecipeProposalV1Schema.parse({
    schema_version: INTERACTION_RECIPE_PROPOSAL_SCHEMA_VERSION,
    generated_at: generatedAt,
    registry_fingerprint: registry.registry_fingerprint,
    candidate_count: candidates.length,
    skip_count: skips.length,
    candidates,
    skips,
    selector_issues: registry.issues,
  });
}
