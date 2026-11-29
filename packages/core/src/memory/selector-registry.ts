import { createHash } from "node:crypto";

import { MemoryValidationError } from "../errors.js";
import type { FeatureInventory, SourceFeature } from "../feature-discovery.js";
import { redactText } from "../redaction.js";
import {
  SELECTOR_REGISTRY_SCHEMA_VERSION,
  SelectorRegistryV1Schema,
  TestSelectorLinkV1Schema,
  type SelectorApprovalV1,
  type SelectorEvidenceRefV1,
  type SelectorIssueV1,
  type SelectorOrigin,
  type SelectorRecordV1,
  type SelectorRegistryV1,
  type TestSelectorLinkV1,
} from "../schemas/selector-registry.js";
import type { TestMemoryEntryV1 } from "../schemas/memory.js";

import { validatePromotionEvidence } from "./lifecycle.js";
import type { MemoryScopeContext } from "./policy.js";
import { canonicalMemoryJson, inspectMemorySync } from "./store.js";

export interface SelectorRegistryOptions {
  /** Injected clock used for expiry classification. Defaults to wall clock. */
  now?: string;
  /** Injected clock for `generated_at`. Defaults to `now`. */
  generatedAt?: string;
  /** Active run context passed to memory verification. */
  scope?: MemoryScopeContext;
  /** Observed signals that invalidate memory-backed approvals. */
  observedInvalidationTriggers?: readonly string[];
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
}

interface ApprovalCandidate {
  entry: TestMemoryEntryV1;
  link: TestSelectorLinkV1;
  issues: SelectorIssueV1[];
  valid: boolean;
  evidence: SelectorEvidenceRefV1[];
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeRoute(value: string): string {
  const cleaned = redactText(value).trim();
  if (!cleaned) return "";
  try {
    const route = /^https?:\/\//i.test(cleaned)
      ? new URL(cleaned).pathname
      : cleaned.split(/[?#]/, 1)[0] ?? "";
    return route.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function normalizeLabel(value: string): string {
  return redactText(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

/**
 * Stable semantic id for a source feature. It deliberately excludes source
 * path and line so line shifts and file moves do not change test identity.
 */
export function semanticIdForFeature(feature: SourceFeature): string {
  const kind = normalizeLabel(feature.kind) || "feature";
  const route = normalizeRoute(feature.route_hint || feature.routes?.[0] || "");
  const label = normalizeLabel(feature.label);
  const digest = sha256(`${kind}|${route}|${label}`).slice(0, 12);
  return `sem-${kind}-${label || "unnamed"}-${digest}`;
}

function classifySelector(hint: string): SelectorOrigin {
  const value = redactText(hint).trim();
  if (/^\[data-(?:testid|test)=/i.test(value)) return "source_stable";
  if (/^#[A-Za-z_][\w-]*$/.test(value)) return "source_stable";
  if (/^\[name=/i.test(value)) return "source_stable";
  return "source_heuristic";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertInventory(inventory: FeatureInventory): void {
  if (!isRecord(inventory) || inventory.schema_version !== "lemma.feature_inventory/v1") {
    throw new MemoryValidationError("Invalid feature inventory", { field: "schema_version" });
  }
  if (!Array.isArray(inventory.features)) {
    throw new MemoryValidationError("Invalid feature inventory", { field: "features" });
  }
  for (const feature of inventory.features as unknown[]) {
    if (
      !isRecord(feature)
      || typeof feature.kind !== "string"
      || typeof feature.label !== "string"
      || typeof feature.selector_hint !== "string"
      || typeof feature.route_hint !== "string"
      || !isRecord(feature.source)
      || typeof feature.source.path !== "string"
      || typeof feature.source.line !== "number"
    ) {
      throw new MemoryValidationError("Invalid source feature", { count: inventory.features.length });
    }
  }
}

function verifyEvidence(root: string, entry: TestMemoryEntryV1, stateDirName: string): boolean {
  if (entry.status !== "validated") return false;
  try {
    validatePromotionEvidence(root, entry, { stateDirName });
    return true;
  } catch {
    return false;
  }
}

function evidenceRefsFor(
  entry: TestMemoryEntryV1,
  paths: readonly string[],
): { refs: SelectorEvidenceRefV1[]; missing: string[] } {
  const refs: SelectorEvidenceRefV1[] = [];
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

function issue(path: string, code: SelectorIssueV1["code"], entryId: string | null = null): SelectorIssueV1 {
  return { path, code, entry_id: entryId };
}

function baseRecord(feature: SourceFeature): SelectorRecordV1 | null {
  const selectorHint = redactText(feature.selector_hint).trim();
  if (!selectorHint) return null;
  const semanticId = semanticIdForFeature(feature);
  const origin = classifySelector(selectorHint);
  return {
    entry_id: null,
    semantic_id: semanticId,
    feature_id: redactText(feature.id),
    kind: redactText(feature.kind),
    route: normalizeRoute(feature.route_hint || feature.routes?.[0] || ""),
    label_digest: sha256(redactText(feature.label)),
    selector_hint: selectorHint,
    selector_digest: sha256(selectorHint),
    origin,
    status: "source",
    approval: null,
    evidence: [],
    source_ref: { path: redactText(feature.source.path), line: feature.source.line },
    validated: true,
    usable: origin === "source_stable",
  };
}

function evaluateApproval(
  root: string,
  entry: TestMemoryEntryV1,
  link: TestSelectorLinkV1,
  nowMs: number,
  observedTriggers: ReadonlySet<string>,
  stateDirName: string,
  issues: SelectorIssueV1[],
): ApprovalCandidate {
  const basePath = `entries.${redactText(entry.id)}.selector`;
  const entryIssues: SelectorIssueV1[] = [];
  const approval: SelectorApprovalV1 | null = link.approval;
  if (!approval) {
    entryIssues.push(issue(`${basePath}.approval`, "missing_approval", redactText(entry.id)));
  }
  if (entry.status !== "validated") {
    entryIssues.push(issue(`${basePath}.status`, "approval_not_validated", redactText(entry.id)));
  }
  if (entry.provenance.source !== "human") {
    entryIssues.push(issue(`${basePath}.provenance.source`, "approval_not_human", redactText(entry.id)));
  }

  let evidence: SelectorEvidenceRefV1[] = [];
  if (approval) {
    const resolved = evidenceRefsFor(entry, approval.evidence_paths);
    evidence = resolved.refs;
    for (const missing of resolved.missing) {
      entryIssues.push(issue(`${basePath}.approval.evidence_paths.${missing}`, "evidence_missing", redactText(entry.id)));
    }
  }
  if (entry.status === "validated" && !verifyEvidence(root, entry, stateDirName)) {
    entryIssues.push(issue(`${basePath}.evidence_refs`, "evidence_verification_failed", redactText(entry.id)));
  }
  if (approval?.expires_at !== undefined && approval.expires_at !== null) {
    if (Date.parse(approval.expires_at) <= nowMs) {
      entryIssues.push(issue(`${basePath}.approval.expires_at`, "expired", redactText(entry.id)));
    }
  }
  if (approval) {
    for (const trigger of approval.invalidation_triggers) {
      if (observedTriggers.has(redactText(trigger))) {
        entryIssues.push(issue(`${basePath}.approval.invalidation_triggers`, "invalidated", redactText(entry.id)));
      }
    }
  }

  issues.push(...entryIssues);
  return { entry, link, issues: entryIssues, valid: entryIssues.length === 0, evidence };
}

function approvalRecord(
  source: SelectorRecordV1,
  approval: ApprovalCandidate,
): SelectorRecordV1 {
  const link = approval.link;
  const humanApproval = link.approval as SelectorApprovalV1;
  return {
    ...source,
    entry_id: redactText(approval.entry.id),
    feature_id: redactNullableId(link.feature_id),
    selector_hint: redactText(link.selector_hint),
    selector_digest: sha256(redactText(link.selector_hint)),
    origin: "approved_fallback",
    status: "approved_fallback",
    approval: humanApproval,
    evidence: approval.evidence,
    source_ref: source.source_ref,
    validated: true,
    usable: true,
  };
}

function redactNullableId(value: string | null): string | null {
  return value === null ? null : redactText(value);
}

function blockedRecord(source: SelectorRecordV1): SelectorRecordV1 {
  return {
    ...source,
    origin: "approved_fallback",
    status: "blocked_fallback",
    validated: false,
    usable: false,
    evidence: [],
    approval: null,
  };
}

/**
 * Build a deterministic selector registry from source-backed features and
 * verified Test Memory. This is read-only planning input; it never mutates
 * memory, score, gate, decision, findings, or evidence.
 */
export function buildSelectorRegistry(
  root: string,
  inventory: FeatureInventory,
  options: SelectorRegistryOptions = {},
): SelectorRegistryV1 {
  assertInventory(inventory);
  const stateDirName = options.stateDirName ?? ".lemma";
  const now = options.now ?? new Date().toISOString();
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) {
    throw new MemoryValidationError("Invalid registry clock", { field: "now" });
  }
  const generatedAt = options.generatedAt ?? now;
  const inspectionOptions: { stateDirName: string; scope?: MemoryScopeContext } = { stateDirName };
  if (options.scope !== undefined) inspectionOptions.scope = options.scope;
  const verification = inspectMemorySync(root, inspectionOptions);
  if (!verification.ok) {
    throw new MemoryValidationError("Selector registry requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }

  const issues: SelectorIssueV1[] = [];
  const features = [...inventory.features].sort((a, b) =>
    a.source.path.localeCompare(b.source.path) || a.source.line - b.source.line,
  );
  const bySemantic = new Map<string, SourceFeature[]>();
  for (const feature of features) {
    const semanticId = semanticIdForFeature(feature);
    const group = bySemantic.get(semanticId) ?? [];
    group.push(feature);
    bySemantic.set(semanticId, group);
  }

  const records = new Map<string, SelectorRecordV1>();
  for (const [semanticId, group] of bySemantic) {
    const record = baseRecord(group[0]!);
    if (!record) {
      issues.push(issue(`features.${semanticId}`, "missing_selector"));
      continue;
    }
    if (group.length > 1) {
      issues.push(issue(`features.${semanticId}`, "duplicate_semantic_id"));
      records.set(semanticId, { ...record, validated: false, usable: false });
      continue;
    }
    records.set(semanticId, record);
  }

  const observedTriggers = new Set((options.observedInvalidationTriggers ?? []).map((value) => redactText(value)));
  const approvalsBySemantic = new Map<string, ApprovalCandidate[]>();
  const latestById = new Map<string, TestMemoryEntryV1>();
  for (const record of verification.records) latestById.set(redactText(record.entry.id), record.entry);
  const entries = [...latestById.values()]
    .filter((entry) => entry.kind === "selector")
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const entry of entries) {
    const entryId = redactText(entry.id);
    const basePath = `entries.${entryId}.selector`;
    const parsed = TestSelectorLinkV1Schema.safeParse(entry.selector);
    if (!parsed.success) {
      issues.push(issue(basePath, "invalid_link", entryId));
      continue;
    }
    const link = parsed.data;
    const semanticId = redactText(link.semantic_id);
    if (!bySemantic.has(semanticId)) {
      issues.push(issue(`${basePath}.semantic_id`, "unknown_semantic_id", entryId));
      continue;
    }
    const candidate = evaluateApproval(
      root, entry, link, nowMs, observedTriggers, stateDirName, issues,
    );
    const group = approvalsBySemantic.get(semanticId) ?? [];
    group.push(candidate);
    approvalsBySemantic.set(semanticId, group);
  }

  for (const [semanticId, candidates] of approvalsBySemantic) {
    const source = records.get(semanticId);
    if (!source) continue;
    if (candidates.length > 1) {
      issues.push(issue(`entries.${semanticId}`, "duplicate_approval"));
      records.set(semanticId, blockedRecord(source));
      continue;
    }
    const candidate = candidates[0]!;
    records.set(semanticId, candidate.valid ? approvalRecord(source, candidate) : blockedRecord(source));
  }

  const registry = [...records.values()].sort((a, b) => a.semantic_id.localeCompare(b.semantic_id));
  const fingerprintBasis = registry.map((record) => ({
    semantic_id: record.semantic_id,
    selector_hint: record.selector_hint,
    selector_digest: record.selector_digest,
    origin: record.origin,
    status: record.status,
    validated: record.validated,
    usable: record.usable,
    evidence: record.evidence,
  }));
  const registryFingerprint = sha256(canonicalMemoryJson(fingerprintBasis));
  issues.sort((a, b) => a.path.localeCompare(b.path) || a.code.localeCompare(b.code));

  return SelectorRegistryV1Schema.parse({
    schema_version: SELECTOR_REGISTRY_SCHEMA_VERSION,
    generated_at: generatedAt,
    registry_fingerprint: registryFingerprint,
    feature_count: features.length,
    entry_count: registry.length,
    validated_count: registry.filter((record) => record.validated).length,
    usable_count: registry.filter((record) => record.usable).length,
    registry,
    issues,
  });
}
