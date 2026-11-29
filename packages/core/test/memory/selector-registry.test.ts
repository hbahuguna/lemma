import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EvidenceStore,
  SELECTOR_REGISTRY_SCHEMA_VERSION,
  TestMemoryStore,
  buildSelectorRegistry,
  inspectMemorySync,
  semanticIdForFeature,
  type FeatureInventory,
  type MemoryScopeContext,
  type SourceFeature,
  type TestMemoryEntryInput,
  type TestMemoryProposalInput,
  type TestSelectorLinkV1,
} from "../../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-selector-registry";
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const FUTURE = "2026-12-01T00:00:00.000Z";
const SECRET = 'api_key = "fake-selector-key-99887766"';
const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
};
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-selector-registry-"));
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

function provenance(
  source: "human" | "agent",
  runId: string,
): TestMemoryEntryInput["provenance"] {
  return { source, run_id: runId, actor: source === "human" ? "reviewer" : "planner", note: null };
}

function proposal(input: TestMemoryEntryInput): TestMemoryProposalInput {
  return { ...input, status: "candidate" };
}

async function makeEvidence(root: string, runId = RUN_ID): Promise<{ path: string; sha256: string }> {
  const store = new EvidenceStore(root, runId);
  await store.init();
  const rel = await store.saveText("fact", "synthetic selector evidence", "text", "selector fixture", "check-1");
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

function byFeatureId(
  registry: Awaited<ReturnType<typeof buildSelectorRegistry>>,
  featureId: string,
) {
  const record = registry.registry.find((item) => item.feature_id === featureId);
  if (!record) throw new Error(`missing selector record for ${featureId}`);
  return record;
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-241 semantic ids and selector registry", () => {
  it("derives stable line-independent ids and classifies source selectors", async () => {
    const root = await makeRoot();
    const checkout = feature({
      id: "checkout-button",
      label: `Check out ${SECRET}`,
      selector_hint: '[data-testid="checkout-submit"]',
      route_hint: "/checkout",
    });
    const login = feature({
      id: "login-email",
      kind: "input",
      label: "Email address",
      selector_hint: '[name="email"]',
      route_hint: "/login",
      source: { path: "src/pages/Login.tsx", line: 8 },
    });
    const search = feature({
      id: "search-field",
      kind: "input",
      label: "Search",
      selector_hint: 'input[placeholder="Search"]',
      route_hint: "/search",
      source: { path: "src/pages/Search.tsx", line: 4 },
    });
    const moving = { ...checkout, source: { path: "src/other/Checkout.tsx", line: 999 } };
    expect(semanticIdForFeature(moving)).toBe(semanticIdForFeature(checkout));

    const sourceInventory = inventory([checkout, login, search]);
    const digestBefore = inspectMemorySync(root).digest;
    const registry = buildSelectorRegistry(root, sourceInventory, {
      now: FIXED_CLOCK, generatedAt: FIXED_CLOCK,
    });
    const again = buildSelectorRegistry(root, sourceInventory, {
      now: FIXED_CLOCK, generatedAt: FIXED_CLOCK,
    });

    expect(JSON.stringify(registry)).toBe(JSON.stringify(again));
    expect(registry.schema_version).toBe(SELECTOR_REGISTRY_SCHEMA_VERSION);
    expect(registry.registry_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(registry.feature_count).toBe(3);
    expect(registry.entry_count).toBe(3);
    expect(registry.issues).toEqual([]);
    expect(byFeatureId(registry, "checkout-button")).toMatchObject({
      origin: "source_stable", status: "source", validated: true, usable: true,
    });
    expect(byFeatureId(registry, "login-email")).toMatchObject({
      origin: "source_stable", status: "source", validated: true, usable: true,
    });
    expect(byFeatureId(registry, "search-field")).toMatchObject({
      origin: "source_heuristic", status: "source", validated: true, usable: false,
    });
    expect(inspectMemorySync(root).digest).toBe(digestBefore);
    expect(JSON.stringify(registry)).not.toContain(SECRET);
  });

  it("uses a fallback selector only with human approval, hashed evidence, and an unexpired grant", async () => {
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
      source_refs: [{ path: "src/pages/Search.tsx", sha256: SHA }],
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

    const registry = buildSelectorRegistry(root, inventory([search]), {
      scope, now: FIXED_CLOCK, generatedAt: FIXED_CLOCK,
    });
    const record = byFeatureId(registry, "search-field");

    expect(registry.issues).toEqual([]);
    expect(record).toMatchObject({
      origin: "approved_fallback",
      status: "approved_fallback",
      selector_hint: "#global-search",
      validated: true,
      usable: true,
    });
    expect(record.evidence).toEqual([ref]);
    expect(record.approval?.owner).toBe("qa-owner");
  });

  it("blocks candidate, expired, non-human, invalidated, and tampered fallback approvals", async () => {
    const root = await makeRoot();
    const entries: SourceFeature[] = [
      feature({ id: "expired", label: "Expired filter", route_hint: "/expired", selector_hint: 'input[placeholder="expired"]', source: { path: "src/Expired.tsx", line: 1 } }),
      feature({ id: "candidate", label: "Candidate filter", route_hint: "/candidate", selector_hint: 'input[placeholder="candidate"]', source: { path: "src/Candidate.tsx", line: 2 } }),
      feature({ id: "agent", label: "Agent filter", route_hint: "/agent", selector_hint: 'input[placeholder="agent"]', source: { path: "src/Agent.tsx", line: 3 } }),
      feature({ id: "tampered", label: "Tampered filter", route_hint: "/tampered", selector_hint: 'input[placeholder="tampered"]', source: { path: "src/Tampered.tsx", line: 4 } }),
      feature({ id: "invalidated", label: "Invalidated filter", route_hint: "/invalidated", selector_hint: 'input[placeholder="invalidated"]', source: { path: "src/Invalidated.tsx", line: 5 } }),
    ];
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope });
    const approvalFor = (expiresAt: string, trigger: string) => ({
      owner: "qa-owner",
      reason: "Synthetic approval.",
      evidence_paths: ["missing.json"],
      expires_at: expiresAt,
      invalidation_triggers: [trigger],
    });

    const expiredRun = `${RUN_ID}-expired`;
    const expiredRef = await makeEvidence(root, expiredRun);
    await store.propose(proposal(entryInput("selector-expired", {
      provenance: provenance("human", expiredRun),
      evidence_refs: [expiredRef],
      selector: selectorLink(entries[0]!, "#expired", {
        ...approvalFor("2026-11-28T00:00:00.000Z", "dom-drift"),
        evidence_paths: [expiredRef.path],
      }),
    })));
    await store.promote("selector-expired");

    await store.propose(proposal(entryInput("selector-candidate", {
      selector: selectorLink(entries[1]!, "#candidate", approvalFor(FUTURE, "dom-drift")),
    })));

    const agentRun = `${RUN_ID}-agent`;
    const agentRef = await makeEvidence(root, agentRun);
    await store.propose(proposal(entryInput("selector-agent", {
      provenance: provenance("agent", agentRun),
      evidence_refs: [agentRef],
      selector: selectorLink(entries[2]!, "#agent", {
        ...approvalFor(FUTURE, "dom-drift"),
        evidence_paths: [agentRef.path],
      }),
    })));
    await store.promote("selector-agent");

    const tamperedRun = `${RUN_ID}-tampered`;
    const tamperedRef = await makeEvidence(root, tamperedRun);
    await store.propose(proposal(entryInput("selector-tampered", {
      provenance: provenance("human", tamperedRun),
      evidence_refs: [tamperedRef],
      selector: selectorLink(entries[3]!, "#tampered", {
        ...approvalFor(FUTURE, "dom-drift"),
        evidence_paths: [tamperedRef.path],
      }),
    })));
    await store.promote("selector-tampered");
    await writeFile(path.join(root, tamperedRef.path), "tampered evidence", "utf8");

    const invalidatedRun = `${RUN_ID}-invalidated`;
    const invalidatedRef = await makeEvidence(root, invalidatedRun);
    await store.propose(proposal(entryInput("selector-invalidated", {
      provenance: provenance("human", invalidatedRun),
      evidence_refs: [invalidatedRef],
      selector: selectorLink(entries[4]!, "#invalidated", {
        ...approvalFor(FUTURE, "route-map-change"),
        evidence_paths: [invalidatedRef.path],
      }),
    })));
    await store.promote("selector-invalidated");

    const registry = buildSelectorRegistry(root, inventory(entries), {
      scope,
      now: FIXED_CLOCK,
      generatedAt: FIXED_CLOCK,
      observedInvalidationTriggers: ["route-map-change"],
    });
    const codes = registry.issues.map((item) => item.code);

    expect(codes).toEqual(expect.arrayContaining([
      "approval_not_validated",
      "expired",
      "approval_not_human",
      "evidence_verification_failed",
      "invalidated",
    ]));
    for (const id of ["expired", "candidate", "agent", "tampered", "invalidated"]) {
      expect(byFeatureId(registry, id)).toMatchObject({
        status: "blocked_fallback", validated: false, usable: false,
      });
    }
  });

  it("reports duplicate semantic ids, unknown ids, and invalid links without validating them", async () => {
    const root = await makeRoot();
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
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope });

    await store.propose(proposal(entryInput("selector-unknown", {
      selector: {
        semantic_id: "sem-unknown-000000000000",
        feature_id: null,
        selector_hint: "#missing",
        origin: "approved_fallback",
        approval: {
          owner: "qa-owner",
          reason: "Synthetic approval.",
          evidence_paths: ["missing.json"],
          expires_at: FUTURE,
          invalidation_triggers: ["dom-drift"],
        },
      },
    })));
    await store.propose(proposal(entryInput("selector-invalid")));

    const registry = buildSelectorRegistry(root, inventory([left, right]), {
      scope, now: FIXED_CLOCK, generatedAt: FIXED_CLOCK,
    });
    const codes = registry.issues.map((item) => item.code);

    expect(codes).toEqual(expect.arrayContaining([
      "duplicate_semantic_id", "unknown_semantic_id", "invalid_link",
    ]));
    expect(registry.feature_count).toBe(2);
    expect(registry.entry_count).toBe(1);
    expect(registry.registry[0]).toMatchObject({ validated: false, usable: false });
  });
});
