import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EvidenceStore,
  digestMemorySync,
  inspectMemorySync,
  type MemoryScopeContext,
} from "@testradius/core";

import {
  buildBrowserCheckpointLedger,
  buildBrowserResumePlan,
  recordBrowserCheckpoint,
} from "../src/checkpoint-ledger.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-browser-ledger";
const SEED = "browser-seed-1";
const CLOCK = "2026-11-29T00:00:00.000Z";
const LATER = "2026-11-29T00:01:00.000Z";
const REGISTRY_FINGERPRINT = "b".repeat(64);
const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
  registry_fingerprint: REGISTRY_FINGERPRINT,
};
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-checkpoint-ledger-"));
  tempRoots.push(root);
  return root;
}

async function makeEvidence(root: string, runId = RUN_ID): Promise<{ path: string; sha256: string }> {
  const store = new EvidenceStore(root, runId);
  await store.init();
  const rel = await store.saveText("checkpoint", "synthetic browser checkpoint evidence", "text", "checkpoint fixture", "browser-check");
  const manifest = await store.finalize();
  const match = manifest.evidence.find((item) => item.path === rel);
  if (!match) throw new Error("evidence was not recorded");
  return { path: rel, sha256: match.sha256 };
}

function checkpointEntries(root: string) {
  const verification = inspectMemorySync(root);
  if (!verification.ok) throw new Error("memory verification failed");
  const latest = new Map<string, (typeof verification.records)[number]["entry"]>();
  for (const record of verification.records) latest.set(record.entry.id, record.entry);
  return [...latest.values()].filter((entry) => entry.kind === "checkpoint");
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-243 browser checkpoint/resume ledger", () => {
  it("promotes completed checkpoints only with verified evidence and keeps secrets out of the ledger", async () => {
    const root = await makeRoot();
    const evidence = await makeEvidence(root);
    const before = digestMemorySync(root);

    const record = await recordBrowserCheckpoint(root, {
      runId: RUN_ID,
      route: "https://example.test/checkout?token=fake-secret-99887766",
      viewport: "1440x900",
      status: "completed",
      seed: SEED,
      scope,
      evidenceRefs: [evidence],
      detail: "Authorization: Bearer fake-secret-99887766",
      generatedAt: CLOCK,
    });

    expect(record.entry.status).toBe("validated");
    expect(record.entry.checkpoint?.route_key).toBe("/checkout");
    expect(record.entry.checkpoint?.viewport_key).toBe("1440x900");
    expect(record.entry.checkpoint?.detail).not.toContain("fake-secret-99887766");
    expect(digestMemorySync(root)).not.toBe(before);

    const ledger = buildBrowserCheckpointLedger(root, { runId: RUN_ID, generatedAt: CLOCK });
    expect(ledger.schema_version).toBe("lemma.browser-checkpoint-ledger/v1");
    expect(ledger.run_status).toBe("completed");
    expect(ledger.issues).toEqual([]);
    expect(ledger.routes).toHaveLength(1);
    expect(ledger.routes[0]).toMatchObject({
      route_key: "/checkout",
      viewport_key: "1440x900",
      status: "completed",
      counts_as_pass: true,
    });
    expect(JSON.stringify(ledger)).not.toContain("fake-secret-99887766");
    expect(JSON.stringify(ledger)).not.toContain("token=");
  });

  it("marks interrupted and not-started checkpoints as gaps and resumes only pending work", async () => {
    const root = await makeRoot();
    const evidence = await makeEvidence(root);
    await recordBrowserCheckpoint(root, {
      runId: RUN_ID,
      route: "https://example.test/checkout",
      viewport: "desktop",
      status: "completed",
      seed: SEED,
      scope,
      evidenceRefs: [evidence],
      generatedAt: CLOCK,
    });
    await recordBrowserCheckpoint(root, {
      runId: RUN_ID,
      route: "https://example.test/checkout",
      viewport: "mobile",
      status: "interrupted",
      seed: SEED,
      scope,
      generatedAt: CLOCK,
    });
    await recordBrowserCheckpoint(root, {
      runId: RUN_ID,
      route: "https://example.test/settings",
      viewport: "desktop",
      status: "not_started",
      seed: SEED,
      scope,
      generatedAt: CLOCK,
    });

    const entries = checkpointEntries(root);
    expect(entries.filter((entry) => entry.status !== "validated")).toHaveLength(2);
    expect(entries.filter((entry) => entry.status !== "validated").flatMap((entry) => entry.evidence_refs)).toEqual([]);

    const ledger = buildBrowserCheckpointLedger(root, { runId: RUN_ID, generatedAt: CLOCK });
    expect(ledger.run_status).toBe("interrupted");
    expect(ledger.routes.map((route) => [route.route_key, route.viewport_key, route.counts_as_pass])).toEqual([
      ["/checkout", "desktop", true],
      ["/checkout", "mobile", false],
      ["/settings", "desktop", false],
    ]);

    const plan = buildBrowserResumePlan(root, { runId: RUN_ID, seed: SEED, scope, generatedAt: CLOCK });
    expect(plan.resume).toBe(true);
    expect(plan.reason).toBe("ready");
    expect(plan.completed).toEqual([{ route_key: "/checkout", viewport_key: "desktop" }]);
    expect(plan.pending).toEqual([
      { route_key: "/checkout", viewport_key: "mobile" },
      { route_key: "/settings", viewport_key: "desktop" },
    ]);
  });

  it("never resumes halted runs or changed seed/scope contexts", async () => {
    const haltedRoot = await makeRoot();
    await recordBrowserCheckpoint(haltedRoot, {
      runId: RUN_ID,
      route: "https://example.test/checkout",
      viewport: "desktop",
      status: "halted",
      seed: SEED,
      scope,
      generatedAt: CLOCK,
    });
    const haltedLedger = buildBrowserCheckpointLedger(haltedRoot, { runId: RUN_ID, generatedAt: CLOCK });
    expect(haltedLedger.run_status).toBe("halted");
    const haltedPlan = buildBrowserResumePlan(haltedRoot, { runId: RUN_ID, seed: SEED, scope, generatedAt: CLOCK });
    expect(haltedPlan).toMatchObject({ resume: false, reason: "halted" });

    const mismatchRoot = await makeRoot();
    const evidence = await makeEvidence(mismatchRoot);
    await recordBrowserCheckpoint(mismatchRoot, {
      runId: RUN_ID,
      route: "https://example.test/checkout",
      viewport: "desktop",
      status: "completed",
      seed: SEED,
      scope,
      evidenceRefs: [evidence],
      generatedAt: CLOCK,
    });
    const seedPlan = buildBrowserResumePlan(mismatchRoot, {
      runId: RUN_ID,
      seed: "different-seed",
      scope,
      generatedAt: CLOCK,
    });
    expect(seedPlan).toMatchObject({ resume: false, reason: "context_mismatch" });
    const scopePlan = buildBrowserResumePlan(mismatchRoot, {
      runId: RUN_ID,
      seed: SEED,
      scope: { ...scope, build_sha: "different-build" },
      generatedAt: CLOCK,
    });
    expect(scopePlan).toMatchObject({ resume: false, reason: "context_mismatch" });

    await recordBrowserCheckpoint(mismatchRoot, {
      runId: RUN_ID,
      route: "https://example.test/settings",
      viewport: "desktop",
      status: "interrupted",
      seed: "different-seed",
      scope,
      generatedAt: LATER,
    });
    const mixedSeedPlan = buildBrowserResumePlan(mismatchRoot, {
      runId: RUN_ID,
      seed: SEED,
      scope,
      generatedAt: LATER,
    });
    expect(mixedSeedPlan).toMatchObject({ resume: false, reason: "context_mismatch" });
  });

  it("flags tampered evidence and conflicting checkpoint states instead of treating them as passes", async () => {
    const root = await makeRoot();
    const evidence = await makeEvidence(root);
    await recordBrowserCheckpoint(root, {
      runId: RUN_ID,
      route: "https://example.test/checkout",
      viewport: "desktop",
      status: "completed",
      seed: SEED,
      scope,
      evidenceRefs: [evidence],
      generatedAt: CLOCK,
    });

    await writeFile(path.join(root, evidence.path), "tampered evidence", "utf8");
    const tampered = buildBrowserCheckpointLedger(root, { runId: RUN_ID, generatedAt: CLOCK });
    expect(tampered.issues.map((item) => item.code)).toContain("evidence_verification_failed");
    expect(tampered.routes[0]?.counts_as_pass).toBe(false);

    const conflictRoot = await makeRoot();
    const conflictEvidence = await makeEvidence(conflictRoot);
    await recordBrowserCheckpoint(conflictRoot, {
      runId: RUN_ID,
      route: "https://example.test/checkout",
      viewport: "desktop",
      status: "completed",
      seed: SEED,
      scope,
      evidenceRefs: [conflictEvidence],
      generatedAt: CLOCK,
    });
    await recordBrowserCheckpoint(conflictRoot, {
      runId: RUN_ID,
      route: "https://example.test/checkout",
      viewport: "desktop",
      status: "interrupted",
      seed: SEED,
      scope,
      generatedAt: LATER,
    });
    const conflictLedger = buildBrowserCheckpointLedger(conflictRoot, { runId: RUN_ID, generatedAt: LATER });
    expect(conflictLedger.issues.map((item) => item.code)).toContain("conflicting_checkpoint");
    expect(conflictLedger.routes[0]?.status).toBe("interrupted");
    expect(conflictLedger.routes[0]?.counts_as_pass).toBe(false);
    const conflictPlan = buildBrowserResumePlan(conflictRoot, {
      runId: RUN_ID,
      seed: SEED,
      scope,
      generatedAt: LATER,
    });
    expect(conflictPlan.pending).toEqual([{ route_key: "/checkout", viewport_key: "desktop" }]);
  });

  it("rejects completed checkpoints that claim a pass without evidence", async () => {
    const root = await makeRoot();
    await expect(recordBrowserCheckpoint(root, {
      runId: RUN_ID,
      route: "https://example.test/checkout",
      viewport: "desktop",
      status: "completed",
      seed: SEED,
      scope,
      generatedAt: CLOCK,
    })).rejects.toMatchObject({
      name: "MemoryValidationError",
      errorCode: "memory_validation",
    });
    expect(checkpointEntries(root)).toEqual([]);
  });
});
