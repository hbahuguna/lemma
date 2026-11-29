import { MemoryPromotionError, MemoryValidationError } from "../errors.js";
import { redactText } from "../redaction.js";
import {
  GAPS_SUPPRESSIONS_LEDGER_SCHEMA_VERSION,
  GapsSuppressionsLedgerV1Schema,
  TestGapLinkV1Schema,
  TestSuppressionLinkV1Schema,
  type GapRecordV1,
  type GapSuppressionIssueV1,
  type GapsSuppressionsLedgerV1,
  type LedgerEvidenceRefV1,
  type SuppressionRecordV1,
} from "../schemas/gaps-suppressions.js";
import type { TestMemoryEntryV1 } from "../schemas/memory.js";
import { SuppressionStore } from "../suppressions.js";

import { validatePromotionEvidence } from "./lifecycle.js";
import type { MemoryScopeContext } from "./policy.js";
import { inspectMemorySync } from "./store.js";

export interface GapsSuppressionsLedgerOptions {
  /** Injected clock used for expiry classification. Defaults to wall clock. */
  now?: string;
  /** Injected clock for `generated_at`. Defaults to `now`. */
  generatedAt?: string;
  /** Active run context passed to memory verification. */
  scope?: MemoryScopeContext;
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
  /** Observed signals that invalidate memory-backed suppressions. */
  observedInvalidationTriggers?: readonly string[];
  /** Include the read-only LEM-069 suppression store. Defaults to true. */
  includeLegacySuppressions?: boolean;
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

function evidenceRefsFor(
  entry: TestMemoryEntryV1,
  paths: readonly string[],
): { refs: LedgerEvidenceRefV1[]; missing: string[] } {
  const refs: LedgerEvidenceRefV1[] = [];
  const missing: string[] = [];
  for (const rawPath of paths) {
    const path = redactText(rawPath);
    const match = entry.evidence_refs.find((ref) => redactText(ref.path) === path);
    if (!match) {
      missing.push(path);
      continue;
    }
    refs.push({ path, sha256: match.sha256 });
  }
  return { refs, missing };
}

/**
 * Build a deterministic, read-only gap/suppression ledger from verified memory.
 *
 * Gaps can never be passes and suppressions can never override severity. This
 * ledger explains coverage gaps and annotations; it is not a scoring engine.
 */
export async function buildGapsSuppressionsLedger(
  root: string,
  options: GapsSuppressionsLedgerOptions = {},
): Promise<GapsSuppressionsLedgerV1> {
  const stateDirName = options.stateDirName ?? ".lemma";
  const now = options.now ?? new Date().toISOString();
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) {
    throw new MemoryValidationError("Invalid ledger clock", { field: "now" });
  }
  const generatedAt = options.generatedAt ?? now;
  const inspectionOptions: { stateDirName: string; scope?: MemoryScopeContext } = { stateDirName };
  if (options.scope !== undefined) inspectionOptions.scope = options.scope;
  const verification = inspectMemorySync(root, inspectionOptions);
  if (!verification.ok) {
    throw new MemoryValidationError("Gap/suppression ledger requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }

  const issues: GapSuppressionIssueV1[] = [];
  const gaps: GapRecordV1[] = [];
  const suppressions: SuppressionRecordV1[] = [];
  const observedTriggers = new Set((options.observedInvalidationTriggers ?? []).map((value) => redactText(value)));
  const entries = [...verification.records]
    .map((record) => record.entry)
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const entry of entries) {
    const entryId = redactText(entry.id);
    if (entry.kind === "gap") {
      const basePath = `entries.${entryId}.gap`;
      const parsed = TestGapLinkV1Schema.safeParse(entry.gap);
      if (!parsed.success) {
        issues.push({ path: basePath, code: "invalid_gap", entry_id: entryId });
        continue;
      }
      const entryIssues: GapSuppressionIssueV1[] = [];
      if (entry.status !== "validated") {
        entryIssues.push({ path: `${basePath}.status`, code: "gap_not_validated", entry_id: entryId });
      }
      if (!verifyEvidence(root, entry, stateDirName)) {
        entryIssues.push({ path: `${basePath}.evidence_refs`, code: "evidence_verification_failed", entry_id: entryId });
      }
      gaps.push({
        entry_id: entryId,
        reason: parsed.data.reason,
        owner: redactText(parsed.data.owner),
        detail: redactText(parsed.data.detail),
        unblock_action: redactText(parsed.data.unblock_action),
        check_id: parsed.data.check_id === null ? null : redactText(parsed.data.check_id),
        counts_as_pass: false,
        validated: entryIssues.length === 0,
      });
      issues.push(...entryIssues);
      continue;
    }

    if (entry.kind !== "suppression") continue;
    const basePath = `entries.${entryId}.suppression`;
    const parsed = TestSuppressionLinkV1Schema.safeParse(entry.suppression);
    if (!parsed.success) {
      issues.push({ path: basePath, code: "invalid_suppression", entry_id: entryId });
      continue;
    }
    const link = parsed.data;
    const entryIssues: GapSuppressionIssueV1[] = [];
    const pushIssue = (path: string, code: GapSuppressionIssueV1["code"]): void => {
      entryIssues.push({ path: `${basePath}.${path}`, code, entry_id: entryId });
    };

    const evidence = evidenceRefsFor(entry, link.evidence_paths);
    for (const missingPath of evidence.missing) pushIssue(`evidence_paths.${missingPath}`, "missing_evidence");
    if (entry.status !== "validated") pushIssue("status", "suppression_not_validated");
    if (!verifyEvidence(root, entry, stateDirName)) pushIssue("evidence_refs", "evidence_verification_failed");

    const triggers = link.invalidation_triggers.map((value) => redactText(value));
    const expiresAt = link.expires_at === null ? null : redactText(link.expires_at);
    if (expiresAt !== null && Number.isNaN(Date.parse(expiresAt))) pushIssue("expires_at", "invalid_expiry");

    let status: SuppressionRecordV1["status"] = "active";
    if (triggers.some((trigger) => observedTriggers.has(trigger))) {
      status = "invalidated";
      pushIssue("invalidation_triggers", "invalidated");
    } else if (expiresAt !== null && Date.parse(expiresAt) <= nowMs) {
      status = "expired";
      pushIssue("expires_at", "expired");
    } else if (evidence.missing.length > 0) {
      status = "missing_evidence";
    }

    suppressions.push({
      entry_id: entryId,
      fingerprint: redactText(link.fingerprint),
      owner: redactText(link.owner),
      reason: redactText(link.reason),
      evidence: evidence.refs,
      expires_at: expiresAt,
      invalidation_triggers: triggers,
      status,
      severity_override_allowed: false,
      validated: entryIssues.length === 0 && status === "active",
      source: "memory",
    });
    issues.push(...entryIssues);
  }

  if (options.includeLegacySuppressions !== false) {
    const legacyStore = new SuppressionStore(root, { stateDirName });
    const legacy = (await legacyStore.load()).sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
    const legacyClassification = await legacyStore.activeAndExpired(now);
    for (const record of legacy) {
      const fingerprint = redactText(record.fingerprint);
      const legacyPath = `legacy.${fingerprint}`;
      const expiresAt = record.expires_at && !Number.isNaN(Date.parse(record.expires_at)) ? record.expires_at : null;
      const status: SuppressionRecordV1["status"] = legacyClassification.expired.includes(record.fingerprint)
        ? "expired"
        : "active";
      const entryIssues: GapSuppressionIssueV1[] = [
        { path: `${legacyPath}.evidence`, code: "legacy_incomplete", entry_id: `legacy:${fingerprint}` },
        { path: `${legacyPath}.evidence`, code: "missing_evidence", entry_id: `legacy:${fingerprint}` },
      ];
      if (expiresAt === null) {
        entryIssues.push({ path: `${legacyPath}.expires_at`, code: "invalid_expiry", entry_id: `legacy:${fingerprint}` });
      }
      if (status === "expired") {
        entryIssues.push({ path: `${legacyPath}.expires_at`, code: "expired", entry_id: `legacy:${fingerprint}` });
      }
      suppressions.push({
        entry_id: `legacy:${fingerprint}`,
        fingerprint,
        owner: redactText(record.owner),
        reason: redactText(record.reason),
        evidence: [],
        expires_at: expiresAt,
        invalidation_triggers: [],
        status,
        severity_override_allowed: false,
        validated: false,
        source: "legacy",
      });
      issues.push(...entryIssues);
    }
  }

  const seenFingerprints = new Set<string>();
  for (const suppression of suppressions) {
    if (seenFingerprints.has(suppression.fingerprint)) {
      issues.push({
        path: `suppressions.${suppression.fingerprint}`,
        code: "duplicate_fingerprint",
        entry_id: suppression.entry_id,
      });
      suppression.validated = false;
      continue;
    }
    seenFingerprints.add(suppression.fingerprint);
  }

  gaps.sort((a, b) => a.entry_id.localeCompare(b.entry_id));
  suppressions.sort((a, b) =>
    a.fingerprint.localeCompare(b.fingerprint) || a.entry_id.localeCompare(b.entry_id),
  );
  issues.sort((a, b) => a.path.localeCompare(b.path) || a.code.localeCompare(b.code));

  return GapsSuppressionsLedgerV1Schema.parse({
    schema_version: GAPS_SUPPRESSIONS_LEDGER_SCHEMA_VERSION,
    generated_at: generatedAt,
    now,
    entry_count: verification.entry_count,
    gap_count: gaps.length,
    suppression_count: suppressions.length,
    gaps,
    suppressions,
    issues,
  });
}
