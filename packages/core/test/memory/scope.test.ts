import * as fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  MemoryScopeError,
  MemoryValidationError,
  TestMemoryStore,
  type MemoryScopeContext,
  type TestMemoryEntryInput,
  type TestMemoryRecordV1,
} from "../../src/index.js";

const SHA = "c".repeat(64);
const OTHER_SHA = "d".repeat(64);
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const context: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
};
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "lemma-memory-scope-"));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await fsp.rm(root, { recursive: true, force: true });
  }
});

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
    provenance: { source: "core", run_id: null, actor: null, note: null },
    title: "Scope-bound fact",
    body: "The observed route returned 200.",
    ...overrides,
  };
}

describe("LEM-231 Test Memory scope validation", () => {
  it("accepts an entry whose scope matches the active run context", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope: context });

    await expect(store.append(entryInput("scope-ok"))).resolves.toMatchObject({
      entry: { id: "scope-ok" },
    });
    await expect(store.verify()).resolves.toMatchObject({ ok: true, issues: [] });
  });

  it("rejects every mismatched scope field with a typed, machine-readable error", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope: context });
    const cases: Array<[string, Partial<TestMemoryEntryInput>]> = [
      ["root_hash", { scope: { ...context, root_hash: OTHER_SHA } }],
      ["target", { scope: { ...context, target: "https://other.test/" } }],
      ["build_sha", { scope: { ...context, build_sha: "def456" } }],
      ["viewport", { scope: { ...context, viewport: "mobile" } }],
      ["persona", { scope: { ...context, persona: "security" } }],
    ];

    for (const [field, overrides] of cases) {
      try {
        await store.append(entryInput(`scope-${field}`, overrides));
        throw new Error(`scope ${field} was accepted`);
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryScopeError);
        const payload = (error as MemoryScopeError).toPayload();
        expect(payload.error.code).toBe("memory_validation");
        expect(payload.error.details?.scope_mismatches).toContain(field);
        expect(JSON.stringify(payload)).not.toContain("stack");
      }
    }
    await expect(store.verify()).resolves.toMatchObject({ ok: true, entry_count: 0, issues: [] });
  });

  it("fails closed when a persisted entry's scope drifts", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK, scope: context });
    await store.append(entryInput("scope-drift"));

    const raw = await fsp.readFile(store.logPath, "utf8");
    const record = JSON.parse(raw.trim()) as TestMemoryRecordV1;
    record.entry.scope.viewport = "mobile";
    await fsp.writeFile(store.logPath, `${JSON.stringify(record)}\n`, "utf8");

    await expect(store.verify()).rejects.toBeInstanceOf(MemoryValidationError);
    await expect(store.read()).rejects.toBeInstanceOf(MemoryValidationError);
  });

  it("remains usable for callers that do not supply a run context", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });

    await expect(
      store.append(entryInput("no-context", { scope: { ...context, persona: "security" } })),
    ).resolves.toMatchObject({ entry: { id: "no-context" } });
    await expect(store.verify()).resolves.toMatchObject({ ok: true, issues: [] });
  });
});
