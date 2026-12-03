import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  BROWSER_CHECKPOINT_LEDGER_SCHEMA_VERSION,
  BROWSER_PROFILE_CLEANUP_SCHEMA_VERSION,
  BROWSER_PROFILE_STALENESS_SCHEMA_VERSION,
  BROWSER_SESSION_SCHEMA_VERSION,
  BrowserCheckpointLedgerV1Schema,
  buildJsonSchemas,
  type BrowserCheckpointLedgerV1,
} from "@testradius/core";
import { afterEach, describe, expect, it } from "vitest";

import {
  BROWSER_SESSION_MARKER_FILE,
  cleanupStaleBrowserProfiles,
  closeCdpSessionResources,
  detectStaleBrowserProfiles,
  readBrowserSessionMarker,
  writeBrowserSessionMarker,
  type BrowserSessionCleanupDeps,
} from "../src/session-cleanup.js";

const CLOCK = "2026-11-30T00:00:00.000Z";
const SECRET = "fake-secret-token-99887766";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const RUN_ACTIVE = "20261130T000000Z-active";
const RUN_HALTED = "20261130T000000Z-halted";
const RUN_UNKNOWN = "20261130T000000Z-unknown";
const tempRoots: string[] = [];

function sha(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function makeProfileRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-cdp-cleanup-"));
  tempRoots.push(root);
  return root;
}

async function makeProfile(root: string, name: string): Promise<string> {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  return dir;
}

function fixedDeps(overrides: BrowserSessionCleanupDeps = {}): BrowserSessionCleanupDeps {
  return { now: () => CLOCK, ...overrides };
}

function ledgerFor(runId: string, runStatus: BrowserCheckpointLedgerV1["run_status"]): BrowserCheckpointLedgerV1 {
  return BrowserCheckpointLedgerV1Schema.parse({
    schema_version: BROWSER_CHECKPOINT_LEDGER_SCHEMA_VERSION,
    generated_at: CLOCK,
    run_id: runId,
    run_status: runStatus,
    seed_digest: SHA_A,
    scope: {
      root_hash: SHA_A,
      target: "https://example.test/",
      build_sha: null,
      viewport: null,
      persona: null,
      registry_fingerprint: SHA_B,
    },
    checkpoint_digest: SHA_B,
    routes: [],
    issues: [],
  });
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-245 CDP session cleanup contracts", () => {
  it("writes redacted, digest-verified session markers and rejects tampering", async () => {
    const root = await makeProfileRoot();
    const dir = await makeProfile(root, `lemma-cdp-session-${RUN_ACTIVE}`);
    const marker = await writeBrowserSessionMarker(dir, {
      run_id: `${RUN_ACTIVE}?token=${SECRET}`,
      session_id: `cdp-${SECRET}`,
      pid: 4242,
      seed_digest: SHA_A,
      scope_digest: SHA_B,
    }, fixedDeps());

    expect(marker.status).toBe("active");
    expect(marker.run_id).not.toContain(SECRET);
    expect(marker.session_id).not.toContain(SECRET);
    expect(marker.created_at).toBe(CLOCK);

    const raw = await readFile(path.join(dir, BROWSER_SESSION_MARKER_FILE), "utf8");
    expect(raw).not.toContain(SECRET);
    expect(await readBrowserSessionMarker(dir)).toMatchObject({ status: "ok" });

    const tampered = JSON.parse(raw) as Record<string, unknown>;
    tampered.pid = 9999;
    await writeFile(path.join(dir, BROWSER_SESSION_MARKER_FILE), `${JSON.stringify(tampered, null, 2)}\n`, "utf8");
    expect(await readBrowserSessionMarker(dir)).toEqual({ status: "tampered", marker: null });
  });

  it("confirms process exit before removing an owned profile and preserves live processes", async () => {
    const root = await makeProfileRoot();
    const dir = await makeProfile(root, `lemma-cdp-session-${RUN_ACTIVE}`);
    await writeBrowserSessionMarker(dir, {
      run_id: RUN_ACTIVE,
      session_id: "cdp-4242",
      pid: 4242,
      seed_digest: SHA_A,
      scope_digest: SHA_B,
    }, fixedDeps());

    const alive = [true, true, false];
    const signals: string[] = [];
    const waits: number[] = [];
    const removed: string[] = [];
    const result = await closeCdpSessionResources({
      profileDir: dir,
      pid: 4242,
      closeTransport: () => undefined,
      deps: fixedDeps({
        isAlive: () => alive.shift() ?? false,
        terminate: (_pid, signal) => { signals.push(signal); return true; },
        wait: (ms) => { waits.push(ms); return Promise.resolve(); },
        removeProfileDir: (target) => { removed.push(target); return Promise.resolve(); },
      }),
    });

    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(waits).toEqual([80, 120]);
    expect(result).toEqual({ confirmed: true, removed: true });
    expect(removed).toEqual([dir]);

    const liveDir = await makeProfile(root, `lemma-cdp-session-live`);
    await writeBrowserSessionMarker(liveDir, {
      run_id: RUN_ACTIVE,
      session_id: "cdp-4343",
      pid: 4343,
      seed_digest: SHA_A,
      scope_digest: SHA_B,
    }, fixedDeps());
    const liveRemoved: string[] = [];
    const liveResult = await closeCdpSessionResources({
      profileDir: liveDir,
      pid: 4343,
      closeTransport: () => undefined,
      deps: fixedDeps({
        isAlive: () => true,
        terminate: () => true,
        wait: () => Promise.resolve(),
        removeProfileDir: (target) => { liveRemoved.push(target); return Promise.resolve(); },
      }),
    });
    expect(liveResult).toEqual({ confirmed: false, removed: false });
    expect(liveRemoved).toEqual([]);
    expect(await readBrowserSessionMarker(liveDir)).toMatchObject({ status: "ok", marker: { status: "failed" } });
  });

  it("detects stale profiles from the ledger and removes only confirmed stale dirs", async () => {
    const root = await makeProfileRoot();
    const activeDir = await makeProfile(root, `lemma-cdp-session-${RUN_ACTIVE}`);
    const haltedDir = await makeProfile(root, `lemma-cdp-session-${RUN_HALTED}`);
    const unknownDir = await makeProfile(root, `lemma-cdp-session-${RUN_UNKNOWN}`);
    const tamperedDir = await makeProfile(root, "lemma-cdp-session-tampered");
    await makeProfile(root, "not-a-browser-profile");

    for (const [dir, runId, pid] of [
      [activeDir, RUN_ACTIVE, 9000],
      [haltedDir, RUN_HALTED, 9001],
      [unknownDir, RUN_UNKNOWN, 9002],
      [tamperedDir, RUN_HALTED, 9003],
    ] as const) {
      await writeBrowserSessionMarker(dir, {
        run_id: runId,
        session_id: `cdp-${pid}`,
        pid,
        seed_digest: SHA_A,
        scope_digest: SHA_B,
      }, fixedDeps());
    }
    const raw = await readFile(path.join(tamperedDir, BROWSER_SESSION_MARKER_FILE), "utf8");
    const bad = JSON.parse(raw) as Record<string, unknown>;
    bad.scope_digest = SHA_A;
    await writeFile(path.join(tamperedDir, BROWSER_SESSION_MARKER_FILE), `${JSON.stringify(bad, null, 2)}\n`, "utf8");

    const deps = fixedDeps({ isAlive: (pid) => pid === 9000 });
    const staleness = await detectStaleBrowserProfiles(root, {
      generatedAt: CLOCK,
      ledger: ledgerFor(RUN_HALTED, "halted"),
      deps,
    });
    expect(staleness.scanned).toBe(4);
    expect(staleness.entries.map((entry) => [entry.profile_name, entry.disposition, entry.reason])).toEqual([
      [path.basename(activeDir), "active", "active_process"],
      [path.basename(haltedDir), "stale", "halted_run"],
      [path.basename(unknownDir), "ambiguous", "unknown_run"],
      [path.basename(tamperedDir), "ambiguous", "tampered_marker"],
    ]);
    expect(staleness.entries.every((entry) => entry.counts_as_pass === false)).toBe(true);

    const cleanup = await cleanupStaleBrowserProfiles(root, {
      generatedAt: CLOCK,
      ledger: ledgerFor(RUN_HALTED, "halted"),
      deps,
    });
    expect(cleanup.schema_version).toBe(BROWSER_PROFILE_CLEANUP_SCHEMA_VERSION);
    expect(cleanup.removed.map((entry) => [entry.action, entry.profile_name])).toEqual([["removed", path.basename(haltedDir)]]);
    expect(cleanup.preserved.map((entry) => [entry.action, entry.profile_name])).toEqual([["preserved", path.basename(activeDir)]]);
    expect(cleanup.skipped.map((entry) => [entry.action, entry.reason])).toEqual([
      ["skipped", "unknown_run"],
      ["skipped", "tampered_marker"],
    ]);
    expect(JSON.stringify(cleanup)).not.toContain(SECRET);
    await expect(readFile(path.join(haltedDir, BROWSER_SESSION_MARKER_FILE), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(activeDir, BROWSER_SESSION_MARKER_FILE), "utf8")).toContain(BROWSER_SESSION_SCHEMA_VERSION);
  });

  it("publishes generated JSON Schemas for session and cleanup contracts", async () => {
    const schemas = buildJsonSchemas();
    const expected = [
      "schemas/memory/browser-session.v1.schema.json",
      "schemas/memory/browser-profile-staleness.v1.schema.json",
      "schemas/memory/browser-profile-cleanup.v1.schema.json",
    ];
    expect(Object.keys(schemas)).toEqual(expect.arrayContaining(expected));
    for (const rel of expected) {
      const text = await readFile(path.join(process.cwd(), rel), "utf8");
      expect(text.length).toBeGreaterThan(0);
    }
    expect(BROWSER_PROFILE_STALENESS_SCHEMA_VERSION).toBe("lemma.browser-profile-staleness/v1");
    expect(sha(BROWSER_SESSION_SCHEMA_VERSION)).toMatch(/^[a-f0-9]{64}$/);
  });
});
