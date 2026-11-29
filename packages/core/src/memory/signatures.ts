import { MemoryPromotionError, MemoryValidationError } from "../errors.js";
import { findingFingerprint } from "../findings.js";
import type { Finding } from "../models.js";
import { redactText } from "../redaction.js";
import type { TestMemoryEntryV1 } from "../schemas/memory.js";
import {
  FAILURE_SIGNATURE_CATALOG_SCHEMA_VERSION,
  FailureSignatureCatalogV1Schema,
  FailureSignatureLinkV1Schema,
  FindingFingerprintSchema,
  type FailureSignatureCatalogV1,
  type FailureSignatureEvidenceV1,
  type FailureSignatureIssueV1,
  type FailureSignatureRecordV1,
} from "../schemas/signatures.js";

import { validatePromotionEvidence } from "./lifecycle.js";
import type { MemoryScopeContext } from "./policy.js";
import { inspectMemorySync } from "./store.js";

export interface FailureSignatureCatalogOptions {
  /** Injected clock for `generated_at`. */
  generatedAt?: string;
  /** Active run context passed to memory verification. */
  scope?: MemoryScopeContext;
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
  /** Findings to group. Omit to show memory annotations only. */
  findings?: readonly Finding[];
}

function verifyEvidence(root: string, stateDirName: string, entry: TestMemoryEntryV1): boolean {
  if (entry.status !== "validated") return true;
  try {
    validatePromotionEvidence(root, entry, { stateDirName });
    return true;
  } catch (error) {
    return error instanceof MemoryPromotionError;
  }
}

function evidenceRefsFor(
  paths: readonly string[],
  refs: readonly FailureSignatureEvidenceV1[],
): { refs: FailureSignatureEvidenceV1[]; missing: string[] } {
  const found: FailureSignatureEvidenceV1[] = [];
  const missing: string[] = [];
  for (const rawPath of paths) {
    const path = redactText(rawPath);
    const match = refs.find((ref) => ref.path === path);
    if (!match) {
      missing.push(path);
      continue;
    }
    found.push({ path, sha256: match.sha256 });
  }
  return { refs: found, missing };
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function newGroup(
  fingerprint: string,
  title: string,
): FailureSignatureRecordV1 {
  return {
    fingerprint,
    title,
    owner: null,
    reason: null,
    finding_ids: [],
    finding_evidence_paths: [],
    evidence: [],
    memory_entry_ids: [],
    occurrence_count: 0,
    validated: false,
    triage_deduped: true,
    severity_override_allowed: false,
  };
}

/**
 * Build a deterministic triage catalog.
 *
 * Findings are grouped by the LEM-045 fingerprint for display only. Every
 * finding id and evidence reference is preserved, and no severity, score, or
 * gate outcome is changed.
 */
export function buildFailureSignatureCatalog(
  root: string,
  options: FailureSignatureCatalogOptions = {},
): FailureSignatureCatalogV1 {
  const stateDirName = options.stateDirName ?? ".lemma";
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const inspectionOptions: { stateDirName: string; scope?: MemoryScopeContext } = { stateDirName };
  if (options.scope !== undefined) inspectionOptions.scope = options.scope;
  const verification = inspectMemorySync(root, inspectionOptions);
  if (!verification.ok) {
    throw new MemoryValidationError("Failure-signature catalog requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }

  const findings = [...(options.findings ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  const findingsById = new Map(findings.map((finding) => [redactText(finding.id), finding]));
  const groups = new Map<string, FailureSignatureRecordV1>();
  const issues: FailureSignatureIssueV1[] = [];
  const issueFingerprints = new Set<string>();
  const annotatedFingerprints = new Set<string>();

  const pushIssue = (
    fingerprint: string,
    path: string,
    code: FailureSignatureIssueV1["code"],
    entryId: string | null = null,
  ): void => {
    issues.push({ path: `signatures.${fingerprint}.${path}`, code, entry_id: entryId });
    issueFingerprints.add(fingerprint);
  };

  for (const finding of findings) {
    const id = redactText(finding.id);
    const rawFingerprint = finding.fingerprint
      || findingFingerprint(finding.domain, finding.title, finding.location, finding.severity);
    const parsedFingerprint = FindingFingerprintSchema.safeParse(rawFingerprint);
    if (!parsedFingerprint.success) {
      issues.push({ path: `findings.${id}.fingerprint`, code: "invalid_signature", entry_id: id });
      continue;
    }
    const fingerprint = parsedFingerprint.data;
    let group = groups.get(fingerprint);
    if (!group) {
      group = newGroup(fingerprint, redactText(finding.title));
      groups.set(fingerprint, group);
    }
    group.finding_ids.push(id);
    group.finding_evidence_paths.push(...finding.evidence.map((value) => redactText(value)));
  }

  const entries = [...verification.records]
    .map((record) => record.entry)
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const entry of entries) {
    if (entry.kind !== "signature") continue;
    const entryId = redactText(entry.id);
    const parsed = FailureSignatureLinkV1Schema.safeParse(entry.signature);
    if (!parsed.success) {
      issues.push({ path: `entries.${entryId}.signature`, code: "invalid_signature", entry_id: entryId });
      continue;
    }
    const link = parsed.data;
    const fingerprint = redactText(link.fingerprint);
    if (annotatedFingerprints.has(fingerprint)) {
      pushIssue(fingerprint, "duplicate", "duplicate_signature_entry", entryId);
    } else {
      annotatedFingerprints.add(fingerprint);
    }

    const entryIssues: Array<{ path: string; code: FailureSignatureIssueV1["code"] }> = [];
    if (entry.status !== "validated") {
      entryIssues.push({ path: "status", code: "signature_not_validated" });
    }
    if (!verifyEvidence(root, stateDirName, entry)) {
      entryIssues.push({ path: "evidence_refs", code: "evidence_verification_failed" });
    }
    const evidence = evidenceRefsFor(
      link.evidence_paths,
      entry.evidence_refs.map((ref) => ({ path: ref.path, sha256: ref.sha256 })),
    );
    for (const missing of evidence.missing) {
      entryIssues.push({ path: `evidence_paths.${missing}`, code: "missing_evidence" });
    }

    const findingIds = link.finding_ids.map((value) => redactText(value));
    if (options.findings !== undefined) {
      for (const id of findingIds) {
        if (!findingsById.has(id)) entryIssues.push({ path: `finding_ids.${id}`, code: "finding_not_found" });
      }
    }

    let group = groups.get(fingerprint);
    if (!group) {
      group = newGroup(fingerprint, redactText(link.title));
      groups.set(fingerprint, group);
    }
    group.title = redactText(link.title);
    group.owner = redactText(link.owner);
    group.reason = redactText(link.reason);
    group.memory_entry_ids.push(entryId);
    group.finding_ids.push(...findingIds);
    group.evidence.push(...evidence.refs);
    if (entryIssues.length === 0) group.validated = true;
    for (const entryIssue of entryIssues) pushIssue(fingerprint, entryIssue.path, entryIssue.code, entryId);
  }

  const signatures = [...groups.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
  for (const group of signatures) {
    group.finding_ids = uniqueSorted(group.finding_ids);
    group.finding_evidence_paths = uniqueSorted(group.finding_evidence_paths);
    group.memory_entry_ids = uniqueSorted(group.memory_entry_ids);
    group.evidence = [...new Map(group.evidence.map((ref) => [`${ref.path}|${ref.sha256}`, ref])).values()]
      .sort((a, b) => a.path.localeCompare(b.path));
    group.occurrence_count = group.finding_ids.length;
    if (issueFingerprints.has(group.fingerprint)) group.validated = false;
  }

  return FailureSignatureCatalogV1Schema.parse({
    schema_version: FAILURE_SIGNATURE_CATALOG_SCHEMA_VERSION,
    generated_at: generatedAt,
    finding_count: findings.length,
    signature_count: signatures.length,
    duplicate_count: signatures.filter((group) => group.occurrence_count > 1).length,
    signatures,
    issues: issues.sort((a, b) => a.path.localeCompare(b.path) || a.code.localeCompare(b.code)),
  });
}
