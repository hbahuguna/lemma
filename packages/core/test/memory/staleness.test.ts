import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  EvidenceStore,
  MEMORY_STALENESS_REPORT_SCHEMA_VERSION,
  MemoryLifecycleError,
  MemoryScopeError,
  MemoryValidationError,
  TestMemoryStore,
  detectStaleMemory,
  memoryScopeFromRunState,
  sweepStaleMemory,
  type MemoryRefV1Schema,
  type MemoryScopeContext,
  type TestMemoryEntryInput,
} from "../../src/index.js";

const SHA = "e".repeat(64);
const OTHER_SHA = "f".repeat(64);
const RUN_ID = "20261129T000000Z-staleness";
const GENERATED_AT = "2026-11-29T00:00:00.000Z";
const SECRET = 'api_key = "fake-staleness-api-key-0987654321"';
const tempRoots: string[] = [];

type MemoryRefInput = z.input<typeof MemoryRefV1Schema>;

const context: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/app",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
  registry_fingerprint: "fp-current",
};

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-staleness-"));
  tempRoots.push(root);
  return root;
}

function entryInput(
  id: string,
  overrides: Partial<TestMemoryEntryInput> = {},
): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status: "candidate",
    scope: { ...context },
    source_refs: [],
    evidence_refs: [],
    provenance: { source: "core", run_id: RUN_ID, actor: "reviewer", note: null },
    title: "Scope-bound fact",
    body: "Synthetic fact for drift detection.",
    ...overrides,
  };
}

async function makeEvidence(root: string): Promise<MemoryRefInput> {
  const evidence = new EvidenceStore(root, RUN_ID);
  await evidence.init();
  const rel = await evidence.saveText("fact", "synthetic staleness evidence", "text", "fixture", "check-1");
  const manifest = await evidence.finalize();
  const records = manifest.evidence as Array<{ path: string; sha256: string }>;
  const record = records.find((item) => item.path === rel);
  if (!record) throw new Error("evidence was not recorded");
  return { path: rel, sha256: String(record.sha256) };
}

function driftFor(report: { entries: Array<{ id: string; drift: string[] }> }, id: string): string[] {
  const entry = report.entries.find((item) => item.id === id);
  if (!entry) throw new Error(`missing stale entry ${id}`);
  return entry.drift;
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-237 stale memory detection", () => {
  it("reports every scope drift field deterministically without leaking values", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    await store.append(entryInput("fresh"));
    await store.append(entryInput("source-drift", {
      scope: { ...context, root_hash: OTHER_SHA },
    }));
    await store.append(entryInput("target-drift", {
      scope: { ...context, target: "https://other.test/app" },
    }));
    await store.append(entryInput("build-drift", {
      scope: { ...context, build_sha: "def456" },
    }));
    await store.append(entryInput("viewport-drift", {
      scope: { ...context, viewport: "mobile" },
    }));
    await store.append(entryInput("persona-drift", {
      scope: { ...context, persona: "security" },
    }));
    await store.append(entryInput("registry-drift", {
      scope: { ...context, registry_fingerprint: "fp-old" },
    }));
    await store.append(entryInput("secret-entry", { title: SECRET, body: SECRET }));

    const options = { generatedAt: GENERATED_AT };
    const first = await detectStaleMemory(root, context, options);
    const second = await detectStaleMemory(root, context, options);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.schema_version).toBe(MEMORY_STALENESS_REPORT_SCHEMA_VERSION);
    expect(first.generated_at).toBe(GENERATED_AT);
    expect(first.entry_count).toBe(8);
    expect(first.stale_count).toBe(6);
    expect(first.transitioned_count).toBe(0);
    expect(driftFor(first, "source-drift")).toEqual(["root_hash"]);
    expect(driftFor(first, "target-drift")).toEqual(["target"]);
    expect(driftFor(first, "build-drift")).toEqual(["build_sha"]);
    expect(driftFor(first, "viewport-drift")).toEqual(["viewport"]);
    expect(driftFor(first, "persona-drift")).toEqual(["persona"]);
    expect(driftFor(first, "registry-drift")).toEqual(["registry_fingerprint"]);
    expect(JSON.stringify(first)).not.toContain(SECRET);
    expect(JSON.stringify(first)).not.toContain("fp-old");
    expect(JSON.stringify(first)).not.toContain('"score"');
    expect(JSON.stringify(first)).not.toContain('"decision"');
  });

  it("appends stale transitions and blocks re-promotion of drifted validated entries", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    const ref = await makeEvidence(root);
    await store.append(entryInput("validated-drift", { evidence_refs: [ref] }));
    await store.promote("validated-drift");
    await store.append(entryInput("current-drift"));

    const driftedContext: MemoryScopeContext = { ...context, build_sha: "def456" };
    const detected = await detectStaleMemory(root, driftedContext, { generatedAt: GENERATED_AT });
    expect(detected.stale_count).toBe(2);
    expect(detected.transitioned_count).toBe(0);

    const swept = await sweepStaleMemory(root, driftedContext, { generatedAt: GENERATED_AT });
    expect(swept.stale_count).toBe(2);
    expect(swept.transitioned_count).toBe(2);
    expect(swept.entries.map((entry) => entry.from_status)).toEqual(["candidate", "validated"]);
    expect(driftFor(swept, "validated-drift")).toContain("build_sha");

    const records = [...(await store.current()).values()];
    for (const record of records) {
      expect(record.entry.status).toBe("stale");
      expect(record.transition).toMatchObject({ reason: "scope_drift", to: "stale" });
      expect(record.transition?.fields).toContain("build_sha");
    }
    await expect(store.promote("validated-drift")).rejects.toBeInstanceOf(MemoryLifecycleError);
    expect((await detectStaleMemory(root, driftedContext, { generatedAt: GENERATED_AT })).stale_count).toBe(0);
    expect((await store.verify()).ok).toBe(true);
  });

  it("ignores historical stale entries and keeps registry-less legacy entries valid", async () => {
    const root = await makeRoot();
    const legacyContext: MemoryScopeContext = {
      root_hash: SHA,
      target: "https://example.test/app",
      build_sha: "abc123",
      viewport: "desktop",
      persona: "functional",
    };
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    await store.append(entryInput("legacy", {
      scope: { ...legacyContext, registry_fingerprint: undefined },
    }));
    await store.append(entryInput("historical"));
    await store.markStale("historical", { ...context, registry_fingerprint: "fp-old" });

    expect((await detectStaleMemory(root, legacyContext, { generatedAt: GENERATED_AT })).stale_count).toBe(0);
    const withFingerprint = await detectStaleMemory(root, context, { generatedAt: GENERATED_AT });
    expect(withFingerprint.stale_count).toBe(1);
    expect(driftFor(withFingerprint, "legacy")).toEqual(["registry_fingerprint"]);
    expect(withFingerprint.entries.some((entry) => entry.id === "historical")).toBe(false);
  });

  it("derives scope from run state with LEM-021 registry-fingerprint precedence", () => {
    const state = {
      target: {
        raw: "https://example.test/app",
        resolved: "https://example.test/app/",
        kind: "url",
        source: null,
      },
      options: {
        build_sha: "abc123",
        viewport: "desktop",
        persona: "functional",
        registry_fingerprint: "fp-state",
        plugin_registry_fingerprint: "fp-plugin",
      },
    };

    expect(memoryScopeFromRunState(state, { rootHash: SHA })).toEqual({
      root_hash: SHA,
      target: "https://example.test/app/",
      build_sha: "abc123",
      viewport: "desktop",
      persona: "functional",
      registry_fingerprint: "fp-state",
    });
    expect(memoryScopeFromRunState(
      { target: state.target, options: { plugin_registry_fingerprint: "fp-plugin" } },
      { rootHash: SHA, registryFingerprint: "fp-explicit" },
    )).toMatchObject({ registry_fingerprint: "fp-explicit" });
    expect(memoryScopeFromRunState(
      { target: state.target, options: { plugin_registry_fingerprint: "fp-plugin" } },
      { rootHash: SHA },
    )).toMatchObject({ registry_fingerprint: "fp-plugin" });

    for (const [input, field] of [
      [{ target: state.target, options: {} }, "root_hash"],
      [{ target: { raw: "", resolved: "", kind: "directory", source: null }, options: {} }, "target"],
    ] as const) {
      try {
        memoryScopeFromRunState(input, { rootHash: field === "root_hash" ? "" : SHA });
        throw new Error(`${field} was accepted`);
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryScopeError);
        const payload = (error as MemoryScopeError).toPayload();
        expect(payload.error.details?.scope_mismatches).toContain(field);
        expect(JSON.stringify(payload)).not.toContain("https://example.test");
      }
    }
  });

  it("fails closed when memory is tampered", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    await store.append(entryInput("tampered"));
    const logPath = path.join(root, ".lemma/memory/entries.ndjson");
    const raw = await readFile(logPath, "utf8");
    await writeFile(logPath, `${raw.slice(0, -2)}X}\n`, "utf8");

    await expect(detectStaleMemory(root, context, { generatedAt: GENERATED_AT }))
      .rejects.toBeInstanceOf(MemoryValidationError);
    await expect(sweepStaleMemory(root, context, { generatedAt: GENERATED_AT }))
      .rejects.toBeInstanceOf(MemoryValidationError);
  });
});
