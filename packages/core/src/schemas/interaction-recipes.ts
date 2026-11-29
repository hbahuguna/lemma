import { z } from "zod";

import { SelectorIssueV1Schema } from "./selector-registry.js";

export const INTERACTION_RECIPE_SCHEMA_VERSION = "lemma.interaction-recipe/v1" as const;
export const INTERACTION_RECIPE_PROPOSAL_SCHEMA_VERSION = "lemma.interaction-recipe-proposal/v1" as const;

const NonEmptyString = z.string().min(1);
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const RECIPE_KINDS = [
  "route", "button", "input", "select", "toggle", "form", "link", "tab", "accordion", "slider",
] as const;
export const RECIPE_ACTIONS = ["navigate", "click", "fill", "select", "toggle"] as const;
export const RECIPE_SELECTOR_ORIGINS = ["source_stable", "approved_fallback"] as const;
export const RECIPE_SKIP_REASONS = [
  "unusable_selector",
  "blocked_fallback",
  "unsupported_kind",
  "duplicate_recipe",
  "duplicate_semantic_id",
  "missing_selector",
  "invalid_feature",
] as const;

/** Additive link stored on a `recipe` Test Memory entry. */
export const InteractionRecipeLinkV1Schema = z.object({
  semantic_id: NonEmptyString,
  feature_id: NonEmptyString.nullable(),
  kind: z.enum(RECIPE_KINDS),
  route: z.string(),
  action: z.enum(RECIPE_ACTIONS),
  selector_hint: NonEmptyString,
  selector_digest: Sha256Schema,
  selector_origin: z.enum(RECIPE_SELECTOR_ORIGINS),
  approval_entry_id: NonEmptyString.nullable(),
  step_digest: Sha256Schema,
  value_digest: Sha256Schema.nullable(),
  source_ref: z.object({
    path: NonEmptyString,
    line: z.number().int().positive(),
    sha256: Sha256Schema,
  }),
}).passthrough();

export const InteractionRecipeSkipV1Schema = z.object({
  semantic_id: NonEmptyString,
  reason: z.enum(RECIPE_SKIP_REASONS),
}).passthrough();

export const InteractionRecipeCandidateV1Schema = z.object({
  entry_id: NonEmptyString,
  semantic_id: NonEmptyString,
  action: z.enum(RECIPE_ACTIONS),
  selector_origin: z.enum(RECIPE_SELECTOR_ORIGINS),
}).passthrough();

/** Read-only batch report from one candidate generation pass. */
export const InteractionRecipeProposalV1Schema = z.object({
  schema_version: z.literal(INTERACTION_RECIPE_PROPOSAL_SCHEMA_VERSION),
  generated_at: NonEmptyString,
  registry_fingerprint: Sha256Schema,
  candidate_count: z.number().int().nonnegative(),
  skip_count: z.number().int().nonnegative(),
  candidates: z.array(InteractionRecipeCandidateV1Schema),
  skips: z.array(InteractionRecipeSkipV1Schema),
  selector_issues: z.array(SelectorIssueV1Schema),
}).passthrough();

export type RecipeAction = (typeof RECIPE_ACTIONS)[number];
export type RecipeSkipReason = (typeof RECIPE_SKIP_REASONS)[number];
export type InteractionRecipeLinkV1 = z.infer<typeof InteractionRecipeLinkV1Schema>;
export type InteractionRecipeSkipV1 = z.infer<typeof InteractionRecipeSkipV1Schema>;
export type InteractionRecipeCandidateV1 = z.infer<typeof InteractionRecipeCandidateV1Schema>;
export type InteractionRecipeProposalV1 = z.infer<typeof InteractionRecipeProposalV1Schema>;
