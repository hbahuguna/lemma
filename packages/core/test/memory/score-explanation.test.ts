import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  EvidenceStore,
  SCORE_EXPLANATION_SCHEMA_VERSION,
  TestMemoryStore,
  buildScoreExplanation,
  summaryCitationId,
  type MemoryRefV1Schema,
  type TestMemoryEntryInput,
} from "../../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261130T000000Z-score-explanation";
const NOW = "2026-11-30T00:00:00.000Z";
const PAST = "2026-10-30T00:00:00.000Z";
const SECRET = 'api_key = "fake-score-explanation-key-1234567890"';
const REPORT = {
  schema_version: "lemma.report/v1",
  run_id: "score-run-1",
  decision: { decision: "ship", rationale: "Synthetic decision" },
  findings: [{ id: "finding-1", severity: "medium" }],
  confidence: {
    score: 17.3,
    band: "review",
    coverage: 0.82,
    rationale: "Synthetic authoritative rationale.",
    limitations: ["Synthetic limitation."],
  },
};

type MemoryRefInput = z.input<typeof MemoryRefV1Schema>;
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-score-explanation-"));
  tempRoots.push(root);
  return root;
}

function entryInput(id: string, overrides: Partial<TestMemoryEntryInput> = {}): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status: "candidate",
    scope: {
      root_hash: SHA,
      target: "https://example.test/",
      build_sha: "abc123",
      viewport: "desktop",
      persona: "functional",
    },
    source_refs: [{ path: "src/index.ts", sha256: SHA }],
    evidence_refs: [],
    provenance: { source: "agent", run_id: RUN_ID, actor: "reviewer", note: null },
    title: "Synthetic entry",
    body: "Synthetic body.",
    ...overrides,
  };
}

function gapLink(overrides: Partial<{
  reason: "blocked" | "skipped" | "errored" | "refused";
  owner: string;
  detail: string;
  unblock_action: string;
  check_id: string | null;
}> = {}) {
  return {
    reason: "skipped" as const,
    owner: "alice",
    detail: "Browser runner unavailable",
    unblock_action: "Install browser runner and rerun check",
    check_id: "check-browser",
    ...overrides,
  };
}

async function makeEvidence(root: string): Promise<MemoryRefInput> {
  const evidence = new EvidenceStore(root, RUN_ID);
  await evidence.init();
  const rel = await evidence.saveText("fact", "synthetic score explanation evidence", "text", "fixture", "check-1");
  const manifest = await evidence.finalize();
  const records = manifest.evidence as Array<{ path: string; sha256: string }>;
  const record = records.find((item) => item.path === rel);
  if (!record) throw new Error("evidence was not recorded");
  return { path: rel, sha256: String(record.sha256) };
}

async function appendCoveragePair(ref: MemoryRefInput, store: TestMemoryStore): Promise<void> {
  await store.append(entryInput("test-1", {
    kind: "test_case",
    status: "validated",
    evidence_refs: [ref],
  }));
  await store.append(entryInput("coverage-1", {
    kind: "coverage",
    status: "validated",
    evidence_refs: [ref],
    coverage: {
      feature_id: "checkout",
      test_id: "test-1",
      evidence_paths: [ref.path],
      finding_ids: ["finding-1"],
      decision: "ship",
    },
  }));
}

function issueCodes(issues: readonly { code: string }[]): string[] {
  return issues.map((issue) => issue.code);
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-250 score explanation", () => {
  it("deterministically projects the authoritative score with evidence-backed gaps", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    await appendCoveragePair(ref, store);
    await store.append(entryInput("gap-1", {
      kind: "gap",
      status: "validated",
      evidence_refs: [ref],
      gap: gapLink(),
    }));

    const memoryPath = path.join(root, ".lemma/memory/entries.ndjson");
    const memoryBefore = await readFile(memoryPath, "utf8");
    const reportBefore = JSON.stringify(REPORT);
    const expectedToken = summaryCitationId(ref);

    const first = await buildScoreExplanation(root, { report: REPORT, generatedAt: NOW });
    const second = await buildScoreExplanation(root, { report: REPORT, generatedAt: NOW });

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.schema_version).toBe(SCORE_EXPLANATION_SCHEMA_VERSION);
    expect(first.status).toBe("available");
    expect(first.generated_at).toBe(NOW);
    expect(first.run_id).toBe(REPORT.run_id);
    expect(first.score_projection).toEqual({
      source: "report.confidence",
      score: 17.3,
      band: "review",
      coverage: 0.82,
      rationale: "Synthetic authoritative rationale.",
      limitations: ["Synthetic limitation."],
    });
    expect(first.issues).toEqual([]);
    expect(first.gap_claims).toEqual([{
      entry_id: "gap-1",
      reason: "skipped",
      owner: "alice",
      detail: "Browser runner unavailable",
      unblock_action: "Install browser runner and rerun check",
      check_id: "check-browser",
      counts_as_pass: false,
      citation_ids: [expectedToken],
    }]);
    expect(first.counterfactuals).toEqual([{
      gap_entry_id: "gap-1",
      check_id: "check-browser",
      evidence_need: "manifest_verified_rerun_evidence",
      unblock_action: "Install browser runner and rerun check",
      citation_ids: [expectedToken],
      scored: false,
    }]);
    expect(first.coverage_citation_ids).toContain(expectedToken);
    expect(first.projection_only).toBe(true);
    expect(first.authority).toEqual({
      score: false,
      gate: false,
      severity: false,
      finding: false,
      decision: false,
      suppression: false,
      promotion: false,
      evidence_creation: false,
      phase_order: false,
      memory_write: false,
    });
    expect(first.explanation_digest).toMatch(/^[a-f0-9]{64}$/);

    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain(ref.path);
    expect(serialized).not.toContain(SECRET);
    expect(first).not.toHaveProperty("summary");
    expect(first).not.toHaveProperty("prose");
    expect(await readFile(memoryPath, "utf8")).toBe(memoryBefore);
    expect(JSON.stringify(REPORT)).toBe(reportBefore);
  });

  it("never promotes an unvalidated or unverifiable gap into a claim", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    await store.append(entryInput("gap-candidate", {
      kind: "gap",
      evidence_refs: [ref],
      gap: gapLink({ detail: "Candidate gap" }),
    }));
    await store.append(entryInput("gap-no-evidence", {
      kind: "gap",
      status: "validated",
      evidence_refs: [],
      gap: gapLink({ detail: "Validated but unbacked gap" }),
    }));

    const explanation = await buildScoreExplanation(root, { report: REPORT, generatedAt: NOW });

    expect(explanation.status).toBe("available");
    expect(explanation.gap_claims).toEqual([]);
    expect(explanation.counterfactuals).toEqual([]);
    expect(issueCodes(explanation.issues)).toEqual(expect.arrayContaining([
      "gap_not_validated",
      "gap_evidence_unverified",
    ]));
  });

  it("keeps expired suppressions and other non-authoritative records out of the explanation", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    await store.append(entryInput("suppression-expired", {
      kind: "suppression",
      status: "validated",
      evidence_refs: [ref],
      suppression: {
        fingerprint: "fp-expired",
        owner: "bob",
        reason: "Synthetic suppression",
        evidence_paths: [ref.path],
        expires_at: PAST,
        invalidation_triggers: [],
      },
    }));

    const explanation = await buildScoreExplanation(root, { report: REPORT, generatedAt: NOW });

    expect(explanation.gap_claims).toEqual([]);
    expect(explanation.counterfactuals).toEqual([]);
    expect(issueCodes(explanation.issues)).toEqual(expect.arrayContaining([
      "expired",
    ]));
    expect(JSON.stringify(explanation)).not.toContain("severity_override_allowed");
  });

  it("re-redacts report text and gap text without exposing an evidence path", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    await store.append(entryInput("gap-secret", {
      kind: "gap",
      status: "validated",
      evidence_refs: [ref],
      gap: gapLink({
        owner: SECRET,
        detail: SECRET,
        unblock_action: SECRET,
        check_id: SECRET,
      }),
    }));
    const secretReport = {
      ...REPORT,
      confidence: {
        ...REPORT.confidence,
        rationale: `Synthetic authoritative rationale. ${SECRET}`,
        limitations: [SECRET],
      },
    };

    const explanation = await buildScoreExplanation(root, { report: secretReport, generatedAt: NOW });
    const serialized = JSON.stringify(explanation);

    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain(ref.path);
    expect(explanation.score_projection?.rationale).not.toContain(SECRET);
    expect(explanation.score_projection?.limitations.join(" ")).not.toContain(SECRET);
    expect(explanation.gap_claims[0]?.detail).not.toContain(SECRET);
  });

  it("fails closed when Test Memory is tampered with", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    await store.append(entryInput("gap-1", {
      kind: "gap",
      status: "validated",
      evidence_refs: [ref],
      gap: gapLink(),
    }));

    const logPath = path.join(root, ".lemma/memory/entries.ndjson");
    const raw = await readFile(logPath, "utf8");
    await writeFile(logPath, `${raw.slice(0, -2)}X}\n`, "utf8");

    const explanation = await buildScoreExplanation(root, { report: REPORT, generatedAt: NOW });

    expect(explanation.status).toBe("unavailable");
    expect(explanation.score_projection).toBeNull();
    expect(explanation.gap_claims).toEqual([]);
    expect(explanation.counterfactuals).toEqual([]);
    expect(issueCodes(explanation.issues)).toContain("memory_verification_failed");
  });

  it("fails closed without an authoritative report confidence block", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    await store.append(entryInput("gap-1", {
      kind: "gap",
      status: "validated",
      evidence_refs: [ref],
      gap: gapLink(),
    }));

    const explanation = await buildScoreExplanation(root, { report: "not-an-object", generatedAt: NOW });

    expect(explanation.status).toBe("unavailable");
    expect(explanation.score_projection).toBeNull();
    expect(explanation.gap_claims).toEqual([]);
    expect(explanation.counterfactuals).toEqual([]);
    expect(issueCodes(explanation.issues)).toContain("invalid_report");
    expect(explanation.authority.score).toBe(false);
  });
});
