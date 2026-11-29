import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EMPTY_MEMORY_DIGEST,
  Orchestrator,
  RELEASE_CONFIDENCE,
  ReportV1Schema,
  StateStore,
  TestMemoryStore,
  buildReport,
  createDefaultPhaseHandlers,
  normalizeReplayReport,
  replayReport,
  type RunStateDomain,
  type TestMemoryEntryInput,
} from "../../src/index.js";

const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const SHA = "a".repeat(64);
const tempRoots: string[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("expected record");
  return value;
}

function proofOf(report: Record<string, unknown>): Record<string, unknown> {
  return asRecord(asRecord(report.determinism).proof);
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-memory-digest-"));
  tempRoots.push(root);
  return root;
}

async function makeReport(root: string): Promise<{
  report: Record<string, unknown>;
  state: RunStateDomain;
  evidenceDir: string;
}> {
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "src", "index.ts"), "export const ok = true;\n", "utf8");
  const store = new StateStore(root);
  const orchestrator = new Orchestrator({ store, handlers: createDefaultPhaseHandlers({ noBrowser: true }) });
  const state = await orchestrator.run({
    target: { raw: root, kind: "directory", resolved: root, source: "test" },
    intent: "Assess release readiness of the target.",
    seed: 11,
    clockMode: "frozen",
    frozenClock: "2026-01-01T00:00:00Z",
  });
  const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });
  const evidenceDir = path.join(root, ".lemma", "evidence", state.run_id);
  return { report, state, evidenceDir };
}

function memoryInput(id: string): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status: "candidate",
    scope: {
      root_hash: SHA,
      target: "https://example.test/",
      build_sha: null,
      viewport: "desktop",
      persona: "functional",
    },
    source_refs: [],
    evidence_refs: [],
    provenance: { source: "core", run_id: null, actor: null, note: null },
    title: "Observed route",
    body: "The route returned 200.",
  };
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-232 memory digest in determinism proof and replay", () => {
  it("adds a schema-valid empty-snapshot digest and replays cleanly", async () => {
    const root = await makeRoot();
    const { report, evidenceDir } = await makeReport(root);

    expect(proofOf(report).memory_digest).toBe(EMPTY_MEMORY_DIGEST);
    expect(() => ReportV1Schema.parse(report)).not.toThrow();

    const result = replayReport({ report, evidenceDir, root });
    expect(result.ok).toBe(true);
    expect(result.equal).toBe(true);
    expect(result.diffs).toEqual([]);
    expect(result.memory).toMatchObject({
      checked: true,
      digest_present: true,
      legacy_absent: false,
      entry_count: 0,
      equal: true,
      error: null,
    });
  });

  it("uses the canonical verified snapshot digest and replays a populated store", async () => {
    const root = await makeRoot();
    const { state, evidenceDir } = await makeReport(root);
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(memoryInput("m1"));

    const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });
    expect(proofOf(report).memory_digest).toBe(await store.digest());

    const result = replayReport({ report, evidenceDir, root });
    expect(result.ok).toBe(true);
    expect(result.memory).toMatchObject({ entry_count: 1, equal: true, error: null });
  });

  it("fails replay on memory drift with a field-level diff and CLI exit 1", async () => {
    const root = await makeRoot();
    const { state, evidenceDir } = await makeReport(root);
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(memoryInput("m1"));
    const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });
    await store.append(memoryInput("m2"));

    const result = replayReport({ report, evidenceDir, root });
    expect(result.ok).toBe(false);
    expect(result.equal).toBe(false);
    expect(result.diffs.some((diff) => diff.path === "determinism.proof.memory_digest")).toBe(true);
    expect(result.memory.equal).toBe(false);

    const reportPath = path.join(root, "report.json");
    await writeFile(reportPath, JSON.stringify(report), "utf8");
    const { replayCommand } = await import("../../../cli/src/commands.js");
    const io = { stdout: () => {}, stderr: () => {} };
    const cli = await replayCommand(["--report", reportPath, "--evidence", evidenceDir, "--root", root], io);
    expect(cli.exitCode).toBe(1);
    expect(asRecord(cli.stdoutJson).memory).toMatchObject({ equal: false });
  });

  it("fails closed on tampered memory in both report building and replay", async () => {
    const root = await makeRoot();
    const { state, evidenceDir } = await makeReport(root);
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(memoryInput("m1"));
    const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });

    const raw = await readFile(store.logPath, "utf8");
    const record = JSON.parse(raw.trim()) as { entry: { body: string } };
    record.entry.body = "Tampered memory body.";
    await writeFile(store.logPath, `${JSON.stringify(record)}\n`, "utf8");

    const held = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });
    expect(proofOf(held).failures).toContain("memory_verification_failed");
    expect(asRecord(held.decision).decision).toBe("hold");

    const result = replayReport({ report, evidenceDir, root });
    expect(result.ok).toBe(false);
    expect(result.memory.error).toBe("memory_verification_failed");
    expect(result.diffs.some((diff) => diff.path === "determinism.proof.memory_digest")).toBe(true);
  });

  it("treats a legacy report without memory_digest as equal only to an empty store", async () => {
    const root = await makeRoot();
    const { report, evidenceDir } = await makeReport(root);
    const legacy = structuredClone(report);
    const legacyProof = proofOf(legacy);
    delete legacyProof.memory_digest;

    const clean = replayReport({ report: legacy, evidenceDir, root });
    expect(clean.ok).toBe(true);
    expect(clean.memory.legacy_absent).toBe(true);
    expect(clean.memory.equal).toBe(true);

    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(memoryInput("m1"));
    const drift = replayReport({ report: legacy, evidenceDir, root });
    expect(drift.ok).toBe(false);
    expect(drift.memory.equal).toBe(false);
    expect(drift.diffs.some((diff) => diff.path === "determinism.proof.memory_digest")).toBe(true);
  });

  it("does not normalize away findings, gates, decisions, blockers, gaps, or coverage counts", () => {
    const sample = {
      generated_at: "2026-01-01T00:00:00Z",
      findings: [{ id: "f", severity: "high" }],
      confidence: { gate: { status: "fail" } },
      decision: { decision: "hold" },
      blockers: [{ id: "b" }],
      gaps: [{ id: "g" }],
      coverage: { total: 12, passed: 9 },
    };
    const normalized = asRecord(normalizeReplayReport(sample));

    expect(normalized.findings).toEqual(sample.findings);
    expect(asRecord(asRecord(normalized.confidence).gate).status).toBe("fail");
    expect(asRecord(normalized.decision).decision).toBe("hold");
    expect(normalized.blockers).toEqual(sample.blockers);
    expect(normalized.gaps).toEqual(sample.gaps);
    expect(asRecord(normalized.coverage).total).toBe(12);
    expect(normalized.generated_at).toBe("[volatile]");
  });
});
