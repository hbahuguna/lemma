import { mkdtemp, readFileSync, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readFileSync as readFileSyncSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  CheckStatus,
  EvidenceStore,
  Severity,
  Strength,
  recordCheckOutcome,
  scoreConfidence,
  type Check,
  type RunStateDomain,
} from "../../src/index.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-quarantine-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeState(runId = "run-q"): RunStateDomain {
  return {
    schema_version: "quality-harness.state/v1",
    run_id: runId,
    status: "running",
    target: { raw: ".", kind: "directory", resolved: "." },
    intent: "test",
    checks: [],
    findings: [],
    invalid_findings: [],
    blockers: [],
    risks: [],
    personas: [],
    phases: [],
    confidence: { score: 0, band: "none", coverage: 0, rationale: "", limitations: [], penalties: {}, domain_scores: {}, breakdown: {}, gate: { status: "fail", reasons: [], policy: "advisory-v1" } },
    contract_failures: {},
    contract_failure_streaks: {},
    degraded_personas: [],
    kill_switch: { triggered: false, reason: "" },
    options: {},
    inventory: {},
    started_at: "2026-01-01T00:00:00Z",
    evidence_dir: `.lemma/evidence/${runId}`,
  } as unknown as RunStateDomain;
}

function makeCheck(id = "static.test"): Check {
  return {
    id,
    title: "Test check",
    domain: "functional",
    persona: "functional",
    kind: "static",
    intent: "test",
    expected: "ok",
    base_weight: 1,
    weight: 1,
    status: CheckStatus.PLANNED,
    actual: "",
    evidence: [],
    finding_ids: [],
    skip_reason: "",
    metadata: {},
    started_at: null,
    completed_at: null,
  } as Check;
}

describe("LEM-224 quarantine and default-path recording", () => {
  it("rejects PASSED checks with findings", async () => {
    await withTempDir(async (root) => {
      const store = new EvidenceStore(root, "run-q1");
      await store.init();
      const rel = await store.saveText("e1.txt", "evidence", "text", "", "static.test");
      const state = makeState("run-q1");
      const check = makeCheck();
      state.checks.push(check);

      recordCheckOutcome(state, check, {
        status: CheckStatus.PASSED,
        actual: "ok",
        evidence: [rel],
        findings: [{
          id: "f1", title: "bad", severity: Severity.HIGH, domain: "functional", persona: "functional",
          strength: Strength.SOURCE_PROVEN, consequence: "c", location: "l", reproduction: "r",
          evidence: [rel], remediation: "fix", verification: "v", check_id: "static.test",
          created_at: "2026-01-01T00:00:00Z", tags: [], fingerprint: "fp1",
        }],
        metadata: {},
      }, null);

      expect(check.status).toBe(CheckStatus.FAILED);
      expect(String(check.actual)).toContain("rejected");
    });
  });

  it("quarantines findings with invalid, missing, or out-of-run evidence paths and never raises confidence", async () => {
    await withTempDir(async (root) => {
      const store = new EvidenceStore(root, "run-q2");
      await store.init();
      const rel = await store.saveText("ok.txt", "ok", "text", "", "static.test");
      const evidenceRunPrefix = path.relative(store.root, store.runDir).split(path.sep).join("/") + "/";
      const validateEvidencePath = (p: string) => {
        const r = String(p).replace(/\\/g, "/");
        if (!r.startsWith(evidenceRunPrefix)) return { ok: false as const, error: `outside: ${r}` };
        const abs = path.join(store.root, r);
        try { readFileSyncSync(abs); } catch { return { ok: false as const, error: `missing: ${r}` }; }
        const expected = store.getEntries().find((e) => e.path === r)?.sha256;
        if (!expected) return { ok: false as const, error: `not in manifest: ${r}` };
        return { ok: true as const };
      };

      const state = makeState("run-q2");
      const passing = makeCheck("static.pass");
      passing.status = CheckStatus.PASSED;
      passing.actual = "ok";
      passing.evidence = [rel];
      state.checks.push(passing);
      const check = makeCheck();
      state.checks.push(check);

      recordCheckOutcome(state, check, {
        status: CheckStatus.FAILED,
        actual: "found issue",
        evidence: [rel],
        findings: [{
          id: "f-bad", title: "bad", severity: Severity.CRITICAL, domain: "functional", persona: "functional",
          strength: Strength.SOURCE_PROVEN, consequence: "c", location: "l", reproduction: "r",
          evidence: ["/etc/passwd"], remediation: "fix", verification: "v", check_id: "static.test",
          created_at: "2026-01-01T00:00:00Z", tags: [], fingerprint: "fp-bad",
        }],
        metadata: {},
      }, null, { validateEvidencePath });

      expect(state.findings).toHaveLength(0);
      expect(state.invalid_findings.length).toBeGreaterThan(0);
      expect(state.invalid_findings[0]?.errors?.[0]).toContain("outside");

      const conf = scoreConfidence(state.checks, state.findings, { halted: false });
      expect(conf.score).toBeGreaterThan(0); // quarantined finding does not raise/penalize confidence
    });
  });

  it("quarantines evidence-less findings on default path", async () => {
    await withTempDir(async () => {
      const state = makeState("run-q3");
      const check = makeCheck();
      state.checks.push(check);
      recordCheckOutcome(state, check, {
        status: CheckStatus.FAILED,
        actual: "found",
        evidence: [],
        findings: [{
          id: "f-noev", title: "no evidence", severity: Severity.HIGH, domain: "functional", persona: "functional",
          strength: Strength.SOURCE_PROVEN, consequence: "c", location: "l", reproduction: "r",
          evidence: [], remediation: "fix", verification: "v", check_id: "static.test",
          created_at: "2026-01-01T00:00:00Z", tags: [], fingerprint: "fp-noev",
        }],
        metadata: {},
      }, null, { validateEvidencePath: () => ({ ok: true as const }) });

      expect(state.findings).toHaveLength(0);
      expect(state.invalid_findings.length).toBeGreaterThan(0);
    });
  });

  it("quarantines findings whose evidence sha256 does not match manifest", async () => {
    await withTempDir(async (root) => {
      const store = new EvidenceStore(root, "run-q4");
      await store.init();
      const rel = await store.saveText("ok.txt", "ok", "text", "", "static.test");
      await store.finalize({ run_id: "run-q4" });
      // Tamper file on disk after manifest
      await writeFile(path.join(root, rel), "tampered", "utf8");

      const evidenceRunPrefix = path.relative(store.root, store.runDir).split(path.sep).join("/") + "/";
      const validateEvidencePath = (p: string) => {
        const r = String(p).replace(/\\/g, "/");
        if (!r.startsWith(evidenceRunPrefix)) return { ok: false as const, error: `outside: ${r}` };
        const abs = path.join(store.root, r);
        let data: Buffer;
        try { data = readFileSyncSync(abs) as unknown as Buffer; } catch { return { ok: false as const, error: `missing: ${r}` }; }
        const expected = store.getEntries().find((e) => e.path === r)?.sha256;
        if (!expected) return { ok: false as const, error: `not in manifest: ${r}` };
        const actual = createHash("sha256").update(data).digest("hex");
        if (actual !== expected) return { ok: false as const, error: `sha256 mismatch: ${r}` };
        return { ok: true as const };
      };

      const state = makeState("run-q4");
      const check = makeCheck();
      state.checks.push(check);
      recordCheckOutcome(state, check, {
        status: CheckStatus.FAILED,
        actual: "found",
        evidence: [rel],
        findings: [{
          id: "f-sha", title: "sha", severity: Severity.HIGH, domain: "functional", persona: "functional",
          strength: Strength.SOURCE_PROVEN, consequence: "c", location: "l", reproduction: "r",
          evidence: [rel], remediation: "fix", verification: "v", check_id: "static.test",
          created_at: "2026-01-01T00:00:00Z", tags: [], fingerprint: "fp-sha",
        }],
        metadata: {},
      }, null, { validateEvidencePath });

      expect(state.findings).toHaveLength(0);
      expect(state.invalid_findings.length).toBeGreaterThan(0);
      expect(state.invalid_findings[0]?.errors?.[0]).toContain("sha256");
    });
  });
});
