import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildJsonSchemas,
  compileMemoryContext,
  computeMemoryEntryHash,
  EMPTY_MEMORY_DIGEST,
  inspectMemorySync,
  MEMORY_CONTEXT_SCHEMA_VERSION,
  MemoryContextV1Schema,
  TestMemoryStore,
  type MemoryScopeContext,
  type TestMemoryEntryInput,
  type TestMemoryRecordV1,
} from "../../src/index.js";

const CLOCK = "2026-11-30T01:02:03.000Z";
const SHA = "f".repeat(64);
const SECRETS = [
  'password = "FakeMemoryPassword123!"',
  "Cookie: sessionid=fake-memory-cookie-1234567890; Path=/",
  "Authorization: Bearer fake-memory-bearer-token-1234567890",
  "-----BEGIN RSA PRIVATE KEY-----\nFAKE-MEMORY-KEY-MATERIAL\n-----END RSA PRIVATE KEY-----",
  "sk-fakeprovidertoken1234567890abcdefghij",
  'api_key = "fake-memory-api-key-1234567890"',
] as const;
const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "build-1",
  viewport: "desktop",
  persona: "functional",
};
const tempRoots: string[] = [];

function entryInput(
  id: string,
  status: TestMemoryEntryInput["status"],
  overrides: Partial<TestMemoryEntryInput> = {},
): TestMemoryEntryInput {
  return {
    id,
    kind: "fact",
    status,
    scope: { ...scope },
    source_refs: [{ path: `notes/${id}.txt`, sha256: SHA }],
    evidence_refs: status === "validated"
      ? [{ path: `.lemma/evidence/run-1/trace.json`, sha256: SHA }]
      : [],
    provenance: { source: "agent", run_id: "run-1", actor: "reviewer", note: "reviewed" },
    title: `Fact ${id}`,
    body: "The observed route returned 200.",
    tags: ["checkout"],
    ...overrides,
  };
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-memory-context-"));
  tempRoots.push(root);
  return root;
}

async function readRecord(store: TestMemoryStore): Promise<TestMemoryRecordV1> {
  return JSON.parse((await readFile(store.logPath, "utf8")).trim()) as TestMemoryRecordV1;
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-247 redacted memory context compilation", () => {
  it("compiles current validated entries deterministically and reports other statuses as counts", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => CLOCK });
    await store.append(entryInput("zeta", "validated"));
    await store.append(entryInput("alpha", "validated"));
    await store.append(entryInput("candidate-entry", "candidate"));
    await store.append(entryInput("stale-entry", "stale", { scope: { ...scope, viewport: "mobile" } }));
    await store.append(entryInput("retired-entry", "retired"));

    const first = compileMemoryContext(root, { scope, generatedAt: CLOCK });
    const second = compileMemoryContext(root, { scope, generatedAt: CLOCK });

    expect(first).toEqual(second);
    expect(first.schema_version).toBe(MEMORY_CONTEXT_SCHEMA_VERSION);
    expect(first.generated_at).toBe(CLOCK);
    expect(first.status).toBe("available");
    expect(first.status_reasons).toEqual([]);
    expect(first.entries.map((entry) => entry.id)).toEqual(["alpha", "zeta"]);
    expect(first.entries.every((entry) => entry.authoritative === true)).toBe(true);
    expect(first.non_authoritative).toEqual({ candidate: 1, stale: 1, retired: 1 });
    expect(first.verification).toEqual({ ok: true, issue_count: 0, scope_matched: true });
    expect(first.memory_digest).toBe(inspectMemorySync(root, { scope }).digest);
    expect(first.context_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(MemoryContextV1Schema.safeParse(first).success).toBe(true);

    expect(first.authority).toEqual({
      score: false,
      gate: false,
      severity: false,
      finding: false,
      decision: false,
      suppression: false,
      promotion: false,
      evidence_creation: false,
      phase_order: false,
      memory_write: false,
    });
    for (const forbidden of ["score", "gate", "severity", "finding", "decision", "suppression", "promotion", "evidence"]) {
      expect(Object.keys(first)).not.toContain(forbidden);
    }
  });

  it("re-redacts persisted strings, ids, actors, notes, and paths before serialization", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => CLOCK, scope });
    await store.append(entryInput("redact-me", "validated"));
    const record = await readRecord(store);

    record.entry.title = `Fact ${SECRETS[4]}`;
    record.entry.body = SECRETS[2];
    record.entry.provenance.actor = SECRETS[5];
    record.entry.provenance.note = SECRETS[0];
    record.entry.tags = [SECRETS[3]];
    record.entry.source_refs[0]!.path = `notes/${SECRETS[2]}`;
    record.entry.evidence_refs[0]!.path = `https://example.test/evidence?token=${SECRETS[4]}`;
    record.entry.coverage = {
      feature_id: "checkout",
      test_id: "test-checkout",
      evidence_paths: [`https://example.test/evidence?cookie=${SECRETS[1]}`],
      finding_ids: [],
      decision: SECRETS[5],
    };
    record.entry_hash = computeMemoryEntryHash(record.entry);
    await writeFile(store.logPath, `${JSON.stringify(record)}\n`, "utf8");

    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const pkg = compileMemoryContext(root, { scope, generatedAt: CLOCK });
      const serialized = JSON.stringify(pkg);

      for (const secret of SECRETS) expect(serialized).not.toContain(secret);
      const emitted = [
        ...stdout.mock.calls.map((call) => String(call[0])),
        ...stderr.mock.calls.map((call) => String(call[0])),
      ].join("");
      for (const secret of SECRETS) expect(emitted).not.toContain(secret);

      expect(pkg.status).toBe("available");
      expect(pkg.verification.ok).toBe(true);
      expect(pkg.entries[0]!.body).toContain("[REDACTED]");
      expect(pkg.entries[0]!.provenance.note).toContain("[REDACTED]");
      expect(pkg.entries[0]!.source_refs[0]!.path).toContain("[REDACTED]");
      expect(pkg.entries[0]!.evidence_refs[0]!.path).toContain("[REDACTED]");
      const links = pkg.entries[0]!.links;
      expect(links).toHaveLength(1);
      expect(links[0]!.kind).toBe("coverage");
      expect(links[0]!.sha256).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("fails closed on hash tamper and active-scope drift, and keeps a missing log as a stable empty package", async () => {
    const missingRoot = await makeRoot();
    const emptyFirst = compileMemoryContext(missingRoot, { scope, generatedAt: CLOCK });
    const emptySecond = compileMemoryContext(missingRoot, { scope, generatedAt: CLOCK });
    expect(emptyFirst).toEqual(emptySecond);
    expect(emptyFirst.status).toBe("empty");
    expect(emptyFirst.status_reasons).toEqual(["no_current_entries"]);
    expect(emptyFirst.memory_digest).toBe(EMPTY_MEMORY_DIGEST);
    expect(emptyFirst.entries).toEqual([]);
    expect(emptyFirst.non_authoritative).toEqual({ candidate: 0, stale: 0, retired: 0 });

    const tamperRoot = await makeRoot();
    const store = new TestMemoryStore(tamperRoot, { clock: () => CLOCK, scope });
    await store.append(entryInput("hash-tampered", "validated"));
    const hashRecord = await readRecord(store);
    hashRecord.entry.body = SECRETS[0];
    await writeFile(store.logPath, `${JSON.stringify(hashRecord)}\n`, "utf8");
    const hashResult = compileMemoryContext(tamperRoot, { scope, generatedAt: CLOCK });
    expect(hashResult.status).toBe("unavailable");
    expect(hashResult.status_reasons).toContain("verification_failed");
    expect(hashResult.entries).toEqual([]);
    expect(hashResult.verification.ok).toBe(false);
    expect(JSON.stringify(hashResult)).not.toContain(SECRETS[0]);

    const scopeRoot = await makeRoot();
    const scopeStore = new TestMemoryStore(scopeRoot, { clock: () => CLOCK, scope });
    await scopeStore.append(entryInput("scope-tampered", "validated"));
    const scopeRecord = await readRecord(scopeStore);
    scopeRecord.entry.scope.viewport = "mobile";
    scopeRecord.entry_hash = computeMemoryEntryHash(scopeRecord.entry);
    await writeFile(scopeStore.logPath, `${JSON.stringify(scopeRecord)}\n`, "utf8");
    const scopeResult = compileMemoryContext(scopeRoot, { scope, generatedAt: CLOCK });
    expect(scopeResult.status).toBe("unavailable");
    expect(scopeResult.status_reasons).toEqual(expect.arrayContaining(["verification_failed", "scope_mismatch"]));
    expect(scopeResult.verification.scope_matched).toBe(false);
    expect(scopeResult.entries).toEqual([]);
  });

  it("is read-only, imports no host SDK or LLM client, and publishes the generated schema", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => CLOCK, scope });
    await store.append(entryInput("readonly", "validated"));
    const before = await readFile(store.logPath, "utf8");
    const evidenceDir = path.join(root, ".lemma", "evidence");
    expect(existsSync(evidenceDir)).toBe(false);

    compileMemoryContext(root, { scope, generatedAt: CLOCK });

    expect(await readFile(store.logPath, "utf8")).toBe(before);
    expect(existsSync(evidenceDir)).toBe(false);

    const source = await readFile(
      new URL("../../src/memory/memory-context.ts", import.meta.url),
      "utf8",
    );
    for (const forbidden of ["@testradius/agent", "@testradius/browser", "playwright", "openai", "fetch("]) {
      expect(source).not.toContain(forbidden);
    }

    const schemas = buildJsonSchemas();
    expect(Object.keys(schemas)).toContain("schemas/memory/memory-context.v1.schema.json");
    expect((await readFile(
      path.join(process.cwd(), "schemas/memory/memory-context.v1.schema.json"),
      "utf8",
    )).length).toBeGreaterThan(0);
  });
});
