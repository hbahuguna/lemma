import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  BROWSER_TRACE_FACTS_SCHEMA_VERSION,
  BROWSER_TRACE_REPLAY_SCHEMA_VERSION,
  buildJsonSchemas,
  EvidenceStore,
} from "@testradius/core";
import { afterEach, describe, expect, it } from "vitest";

import { BROWSER_SESSION_MARKER_FILE, writeBrowserSessionMarker } from "../src/session-cleanup.js";
import { buildBrowserTraceFacts, replayBrowserTrace } from "../src/trace-replay.js";

const CLOCK = "2026-11-30T00:00:00.000Z";
const RUN_ID = "20261130T000000Z-trace-replay";
const SIGNING_KEY = "lem-246-test-signing-key";
const SECRET = "fake-trace-secret-246";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const tempRoots: string[] = [];

function factsInput(overrides: Record<string, unknown> = {}) {
  return {
    run_id: RUN_ID,
    seed_digest: SHA_A,
    scope_digest: SHA_B,
    viewport_digest: SHA_C,
    steps: [
      {
        step_id: "goto-checkout",
        action: "goto",
        target: `https://example.test/checkout?token=${SECRET}`,
        outcome: { status: "passed", note: `Authorization: Bearer ${SECRET}` },
      },
      {
        step_id: "click-pay",
        action: "click",
        target: "#pay",
        outcome: { status: "passed" },
      },
    ],
    ...overrides,
  };
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-trace-replay-"));
  tempRoots.push(root);
  return root;
}

async function makeEvidence(root: string, recorded: ReturnType<typeof buildBrowserTraceFacts>): Promise<string> {
  const evidenceDir = path.join(root, ".lemma", "evidence", RUN_ID);
  const store = new EvidenceStore(root, RUN_ID, { signingKey: SIGNING_KEY });
  await store.init();
  await store.saveJson("browser-trace", recorded, "browser_trace", "recorded browser trace facts", "browser.trace");
  await store.finalize({ run_id: RUN_ID });
  return evidenceDir;
}

async function makeProfile(root: string, runId = RUN_ID): Promise<string> {
  const profileDir = path.join(root, "lemma-cdp-session-trace");
  await mkdir(profileDir, { recursive: true });
  await writeBrowserSessionMarker(profileDir, {
    run_id: runId,
    session_id: "cdp-4242",
    pid: 4242,
    seed_digest: SHA_A,
    scope_digest: SHA_B,
  }, { now: () => CLOCK });
  return profileDir;
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-246 browser trace replay", () => {
  it("replays equal redacted facts from verified evidence without leaking raw trace values", async () => {
    const root = await makeRoot();
    const recorded = buildBrowserTraceFacts(factsInput());
    const replayed = buildBrowserTraceFacts(factsInput());
    const evidenceDir = await makeEvidence(root, recorded);
    const profileDir = await makeProfile(root);

    expect(JSON.stringify(recorded)).not.toContain(SECRET);
    expect(JSON.stringify(recorded)).not.toContain("example.test/checkout");
    expect(recorded.schema_version).toBe(BROWSER_TRACE_FACTS_SCHEMA_VERSION);

    const result = await replayBrowserTrace({
      recorded,
      replayed,
      evidenceDir,
      root,
      signingKey: SIGNING_KEY,
      generatedAt: CLOCK,
      profileDir,
      runStatus: "completed",
      resumeAllowed: true,
    });

    expect(result.schema_version).toBe(BROWSER_TRACE_REPLAY_SCHEMA_VERSION);
    expect(result.ok).toBe(true);
    expect(result.equal).toBe(true);
    expect(result.outcome).toBe("equal");
    expect(result.evidence).toMatchObject({ verified: true, tampered: false });
    expect(result.profile).toMatchObject({ marker_status: "ok", run_id_match: true, removed: false, resurrection_attempted: false });
    expect(result.steps).toMatchObject({ recorded: 2, replayed: 2, matched: 2, gaps: 0 });
    expect(result.coverage).toMatchObject({ compared: 2, gaps: 0, counts_as_pass: false });
    expect(result.authority).toEqual({
      score: false,
      gate: false,
      finding: false,
      decision: false,
      evidence: false,
      resume: false,
      browser_launch: false,
      profile_write: false,
    });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain("example.test");
  });

  it("reports field-level drift for seed, viewport, actions, and added steps", async () => {
    const root = await makeRoot();
    const recorded = buildBrowserTraceFacts(factsInput());
    const replayed = buildBrowserTraceFacts(factsInput({
      seed_digest: SHA_B,
      viewport_digest: SHA_A,
      steps: [
        {
          step_id: "goto-checkout",
          action: "navigate",
          target: `https://example.test/checkout?token=${SECRET}`,
          outcome: { status: "passed", note: `Authorization: Bearer ${SECRET}` },
        },
        { step_id: "click-pay", action: "click", target: "#pay", outcome: { status: "passed" } },
        { step_id: "extra-step", action: "wait", target: "#done", outcome: { status: "passed" } },
      ],
    }));
    const evidenceDir = await makeEvidence(root, recorded);
    const profileDir = await makeProfile(root);

    const result = await replayBrowserTrace({
      recorded,
      replayed,
      evidenceDir,
      root,
      signingKey: SIGNING_KEY,
      generatedAt: CLOCK,
      profileDir,
      runStatus: "completed",
      resumeAllowed: true,
    });

    expect(result.ok).toBe(false);
    expect(result.equal).toBe(false);
    expect(result.outcome).toBe("drift");
    expect(result.diffs.map((diff) => diff.reason)).toEqual(expect.arrayContaining([
      "seed_drift",
      "viewport_drift",
      "trace_drift",
      "action_drift",
      "step_added",
    ]));
    expect(result.diffs.some((diff) => diff.path.startsWith("steps[") && diff.recorded_digest !== null)).toBe(true);
    expect(result.coverage.counts_as_pass).toBe(false);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("detects tampered evidence before treating a replay as equal", async () => {
    const root = await makeRoot();
    const recorded = buildBrowserTraceFacts(factsInput());
    const evidenceDir = await makeEvidence(root, recorded);
    const profileDir = await makeProfile(root);
    await writeFile(path.join(evidenceDir, "browser-trace.json"), "tampered\n", "utf8");

    const result = await replayBrowserTrace({
      recorded,
      replayed: buildBrowserTraceFacts(factsInput()),
      evidenceDir,
      root,
      signingKey: SIGNING_KEY,
      generatedAt: CLOCK,
      profileDir,
    });

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("tampered");
    expect(result.evidence.tampered).toBe(true);
    expect(result.diffs).toEqual([expect.objectContaining({ path: "evidence.manifest", reason: "hash_mismatch" })]);
    expect(result.coverage.counts_as_pass).toBe(false);
  });

  it("keeps removed, tampered, and halted profiles as gaps without resurrection or resume", async () => {
    const root = await makeRoot();
    const recorded = buildBrowserTraceFacts(factsInput());
    const replayed = buildBrowserTraceFacts(factsInput());
    const evidenceDir = await makeEvidence(root, recorded);
    const missingProfile = path.join(root, "lemma-cdp-session-removed");

    const removed = await replayBrowserTrace({
      recorded,
      replayed,
      evidenceDir,
      root,
      signingKey: SIGNING_KEY,
      generatedAt: CLOCK,
      profileDir: missingProfile,
    });
    expect(removed.outcome).toBe("missing");
    expect(removed.diffs.map((diff) => diff.reason)).toContain("profile_missing");
    expect(removed.profile).toMatchObject({ removed: true, resurrection_attempted: false });
    expect(existsSync(missingProfile)).toBe(false);

    const tamperedProfile = await makeProfile(root);
    const markerPath = path.join(tamperedProfile, BROWSER_SESSION_MARKER_FILE);
    const marker = JSON.parse(await readFile(markerPath, "utf8")) as Record<string, unknown>;
    marker.pid = 9999;
    await writeFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`, "utf8");
    const markerBefore = await readFile(markerPath, "utf8");

    const tampered = await replayBrowserTrace({
      recorded,
      replayed,
      evidenceDir,
      root,
      signingKey: SIGNING_KEY,
      generatedAt: CLOCK,
      profileDir: tamperedProfile,
    });
    expect(tampered.outcome).toBe("tampered");
    expect(tampered.diffs.map((diff) => diff.reason)).toContain("profile_tampered");
    expect(await readFile(markerPath, "utf8")).toBe(markerBefore);

    const haltedProfile = await makeProfile(root);
    const halted = await replayBrowserTrace({
      recorded,
      replayed,
      evidenceDir,
      root,
      signingKey: SIGNING_KEY,
      generatedAt: CLOCK,
      profileDir: haltedProfile,
      runStatus: "halted",
      resumeAllowed: false,
    });
    expect(halted.outcome).toBe("ambiguous");
    expect(halted.diffs.map((diff) => diff.reason)).toEqual(expect.arrayContaining(["halted_run", "resume_not_allowed"]));
    expect(halted.authority.resume).toBe(false);
  });

  it("publishes generated browser trace schemas", async () => {
    const schemas = buildJsonSchemas();
    const expected = [
      "schemas/browser/browser-trace-facts.v1.schema.json",
      "schemas/browser/browser-trace-replay.v1.schema.json",
    ];
    expect(Object.keys(schemas)).toEqual(expect.arrayContaining(expected));
    for (const rel of expected) {
      const text = await readFile(path.join(process.cwd(), rel), "utf8");
      expect(text.length).toBeGreaterThan(0);
    }
  });
});
