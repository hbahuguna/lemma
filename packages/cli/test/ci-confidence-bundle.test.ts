import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  EvidenceStore,
  Orchestrator,
  RELEASE_CONFIDENCE,
  StateStore,
  TestMemoryStore,
  buildReport,
  createDefaultPhaseHandlers,
  type TestMemoryEntryInput,
} from "@testradius/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConfidenceBundleVerification } from "../src/ci-confidence-bundle.js";

const execFileAsync = promisify(execFile);

vi.setConfig({ testTimeout: 20_000 });

const FIXED_CLOCK = "2026-11-30T00:00:00.000Z";
const SECRET = "fake-ci-bundle-token-9f8e7d6c5b4a";
const SOURCE_MARKER = "ci-bundle-source-marker-12345";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const VERIFIER = path.join(REPO_ROOT, "scripts", "ci", "verify-confidence-bundle.mjs");
const tempRoots: string[] = [];

interface CommandOutcome {
  code: number;
  stdout: string;
  stderr: string;
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-ci-bundle-"));
  tempRoots.push(root);
  return root;
}

function memoryInput(id = "bundle-fact"): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status: "candidate",
    scope: {
      root_hash: "a".repeat(64),
      target: "https://example.test/",
      build_sha: null,
      viewport: "desktop",
      persona: "functional",
    },
    source_refs: [],
    evidence_refs: [],
    provenance: { source: "core", run_id: null, actor: null, note: null },
    title: `CI bundle observation ${SECRET}`,
    body: "The recorded route returned 200.",
  };
}

async function makeBundle(root: string): Promise<{ runId: string; evidenceDir: string }> {
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(
    path.join(root, "src", "index.ts"),
    `export const marker = "${SOURCE_MARKER}";\n`,
    "utf8",
  );

  const store = new StateStore(root);
  const orchestrator = new Orchestrator({
    store,
    handlers: createDefaultPhaseHandlers({ noBrowser: true }),
  });
  const state = await orchestrator.run({
    target: { raw: root, kind: "directory", resolved: root, source: "test" },
    intent: "Verify CI confidence bundle.",
    seed: 11,
    clockMode: "frozen",
    frozenClock: "2026-01-01T00:00:00Z",
  });

  const evidenceStore = new EvidenceStore(root, state.run_id);
  await evidenceStore.init();
  await evidenceStore.saveJson(
    "ci-bundle-fixture",
    { marker: SOURCE_MARKER },
    "json",
    "CI bundle fixture",
  );
  await evidenceStore.finalize({ run_id: state.run_id });

  const memoryStore = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
  await memoryStore.append(memoryInput());
  const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });
  await writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2), "utf8");

  const evidenceDir = path.join(root, ".lemma", "evidence", state.run_id);
  return { runId: state.run_id, evidenceDir };
}

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) files.push(...(await listFiles(full)));
    else if (entry.isFile()) files.push(path.relative(root, full));
  }
  return files.sort((a, b) => a.localeCompare(b));
}

async function treeDigest(root: string): Promise<string> {
  const hash = createHash("sha256");
  for (const relative of await listFiles(root)) {
    let bytes: Buffer;
    try {
      bytes = await readFile(path.join(root, relative));
    } catch {
      continue;
    }
    hash.update(relative);
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function runVerifier(bundleDir: string): Promise<CommandOutcome> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [VERIFIER, "--bundle", bundleDir],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error: unknown) {
    const err = error as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: unknown };
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr: typeof err.stderr === "string" ? err.stderr : String(err.message ?? error),
    };
  }
}

function parseSummary(stdout: string): ConfidenceBundleVerification {
  const lines = stdout.trim().split("\n");
  expect(lines).toHaveLength(1);
  const parsed: unknown = JSON.parse(lines[0] ?? "null");
  expect(parsed).toMatchObject({ schema_version: "lemma.ci.confidence-bundle/v1" });
  return parsed as ConfidenceBundleVerification;
}

async function tamperFirstEvidence(root: string, evidenceDir: string): Promise<void> {
  const manifestPath = path.join(evidenceDir, "manifest.json");
  const manifest: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  const entries = (manifest as { evidence?: Array<{ path?: unknown }> }).evidence ?? [];
  const first = entries[0]?.path;
  if (typeof first !== "string") throw new Error("bundle fixture has no evidence artifact");
  const target = path.isAbsolute(first) ? path.resolve(first) : path.resolve(root, first);
  if (!target.startsWith(`${evidenceDir}${path.sep}`))
    throw new Error("evidence path escaped bundle");
  await writeFile(target, "tampered-ci-bundle-evidence", "utf8");
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-252 CI confidence-bundle verification", () => {
  it("declares an isolated CI job that creates, verifies, and uploads the bundle", async () => {
    const workflow = await readFile(path.join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf8");

    expect(workflow).toContain("  confidence-bundle:");
    expect(workflow).toContain("name: confidence bundle (ubuntu-latest, node 22)");
    expect(workflow).toMatch(
      /node packages\/cli\/dist\/cli\.js run --target \. --intent "CI confidence bundle" --deterministic --no-browser --root confidence-bundle --output confidence-bundle\/report\.json --quiet/,
    );
    expect(workflow).toContain(
      "node scripts/ci/verify-confidence-bundle.mjs --bundle confidence-bundle",
    );
    expect(workflow).toContain("uses: actions/upload-artifact@v4");
    expect(workflow).toContain("path: confidence-bundle");
    expect(workflow).toContain("if: always()");
    expect(workflow).not.toContain("secrets.");
  });

  it("verifies a clean bundle with read-only checks and a hash-only summary", async () => {
    const root = await makeRoot();
    const { runId } = await makeBundle(root);
    const before = await treeDigest(root);

    const outcome = await runVerifier(root);
    const summary = parseSummary(outcome.stdout);

    expect(outcome.code).toBe(0);
    expect(summary.ok).toBe(true);
    expect(summary.run_id).toBe(runId);
    expect(summary.report_schema_version).toBe("quality-harness.report/v1");
    expect(summary.memory_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(summary.evidence_dir).toBe(`.lemma/evidence/${runId}`);
    expect(summary.checks.map((check) => check.command)).toEqual([
      "bundle-shape",
      "replay",
      "verify-evidence",
      "memory verify",
      "memory diff",
    ]);
    expect(summary.checks.every((check) => check.ok && check.exit_code === 0)).toBe(true);
    expect(outcome.stdout).not.toContain(root);
    expect(outcome.stdout).not.toContain(SECRET);
    expect(outcome.stdout).not.toContain(SOURCE_MARKER);
    expect(await treeDigest(root)).toBe(before);
  });

  it("fails closed on tampered evidence with typed reasons and no mutation", async () => {
    const root = await makeRoot();
    const { evidenceDir } = await makeBundle(root);
    await tamperFirstEvidence(root, evidenceDir);
    const before = await treeDigest(root);

    const outcome = await runVerifier(root);
    const summary = parseSummary(outcome.stdout);

    expect(outcome.code).not.toBe(0);
    expect(summary.ok).toBe(false);
    const replay = summary.checks.find((check) => check.name === "replay");
    const evidence = summary.checks.find((check) => check.name === "verify-evidence");
    expect(replay?.ok).toBe(false);
    expect(evidence?.ok).toBe(false);
    expect(evidence?.reason_codes).toContain("tampered_artifacts");
    expect(outcome.stdout).not.toContain("tampered-ci-bundle-evidence");
    expect(await treeDigest(root)).toBe(before);
  });

  it("fails closed on memory drift with a typed memory-diff reason", async () => {
    const root = await makeRoot();
    await makeBundle(root);
    const memoryStore = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await memoryStore.append(memoryInput("bundle-fact-2"));
    const before = await treeDigest(root);

    const outcome = await runVerifier(root);
    const summary = parseSummary(outcome.stdout);

    expect(outcome.code).not.toBe(0);
    expect(summary.ok).toBe(false);
    const memoryDiff = summary.checks.find((check) => check.name === "memory-diff");
    expect(memoryDiff?.ok).toBe(false);
    expect(memoryDiff?.reason_codes).toContain("memory_digest_drift");
    expect(await treeDigest(root)).toBe(before);
  });

  it("fails closed on missing and malformed bundles", async () => {
    const empty = await makeRoot();
    const missing = await runVerifier(empty);
    const missingSummary = parseSummary(missing.stdout);
    expect(missing.code).not.toBe(0);
    expect(missingSummary.ok).toBe(false);
    expect(missingSummary.checks[0]?.reason_codes).toContain("report_missing");

    const malformed = await makeRoot();
    await writeFile(path.join(malformed, "report.json"), "not json", "utf8");
    const invalid = await runVerifier(malformed);
    const invalidSummary = parseSummary(invalid.stdout);
    expect(invalid.code).not.toBe(0);
    expect(invalidSummary.ok).toBe(false);
    expect(invalidSummary.checks[0]?.reason_codes).toContain("report_invalid_json");
  });
});
