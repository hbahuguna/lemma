import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  CheckStatus,
  EvidenceStore,
  REPORT_SCHEMA,
  RunStatus,
  Severity,
  buildReport,
  isValidReport,
  normalizeConfidence,
  reportSchema,
  scoreConfidence,
  type Check,
  type Finding,
  type RunStateDomain,
} from "../../src/index.js";
import type { Workflow } from "../../src/workflows.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-report-prov-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function workflow(): Workflow {
  return {
    id: "software",
    name: "Software",
    version: "1.0",
    description: "",
    phases: [
      { name: "risk_analysis", title: "Risk Analysis", required: true },
      { name: "test_planning", title: "Test Planning", required: true },
      { name: "execution", title: "Execution", required: true },
      { name: "evidence_collection", title: "Evidence Collection", required: true },
      { name: "confidence_scoring", title: "Confidence Scoring", required: true },
    ],
  } as unknown as Workflow;
}

function baseState(root: string, runId: string): RunStateDomain {
  const checks: Check[] = [
    {
      id: "c1", title: "C1", domain: "functional", persona: "functional", kind: "static",
      intent: "i", expected: "e", base_weight: 1, weight: 1, status: CheckStatus.PASSED,
      actual: "ok", evidence: [`.lemma/evidence/${runId}/e1.txt`], finding_ids: [], skip_reason: "",
      metadata: {}, started_at: null, completed_at: null,
    } as Check,
  ];
  const findings: Finding[] = [];
  const confidence = scoreConfidence(checks, findings, { halted: false });
  return {
    schema_version: "quality-harness.state/v1",
    run_id: runId,
    status: RunStatus.COMPLETED,
    target: { raw: ".", kind: "directory", resolved: root },
    intent: "test",
    checks,
    findings,
    invalid_findings: [],
    blockers: [],
    risks: [],
    personas: [],
    phases: [
      { name: "risk_analysis", title: "risk_analysis", status: "completed", summary: "", details: {}, started_at: null, completed_at: null },
      { name: "test_planning", title: "test_planning", status: "completed", summary: "", details: {}, started_at: null, completed_at: null },
      { name: "execution", title: "execution", status: "completed", summary: "", details: {}, started_at: null, completed_at: null },
      { name: "evidence_collection", title: "evidence_collection", status: "completed", summary: "", details: {}, started_at: null, completed_at: null },
      { name: "confidence_scoring", title: "confidence_scoring", status: "completed", summary: "", details: {}, started_at: null, completed_at: null },
    ],
    confidence,
    contract_failures: {},
    contract_failure_streaks: {},
    degraded_personas: [],
    kill_switch: { armed: true, threshold: "critical", triggered: false, reason: "", finding_id: "", triggered_at: null, manual: false },
    options: {},
    inventory: {},
    started_at: "2026-01-01T00:00:00Z",
    completed_at: "2026-01-01T00:01:00Z",
    evidence_dir: `.lemma/evidence/${runId}`,
  } as unknown as RunStateDomain;
}

describe("LEM-224 report provenance and score recomputation", () => {
  it("verifies manifest and recomputes scoreConfidence before emitting", async () => {
    await withTempDir(async (root) => {
      const runId = "run-prov-ok";
      const store = new EvidenceStore(root, runId);
      await store.init();
      await store.saveText("e1.txt", "evidence", "text", "", "c1");
      const manifest = await store.finalize({ run_id: runId });
      const state = baseState(root, runId);

      const report = buildReport(state, workflow(), store.summary() as any, String(manifest.generated_at), { root });
      expect(report.schema_version).toBe(REPORT_SCHEMA);
      const proof = (report as any).determinism?.proof;
      expect(proof).toBeTruthy();
      expect(proof.checked).toBe(true);
      expect(proof.manifest_verified).toBe(true);
      expect(proof.score_recomputed).toBe(true);
      expect(proof.score_match).toBe(true);
      expect((report as any).decision?.decision).toBe("ship");
    });
  });

  it("forces hold with typed provenance failure on score mismatch", async () => {
    await withTempDir(async (root) => {
      const runId = "run-prov-mismatch";
      const store = new EvidenceStore(root, runId);
      await store.init();
      await store.saveText("e1.txt", "evidence", "text", "", "c1");
      const manifest = await store.finalize({ run_id: runId });
      const state = baseState(root, runId);
      // Tamper reported confidence
      (state as any).confidence = normalizeConfidence({ score: 99, band: "high", coverage: 100, rationale: "fake", limitations: [], penalties: {}, domain_scores: {}, breakdown: {}, gate: { status: "pass", reasons: [], policy: "advisory-v1" } });

      const report = buildReport(state, workflow(), store.summary() as any, String(manifest.generated_at), { root });
      expect((report as any).decision?.decision).toBe("hold");
      expect((report as any).confidence?.score).toBe(0);
      const proof = (report as any).determinism?.proof;
      expect(proof.score_match).toBe(false);
      expect(proof.error?.code).toBe("provenance_error");
      expect(((report as any).limitations ?? []).some((l: string) => String(l).includes("Provenance verification failed"))).toBe(true);
    });
  });

  it("forces hold when manifest verification fails (tampered evidence)", async () => {
    await withTempDir(async (root) => {
      const runId = "run-prov-tamper";
      const store = new EvidenceStore(root, runId);
      await store.init();
      const rel = await store.saveText("e1.txt", "evidence", "text", "", "c1");
      const manifest = await store.finalize({ run_id: runId });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(path.join(root, rel), "tampered", "utf8");
      const state = baseState(root, runId);

      const report = buildReport(state, workflow(), store.summary() as any, String(manifest.generated_at), { root });
      expect((report as any).decision?.decision).toBe("hold");
      const proof = (report as any).determinism?.proof;
      expect(proof.manifest_verified).toBe(false);
      expect((proof.failures ?? []).includes("manifest_verification_failed")).toBe(true);
    });
  });

  it("adds determinism.proof additively and remains schema-valid for old consumers", async () => {
    await withTempDir(async (root) => {
      const runId = "run-prov-schema";
      const store = new EvidenceStore(root, runId);
      await store.init();
      await store.saveText("e1.txt", "evidence", "text", "", "c1");
      const manifest = await store.finalize({ run_id: runId });
      const state = baseState(root, runId);

      const report = buildReport(state, workflow(), store.summary() as any, String(manifest.generated_at), { root });
      expect((report as any).determinism?.proof).toBeTruthy();
      // Old consumers still see schema version and core fields
      expect(["lemma.report/v1", "quality-harness.report/v1"]).toContain(report.schema_version);
      expect(isValidReport(report, reportSchema())).toBe(true);
    });
  });
});
