import { readFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { TestMemoryStore, type TestMemoryEntryInput } from "../../src/index.js";

type CorpusEntry = { id: string; value: string; category?: string };
type Corpus = { version: number; entries: CorpusEntry[] };

const corpus = JSON.parse(
  readFileSync(new URL("../redaction/fixtures/redaction-corpus.json", import.meta.url), "utf8"),
) as Corpus;
const memoryEntries = corpus.entries.filter((entry) => entry.category === "test_memory");
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const SHA = "e".repeat(64);
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "lemma-memory-redaction-"));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await fsp.rm(root, { recursive: true, force: true });
  }
});

function entryFor(value: string, id: string): TestMemoryEntryInput {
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
    source_refs: [{ path: `notes/${id}.txt`, sha256: SHA }],
    evidence_refs: [],
    provenance: { source: "agent", run_id: null, actor: "human-reviewer", note: value },
    title: value,
    body: value,
    tags: [value],
    metadata: { note: value },
  };
}

describe("LEM-231 Test Memory redaction", () => {
  it("extends the shared LEM-008 corpus with memory-shaped secret values", () => {
    expect(memoryEntries.length).toBeGreaterThanOrEqual(6);
    for (const id of [
      "memory-password",
      "memory-cookie",
      "memory-authorization",
      "memory-private-key",
      "memory-provider-token",
      "memory-api-key",
    ]) {
      expect(memoryEntries.some((entry) => entry.id === id), `missing corpus id ${id}`).toBe(true);
    }
  });

  it("redacts before hashing or persistence and writes no secret to stdout or stderr", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    try {
      for (const [index, item] of memoryEntries.entries()) {
        await store.append(entryFor(item.value, `redaction-${index}`));
      }
      const verification = await store.verify();
      const raw = await fsp.readFile(store.logPath, "utf8");
      const persisted = JSON.stringify(verification.records);
      const emitted = [
        ...stdout.mock.calls.map((call) => String(call[0])),
        ...stderr.mock.calls.map((call) => String(call[0])),
      ].join("");

      for (const item of memoryEntries) {
        expect(raw.includes(item.value), `corpus ${item.id} leaked into log`).toBe(false);
        expect(persisted.includes(item.value), `corpus ${item.id} leaked into memory`).toBe(false);
        expect(emitted.includes(item.value), `corpus ${item.id} leaked to stdout/stderr`).toBe(false);
      }
      expect(verification).toMatchObject({ ok: true, entry_count: memoryEntries.length, issues: [] });
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });
});
