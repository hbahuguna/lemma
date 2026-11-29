import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EvidenceStore,
  INTERACTION_RECIPE_PROPOSAL_SCHEMA_VERSION,
  InteractionRecipeLinkV1Schema,
  InteractionRecipeProposalV1Schema,
  TestMemoryStore,
  inspectMemorySync,
  proposeInteractionRecipes,
  semanticIdForFeature,
  type FeatureInventory,
  type MemoryScopeContext,
  type SourceFeature,
  type TestMemoryEntryInput,
  type TestMemoryProposalInput,
  type TestSelectorLinkV1,
} from "../../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-recipe-evidence";
const RECIPE_RUN_ID = "20261129T000000Z-recipe-generation";
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const FUTURE = "2026-12-01T00:00:00.000Z";
const SECRET = 'api_key = "fake-recipe-key-11223344"';
const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
};
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-interaction-recipes-"));
  tempRoots.push(root);
  return root;
}

function feature(overrides: Partial<SourceFeature> = {}): SourceFeature {
  return {
    id: "source-feature",
    kind: "button",
    label: "Continue",
    selector_hint: '[data-testid="continue"]',
    route_hint: "/checkout",
    source: { path: "src/pages/Checkout.tsx", line: 12 },
    ...overrides,
  };
}

function inventory(features: SourceFeature[]): FeatureInventory {
  return {
    schema_version: "lemma.feature_inventory/v1",
    root: SHA,
    files_scanned: features.length,
    features,
  };
}

function entryInput(id: string, overrides: Partial<TestMemoryEntryInput> = {}): TestMemoryEntryInput {
  return {
    id,
    kind: "selector",
    status: "candidate",
    scope: { ...scope },
    source_refs: [{ path: "src/pages/Search.tsx", sha256: SHA }],
    evidence_refs: [],
    provenance: { source: "human", run_id: RUN_ID, actor: "reviewer", note: null },
    title: "Selector approval",
    body: "Synthetic selector approval fixture.",
    ...overrides,
  };
}

function proposal(input: TestMemoryEntryInput): TestMemoryProposalInput {
  return { ...input, status: "candidate" };
}

async function makeEvidence(root: string, runId = RUN_ID): Promise<{ path: string; sha256: string }> {
  const store = new EvidenceStore(root, runId);
  await store.init();
  const rel = await store.saveText("fact", "synthetic recipe evidence", "text", "selector fixture", "check-1");
  const manifest = await store.finalize();
  const match = manifest.evidence.find((item) => item.path === rel);
  if (!match) throw new Error("evidence was not recorded");
  return { path: rel, sha256: match.sha256 };
}

function selectorLink(
  source: SourceFeature,
  selectorHint: string,
  approval: TestSelectorLinkV1["approval"],
): TestSelectorLinkV1 {
  return {
    semantic_id: semanticIdForFeature(source),
    feature_id: source.id,
    selector_hint: selectorHint,
    origin: "approved_fallback",
    approval,
  };
}

function recipeEntries(root: string) {
  const verification = inspectMemorySync(root);
  if (!verification.ok) throw new Error("memory verification failed");
  return verification.records
    .map((record) => record.entry)
    .filter((entry) => entry.kind === "recipe");
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-242 source-backed interaction recipes", () => {
  it("generates candidates only for usable selectors and skips heuristic or unsupported features", async () => {
    const root = await makeRoot();
    const sourceInventory = inventory([
      feature({
        id: "checkout-button",
        label: "Checkout",
        selector_hint: '[data-testid="checkout-submit"]',
        source: { path: "src/pages/Checkout.tsx", line: 10 },
      }),
      feature({
        id: "login-email",
        kind: "input",
        label: "Email address",
        selector_hint: '[name="email"]',
        route_hint: "/login",
        source: { path: "src/pages/Login.tsx", line: 20 },
      }),
      feature({
        id: "search-field",
        kind: "input",
        label: "Search",
        selector_hint: 'input[placeholder="Search"]',
        route_hint: "/search",
        source: { path: "src/pages/Search.tsx", line: 4 },
      }),
      feature({
        id: "login-form",
        kind: "form",
        label: "Sign in",
        selector_hint: '[data-testid="login-form"]',
        route_hint: "/login",
        source: { path: "src/pages/Login.tsx", line: 2 },
      }),
    ]);

    const result = await proposeInteractionRecipes(root, sourceInventory, {
      scope, runId: RECIPE_RUN_ID, generatedAt: FIXED_CLOCK, now: FIXED_CLOCK,
    });

    expect(InteractionRecipeProposalV1Schema.safeParse(result).success).toBe(true);
    expect(result.schema_version).toBe(INTERACTION_RECIPE_PROPOSAL_SCHEMA_VERSION);
    expect(result.generated_at).toBe(FIXED_CLOCK);
    expect(result.registry_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(result.candidate_count).toBe(2);
    expect(result.skip_count).toBe(2);
    expect(result.candidates.map((item) => item.action).sort()).toEqual(["click", "fill"]);
    expect(result.skips).toEqual(expect.arrayContaining([
      { semantic_id: semanticIdForFeature(sourceInventory.features[2]!), reason: "unusable_selector" },
      { semantic_id: semanticIdForFeature(sourceInventory.features[3]!), reason: "unsupported_kind" },
    ]));

    const entries = recipeEntries(root);
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.status === "candidate")).toBe(true);
    expect(entries.every((entry) => entry.evidence_refs.length === 0)).toBe(true);
    expect(entries.every((entry) => entry.provenance.source === "core")).toBe(true);
    for (const entry of entries) {
      const parsed = InteractionRecipeLinkV1Schema.safeParse(entry.recipe);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.selector_origin).toBe("source_stable");
        expect(parsed.data.approval_entry_id).toBeNull();
        expect(parsed.data.source_ref.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(entry.id).toBe(`recipe-${parsed.data.semantic_id}-${result.registry_fingerprint.slice(0, 12)}`);
      }
    }

    const second = await proposeInteractionRecipes(root, sourceInventory, {
      scope, runId: RECIPE_RUN_ID, generatedAt: FIXED_CLOCK, now: FIXED_CLOCK,
    });
    expect(second.candidate_count).toBe(0);
    expect(second.skips).toEqual(expect.arrayContaining([
      { semantic_id: semanticIdForFeature(sourceInventory.features[0]!), reason: "duplicate_recipe" },
      { semantic_id: semanticIdForFeature(sourceInventory.features[1]!), reason: "duplicate_recipe" },
    ]));
    expect(recipeEntries(root)).toHaveLength(2);
  });

  it("preserves an approved fallback origin and its approval entry id", async () => {
    const root = await makeRoot();
    const search = feature({
      id: "search-field",
      kind: "input",
      label: "Search",
      selector_hint: 'input[placeholder="Search"]',
      route_hint: "/search",
      source: { path: "src/pages/Search.tsx", line: 4 },
    });
    const ref = await makeEvidence(root);
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope });
    await store.propose(proposal(entryInput("selector-approved", {
      evidence_refs: [ref],
      selector: selectorLink(search, "#global-search", {
        owner: "qa-owner",
        reason: "Stable injected search id verified by human review.",
        evidence_paths: [ref.path],
        expires_at: FUTURE,
        invalidation_triggers: ["dom-structure-change"],
      }),
    })));
    await store.promote("selector-approved");

    const result = await proposeInteractionRecipes(root, inventory([search]), {
      scope, runId: RECIPE_RUN_ID, generatedAt: FIXED_CLOCK, now: FIXED_CLOCK,
    });
    const entries = recipeEntries(root);
    const parsed = InteractionRecipeLinkV1Schema.safeParse(entries[0]?.recipe);

    expect(result.candidate_count).toBe(1);
    expect(result.selector_issues).toEqual([]);
    expect(result.candidates[0]).toMatchObject({
      semantic_id: semanticIdForFeature(search),
      action: "fill",
      selector_origin: "approved_fallback",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.selector_hint).toBe("#global-search");
      expect(parsed.data.selector_origin).toBe("approved_fallback");
      expect(parsed.data.approval_entry_id).toBe("selector-approved");
    }
    expect(entries[0]?.evidence_refs).toEqual([]);
  });

  it("skips blocked fallbacks and duplicate semantic ids without appending candidates", async () => {
    const root = await makeRoot();
    const search = feature({
      id: "search-field",
      kind: "input",
      label: "Search",
      selector_hint: 'input[placeholder="Search"]',
      route_hint: "/search",
      source: { path: "src/pages/Search.tsx", line: 4 },
    });
    const left = feature({
      id: "duplicate-left",
      label: "Duplicate action",
      selector_hint: '[data-testid="duplicate-left"]',
      source: { path: "src/Left.tsx", line: 3 },
    });
    const right = feature({
      id: "duplicate-right",
      label: "Duplicate action",
      selector_hint: '[data-testid="duplicate-right"]',
      source: { path: "src/Right.tsx", line: 9 },
    });
    const missing = feature({
      id: "missing-selector",
      label: "No selector",
      selector_hint: "",
      route_hint: "/missing",
      source: { path: "src/Missing.tsx", line: 1 },
    });
    const ref = await makeEvidence(root, `${RUN_ID}-candidate`);
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope });
    await store.propose(proposal(entryInput("selector-candidate", {
      provenance: { source: "human", run_id: `${RUN_ID}-candidate`, actor: "reviewer", note: null },
      evidence_refs: [ref],
      selector: selectorLink(search, "#candidate-search", {
        owner: "qa-owner",
        reason: "Synthetic candidate approval.",
        evidence_paths: [ref.path],
        expires_at: FUTURE,
        invalidation_triggers: ["dom-drift"],
      }),
    })));

    const result = await proposeInteractionRecipes(
      root,
      inventory([search, left, right, missing]),
      { scope, runId: RECIPE_RUN_ID, generatedAt: FIXED_CLOCK, now: FIXED_CLOCK },
    );

    expect(result.candidate_count).toBe(0);
    expect(result.skips).toEqual(expect.arrayContaining([
      { semantic_id: semanticIdForFeature(search), reason: "blocked_fallback" },
      { semantic_id: semanticIdForFeature(left), reason: "duplicate_semantic_id" },
      { semantic_id: semanticIdForFeature(missing), reason: "missing_selector" },
    ]));
    expect(result.selector_issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      "approval_not_validated",
      "duplicate_semantic_id",
    ]));
    expect(recipeEntries(root)).toHaveLength(0);
  });

  it("hashes labels and option hints before persisting a candidate", async () => {
    const root = await makeRoot();
    const sourceInventory = inventory([
      feature({
        id: "secret-option",
        kind: "select",
        label: `Secret choice ${SECRET}`,
        selector_hint: '[name="choice"]',
        route_hint: "/settings",
        option_hint: SECRET,
        source: { path: "src/pages/Settings.tsx", line: 7 },
      }),
    ]);

    const result = await proposeInteractionRecipes(root, sourceInventory, {
      scope, runId: RECIPE_RUN_ID, generatedAt: FIXED_CLOCK, now: FIXED_CLOCK,
    });
    const serialized = JSON.stringify({ result, entries: recipeEntries(root) });
    const parsed = InteractionRecipeLinkV1Schema.safeParse(recipeEntries(root)[0]?.recipe);

    expect(result.candidate_count).toBe(1);
    expect(serialized).not.toContain(SECRET);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.action).toBe("select");
      expect(parsed.data.value_digest).toMatch(/^[a-f0-9]{64}$/);
      expect(parsed.data.step_digest).toMatch(/^[a-f0-9]{64}$/);
    }
  });
});
