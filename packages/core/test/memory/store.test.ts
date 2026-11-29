import * as fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  MemoryValidationError,
  TestMemoryStore,
  computeMemoryEntryHash,
  verifyMemory,
  type TestMemoryEntryInput,
  type TestMemoryRecordV1,
} from "../../src/index.js";

const SHA = "b".repeat(64);
const FIXED_CLOCK = "2026-11-29T00:00:00.000Z";
const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "lemma-memory-"));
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
  includeCreatedAt = true,
): TestMemoryEntryInput {
  const result: TestMemoryEntryInput = {
    id,
    kind: "fact",
    status: "candidate",
    scope: {
      root_hash: SHA,
      target: "https://example.test",
      build_sha: null,
      viewport: null,
      persona: null,
    },
    source_refs: [{ path: "src/index.ts", sha256: SHA }],
    evidence_refs: [],
    provenance: { source: "core", run_id: null, actor: null, note: null },
    created_at: FIXED_CLOCK,
    title: "Observed route",
    body: "The route returned 200.",
    ...overrides,
  };
  if (!includeCreatedAt) delete result.created_at;
  return result;
}

describe("LEM-230 append-only Test Memory store", () => {
  it("appends a hashed NDJSON record at .lemma/memory/entries.ndjson and verifies it", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    const record = await store.append(entryInput("m-1", { status: "validated" }));

    expect(store.logPath).toBe(path.join(root, ".lemma/memory/entries.ndjson"));
    const raw = await fsp.readFile(store.logPath, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(raw.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(raw.trim())).toEqual(record);
    expect(record.entry_hash).toBe(computeMemoryEntryHash(record.entry));

    const verification = await store.verify();
    expect(verification).toMatchObject({ ok: true, entry_count: 1, issues: [] });
    expect((await store.read())[0]?.entry.id).toBe("m-1");
    expect(await verifyMemory(root)).toEqual(verification);
    expect(await store.digest()).toMatch(/^[a-f0-9]{64}$/);
  });

  it("does not expose a half-written entry when the atomic rename crashes", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("before-crash"));

    await expect(
      store.append(entryInput("after-crash"), {
        renameFn: () => Promise.reject(new Error("simulated crash before rename")),
      }),
    ).rejects.toThrow(/Atomic write failed/);

    const verification = await store.verify();
    expect(verification).toMatchObject({ ok: true, entry_count: 1, issues: [] });
    expect((await store.read()).map((record) => record.entry.id)).toEqual(["before-crash"]);
    const files = await fsp.readdir(path.dirname(store.logPath));
    expect(files.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("serializes concurrent appends and preserves clock order in the log", async () => {
    const root = await makeRoot();
    let counter = 0;
    const clock = (): string => `2026-11-29T00:00:${String(counter++).padStart(2, "0")}.000Z`;
    const store = new TestMemoryStore(root, { clock });
    const ids = ["m-a", "m-b", "m-c", "m-d", "m-e", "m-f"];

    await Promise.all(ids.map((id) => store.append(entryInput(id, {}, false))));

    const records = await store.read();
    expect(records).toHaveLength(ids.length);
    expect(records.map((record) => record.entry.id).sort()).toEqual([...ids].sort());
    const times = records.map((record) => record.entry.created_at);
    expect(times).toEqual([...times].sort());
    expect(new Set(times).size).toBe(ids.length);
    await expect(store.verify()).resolves.toMatchObject({ ok: true, issues: [] });
  });

  it("fails closed with MemoryValidationError when an entry is tampered", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("tampered"));

    const raw = await fsp.readFile(store.logPath, "utf8");
    const record = JSON.parse(raw.trim()) as TestMemoryRecordV1;
    record.entry.body = "tampered body";
    await fsp.writeFile(store.logPath, `${JSON.stringify(record)}\n`, "utf8");

    await expect(store.verify()).rejects.toBeInstanceOf(MemoryValidationError);
    await expect(store.read()).rejects.toBeInstanceOf(MemoryValidationError);
    await expect(store.append(entryInput("after-tamper"))).rejects.toBeInstanceOf(MemoryValidationError);
  });

  it("rejects duplicate ids without appending a second line", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => FIXED_CLOCK });
    await store.append(entryInput("duplicate"));

    await expect(store.append(entryInput("duplicate"))).rejects.toBeInstanceOf(MemoryValidationError);
    await expect(store.verify()).resolves.toMatchObject({ ok: true, entry_count: 1, issues: [] });
  });
});
