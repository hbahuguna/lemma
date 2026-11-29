import path from "node:path";

import { EvidenceStore } from "./evidence.js";
import { EMPTY_MEMORY_DIGEST, inspectMemorySync } from "./memory/store.js";
import { type Check, type Finding } from "./models.js";
import { scoreConfidence } from "./scoring.js";

export const REPLAY_VOLATILE_FIELDS = new Set([
  "generated_at",
  "started_at",
  "completed_at",
  "updated_at",
  "duration_ms",
  "elapsed_ms",
  "timing_ms",
  "wall_clock_ms",
  "signed_at",
  "manifest_sha256",
  "captured_at",
  "timing",
  "load_time_ms",
  "response_time_ms",
  "ttfb_ms",
  "fcp_ms",
  "lcp_ms",
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) out[k] = stableSortValue(value[k]);
    return out;
  }
  return value;
}

/**
 * Normalize a report for replay comparison.
 * Removes only documented volatile fields; never hides findings, checks,
 * weights, score, gate, decision, blocker, or coverage count.
 */
export function normalizeReplayReport(report: unknown): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (isRecord(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) {
        if (REPLAY_VOLATILE_FIELDS.has(k)) {
          out[k] = "[volatile]";
          continue;
        }
        out[k] = walk(val);
      }
      return out;
    }
    return v;
  };
  return stableSortValue(walk(report));
}

export interface ReplayDiff {
  path: string;
  expected: unknown;
  actual: unknown;
}

function diffValues(expected: unknown, actual: unknown, base = ""): ReplayDiff[] {
  if (Object.is(expected, actual)) return [];
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) {
      return [{ path: base || "$", expected, actual }];
    }
    const diffs: ReplayDiff[] = [];
    for (let i = 0; i < expected.length; i += 1) {
      diffs.push(...diffValues(expected[i], actual[i], `${base}[${i}]`));
    }
    return diffs;
  }
  if (isRecord(expected) && isRecord(actual)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    const diffs: ReplayDiff[] = [];
    for (const k of [...keys].sort()) {
      diffs.push(...diffValues(expected[k], actual[k], base ? `${base}.${k}` : k));
    }
    return diffs;
  }
  return [{ path: base || "$", expected, actual }];
}

export function diffReplayReports(expected: unknown, actual: unknown): ReplayDiff[] {
  return diffValues(normalizeReplayReport(expected), normalizeReplayReport(actual));
}

function decisionForReport(status: string, confidence: Record<string, unknown>): { decision: string; rationale: string } {
  const gate = isRecord(confidence.gate) ? confidence.gate : {};
  const gateStatus = typeof gate.status === "string" ? gate.status : "warn";
  if (status === "halted") {
    return { decision: "hold", rationale: "Execution was halted by the kill switch; the evidence set is intentionally incomplete." };
  }
  if (status === "failed") {
    return { decision: "hold", rationale: "The harness run failed before producing a complete evidence set." };
  }
  if (gateStatus === "pass") {
    return { decision: "ship", rationale: "Executed checks support a release decision within the stated scope; gaps remain visible in the report." };
  }
  if (gateStatus === "fail") {
    return { decision: "hold", rationale: "Critical/high risk or low confidence blocks an advisory release decision." };
  }
  return { decision: "review", rationale: "Evidence is useful but incomplete or accompanied by high-severity findings; review before shipping." };
}

export interface ReplayResult {
  ok: boolean;
  equal: boolean;
  tampered: boolean;
  diffs: ReplayDiff[];
  recomputed: {
    score: number;
    band: string;
    gate_status: string;
    decision: string;
  };
  reported: {
    score: number;
    band: string;
    gate_status: string;
    decision: string;
  };
  memory: {
    checked: boolean;
    digest_present: boolean;
    legacy_absent: boolean;
    reported: string | null;
    current: string;
    equal: boolean;
    entry_count: number | null;
    issues: unknown[];
    error: string | null;
  };
  evidence: Record<string, unknown>;
}

export function replayReport(input: {
  report: Record<string, unknown>;
  evidenceDir: string;
  root?: string;
  stateDirName?: string;
  signingKey?: Uint8Array | Buffer | string;
}): ReplayResult {
  const report = input.report;
  const evidenceDir = path.resolve(input.evidenceDir);
  const runId = String(report.run_id ?? "");
  const root = input.root ? path.resolve(input.root) : path.resolve(evidenceDir, "..", "..", "..");
  const store = new EvidenceStore(
    root,
    runId,
    input.signingKey !== undefined ? { signingKey: input.signingKey } : undefined,
  );
  const verification = store.verifySync();

  const checks = Array.isArray(report.checks) ? (report.checks as unknown as Check[]) : [];
  const findings = Array.isArray(report.findings) ? (report.findings as unknown as Finding[]) : [];
  const status = String(report.status ?? "completed");
  const halted = status === "halted";
  const killSwitch = isRecord(report.kill_switch) ? report.kill_switch : {};
  const killReason = typeof killSwitch.reason === "string" ? killSwitch.reason : "";

  const recomputedConfidence = scoreConfidence(checks, findings, {
    halted,
    ...(killReason ? { killReason } : {}),
  }) as unknown as Record<string, unknown>;
  const recomputedDecision = decisionForReport(status, recomputedConfidence);

  const reportedConfidence = isRecord(report.confidence) ? report.confidence : {};
  const reportedGate = isRecord(reportedConfidence.gate) ? reportedConfidence.gate : {};
  const reportedDecision = isRecord(report.decision) ? report.decision : {};

  const recomputed = {
    score: Number(recomputedConfidence.score ?? 0),
    band: String(recomputedConfidence.band ?? ""),
    gate_status: String((isRecord(recomputedConfidence.gate) ? recomputedConfidence.gate.status : "") ?? ""),
    decision: recomputedDecision.decision,
  };
  const reportedVals = {
    score: Number(reportedConfidence.score ?? 0),
    band: String(reportedConfidence.band ?? ""),
    gate_status: String(reportedGate.status ?? ""),
    decision: String(reportedDecision.decision ?? ""),
  };

  const determinism = isRecord(report.determinism) ? report.determinism : {};
  const proof = isRecord(determinism.proof) ? determinism.proof : {};
  const reportedDigest = typeof proof.memory_digest === "string" ? proof.memory_digest : null;
  const legacyAbsent = reportedDigest === null;

  let currentDigest = EMPTY_MEMORY_DIGEST;
  let memoryEntryCount: number | null = null;
  let memoryIssues: unknown[] = [];
  let memoryChecked = false;
  let memoryError: string | null = null;
  try {
    const memoryOptions: { stateDirName?: string } = {};
    if (input.stateDirName !== undefined) memoryOptions.stateDirName = input.stateDirName;
    const memory = inspectMemorySync(root, memoryOptions);
    memoryChecked = true;
    currentDigest = memory.digest;
    memoryEntryCount = memory.entry_count;
    memoryIssues = memory.issues;
    if (!memory.ok) memoryError = "memory_verification_failed";
  } catch (error) {
    memoryError = error instanceof Error ? error.message : String(error);
  }

  // A legacy report with no memory_digest is only equivalent to an empty store.
  const memoryEqual =
    memoryError === null &&
    (legacyAbsent ? currentDigest === EMPTY_MEMORY_DIGEST : reportedDigest === currentDigest);

  const cleanDiffs: ReplayDiff[] = [];
  if (verification.tampered) {
    cleanDiffs.push({
      path: "evidence.manifest",
      expected: "verified",
      actual: verification.signature_error || "tampered",
    });
  }
  if (!memoryEqual) {
    cleanDiffs.push({
      path: "determinism.proof.memory_digest",
      expected: legacyAbsent ? "empty-memory" : currentDigest,
      actual: memoryError ?? reportedDigest ?? "absent",
    });
  }
  if (recomputed.score !== reportedVals.score) cleanDiffs.push({ path: "confidence.score", expected: recomputed.score, actual: reportedVals.score });
  if (recomputed.band !== reportedVals.band) cleanDiffs.push({ path: "confidence.band", expected: recomputed.band, actual: reportedVals.band });
  if (recomputed.gate_status !== reportedVals.gate_status) cleanDiffs.push({ path: "confidence.gate.status", expected: recomputed.gate_status, actual: reportedVals.gate_status });
  if (recomputed.decision !== reportedVals.decision) cleanDiffs.push({ path: "decision.decision", expected: recomputed.decision, actual: reportedVals.decision });

  return {
    ok: cleanDiffs.length === 0,
    equal: cleanDiffs.length === 0,
    tampered: verification.tampered === true,
    diffs: cleanDiffs,
    recomputed,
    reported: reportedVals,
    memory: {
      checked: memoryChecked,
      digest_present: reportedDigest !== null,
      legacy_absent: legacyAbsent,
      reported: reportedDigest,
      current: currentDigest,
      equal: memoryEqual,
      entry_count: memoryEntryCount,
      issues: memoryIssues,
      error: memoryError,
    },
    evidence: {
      checked: verification.checked,
      signature_valid: verification.signature_valid,
      signature_error: verification.signature_error,
      tampered: verification.tampered,
      missing: verification.missing,
      mismatches: verification.mismatches,
    },
  };
}
