import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";

import {
  EvidenceStore,
  FAILURE_SIGNATURE_CATALOG_SCHEMA_VERSION,
  FailureSignatureLinkV1Schema,
  MemoryValidationError,
  TestMemoryStore,
  buildFailureSignatureCatalog,
  createFinding,
  findingFingerprint,
  type MemoryRefV1Schema,
  type MemoryScopeContext,
  type TestMemoryEntryInput,
} from "../../src/index.js";

const SHA = "b".repeat(64);
const OTHER_SHA = "c".repeat(64);
const RUN_ID = "20261129T000000Z-signatures";
const GENERATED_AT = "2026-11-29T00:00:00.000Z";
const SECRET = 'api_key = "fake-signature-api-key-13572468"';
const tempRoots: string[] = [];

type MemoryRefInput = z.input<typeof MemoryRefV1Schema>;

const scope: MemoryScopeContext = {
  root_hash: SHA,
  target: "https://example.test/",
  build_sha: "abc123",
  viewport: "desktop",
  persona: "functional",
};

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-signatures-"));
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
    scope: { ...scope },
    source_refs: [],
    evidence_refs: [],
    provenance: { source: "core", run_id: RUN_ID, actor: "reviewer", note: null },
    title: "Synthetic signature entry",
    body: "Synthetic body.",
    ...overrides,
  };
}

async function makeEvidence(root: string): Promise<MemoryRefInput> {
  const evidence = new EvidenceStore(root, RUN_ID);
  await evidence.init();
  const rel = await evidence.saveText("fact", "synthetic signature evidence", "text", "fixture", "check-1");
  const manifest = await evidence.finalize();
  const records = manifest.evidence as Array<{ path: string; sha256: string }>;
  const record = records.find((item) => item.path === rel);
  if (!record) throw new Error("evidence was not recorded");
  return { path: rel, sha256: String(record.sha256) };
}

function issueCodes(codes: Array<{ code: string }>): string[] {
  return codes.map((issue) => issue.code);
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-238 failure-signature catalog", () => {
  it("deduplicates triage without erasing findings or evidence", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    const ref = await makeEvidence(root);
    const fingerprint = findingFingerprint("functional", "Broken route", "/checkout", "high");
    const findings = [
      createFinding({
        id: "finding-1", title: "Broken route", domain: "functional", severity: "high",
        location: "/checkout", fingerprint, evidence: ["evidence/a.txt"], created_at: GENERATED_AT,
      }),
      createFinding({
        id: "finding-2", title: "broken route", domain: "functional", severity: "high",
        location: "/checkout", fingerprint, evidence: ["evidence/b.txt"], created_at: GENERATED_AT,
      }),
      createFinding({
        id: "finding-3", title: "Slow check", domain: "performance", severity: "medium",
        location: "/search", fingerprint: OTHER_SHA.slice(0, 16), evidence: ["evidence/c.txt"],
        created_at: GENERATED_AT,
      }),
    ];
    const original = JSON.stringify(findings);
    await store.append(entryInput("signature-1", {
      kind: "signature",
      status: "validated",
      evidence_refs: [ref],
      signature: {
        fingerprint,
        title: "Broken route",
        owner: "alice",
        reason: "Same checkout regression across runs",
        finding_ids: ["finding-1", "finding-2"],
        evidence_paths: [ref.path],
      },
    }));

    const catalog = buildFailureSignatureCatalog(root, {
      generatedAt: GENERATED_AT,
      findings,
    });
    const again = buildFailureSignatureCatalog(root, {
      generatedAt: GENERATED_AT,
      findings,
    });
    expect(JSON.stringify(catalog)).toBe(JSON.stringify(again));
    expect(JSON.stringify(findings)).toBe(original);
    expect(catalog.schema_version).toBe(FAILURE_SIGNATURE_CATALOG_SCHEMA_VERSION);
    expect(catalog.finding_count).toBe(3);
    expect(catalog.signature_count).toBe(2);
    expect(catalog.duplicate_count).toBe(1);
    expect(catalog.issues).toEqual([]);

    const grouped = catalog.signatures.find((item) => item.fingerprint === fingerprint);
    expect(grouped).toMatchObject({
      title: "Broken route",
      owner: "alice",
      reason: "Same checkout regression across runs",
      occurrence_count: 2,
      validated: true,
      triage_deduped: true,
      severity_override_allowed: false,
    });
    expect(grouped?.finding_ids).toEqual(["finding-1", "finding-2"]);
    expect(grouped?.finding_evidence_paths).toEqual(["evidence/a.txt", "evidence/b.txt"]);
    expect(grouped?.evidence).toEqual([{ path: ref.path, sha256: ref.sha256 }]);
    expect(JSON.stringify(catalog)).not.toContain('"score"');
    expect(JSON.stringify(catalog)).not.toContain('"gate"');
    expect(JSON.stringify(catalog)).not.toContain('"decision"');
  });

  it("keeps candidate memory annotations visible but never validated", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    const ref = await makeEvidence(root);
    await store.append(entryInput("plain-1"));
    await store.append(entryInput("signature-candidate", {
      kind: "signature",
      evidence_refs: [ref],
      signature: {
        fingerprint: "1234abcd5678ef90",
        title: "Known flake",
        owner: "bob",
        reason: "Waiting for reproduction",
        finding_ids: ["old-finding-1"],
        evidence_paths: [ref.path],
      },
    }));

    const catalog = buildFailureSignatureCatalog(root, { generatedAt: GENERATED_AT });
    expect(catalog.finding_count).toBe(0);
    expect(catalog.signature_count).toBe(1);
    expect(catalog.signatures[0]).toMatchObject({
      occurrence_count: 1,
      validated: false,
      triage_deduped: true,
      severity_override_allowed: false,
    });
    expect(issueCodes(catalog.issues)).toEqual(["signature_not_validated"]);
  });

  it("reports broken links, unknown finding ids, and duplicate annotations as typed issues", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    const ref = await makeEvidence(root);
    await store.append(entryInput("signature-broken", {
      kind: "signature",
      status: "validated",
      evidence_refs: [ref],
      signature: {
        fingerprint: "abcdef1234567890",
        title: "Broken annotation",
        owner: "carol",
        reason: "Missing evidence and finding",
        finding_ids: ["unknown-finding"],
        evidence_paths: ["missing-evidence"],
      },
    }));
    await store.append(entryInput("signature-duplicate", {
      kind: "signature",
      evidence_refs: [ref],
      signature: {
        fingerprint: "abcdef1234567890",
        title: "Duplicate annotation",
        owner: "dave",
        reason: "Second triage note",
        finding_ids: ["unknown-finding"],
        evidence_paths: [ref.path],
      },
    }));
    const findings = [createFinding({
      id: "finding-1", title: "Unrelated", fingerprint: "9999aaaa1111bbbb", created_at: GENERATED_AT,
    })];

    const catalog = buildFailureSignatureCatalog(root, { generatedAt: GENERATED_AT, findings });
    const group = catalog.signatures.find((item) => item.fingerprint === "abcdef1234567890");
    expect(group?.validated).toBe(false);
    expect(group?.finding_ids).toContain("unknown-finding");
    expect(group?.evidence).toEqual([{ path: ref.path, sha256: ref.sha256 }]);
    expect(issueCodes(catalog.issues)).toEqual(expect.arrayContaining([
      "duplicate_signature_entry",
      "finding_not_found",
      "missing_evidence",
      "signature_not_validated",
    ]));
  });

  it("redacts signature free text before hashing and persistence", async () => {
    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    const ref = await makeEvidence(root);
    await store.append(entryInput("signature-secret", {
      kind: "signature",
      evidence_refs: [ref],
      signature: {
        fingerprint: "abcdabcdabcdabcd",
        title: SECRET,
        owner: SECRET,
        reason: SECRET,
        finding_ids: [SECRET],
        evidence_paths: [ref.path],
      },
    }));

    const stored = await readFile(path.join(root, ".lemma/memory/entries.ndjson"), "utf8");
    expect(stored).not.toContain(SECRET);
    const catalog = buildFailureSignatureCatalog(root, { generatedAt: GENERATED_AT });
    expect(JSON.stringify(catalog)).not.toContain(SECRET);
  });

  it("fails closed on tampered memory and rejects an invalid fingerprint contract", async () => {
    expect(FailureSignatureLinkV1Schema.safeParse({
      fingerprint: "not-a-fingerprint",
      title: "Broken",
      owner: "owner",
      reason: "bad fingerprint",
      finding_ids: ["finding-1"],
      evidence_paths: ["evidence/a.txt"],
    }).success).toBe(false);

    const root = await makeRoot();
    const store = new TestMemoryStore(root, { clock: () => GENERATED_AT });
    await store.append(entryInput("plain-1"));
    expect(buildFailureSignatureCatalog(root, { generatedAt: GENERATED_AT }).signatures).toEqual([]);

    const logPath = path.join(root, ".lemma/memory/entries.ndjson");
    const raw = await readFile(logPath, "utf8");
    await writeFile(logPath, `${raw.slice(0, -2)}X}\n`, "utf8");
    expect(() => buildFailureSignatureCatalog(root, { generatedAt: GENERATED_AT }))
      .toThrow(MemoryValidationError);
  });
});
