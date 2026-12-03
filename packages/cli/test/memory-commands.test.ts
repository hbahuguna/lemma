import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EMPTY_MEMORY_DIGEST,
  EvidenceStore,
  TestMemoryStore,
  type TestMemoryEntryInput,
} from "@testradius/core";

import { main, type CliIO } from "../src/index.js";

const SHA = "a".repeat(64);
const RUN_ID = "20261129T000000Z-memory-cli";
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const SECRET = 'api_key = "fake-memory-api-key-1234567890"';
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-memory-cli-"));
  tempRoots.push(root);
  return root;
}

function makeIo(): { io: CliIO; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: { stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) },
    stdout,
    stderr,
  };
}

function parseSingleJson(stdout: string[]): Record<string, unknown> {
  expect(stdout).toHaveLength(1);
  const text = stdout[0] ?? "";
  expect(text.endsWith("\n")).toBe(true);
  return JSON.parse(text) as Record<string, unknown>;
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
    title: "Observed route",
    body: "The route returned 200.",
    ...overrides,
  };
}

async function makeEvidence(root: string): Promise<{ path: string; sha256: string }> {
  const evidence = new EvidenceStore(root, RUN_ID);
  await evidence.init();
  const rel = await evidence.saveText("fact", "synthetic memory cli evidence", "text", "fixture", "check-1");
  const manifest = await evidence.finalize();
  const record = manifest.evidence.find((item) => item.path === rel);
  if (!record) throw new Error("evidence was not recorded");
  return { path: rel, sha256: record.sha256 };
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-234 Test Memory read commands", () => {
  it("registers `memory` in CLI usage output", async () => {
    const { io, stdout } = makeIo();
    const code = await main(["--help"], io);
    expect(code).toBe(0);
    const payload = parseSingleJson(stdout);
    const commands = (payload.commands as Array<{ name: string }>).map((command) => command.name);
    expect(commands).toContain("memory");
  });

  it("reports a stable empty snapshot without creating state", async () => {
    const root = await makeRoot();
    const { io, stdout, stderr } = makeIo();
    const code = await main(["memory", "status", "--root", root], io);
    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    const payload = parseSingleJson(stdout);
    expect(payload.schema_version).toBe("lemma.memory.status/v1");
    expect(payload.ok).toBe(true);
    expect(payload.verified).toBe(true);
    expect(payload.entry_count).toBe(0);
    expect(payload.digest).toBe(EMPTY_MEMORY_DIGEST);
    expect(payload.status_counts).toEqual({ candidate: 0, validated: 0, stale: 0, retired: 0 });
    expect(existsSync(path.join(root, ".lemma"))).toBe(false);
  });

  it("reports current status counts for a populated store", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("candidate-1"));
    await store.append(entryInput("stale-1", { status: "stale" }));

    const { io, stdout } = makeIo();
    const code = await main(["memory", "status", "--root", root], io);
    expect(code).toBe(0);
    const payload = parseSingleJson(stdout);
    expect(payload.entry_count).toBe(2);
    expect(payload.status_counts).toEqual({ candidate: 1, validated: 0, stale: 1, retired: 0 });
    expect(payload.issues).toEqual([]);
  });

  it("shows redacted current entries by id and in full without writes", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("secret-1", { title: SECRET, body: SECRET }));
    const before = await store.digest();

    const one = makeIo();
    const oneCode = await main(["memory", "show", "--root", root, "--id", "secret-1"], one.io);
    expect(oneCode).toBe(0);
    const onePayload = parseSingleJson(one.stdout);
    expect(onePayload.schema_version).toBe("lemma.memory.show/v1");
    expect(onePayload.id).toBe("secret-1");
    expect(onePayload.count).toBe(1);
    expect(JSON.stringify(onePayload.entry)).not.toContain(SECRET);

    const all = makeIo();
    const allCode = await main(["memory", "show", "--root", root], all.io);
    expect(allCode).toBe(0);
    expect(parseSingleJson(all.stdout).entries).toHaveLength(1);
    expect(all.stdout.join("")).not.toContain(SECRET);
    expect(all.stderr.join("")).not.toContain(SECRET);
    expect(await store.digest()).toBe(before);
  });

  it("returns a machine-readable error for a missing id", async () => {
    const root = await makeRoot();
    const { io, stdout } = makeIo();
    const code = await main(["memory", "show", "--root", root, "--id", "missing"], io);
    expect(code).toBe(2);
    const payload = parseSingleJson(stdout);
    expect(payload.ok).toBe(false);
    const error = payload.error as Record<string, unknown>;
    expect(error.type).toBe("StateError");
    expect(error.details).toMatchObject({ id: "missing" });
  });

  it("verifies validated-entry evidence and fails on tampering", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    const ref = await makeEvidence(root);
    await store.append(entryInput("validated-1", { evidence_refs: [ref] }));
    await store.promote("validated-1");

    const clean = makeIo();
    const cleanCode = await main(["memory", "verify", "--root", root], clean.io);
    expect(cleanCode).toBe(0);
    const cleanPayload = parseSingleJson(clean.stdout);
    expect(cleanPayload.schema_version).toBe("lemma.memory.verify/v1");
    expect(cleanPayload.ok).toBe(true);
    expect(cleanPayload.evidence).toEqual([{ entry_id: "validated-1", ok: true, reason: null }]);

    await writeFile(path.join(root, ref.path), "tampered", "utf8");
    const tampered = makeIo();
    const tamperedCode = await main(["memory", "verify", "--root", root], tampered.io);
    expect(tamperedCode).toBe(1);
    const tamperedPayload = parseSingleJson(tampered.stdout);
    expect(tamperedPayload.ok).toBe(false);
    expect(tamperedPayload.evidence).toEqual([{
      entry_id: "validated-1",
      ok: false,
      reason: "evidence_verification_failed",
    }]);
    expect(tampered.stdout.join("")).not.toContain("tampered");
  });

  it("rejects scope drift when --scope-json is supplied", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("scoped-1"));

    const { io, stdout } = makeIo();
    const code = await main([
      "memory", "verify", "--root", root,
      "--scope-json", JSON.stringify({
        root_hash: SHA,
        target: "https://example.test/",
        build_sha: "def456",
        viewport: "desktop",
        persona: "functional",
      }),
    ], io);
    expect(code).toBe(1);
    const payload = parseSingleJson(stdout);
    expect(payload.ok).toBe(false);
    expect(payload.issues).toEqual([expect.objectContaining({ path: "entry.scope" })]);
  });

  it("diffs current memory against a baseline root with hashed field paths", async () => {
    const baselineRoot = await makeRoot();
    const currentRoot = await makeRoot();
    const baseline = new TestMemoryStore(baselineRoot, { clock: () => FIXED_CLOCK });
    await baseline.append(entryInput("changed"));
    const current = new TestMemoryStore(currentRoot, { clock: () => FIXED_CLOCK });
    await current.append(entryInput("changed"));
    await current.retire("changed", "Superseded.");

    const { io, stdout } = makeIo();
    const code = await main(["memory", "diff", "--root", currentRoot, "--baseline", baselineRoot], io);
    expect(code).toBe(1);
    const payload = parseSingleJson(stdout);
    expect(payload.schema_version).toBe("lemma.memory.diff/v1");
    expect(payload.comparison).toBe("baseline");
    expect(payload.ok).toBe(false);
    const diffs = payload.diffs as Array<Record<string, unknown>>;
    expect(diffs.some((diff) => diff.path === "entries.changed.status")).toBe(true);
    expect(diffs.find((diff) => diff.path === "entries.changed.status")?.expected).toMatch(/^sha256:/);
    expect(JSON.stringify(payload)).not.toContain("Superseded.");
  });

  it("diffs against a report digest and treats legacy reports as empty-only", async () => {
    const root = await makeRoot();
    const reportPath = path.join(root, "report.json");
    await writeFile(reportPath, JSON.stringify({ determinism: { proof: { memory_digest: SHA } } }), "utf8");

    const drift = makeIo();
    const driftCode = await main(["memory", "diff", "--root", root, "--report", reportPath], drift.io);
    expect(driftCode).toBe(1);
    const driftPayload = parseSingleJson(drift.stdout);
    expect(driftPayload.comparison).toBe("report");
    expect(driftPayload.expected_digest).toBe(SHA);
    expect(driftPayload.actual_digest).toBe(EMPTY_MEMORY_DIGEST);
    expect(driftPayload.diffs).toEqual([{
      path: "determinism.proof.memory_digest",
      expected: SHA,
      actual: EMPTY_MEMORY_DIGEST,
    }]);

    const legacyPath = path.join(root, "legacy.json");
    await writeFile(legacyPath, JSON.stringify({ determinism: { proof: {} } }), "utf8");
    const legacy = makeIo();
    const legacyCode = await main(["memory", "diff", "--root", root, "--report", legacyPath], legacy.io);
    expect(legacyCode).toBe(0);
    expect(parseSingleJson(legacy.stdout).diffs).toEqual([]);
  });
});
