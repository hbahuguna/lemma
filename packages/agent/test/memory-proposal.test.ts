import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  buildJsonSchemas,
  inspectMemorySync,
  MEMORY_PROPOSAL_RESULT_SCHEMA_VERSION,
  MEMORY_PROPOSAL_SCHEMA_VERSION,
  MemoryProposalResultV1Schema,
  resolveMemoryLogPath,
  type MemoryScopeContext,
} from "@testradius/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMemoryProposalPort } from "../src/index.js";

const CLOCK = "2026-11-30T02:03:04.000Z";
const SHA = "9".repeat(64);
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
  build_sha: "build-9",
  viewport: "desktop",
  persona: "functional",
};
const tempRoots: string[] = [];

function proposalInput(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: MEMORY_PROPOSAL_SCHEMA_VERSION,
    id: "candidate-1",
    kind: "fact",
    scope: { ...scope },
    source_refs: [{ path: "notes/source.txt", sha256: SHA }],
    evidence_refs: [{ path: ".lemma/evidence/run-1/note.txt", sha256: SHA }],
    provenance: { source: "agent", run_id: "run-1", actor: "planner", note: "suggested" },
    title: "Checkout hint",
    body: "Use the stable checkout route.",
    tags: ["checkout"],
    metadata: { note: "operator note" },
    ...overrides,
  };
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "lemma-memory-proposal-"));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
});

describe("LEM-248 candidate proposal port", () => {
  it("accepts JSON text and persists only a redacted candidate with typed metadata", async () => {
    const root = await makeRoot();
    const input = proposalInput({
      title: `Checkout ${SECRETS[2]}`,
      body: SECRETS[0],
      provenance: { source: "agent", run_id: "run-1", actor: SECRETS[5], note: SECRETS[1] },
      tags: [SECRETS[4]],
      metadata: { note: SECRETS[3] },
    });
    const port = createMemoryProposalPort({ root, scope, generatedAt: CLOCK });

    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const result = await port.submit(`Proposal:\n${JSON.stringify(input)}\nDone.`);
      const serialized = JSON.stringify(result);

      expect(MemoryProposalResultV1Schema.safeParse(result).success).toBe(true);
      expect(result.schema_version).toBe(MEMORY_PROPOSAL_RESULT_SCHEMA_VERSION);
      expect(result).toMatchObject({
        accepted: true,
        status: "candidate",
        entry_id: "candidate-1",
        reasons: [],
        field_paths: [],
        redacted: true,
      });
      expect(result.entry_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(result.proposal_digest).toMatch(/^[a-f0-9]{64}$/);
      expect(result.authority).toEqual({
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

      const verification = inspectMemorySync(root, { scope });
      expect(verification).toMatchObject({ ok: true, entry_count: 1, issues: [] });
      expect(verification.records[0]!.entry.status).toBe("candidate");
      expect(verification.records[0]!.entry.title).not.toContain(SECRETS[2]);
      expect(verification.records[0]!.entry.body).not.toContain(SECRETS[0]);
      expect(verification.records[0]!.entry.provenance.note).not.toContain(SECRETS[1]);
      expect(verification.records[0]!.entry.tags).not.toContain(SECRETS[4]);

      for (const secret of SECRETS) {
        expect(serialized).not.toContain(secret);
        expect(JSON.stringify(verification)).not.toContain(secret);
      }
      const emitted = [
        ...stdout.mock.calls.map((call) => String(call[0])),
        ...stderr.mock.calls.map((call) => String(call[0])),
      ].join("");
      for (const secret of SECRETS) expect(emitted).not.toContain(secret);
      expect(existsSync(path.join(root, ".lemma", "evidence"))).toBe(false);
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("rejects authority fields and explicit statuses without writing memory", async () => {
    const root = await makeRoot();
    const port = createMemoryProposalPort({ root, scope, generatedAt: CLOCK });
    const forbidden = [
      ["status", "candidate"],
      ["status", "validated"],
      ["score", 99],
      ["gate", "pass"],
      ["severity", "critical"],
      ["finding", { id: "f1" }],
      ["decision", "go"],
      ["decision_outcome", "pass"],
      ["suppression", true],
      ["promotion", true],
      ["evidence", ["x"]],
      ["evidence_creation", true],
      ["phase_order", ["execution", "risk_analysis"]],
      ["memory_write", true],
    ] as const;

    for (const [field, value] of forbidden) {
      const result = await port.submit(proposalInput({ [field]: value }));
      expect(result.accepted).toBe(false);
      expect(result.reasons).toContain("forbidden_authority_field");
      expect(result.field_paths).toContain(field);
      expect(result.status).toBeNull();
      expect(result.proposal_digest).toBeNull();
    }
    expect(inspectMemorySync(root).entry_count).toBe(0);
  });

  it("returns typed invalid-json and schema-invalid reasons with field paths only", async () => {
    const root = await makeRoot();
    const port = createMemoryProposalPort({ root, scope, generatedAt: CLOCK });

    const invalidJson = await port.submit("not json");
    expect(invalidJson).toMatchObject({ accepted: false, reasons: ["invalid_json"], field_paths: [] });

    const invalidSchema = await port.submit(proposalInput({
      title: "",
      body: SECRETS[4],
      kind: "not-a-kind",
    }));
    expect(invalidSchema.accepted).toBe(false);
    expect(invalidSchema.reasons).toContain("schema_invalid");
    expect(invalidSchema.field_paths).toEqual(expect.arrayContaining(["title", "kind"]));
    expect(JSON.stringify(invalidSchema)).not.toContain(SECRETS[4]);
    expect(inspectMemorySync(root).entry_count).toBe(0);
  });

  it("fails closed on scope drift, duplicate ids, and tampered memory", async () => {
    const root = await makeRoot();
    const port = createMemoryProposalPort({ root, scope, generatedAt: CLOCK });

    const drifted = await port.submit(proposalInput({
      id: "scope-drift",
      scope: { ...scope, viewport: "mobile" },
    }));
    expect(drifted).toMatchObject({
      accepted: false,
      reasons: ["scope_mismatch"],
      field_paths: ["scope.viewport"],
    });
    expect(inspectMemorySync(root).entry_count).toBe(0);

    const accepted = await port.submit(proposalInput({ id: "duplicate-id" }));
    expect(accepted.accepted).toBe(true);

    const duplicate = await port.submit(proposalInput({ id: "duplicate-id" }));
    expect(duplicate).toMatchObject({ accepted: false, reasons: ["duplicate_entry"], field_paths: ["id"] });
    expect(inspectMemorySync(root).entry_count).toBe(1);

    const logPath = resolveMemoryLogPath(root);
    const before = await readFile(logPath, "utf8");
    const record = JSON.parse(before.trim()) as { entry: { body: string } };
    record.entry.body = SECRETS[0];
    await writeFile(logPath, `${JSON.stringify(record)}\n`, "utf8");
    const tamperedRaw = await readFile(logPath, "utf8");

    const tampered = await port.submit(proposalInput({ id: "after-tamper" }));
    expect(tampered).toMatchObject({ accepted: false, reasons: ["memory_verification_failed"] });
    expect(await readFile(logPath, "utf8")).toBe(tamperedRaw);
    expect(inspectMemorySync(root).entry_count).toBe(1);
  });

  it("publishes generated schemas and keeps model authority out of the port source", async () => {
    const schemas = buildJsonSchemas();
    const expected = [
      "schemas/memory/memory-proposal.v1.schema.json",
      "schemas/memory/memory-proposal-result.v1.schema.json",
    ];
    expect(Object.keys(schemas)).toEqual(expect.arrayContaining(expected));
    for (const rel of expected) {
      expect((await readFile(path.join(process.cwd(), rel), "utf8")).length).toBeGreaterThan(0);
    }

    const source = await readFile(new URL("../src/memory-proposal.ts", import.meta.url), "utf8");
    for (const forbidden of [
      "promote(",
      "EvidenceStore",
      "writeFile",
      "askLlm",
      "openai",
      "playwright",
      "fetch(",
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });
});
