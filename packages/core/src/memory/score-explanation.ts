import { createHash } from "node:crypto";

import { redactText } from "../redaction.js";
import type { TestMemoryEntryV1 } from "../schemas/memory.js";
import {
  SCORE_EXPLANATION_REASONS,
  SCORE_EXPLANATION_SCHEMA_VERSION,
  ScoreExplanationV1Schema,
  type ScoreExplanationAuthority,
  type ScoreExplanationCounterfactualV1,
  type ScoreExplanationGapClaimV1,
  type ScoreExplanationIssueV1,
  type ScoreExplanationV1,
  type ScoreExplanationReason,
  type ScoreProjectionV1,
} from "../schemas/score-explanation.js";

import { buildCoverageLedger } from "./coverage.js";
import { buildGapsSuppressionsLedger } from "./gaps-suppressions.js";
import { validatePromotionEvidence } from "./lifecycle.js";
import type { MemoryScopeContext } from "./policy.js";
import { summaryCitationId } from "./summary-citations.js";
import { EMPTY_MEMORY_DIGEST, canonicalMemoryJson, inspectMemorySync } from "./store.js";

const SAFE_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ScoreExplanationOptions {
  /** Authoritative report. Only its confidence block is read; it is never re-scored. */
  report?: unknown;
  /** Active run context passed to memory verification. */
  scope?: MemoryScopeContext;
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
  /** Deterministic timestamp. Prefer this over `clock` in tests. */
  generatedAt?: string;
  /** Injected clock used when `generatedAt` is absent. */
  clock?: () => string;
  /** Include the read-only LEM-069 suppression store. Defaults to true. */
  includeLegacySuppressions?: boolean;
}

type ExplanationPayload = Omit<ScoreExplanationV1, "explanation_digest">;

function authority(): ScoreExplanationAuthority {
  return {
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
  };
}

function safeText(value: string): string {
  return redactText(value);
}

function safeNullable(value: string | null): string | null {
  if (value === null) return null;
  const redacted = safeText(value);
  return redacted.length === 0 ? null : redacted;
}

function sortedIssues(issues: readonly ScoreExplanationIssueV1[]): ScoreExplanationIssueV1[] {
  const rank = new Map(SCORE_EXPLANATION_REASONS.map((reason, index) => [reason, index]));
  return [...issues].sort((left, right) =>
    left.path.localeCompare(right.path) ||
    (rank.get(left.code) ?? 0) - (rank.get(right.code) ?? 0) ||
    String(left.entry_id ?? "").localeCompare(String(right.entry_id ?? "")),
  ).map((issue) => ({
    path: safeText(issue.path),
    code: issue.code,
    entry_id: safeNullable(issue.entry_id),
  }));
}

function issue(
  path: string,
  code: ScoreExplanationReason,
  entryId: string | null = null,
): ScoreExplanationIssueV1 {
  return {
    path: safeText(path),
    code,
    entry_id: safeNullable(entryId),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractProjection(report: unknown): {
  projection: ScoreProjectionV1 | null;
  runId: string | null;
  issues: ScoreExplanationIssueV1[];
} {
  const issues: ScoreExplanationIssueV1[] = [];
  if (!isRecord(report)) return { projection: null, runId: null, issues: [issue("report", "invalid_report")] };

  const rawRunId = typeof report.run_id === "string" ? safeText(report.run_id) : "";
  const runId = SAFE_RUN_ID.test(rawRunId) ? rawRunId : null;
  if (typeof report.run_id === "string" && runId === null) {
    issues.push(issue("report.run_id", "invalid_report"));
  }

  const confidence = report.confidence;
  if (!isRecord(confidence)) {
    return { projection: null, runId, issues: [...issues, issue("report.confidence", "invalid_report")] };
  }

  const score = confidence.score;
  const coverage = confidence.coverage;
  const band = typeof confidence.band === "string" ? safeText(confidence.band) : "";
  const rationale = typeof confidence.rationale === "string" ? safeText(confidence.rationale) : "";
  const limitationsRaw = confidence.limitations;
  const limitations = Array.isArray(limitationsRaw) && limitationsRaw.every((item) => typeof item === "string")
    ? limitationsRaw.map((item) => safeText(item)).filter((item) => item.length > 0)
    : null;

  if (
    typeof score !== "number" || !Number.isFinite(score) ||
    typeof coverage !== "number" || !Number.isFinite(coverage) ||
    band.length === 0 || rationale.length === 0 || limitations === null
  ) {
    return { projection: null, runId, issues: [...issues, issue("report.confidence", "invalid_report")] };
  }

  return {
    projection: {
      source: "report.confidence",
      score,
      band,
      coverage,
      rationale,
      limitations,
    },
    runId,
    issues,
  };
}

function evidenceRunId(refPath: string, stateDirName: string): string | null {
  const prefix = `${stateDirName}/evidence/`;
  if (!refPath.startsWith(prefix)) return null;
  const runId = refPath.slice(prefix.length).split("/")[0] ?? "";
  return SAFE_RUN_ID.test(runId) ? runId : null;
}

function verifiedGapCitationIds(
  root: string,
  entry: TestMemoryEntryV1,
  stateDirName: string,
): string[] | null {
  if (entry.evidence_refs.length === 0) return null;
  try {
    validatePromotionEvidence(root, entry, { stateDirName });
  } catch {
    return null;
  }
  return entry.evidence_refs.map((ref) => summaryCitationId(ref)).sort((a, b) => a.localeCompare(b));
}

function verifiedCoverageCitationIds(
  root: string,
  entries: ReadonlyMap<string, TestMemoryEntryV1>,
  validatedRecords: readonly { entry_id: string; evidence: readonly { path: string; sha256: string }[] }[],
  stateDirName: string,
): { ids: string[]; invalid: boolean } {
  const ids = new Set<string>();
  let invalid = false;

  for (const record of validatedRecords) {
    const entry = entries.get(record.entry_id);
    if (!entry) {
      invalid = true;
      continue;
    }
    for (const ref of record.evidence) {
      const runId = evidenceRunId(ref.path, stateDirName);
      if (!runId) {
        invalid = true;
        continue;
      }
      const scoped: TestMemoryEntryV1 = {
        ...entry,
        evidence_refs: [{ path: ref.path, sha256: ref.sha256 }],
        provenance: { ...entry.provenance, run_id: runId },
      };
      try {
        validatePromotionEvidence(root, scoped, { stateDirName });
        ids.add(summaryCitationId(ref));
      } catch {
        invalid = true;
      }
    }
  }

  return { ids: [...ids].sort((a, b) => a.localeCompare(b)), invalid };
}

function digestPayload(payload: ExplanationPayload): string {
  return createHash("sha256").update(canonicalMemoryJson(payload), "utf8").digest("hex");
}

function finalize(payload: ExplanationPayload): ScoreExplanationV1 {
  return ScoreExplanationV1Schema.parse({
    ...payload,
    explanation_digest: digestPayload(payload),
  });
}

/**
 * Build a deterministic, read-only explanation of an already-computed score.
 *
 * The projection may describe verified coverage gaps and what evidence would be
 * needed to close them. It never computes a score, reweights the formula,
 * creates a finding, changes severity, suppresses anything, or writes state.
 */
export async function buildScoreExplanation(
  root: string,
  options: ScoreExplanationOptions = {},
): Promise<ScoreExplanationV1> {
  const generatedAt = options.generatedAt ?? options.clock?.() ?? new Date().toISOString();
  const stateDirName = options.stateDirName ?? ".lemma";
  const extraction = extractProjection(options.report);
  const issues = [...extraction.issues];

  const base = {
    schema_version: SCORE_EXPLANATION_SCHEMA_VERSION,
    generated_at: generatedAt,
    status: "available" as const,
    run_id: extraction.runId,
    memory_digest: EMPTY_MEMORY_DIGEST,
    score_projection: extraction.projection,
    gap_claims: [] as ScoreExplanationGapClaimV1[],
    counterfactuals: [] as ScoreExplanationCounterfactualV1[],
    coverage_citation_ids: [] as string[],
    issues,
    projection_only: true as const,
    authority: authority(),
  };

  const verificationOptions: { stateDirName: string; scope?: MemoryScopeContext } = { stateDirName };
  if (options.scope !== undefined) verificationOptions.scope = options.scope;

  let verification;
  try {
    verification = inspectMemorySync(root, verificationOptions);
  } catch {
    return finalize({ ...base, status: "unavailable", issues: sortedIssues([
      ...issues,
      issue("memory", "memory_verification_failed"),
    ]) });
  }

  base.memory_digest = verification.digest;
  if (!verification.ok) {
    issues.push(issue("memory", "memory_verification_failed"));
    if (options.scope !== undefined && verification.issues.some((item) => item.path === "entry.scope")) {
      issues.push(issue("memory.scope", "scope_mismatch"));
    }
    return finalize({ ...base, status: "unavailable", score_projection: null, issues: sortedIssues(issues) });
  }

  if (options.scope !== undefined && verification.issues.some((item) => item.path === "entry.scope")) {
    issues.push(issue("memory.scope", "scope_mismatch"));
  }
  if (extraction.projection === null) {
    return finalize({ ...base, status: "unavailable", score_projection: null, issues: sortedIssues(issues) });
  }

  const byId = new Map<string, TestMemoryEntryV1>();
  for (const record of verification.records) byId.set(safeText(record.entry.id), record.entry);

  let coverage;
  try {
    coverage = buildCoverageLedger(root, {
      ...(options.report !== undefined ? { report: options.report } : {}),
      ...(options.scope !== undefined ? { scope: options.scope } : {}),
      stateDirName,
      clock: () => generatedAt,
    });
  } catch {
    issues.push(issue("coverage", "coverage_unverified"));
    coverage = null;
  }

  if (coverage) {
    const verified = verifiedCoverageCitationIds(
      root,
      byId,
      coverage.coverage.filter((record) => record.validated),
      stateDirName,
    );
    base.coverage_citation_ids = verified.ids;
    if (verified.invalid) issues.push(issue("coverage.evidence", "coverage_unverified"));
  }

  let gapLedger;
  try {
    gapLedger = await buildGapsSuppressionsLedger(root, {
      now: generatedAt,
      generatedAt,
      ...(options.scope !== undefined ? { scope: options.scope } : {}),
      stateDirName,
      ...(options.includeLegacySuppressions !== undefined
        ? { includeLegacySuppressions: options.includeLegacySuppressions }
        : {}),
    });
  } catch {
    return finalize({ ...base, status: "unavailable", score_projection: null, issues: sortedIssues([
      ...issues,
      issue("memory.gaps", "memory_verification_failed"),
    ]) });
  }

  for (const ledgerIssue of gapLedger.issues) {
    issues.push(issue(ledgerIssue.path, ledgerIssue.code, ledgerIssue.entry_id));
  }

  for (const gap of gapLedger.gaps) {
    if (!gap.validated) continue;
    const entry = byId.get(gap.entry_id);
    if (!entry || entry.kind !== "gap" || entry.status !== "validated") {
      issues.push(issue(`gaps.${gap.entry_id}.status`, "gap_evidence_unverified", gap.entry_id));
      continue;
    }
    const citationIds = verifiedGapCitationIds(root, entry, stateDirName);
    if (citationIds === null) {
      issues.push(issue(`gaps.${gap.entry_id}.evidence_refs`, "gap_evidence_unverified", gap.entry_id));
      continue;
    }

    const gapClaim: ScoreExplanationGapClaimV1 = {
      entry_id: safeText(gap.entry_id),
      reason: gap.reason,
      owner: safeText(gap.owner),
      detail: safeText(gap.detail),
      unblock_action: safeText(gap.unblock_action),
      check_id: safeNullable(gap.check_id),
      counts_as_pass: false,
      citation_ids: citationIds,
    };
    base.gap_claims.push(gapClaim);

    const counterfactual: ScoreExplanationCounterfactualV1 = {
      gap_entry_id: gapClaim.entry_id,
      check_id: gapClaim.check_id,
      evidence_need: "manifest_verified_rerun_evidence",
      unblock_action: gapClaim.unblock_action,
      citation_ids: citationIds,
      scored: false,
    };
    base.counterfactuals.push(counterfactual);
  }

  base.issues = sortedIssues(issues);
  return finalize(base);
}
