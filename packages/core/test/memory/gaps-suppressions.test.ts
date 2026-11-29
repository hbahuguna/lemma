import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  GAPS_SUPPRESSIONS_LEDGER_SCHEMA_VERSION,
  EvidenceStore,
  MemoryValidationError,
  SuppressionStore,
  TestMemoryStore,
  TestSuppressionLinkV1Schema,
  buildGapsSuppressionsLedger,
  inspectMemorySync,
  type MemoryRefV1Schema,
  type TestMemoryEntryInput,
} from "../../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-gaps-suppressions";
const NOW = "2026-11-29T00:00:00.000Z";
const FUTURE = "2026-12-29T00:00:00.000Z";
const PAST = "2026-10-29T00:00:00.000Z";
const SECRET = 'api_key = "fake-memory-api-key-1234567890"';
const tempRoots: string[] = [];

type MemoryRefInput = z.input<typeof MemoryRefV1Schema>;

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-gaps-suppressions-"));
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

async function makeEvidence(root: string): Promise<MemoryRefInput> {
  const evidence = new EvidenceStore(root, RUN_ID);
  await evidence.init();
  const rel = await evidence.saveText("fact", "synthetic gap evidence", "text", "fixture", "check-1");
  const manifest = await evidence.finalize();
  const records = manifest.evidence as Array<{ path: string; sha256: string }>;
  const record = records.find((item) => item.path === rel);
  if (!record) throw new Error("evidence was not recorded");
  return { path: rel, sha256: String(record.sha256) };
}

function issueCodes(issues: Array<{ code: string }>): string[] {
  return issues.map((issue) => issue.code);
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-236 gap and suppression ledgers", () => {
  it("builds a deterministic ledger for evidence-backed gaps and suppressions", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    await store.append(entryInput("gap-1", {
      kind: "gap",
      status: "validated",
      evidence_refs: [ref],
      gap: {
        reason: "skipped",
        owner: "alice",
        detail: "Browser runner unavailable",
        unblock_action: "Install the browser runner and rerun the check",
        check_id: "check-browser",
      },
    }));
    await store.append(entryInput("suppression-1", {
      kind: "suppression",
      status: "validated",
      evidence_refs: [ref],
      suppression: {
        fingerprint: "fp-1",
        owner: "bob",
        reason: "Known flaky selector",
        evidence_paths: [ref.path],
        expires_at: FUTURE,
        invalidation_triggers: ["selector-drift"],
      },
    }));

    const first = await buildGapsSuppressionsLedger(root, {
      now: NOW,
      generatedAt: NOW,
      includeLegacySuppressions: false,
    });
    const second = await buildGapsSuppressionsLedger(root, {
      now: NOW,
      generatedAt: NOW,
      includeLegacySuppressions: false,
    });

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.schema_version).toBe(GAPS_SUPPRESSIONS_LEDGER_SCHEMA_VERSION);
    expect(first.generated_at).toBe(NOW);
    expect(first.now).toBe(NOW);
    expect(first.entry_count).toBe(2);
    expect(first.gap_count).toBe(1);
    expect(first.suppression_count).toBe(1);
    expect(first.issues).toEqual([]);
    expect(first.gaps[0]).toMatchObject({
      entry_id: "gap-1",
      reason: "skipped",
      owner: "alice",
      check_id: "check-browser",
      counts_as_pass: false,
      validated: true,
    });
    expect(first.suppressions[0]).toMatchObject({
      fingerprint: "fp-1",
      status: "active",
      severity_override_allowed: false,
      validated: true,
      source: "memory",
    });
    expect(JSON.stringify(first)).not.toContain('"score"');
    expect(JSON.stringify(first)).not.toContain('"gate"');
  });

  it("keeps every gap reason visible and never counts a gap as a pass", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const reasons = ["blocked", "skipped", "errored", "refused"] as const;
    for (const [index, reason] of reasons.entries()) {
      await store.append(entryInput(`gap-${index}`, {
        kind: "gap",
        gap: {
          reason,
          owner: "owner",
          detail: "Synthetic gap",
          unblock_action: "Synthetic unblock action",
          check_id: null,
        },
      }));
    }

    const ledger = await buildGapsSuppressionsLedger(root, {
      now: NOW,
      includeLegacySuppressions: false,
    });
    expect(ledger.gap_count).toBe(4);
    expect(new Set(ledger.gaps.map((gap) => gap.reason))).toEqual(new Set(reasons));
    expect(ledger.gaps.every((gap) => gap.counts_as_pass === false && !gap.validated)).toBe(true);
    expect(issueCodes(ledger.issues)).toEqual(expect.arrayContaining([
      "gap_not_validated", "gap_not_validated", "gap_not_validated", "gap_not_validated",
    ]));
  });

  it("classifies active, expired, invalidated, and missing-evidence suppressions", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    const suppression = (fingerprint: string, expiresAt: string | null, triggers: string[]) => ({
      fingerprint,
      owner: "owner",
      reason: "Synthetic suppression",
      evidence_paths: [ref.path],
      expires_at: expiresAt,
      invalidation_triggers: triggers,
    });

    await store.append(entryInput("suppression-active", {
      kind: "suppression", status: "validated", evidence_refs: [ref],
      suppression: suppression("fp-active", FUTURE, []),
    }));
    await store.append(entryInput("suppression-expired", {
      kind: "suppression", status: "validated", evidence_refs: [ref],
      suppression: suppression("fp-expired", PAST, []),
    }));
    await store.append(entryInput("suppression-invalidated", {
      kind: "suppression", status: "validated", evidence_refs: [ref],
      suppression: suppression("fp-invalidated", FUTURE, ["selector-drift"]),
    }));
    await store.append(entryInput("suppression-missing", {
      kind: "suppression",
      suppression: {
        ...suppression("fp-missing", FUTURE, []),
        evidence_paths: ["missing-evidence"],
      },
    }));

    const ledger = await buildGapsSuppressionsLedger(root, {
      now: NOW,
      observedInvalidationTriggers: ["selector-drift"],
      includeLegacySuppressions: false,
    });
    const byFingerprint = new Map(ledger.suppressions.map((record) => [record.fingerprint, record]));
    expect(byFingerprint.get("fp-active")).toMatchObject({ status: "active", validated: true });
    expect(byFingerprint.get("fp-expired")).toMatchObject({ status: "expired", validated: false });
    expect(byFingerprint.get("fp-invalidated")).toMatchObject({ status: "invalidated", validated: false });
    expect(byFingerprint.get("fp-missing")).toMatchObject({ status: "missing_evidence", validated: false });
    expect(issueCodes(ledger.issues)).toEqual(expect.arrayContaining([
      "expired", "invalidated", "missing_evidence", "suppression_not_validated",
    ]));
  });

  it("reads LEM-069 suppressions as a legacy source without mutating them", async () => {
    const root = await makeRoot();
    const legacy = new SuppressionStore(root);
    await legacy.add("legacy-fp", "carol", "Legacy reason", "ticket-1", FUTURE, NOW);
    const pathToStore = path.join(root, ".lemma/suppressions.json");
    const before = await readFile(pathToStore, "utf8");

    const ledger = await buildGapsSuppressionsLedger(root, {
      now: NOW,
      generatedAt: NOW,
      includeLegacySuppressions: true,
    });
    expect(await readFile(pathToStore, "utf8")).toBe(before);
    expect(ledger.suppressions).toHaveLength(1);
    expect(ledger.suppressions[0]).toMatchObject({
      fingerprint: "legacy-fp",
      owner: "carol",
      reason: "Legacy reason",
      status: "active",
      severity_override_allowed: false,
      validated: false,
      source: "legacy",
    });
    expect(issueCodes(ledger.issues)).toEqual(expect.arrayContaining(["legacy_incomplete", "missing_evidence"]));
  });

  it("redacts gap and suppression free text before hashing and persistence", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    const ref = await makeEvidence(root);
    await store.append(entryInput("gap-secret", {
      kind: "gap",
      gap: {
        reason: "blocked",
        owner: SECRET,
        detail: SECRET,
        unblock_action: SECRET,
        check_id: SECRET,
      },
    }));
    await store.append(entryInput("suppression-secret", {
      kind: "suppression",
      evidence_refs: [ref],
      suppression: {
        fingerprint: "fp-secret",
        owner: SECRET,
        reason: SECRET,
        evidence_paths: [ref.path],
        expires_at: FUTURE,
        invalidation_triggers: [SECRET],
      },
    }));

    const stored = await readFile(path.join(root, ".lemma/memory/entries.ndjson"), "utf8");
    expect(stored).not.toContain(SECRET);
    const ledger = await buildGapsSuppressionsLedger(root, {
      now: NOW,
      includeLegacySuppressions: false,
    });
    expect(JSON.stringify(ledger)).not.toContain(SECRET);
    expect(ledger.gaps[0]?.validated).toBe(false);
    expect(ledger.suppressions[0]?.validated).toBe(false);
  });

  it("rejects invalid suppression links and tampered memory, and keeps legacy entries valid", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => NOW });
    await store.append(entryInput("plain-1"));
    await store.append(entryInput("suppression-missing", {
      kind: "suppression",
      suppression: {
        fingerprint: "fp-missing",
        owner: "owner",
        reason: "Missing evidence",
        evidence_paths: ["missing-evidence"],
        expires_at: FUTURE,
        invalidation_triggers: [],
      },
    }));

    expect(TestSuppressionLinkV1Schema.safeParse({
      fingerprint: "fp-invalid",
      owner: "owner",
      reason: "No expiry or trigger",
      evidence_paths: ["missing-evidence"],
      expires_at: null,
      invalidation_triggers: [],
    }).success).toBe(false);

    const verification = inspectMemorySync(root);
    expect(verification.ok).toBe(true);
    const ledger = await buildGapsSuppressionsLedger(root, {
      now: NOW,
      includeLegacySuppressions: false,
    });
    expect(ledger.gaps).toEqual([]);
    expect(ledger.suppressions[0]).toMatchObject({ status: "missing_evidence", validated: false });
    expect(issueCodes(ledger.issues)).toEqual(expect.arrayContaining([
      "missing_evidence", "suppression_not_validated",
    ]));

    const logPath = path.join(root, ".lemma/memory/entries.ndjson");
    const raw = await readFile(logPath, "utf8");
    await writeFile(logPath, `${raw.slice(0, -2)}X}\n`, "utf8");
    await expect(buildGapsSuppressionsLedger(root, { now: NOW })).rejects.toThrow(MemoryValidationError);
  });
});
