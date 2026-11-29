import { MemoryPromotionError, MemoryValidationError } from "../errors.js";
import { redactText } from "../redaction.js";
import {
  COVERAGE_LEDGER_SCHEMA_VERSION,
  CoverageLedgerV1Schema,
  CoverageLinkV1Schema,
  type CoverageEvidenceRefV1,
  type CoverageIssueV1,
  type CoverageLedgerV1,
  type CoverageRecordV1,
} from "../schemas/coverage.js";
import type { TestMemoryEntryV1 } from "../schemas/memory.js";

import { validatePromotionEvidence } from "./lifecycle.js";
import type { MemoryScopeContext } from "./policy.js";
import { inspectMemorySync } from "./store.js";

export interface CoverageLedgerOptions {
  /** Report used to verify finding ids and the ship decision. */
  report?: unknown;
  /** Active run context passed to memory verification. */
  scope?: MemoryScopeContext;
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
  /** Injected clock for deterministic snapshots. */
  clock?: () => string;
}

interface ReportLinkContext {
  valid: boolean;
  finding_ids: Set<string>;
  decision: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function reportLinkContext(report: unknown): ReportLinkContext {
  const empty: ReportLinkContext = { valid: false, finding_ids: new Set(), decision: null };
  if (!isRecord(report)) return empty;

  const findingIds = new Set<string>();
  const findings = Array.isArray(report.findings) ? report.findings : [];
  for (const finding of findings) {
    if (!isRecord(finding)) continue;
    if (typeof finding.id === "string" && finding.id.length > 0) {
      findingIds.add(redactText(finding.id));
    }
  }

  let decision: string | null = null;
  if (isRecord(report.decision) && typeof report.decision.decision === "string") {
    decision = redactText(report.decision.decision);
  }
  return { valid: true, finding_ids: findingIds, decision };
}

function evidenceRefsFor(
  coverageEntry: TestMemoryEntryV1,
  testEntry: TestMemoryEntryV1 | undefined,
  paths: readonly string[],
): { refs: CoverageEvidenceRefV1[]; missing: string[] } {
  const available = [...(testEntry?.evidence_refs ?? []), ...coverageEntry.evidence_refs];
  const refs: CoverageEvidenceRefV1[] = [];
  const missing: string[] = [];
  for (const rawPath of paths) {
    const path = redactText(rawPath);
    const match = available.find((ref) => redactText(ref.path) === path);
    if (!match) {
      missing.push(path);
      continue;
    }
    refs.push({ path, sha256: match.sha256 });
  }
  return { refs, missing };
}

function verifyEvidence(root: string, entry: TestMemoryEntryV1, stateDirName: string): boolean {
  if (entry.status !== "validated") return true;
  try {
    validatePromotionEvidence(root, entry, { stateDirName });
    return true;
  } catch (error) {
    return error instanceof MemoryPromotionError;
  }
}

/**
 * Build a deterministic, read-only coverage ledger from verified Test Memory.
 *
 * The ledger is an explanation aid. It records links and verification state but
 * never changes score, gate, decision, or persisted memory.
 */
export function buildCoverageLedger(root: string, options: CoverageLedgerOptions = {}): CoverageLedgerV1 {
  const stateDirName = options.stateDirName ?? ".lemma";
  const inspectionOptions: { stateDirName: string; scope?: MemoryScopeContext } = { stateDirName };
  if (options.scope !== undefined) inspectionOptions.scope = options.scope;
  const verification = inspectMemorySync(root, inspectionOptions);
  if (!verification.ok) {
    throw new MemoryValidationError("Coverage ledger requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }

  const report = reportLinkContext(options.report);
  const byId = new Map<string, TestMemoryEntryV1>();
  for (const record of verification.records) byId.set(redactText(record.entry.id), record.entry);

  const coverageEntries = [...byId.values()]
    .filter((entry) => entry.kind === "coverage")
    .sort((a, b) => a.id.localeCompare(b.id));
  const records: CoverageRecordV1[] = [];
  const issues: CoverageIssueV1[] = [];

  for (const entry of coverageEntries) {
    const entryId = redactText(entry.id);
    const basePath = `entries.${entryId}.coverage`;
    const parsed = CoverageLinkV1Schema.safeParse(entry.coverage);
    if (!parsed.success) {
      issues.push({ path: basePath, code: "invalid_link", entry_id: entryId });
      continue;
    }
    const link = parsed.data;
    const featureId = redactText(link.feature_id);
    const testId = redactText(link.test_id);
    const findingIds = link.finding_ids.map((value) => redactText(value));
    const decision = redactText(link.decision);
    const entryIssues: CoverageIssueV1[] = [];
    const pushIssue = (path: string, code: CoverageIssueV1["code"]): void => {
      entryIssues.push({ path: `${basePath}.${path}`, code, entry_id: entryId });
    };

    const testEntry = byId.get(testId);
    if (!testEntry || testEntry.kind !== "test_case") {
      pushIssue("test_id", "test_not_found");
    } else if (testEntry.status !== "validated") {
      pushIssue("test_id", "test_not_validated");
    }
    if (entry.status !== "validated") pushIssue("status", "coverage_not_validated");
    if (!verifyEvidence(root, entry, stateDirName)) pushIssue("evidence_refs", "evidence_verification_failed");
    if (testEntry?.kind === "test_case" && !verifyEvidence(root, testEntry, stateDirName)) {
      pushIssue("test_id", "evidence_verification_failed");
    }

    const evidence = evidenceRefsFor(
      entry,
      testEntry?.kind === "test_case" ? testEntry : undefined,
      link.evidence_paths,
    );
    for (const missingPath of evidence.missing) {
      pushIssue(`evidence_paths.${missingPath}`, "evidence_missing");
    }

    if (options.report === undefined) {
      pushIssue("report", "report_not_supplied");
    } else if (!report.valid) {
      pushIssue("report", "invalid_report");
    } else {
      findingIds.forEach((id, index) => {
        if (!report.finding_ids.has(id)) pushIssue(`finding_ids[${index}]`, "finding_not_found");
      });
      if (report.decision === null) pushIssue("decision", "decision_missing");
      else if (report.decision !== decision) pushIssue("decision", "decision_mismatch");
    }

    records.push({
      entry_id: entryId,
      feature_id: featureId,
      test_id: testId,
      test_status: testEntry?.kind === "test_case" ? testEntry.status : "missing",
      evidence: evidence.refs,
      finding_ids: findingIds,
      decision,
      validated: entryIssues.length === 0,
    });
    issues.push(...entryIssues);
  }

  records.sort((a, b) =>
    a.feature_id.localeCompare(b.feature_id) ||
    a.test_id.localeCompare(b.test_id) ||
    a.entry_id.localeCompare(b.entry_id),
  );
  issues.sort((a, b) => a.path.localeCompare(b.path) || a.code.localeCompare(b.code));

  return CoverageLedgerV1Schema.parse({
    schema_version: COVERAGE_LEDGER_SCHEMA_VERSION,
    generated_at: options.clock?.() ?? new Date().toISOString(),
    entry_count: verification.entry_count,
    validated_count: records.filter((record) => record.validated).length,
    coverage: records,
    issues,
  });
}
