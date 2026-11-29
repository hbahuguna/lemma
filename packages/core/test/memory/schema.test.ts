import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  TEST_MEMORY_KINDS,
  TEST_MEMORY_SCHEMA_VERSION,
  TEST_MEMORY_STATUSES,
  TestMemoryEntryV1Schema,
  TestMemoryRecordV1Schema,
  buildJsonSchemas,
  type TestMemoryEntryInput,
} from "../../src/index.js";

const SHA = "a".repeat(64);

function entryInput(): TestMemoryEntryInput {
  return {
    id: "memory-entry-1",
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
    created_at: "2026-11-29T00:00:00.000Z",
    title: "Observed route",
    body: "The route returned 200.",
  };
}

describe("LEM-230 Test Memory v1 schema", () => {
  it("accepts every declared kind and status with the required entry fields", () => {
    for (const kind of TEST_MEMORY_KINDS) {
      for (const status of TEST_MEMORY_STATUSES) {
        const candidate = { ...entryInput(), kind, status, schema_version: TEST_MEMORY_SCHEMA_VERSION };
        expect(TestMemoryEntryV1Schema.safeParse(candidate).success).toBe(true);
      }
    }
  });

  it("rejects unknown kinds, unknown statuses, and malformed hashes", () => {
    expect(TestMemoryEntryV1Schema.safeParse({
      ...entryInput(),
      kind: "unknown",
      schema_version: TEST_MEMORY_SCHEMA_VERSION,
    }).success).toBe(false);
    expect(TestMemoryEntryV1Schema.safeParse({
      ...entryInput(),
      status: "passed",
      schema_version: TEST_MEMORY_SCHEMA_VERSION,
    }).success).toBe(false);
    expect(TestMemoryEntryV1Schema.safeParse({
      ...entryInput(),
      evidence_refs: [{ path: ".lemma/evidence/run-1/a.json", sha256: "not-a-hash" }],
      schema_version: TEST_MEMORY_SCHEMA_VERSION,
    }).success).toBe(false);
  });

  it("requires a versioned, hash-bearing record envelope", () => {
    const entry = TestMemoryEntryV1Schema.parse({
      ...entryInput(),
      schema_version: TEST_MEMORY_SCHEMA_VERSION,
    });
    expect(TestMemoryRecordV1Schema.safeParse({
      schema_version: TEST_MEMORY_SCHEMA_VERSION,
      entry,
      entry_hash: SHA,
    }).success).toBe(true);
    expect(TestMemoryRecordV1Schema.safeParse({
      schema_version: "lemma.test-memory/v2",
      entry,
      entry_hash: SHA,
    }).success).toBe(false);
  });

  it("ships a generated JSON Schema that matches buildJsonSchemas()", () => {
    const generated = JSON.parse(
      readFileSync(
        new URL("../../../../schemas/memory/test-memory.v1.schema.json", import.meta.url),
        "utf8",
      ),
    ) as unknown;
    const expected = buildJsonSchemas()["schemas/memory/test-memory.v1.schema.json"];

    expect(generated).toEqual(expected);
    const text = JSON.stringify(generated);
    expect(text).toContain(TEST_MEMORY_SCHEMA_VERSION);
    for (const kind of TEST_MEMORY_KINDS) expect(text).toContain(kind);
    for (const status of TEST_MEMORY_STATUSES) expect(text).toContain(status);
  });
});
