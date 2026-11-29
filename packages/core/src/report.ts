import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { now } from "./determinism.js";
import { EvidenceStore } from "./evidence.js";
import { applyEvidenceLevelsToFindings } from "./evidence-level.js";
import { EMPTY_MEMORY_DIGEST, inspectMemorySync } from "./memory/store.js";
import {
  CheckStatus,
  Severity,
  severityRank,
  type Check,
  type Finding,
  type RunStateDomain,
} from "./models.js";
import { scoreConfidence } from "./scoring.js";
import { buildTestPlan, finalizeTestPlan, type TestPlan } from "./test-plan.js";
import type { Workflow } from "./workflows.js";

export const REPORT_SCHEMA = "quality-harness.report/v1" as const;

interface CoverageBucket {
  planned: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  error: number;
  blockers: number;
}

export function coverage(state: Pick<RunStateDomain, "checks" | "blockers">): Record<string, unknown> {
  const counts: Record<string, number> = {};
  for (const s of Object.values(CheckStatus)) counts[s] = 0;
  const blockersByCheck: Record<string, number> = {};
  const blockersByPersona: Record<string, number> = {};
  for (const blocker of state.blockers) {
    blockersByCheck[blocker.check_id] = (blockersByCheck[blocker.check_id] ?? 0) + 1;
    blockersByPersona[blocker.persona] = (blockersByPersona[blocker.persona] ?? 0) + 1;
  }
  const byDomain: Record<string, CoverageBucket> = {};
  for (const check of state.checks) {
    counts[check.status] = (counts[check.status] ?? 0) + 1;
    const bucket = (byDomain[check.domain] ??= {
      planned: 0,
      passed: 0,
      failed: 0,
      blocked: 0,
      skipped: 0,
      error: 0,
      blockers: 0,
    });
    bucket.planned += 1;
    bucket.blockers += blockersByCheck[check.id] ?? 0;
    if (check.status === CheckStatus.PASSED) bucket.passed += 1;
    else if (check.status === CheckStatus.FAILED) bucket.failed += 1;
    else if (check.status === CheckStatus.BLOCKED) bucket.blocked += 1;
    else if (check.status === CheckStatus.SKIPPED) bucket.skipped += 1;
    else if (check.status === CheckStatus.ERROR) bucket.error += 1;
  }
  const total = state.checks.length;
  const executed = (counts[CheckStatus.PASSED] ?? 0) + (counts[CheckStatus.FAILED] ?? 0);
  const coveredBlockers = state.blockers.filter((b) => b.covered_elsewhere).length;
  return {
    total_checks: total,
    executed,
    passed: counts[CheckStatus.PASSED] ?? 0,
    failed: counts[CheckStatus.FAILED] ?? 0,
    blocked: counts[CheckStatus.BLOCKED] ?? 0,
    skipped: counts[CheckStatus.SKIPPED] ?? 0,
    error: counts[CheckStatus.ERROR] ?? 0,
    planned_not_run: counts[CheckStatus.PLANNED] ?? 0,
    blockers: state.blockers.length,
    blockers_covered_elsewhere: coveredBlockers,
    blockers_uncovered: state.blockers.length - coveredBlockers,
    blockers_by_persona: blockersByPersona,
    executed_pct: total ? Math.round((executed / total) * 1000) / 10 : 0.0,
    by_domain: byDomain,
  };
}

export function decisionForState(state: Pick<RunStateDomain, "status" | "confidence">): { decision: string; rationale: string } {
  const gate = state.confidence?.gate ?? {};
  const status = typeof gate.status === "string" ? gate.status : "warn";
  if (state.status === "halted") {
    return {
      decision: "hold",
      rationale: "Execution was halted by the kill switch; the evidence set is intentionally incomplete.",
    };
  }
  if (state.status === "failed") {
    return { decision: "hold", rationale: "The harness run failed before producing a complete evidence set." };
  }
  if (status === "pass") {
    return {
      decision: "ship",
      rationale: "Executed checks support a release decision within the stated scope; gaps remain visible in the report.",
    };
  }
  if (status === "fail") {
    return { decision: "hold", rationale: "Critical/high risk or low confidence blocks an advisory release decision." };
  }
  return {
    decision: "review",
    rationale: "Evidence is useful but incomplete or accompanied by high-severity findings; review before shipping.",
  };
}

function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const ra = -severityRank(a.severity);
    const rb = -severityRank(b.severity);
    if (ra !== rb) return ra - rb;
    const ca = String(a.created_at ?? "");
    const cb = String(b.created_at ?? "");
    if (ca !== cb) return ca.localeCompare(cb);
    return String(a.id).localeCompare(String(b.id));
  });
}

function sortByRecordedAtId<T extends { recorded_at?: string; id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const ra = String(a.recorded_at ?? "");
    const rb = String(b.recorded_at ?? "");
    if (ra !== rb) return ra.localeCompare(rb);
    return String(a.id).localeCompare(String(b.id));
  });
}


function readPromotedRegressionsSync(state: RunStateDomain): Array<Record<string, unknown>> {
  try {
    const evidenceDir = typeof state.evidence_dir === "string" ? state.evidence_dir : "";
    const roots: string[] = [];
    if (evidenceDir) {
      // .lemma/evidence/<run> -> root
      const absEv = path.isAbsolute(evidenceDir) ? evidenceDir : path.resolve(process.cwd(), evidenceDir);
      roots.push(path.resolve(absEv, "..", "..", ".."));
      roots.push(path.dirname(path.dirname(absEv)));
    }
    const optRoot = typeof (state.options as any)?.root === "string" ? (state.options as any).root : (typeof (state.options as any)?.workspace_root === "string" ? (state.options as any).workspace_root : "");
    if (optRoot) roots.push(path.isAbsolute(optRoot) ? optRoot : path.resolve(process.cwd(), optRoot));
    roots.push(process.cwd());
    for (const root of roots) {
      const dir = path.join(root, ".lemma", "regressions");
      if (!existsSync(dir)) continue;
      const names = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.endsWith(".events.jsonl")).sort();
      const out: Array<Record<string, unknown>> = [];
      for (const name of names) {
        try {
          const rec = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as any;
          const step = rec?.lifecycle_step ?? (Array.isArray(rec?.lifecycle_history) ? rec.lifecycle_history[rec.lifecycle_history.length - 1] : (Array.isArray(rec?.lifecycle) ? rec.lifecycle[rec.lifecycle.length - 1] : null));
          const promoted = rec?.promoted === true || step === "promoted";
          if (promoted) out.push(rec);
        } catch { /* ignore */ }
      }
      if (out.length > 0 || existsSync(dir)) return out;
    }
  } catch { /* ignore */ }
  return [];
}

function resolveTestPlan(state: RunStateDomain): TestPlan {
  const candidate = state.test_plan;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate) && Array.isArray((candidate as TestPlan).scenarios)) {
    return candidate as TestPlan;
  }
  return buildTestPlan({
    intent: state.intent ?? "",
    target: state.target,
    inventory: state.inventory,
    checks: state.checks,
    risks: state.risks ?? [],
  });
}

export interface BuildReportOptions {
  root?: string;
  signingKey?: Uint8Array | Buffer | string;
  stateDirName?: string;
  verifyProvenance?: boolean;
  reviews?: unknown[];
  review_notes?: unknown[];
  reviewer_signoff?: Record<string, unknown> | null;
}

export function buildReport(
  state: RunStateDomain,
  workflow: Pick<Workflow, "id" | "name" | "version" | "phases">,
  evidenceSummary: Record<string, unknown>,
  generatedAt?: string,
  buildOptions: BuildReportOptions = {},
): Record<string, unknown> {
  const findingsRaw = sortFindings(state.findings);
  const findings = applyEvidenceLevelsToFindings(findingsRaw as any[]) as typeof findingsRaw;
  const invalidFindings = sortByRecordedAtId(state.invalid_findings);
  const blockers = sortByRecordedAtId(state.blockers);
  const contractFailures: Record<string, number> = {};
  for (const [persona, count] of Object.entries(state.contract_failures ?? {})) {
    contractFailures[persona] = Number(count) || 0;
  }

  const options = state.options && typeof state.options === "object" ? state.options : {};
  const policyInfo = (options.policy && typeof options.policy === "object" ? options.policy : {}) as Record<string, unknown>;
  const policyId = typeof policyInfo.id === "string" ? policyInfo.id : "advisory-v1";
  const policyVersion = typeof policyInfo.version === "string" ? policyInfo.version : "1.0";

  const trendRaw = (options.trend && typeof options.trend === "object" ? options.trend : {}) as Record<string, unknown>;
  const asStringArray = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const trend = {
    baseline: typeof trendRaw.baseline === "boolean" ? trendRaw.baseline : true,
    previous_run_id: typeof trendRaw.previous_run_id === "string" ? trendRaw.previous_run_id : null,
    new: asStringArray(trendRaw.new),
    resolved: asStringArray(trendRaw.resolved),
    persistent: asStringArray(trendRaw.persistent),
    score_delta: Number(trendRaw.score_delta ?? 0.0),
    coverage_delta: Number(trendRaw.coverage_delta ?? 0.0),
  };

  const meteringInfo = (options.metering && typeof options.metering === "object" ? options.metering : {}) as Record<string, unknown>;
  const eventTypesRaw = (meteringInfo.event_types && typeof meteringInfo.event_types === "object" ? meteringInfo.event_types : {}) as Record<string, unknown>;
  const runEventTypesRaw = (meteringInfo.run_event_types && typeof meteringInfo.run_event_types === "object"
    ? meteringInfo.run_event_types
    : meteringInfo.event_types && typeof meteringInfo.event_types === "object"
      ? meteringInfo.event_types
      : {}) as Record<string, unknown>;
  const eventCount = Number(meteringInfo.event_count ?? 0);
  const metering = {
    schema_version: typeof meteringInfo.schema_version === "string" ? meteringInfo.schema_version : "quality-harness.metering/v1",
    sink: typeof meteringInfo.sink === "string" ? meteringInfo.sink : ".harness/metering/events.jsonl",
    workspace: typeof meteringInfo.workspace === "string" ? meteringInfo.workspace : "local",
    event_count: eventCount,
    event_types: Object.fromEntries(Object.entries(eventTypesRaw).map(([k, v]) => [String(k), Number(v) || 0])),
    run_event_count: Number(meteringInfo.run_event_count ?? eventCount),
    run_event_types: Object.fromEntries(Object.entries(runEventTypesRaw).map(([k, v]) => [String(k), Number(v) || 0])),
  };

  const personas = state.personas.map((persona) => {
    const entry = (persona && typeof persona === "object" ? { ...(persona as Record<string, unknown>) } : {}) as Record<string, unknown>;
    const personaId = typeof entry.id === "string" ? entry.id : "";
    entry.contract_failures = contractFailures[personaId] ?? 0;
    entry.contract_failure_streak = Number(state.contract_failure_streaks?.[personaId] ?? 0);
    entry.degraded = (state.degraded_personas ?? []).includes(personaId);
    return entry;
  });

  const checks = state.checks.map((check: Check) => ({
    id: check.id,
    title: check.title,
    domain: check.domain,
    persona: check.persona,
    kind: check.kind,
    intent: check.intent,
    expected: check.expected,
    status: check.status,
    weight: check.weight,
    actual: check.actual,
    evidence: [...(check.evidence ?? [])],
    finding_ids: [...(check.finding_ids ?? [])],
    skip_reason: check.skip_reason ?? "",
    metadata: { ...(check.metadata ?? {}) },
  }));

  let decision = decisionForState(state);
  const limitations = [...(state.confidence?.limitations ?? [])];
  for (const check of state.checks) {
    const note = check.metadata?.limitation;
    const noteStr = typeof note === "string" ? note : note == null ? "" : JSON.stringify(note);
    if (noteStr && !limitations.includes(noteStr)) limitations.push(noteStr);
  }
  if (state.checks.some((c) => c.id === "browser.accessibility")) {
    const note = "Automated accessibility checks do not establish WCAG conformance; human review is still required.";
    if (!limitations.includes(note)) limitations.push(note);
  }
  if (state.checks.some((c) => c.id === "browser.security")) {
    const note = "Security checks are bounded and non-destructive; they are not a penetration test or a certification.";
    if (!limitations.includes(note)) limitations.push(note);
  }
  if (invalidFindings.length > 0) {
    const note = `${invalidFindings.length} finding(s) violated a persona output contract and were quarantined; they are excluded from scoring and kill-switch evaluation.`;
    if (!limitations.includes(note)) limitations.push(note);
  }
  for (const persona of state.degraded_personas ?? []) {
    const note = `Persona '${persona}' produced three consecutive schema-invalid findings and is marked degraded.`;
    if (!limitations.includes(note)) limitations.push(note);
  }

  const severityCounts: Record<string, number> = {};
  for (const sev of Object.values(Severity)) severityCounts[sev] = 0;
  for (const finding of findings) {
    severityCounts[finding.severity] = (severityCounts[finding.severity] ?? 0) + 1;
  }

  let confidence = state.confidence;
  const executionMode = (state as any).mode ?? (state.options as any)?.execution_mode ?? "test";
  const runSize = (state as any).run_size ?? (state.options as any)?.run_size ?? "medium";
  const perspectivesCount = (state as any).perspectives_count ?? (state.options as any)?.perspectives_count ?? ({quick:2,medium:4,large:6} as any)[runSize] ?? 4;
  const coverageNotes = Array.isArray((state as any).coverage_notes) ? (state as any).coverage_notes : [];
  const promotedRegressions = readPromotedRegressionsSync(state);
  const commandPreview = (options as any).command_preview ?? (state as any).command_preview ?? null;
  const liveChecklist = (options as any).live_checklist ?? (state as any).live_checklist ?? null;
  const checkpointPlan = (state as unknown as Record<string, unknown>).checkpoint_plan
    ?? (options as unknown as Record<string, unknown> | undefined)?.checkpoint_plan
    ?? ((state.options ?? {}) as Record<string, unknown>).checkpoint_plan
    ?? null;
  const reviews = Array.isArray((state as any).reviews)
    ? (state as any).reviews
    : Array.isArray((options as any).reviews)
      ? (options as any).reviews
      : Array.isArray((buildOptions as any).reviews)
        ? (buildOptions as any).reviews
        : [];
  const reviewNotes = Array.isArray((state as any).review_notes)
    ? (state as any).review_notes
    : Array.isArray((options as any).review_notes)
      ? (options as any).review_notes
      : Array.isArray((buildOptions as any).review_notes)
        ? (buildOptions as any).review_notes
        : [];
  const reviewerSignoff = ((state as any).reviewer_signoff && typeof (state as any).reviewer_signoff === "object")
    ? (state as any).reviewer_signoff
    : ((options as any).reviewer_signoff && typeof (options as any).reviewer_signoff === "object")
      ? (options as any).reviewer_signoff
      : ((buildOptions as any).reviewer_signoff && typeof (buildOptions as any).reviewer_signoff === "object")
        ? (buildOptions as any).reviewer_signoff
        : null;
  const shouldVerifyProvenance = buildOptions.verifyProvenance ?? (buildOptions.root != null);
  const provenanceProof: Record<string, unknown> = {
    checked: false,
    manifest_verified: false,
    score_recomputed: false,
    score_match: null,
    failures: [] as string[],
  };
  if (shouldVerifyProvenance) {
    const halted = state.status === "halted" || state.kill_switch?.triggered === true;
    const killReason = state.kill_switch?.reason ?? "";
    const recomputed = scoreConfidence(state.checks, state.findings, {
      halted,
      ...(killReason ? { killReason } : {}),
    });
    provenanceProof.score_recomputed = true;
    const currentScore = typeof confidence?.score === "number" ? confidence.score : null;
    const scoreMatch =
      currentScore !== null &&
      Math.abs(Number(recomputed.score) - Number(currentScore)) < 0.0001 &&
      String(recomputed.band) === String(confidence?.band) &&
      String((recomputed.gate as any)?.status ?? "") === String((confidence?.gate as any)?.status ?? "");
    provenanceProof.score_match = scoreMatch;
    provenanceProof.recomputed = { score: recomputed.score, band: recomputed.band, gate: recomputed.gate };
    provenanceProof.reported = { score: confidence?.score, band: confidence?.band, gate: confidence?.gate };

    let manifestOk = false;
    const root = buildOptions.root ? path.resolve(buildOptions.root) : (() => {
      const evDir = typeof state.evidence_dir === "string" ? state.evidence_dir : "";
      if (!evDir) return "";
      const absEv = path.isAbsolute(evDir) ? evDir : path.resolve(process.cwd(), evDir);
      // .lemma/evidence/<run_id> -> root
      return path.resolve(absEv, "..", "..", "..");
    })();
    if (root) {
      try {
        const store = new EvidenceStore(root, String(state.run_id || ""), {
          ...(buildOptions.stateDirName ? { stateDirName: buildOptions.stateDirName } : {}),
          ...(buildOptions.signingKey !== undefined ? { signingKey: buildOptions.signingKey } : {}),
        });
        const v = store.verifySync();
        manifestOk = v.tampered !== true && v.signature_valid === true;
        provenanceProof.checked = true;
        provenanceProof.manifest_verified = manifestOk;
        provenanceProof.manifest = {
          signature_valid: v.signature_valid,
          signature_error: v.signature_error,
          tampered: v.tampered,
          checked: v.checked,
          missing: v.missing,
          mismatches: v.mismatches,
          affected: v.affected,
        };
      } catch (e) {
        provenanceProof.checked = true;
        provenanceProof.manifest_verified = false;
        provenanceProof.manifest_error = e instanceof Error ? e.message : String(e);
        (provenanceProof.failures as string[]).push("manifest_verification_error");
      }
    } else {
      provenanceProof.checked = true;
      provenanceProof.manifest_verified = false;
      (provenanceProof.failures as string[]).push("manifest_root_unavailable");
    }

    let memoryDigest = EMPTY_MEMORY_DIGEST;
    if (root) {
      try {
        const memoryOptions: { stateDirName?: string } = {};
        if (buildOptions.stateDirName !== undefined) memoryOptions.stateDirName = buildOptions.stateDirName;
        const memory = inspectMemorySync(root, memoryOptions);
        memoryDigest = memory.digest;
        provenanceProof.memory_verified = memory.ok;
        provenanceProof.memory = {
          checked: true,
          entry_count: memory.entry_count,
          digest: memory.digest,
          issues: memory.issues,
        };
        if (!memory.ok) (provenanceProof.failures as string[]).push("memory_verification_failed");
      } catch (e) {
        provenanceProof.memory_verified = false;
        provenanceProof.memory_error = e instanceof Error ? e.message : String(e);
        (provenanceProof.failures as string[]).push("memory_verification_error");
      }
    } else {
      provenanceProof.memory_verified = false;
      (provenanceProof.failures as string[]).push("memory_root_unavailable");
    }
    provenanceProof.memory_digest = memoryDigest;

    if (!manifestOk) (provenanceProof.failures as string[]).push("manifest_verification_failed");
    if (!scoreMatch) (provenanceProof.failures as string[]).push("score_recomputation_mismatch");

    if ((provenanceProof.failures as string[]).length > 0) {
      const failure = `Provenance verification failed: ${(provenanceProof.failures as string[]).join(", ")}`;
      if (!limitations.includes(failure)) limitations.push(failure);
      decision = { decision: "hold", rationale: failure };
      confidence = {
        ...recomputed,
        score: 0,
        band: "none",
        gate: { status: "fail", reasons: [...((recomputed.gate as any)?.reasons ?? []), failure], policy: (recomputed.gate as any)?.policy ?? "advisory-v1" },
        limitations: [...(recomputed.limitations ?? []), failure],
      } as any;
      provenanceProof.hold = true;
      provenanceProof.error = { type: "ProvenanceError", code: "provenance_error", message: failure };
    } else {
      provenanceProof.hold = false;
      // Keep recomputed confidence as the authoritative value on the default path.
      confidence = recomputed as any;
      decision = decisionForState({ ...(state as any), status: state.status, confidence: recomputed } as any);
    }
  }

  return {
    schema_version: REPORT_SCHEMA,
    generated_at: generatedAt ?? now(),
    run_id: state.run_id,
    execution_mode: executionMode,
    mode: executionMode,
    run_size: runSize,
    perspectives_count: perspectivesCount,
    coverage_notes: coverageNotes,
    ...(commandPreview ? { command_preview: commandPreview } : {}),
    ...(Array.isArray(liveChecklist) ? { live_checklist: liveChecklist } : {}),
    determinism: {
      seed: state.seed ?? null,
      clock_mode: state.clock_mode ?? "real",
      entropy: state.seed != null ? "seeded" : "uuid4",
      proof: provenanceProof,
    },
    status: state.status,
    workflow: {
      id: workflow.id,
      name: workflow.name,
      version: workflow.version,
      phases: workflow.phases.map((p) => p.name),
    },
    target: {
      raw: state.target.raw,
      kind: state.target.kind,
      resolved: state.target.resolved,
      source: state.target.source ?? "",
    },
    intent: state.intent ?? "",
    policy: { id: policyId, version: policyVersion },
    metering,
    decision,
    trend,
    confidence: {
      score: confidence.score,
      band: confidence.band,
      coverage: confidence.coverage,
      rationale: confidence.rationale,
      limitations: [...(confidence.limitations ?? [])],
      penalties: { ...(confidence.penalties ?? {}) },
      domain_scores: { ...(confidence.domain_scores ?? {}) },
      breakdown: { ...(confidence.breakdown ?? {}) },
      gate: { ...(confidence.gate ?? {}) },
    },
    findings: findings.map((f) => ({ ...f })),
    finding_counts: severityCounts,
    invalid_findings: invalidFindings.map((f) => ({ ...f })),
    blockers: blockers.map((b) => ({ ...b })),
    contract_failures: {
      total: Object.values(contractFailures).reduce((a, b) => a + b, 0),
      by_persona: contractFailures,
      degraded_personas: [...(state.degraded_personas ?? [])],
    },
    checks,
    test_plan: finalizeTestPlan(resolveTestPlan(state), state.checks, state.findings),
    coverage: coverage(state),
    risks: state.risks.map((r) => ({ ...r })),
    personas,
    inventory: { ...(state.inventory ?? {}) },
    phases: state.phases.map((p) => ({ ...p })),
    kill_switch: { ...state.kill_switch },
    halted_reason: state.halted_reason ? state.halted_reason : null,
    limitations,
    ...(checkpointPlan && typeof checkpointPlan === "object" ? { checkpoint_plan: checkpointPlan } : {}),
    ...(reviews.length > 0 ? { reviews } : {}),
    ...(reviewNotes.length > 0 ? { review_notes: reviewNotes } : {}),
    ...(reviewerSignoff ? { reviewer_signoff: reviewerSignoff } : {}),
    regressions: {
      promoted: promotedRegressions,
      promoted_count: promotedRegressions.length,
    },
    evidence: {
      directory: state.evidence_dir ?? "",
      summary: { ...evidenceSummary },
    },
    started_at: state.started_at,
    completed_at: state.completed_at ?? state.started_at,
    options: { ...options },
    error: state.error ?? "",
  };
}

export function defaultReportSchemaPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../schemas/report/report.v1.schema.json"),
    path.resolve(here, "../../schemas/report/report.v1.schema.json"),
    path.resolve(process.cwd(), "schemas/report/report.v1.schema.json"),
    path.resolve(process.cwd(), "../schemas/report/report.v1.schema.json"),
  ];
  for (const c of candidates) {
    try {
      readFileSync(c, "utf8");
      return c;
    } catch {
      // continue
    }
  }
  return candidates[0]!;
}

export function reportSchema(schemaPath?: string): Record<string, unknown> {
  const p = schemaPath ?? defaultReportSchemaPath();
  return JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
}

export function reportSchemaPath(schemaPath?: string): string {
  return schemaPath ?? defaultReportSchemaPath();
}

function jsonTypeOk(value: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) return expected.some((item) => jsonTypeOk(value, item));
  if (expected === "null") return value === null;
  if (expected === "boolean") return typeof value === "boolean";
  if (expected === "integer") return typeof value === "number" && Number.isInteger(value);
  if (expected === "number") return typeof value === "number" && Number.isFinite(value);
  if (expected === "string") return typeof value === "string";
  if (expected === "array") return Array.isArray(value);
  if (expected === "object") return typeof value === "object" && value !== null && !Array.isArray(value);
  return true;
}

function resolveSchemaRef(schema: Record<string, unknown>, root: Record<string, unknown>): Record<string, unknown> {
  const ref = schema.$ref;
  if (typeof ref !== "string") return schema;
  if (ref === "#") return root;
  if (ref.startsWith("#/")) {
    const parts = ref.slice(2).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    let current: unknown = root;
    for (const part of parts) {
      if (!current || typeof current !== "object" || Array.isArray(current)) return schema;
      current = (current as Record<string, unknown>)[part];
    }
    if (current && typeof current === "object" && !Array.isArray(current)) {
      const resolved = current as Record<string, unknown>;
      const { $ref: _r, ...rest } = schema;
      return resolveSchemaRef({ ...resolved, ...rest }, root);
    }
  }
  return schema;
}

export function validateReport(report: unknown, schema?: Record<string, unknown>): string[] {
  const root = schema ?? reportSchema();
  const errors: string[] = [];

  const visit = (instance: unknown, subschema: Record<string, unknown>, pth: string): void => {
    const s = resolveSchemaRef(subschema, root);
    if (Object.prototype.hasOwnProperty.call(s, "const") && instance !== s.const) {
      errors.push(`${pth || "<root>"}: expected constant ${String(s.const)}`);
    }
    if (Object.prototype.hasOwnProperty.call(s, "enum")) {
      const allowed = s.enum;
      if (Array.isArray(allowed) && !allowed.includes(instance)) {
        errors.push(`${pth || "<root>"}: expected one of ${JSON.stringify(allowed)}`);
      }
    }
    const anyOf = s.anyOf;
    if (Array.isArray(anyOf)) {
      const ok = anyOf.some((opt) => {
        if (!opt || typeof opt !== "object") return false;
        const optSchema = opt as Record<string, unknown>;
        return validateReport(instance, { ...root, ...optSchema }).length === 0;
      });
      if (!ok) errors.push(`${pth || "<root>"}: did not match anyOf`);
    }
    const allOf = s.allOf;
    if (Array.isArray(allOf)) {
      for (const opt of allOf) {
        if (opt && typeof opt === "object") visit(instance, opt as Record<string, unknown>, pth);
      }
    }
    const expectedType = s.type;
    if (expectedType !== undefined && !jsonTypeOk(instance, expectedType)) {
      const typeDesc = Array.isArray(expectedType) ? expectedType.join("|") : typeof expectedType === "string" ? expectedType : JSON.stringify(expectedType);
      errors.push(`${pth || "<root>"}: expected type ${typeDesc}, got ${instance === null ? "null" : Array.isArray(instance) ? "array" : typeof instance}`);
      return;
    }
    if (typeof instance === "object" && instance !== null && !Array.isArray(instance)) {
      const obj = instance as Record<string, unknown>;
      const required = s.required;
      if (Array.isArray(required)) {
        for (const field of required) {
          if (!(String(field) in obj)) errors.push(`${pth || "<root>"}: missing required field ${String(field)}`);
        }
      }
      const properties = (s.properties && typeof s.properties === "object" ? s.properties : {}) as Record<string, unknown>;
      for (const [field, value] of Object.entries(obj)) {
        const propSchema = properties[field];
        if (propSchema && typeof propSchema === "object") {
          visit(value, propSchema as Record<string, unknown>, pth ? `${pth}/${field}` : field);
        }
      }
    } else if (Array.isArray(instance)) {
      const items = s.items;
      if (items && typeof items === "object" && !Array.isArray(items)) {
        for (let i = 0; i < instance.length; i++) {
          visit(instance[i], items as Record<string, unknown>, `${pth}[${i}]`);
        }
      }
    }
  };

  visit(report, root, "");
  return errors;
}

export function isValidReport(report: unknown, schema?: Record<string, unknown>): boolean {
  return validateReport(report, schema).length === 0;
}
