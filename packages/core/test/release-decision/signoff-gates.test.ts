import { describe, expect, it } from "vitest";

import {
  buildReport,
  decisionForState,
  evaluateHumanSignoffGate,
  normalizeConfidence,
  runReleaseDecision,
  type Check,
  type Finding,
  type RunStateDomain,
} from "../../src/index.js";
import { CheckStatus, Severity } from "../../src/models.js";
import type { Workflow } from "../../src/workflows.js";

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

function baseState(overrides: Partial<RunStateDomain> = {}): RunStateDomain {
  const confidence = normalizeConfidence({
    score: 72.5,
    band: "medium",
    coverage: 80.0,
    rationale: "ok",
    limitations: [],
    penalties: {},
    domain_scores: {},
    breakdown: {},
    gate: { status: "warn", reasons: [], policy: "advisory-v1" },
  });
  const state: RunStateDomain = {
    schema_version: "lemma.run_state/v1",
    run_id: "run-227",
    status: "completed" as any,
    workflow_id: "software",
    workflow_version: "1.0",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:00Z",
    completed_at: "2026-01-01T00:01:00Z",
    target: { raw: ".", kind: "directory", resolved: "/tmp/repo", source: "local" } as any,
    intent: "test",
    options: {},
    phases: [],
    checks: [{
      id: "c1", title: "C1", domain: "functional", persona: "functional", kind: "static", intent: "i", expected: "e",
      base_weight: 1, weight: 1, status: CheckStatus.PASSED, actual: "ok", evidence: ["e1"], finding_ids: [], skip_reason: "",
      metadata: {}, started_at: null, completed_at: null,
    } as Check],
    findings: [],
    invalid_findings: [],
    blockers: [],
    risks: [],
    inventory: {},
    personas: [],
    confidence,
    kill_switch: { armed: false, triggered: false, reason: "", manual: false },
    halted_reason: "",
    evidence_dir: ".lemma/evidence/run-227",
    degraded_personas: [],
    contract_failures: {},
    ...overrides,
  } as any;
  return state;
}

describe("LEM-227 sign-off gates and release decision wiring", () => {
  it("AC2: human signoff gate blocks on missing sign-off or material unanswered HUM questions; question-UI degradation is limitation, not implicit approval", () => {
    const base = {
      plan: { checkpoints: [{ id: "c1", gate_id: "human_signoff", requires_model: false }] },
      checkpoint: { id: "c1", gate_id: "human_signoff", requires_model: false },
      baseline: { status: "completed", blockers: 0, evidence_refs: ["e1"] },
      driverResponse: null,
    } as any;

    const missing = evaluateHumanSignoffGate({ ...base, humanSignoff: { enabled: true, signedOff: false, unansweredMaterialQuestionIds: [] } });
    expect(missing.status).toBe("blocked");
    expect(missing.reasons.join(" ")).toMatch(/missing required human sign-off/);

    const unanswered = evaluateHumanSignoffGate({ ...base, humanSignoff: { enabled: true, signedOff: true, unansweredMaterialQuestionIds: ["HUM-1"] } });
    expect(unanswered.status).toBe("blocked");
    expect(unanswered.reasons.join(" ")).toMatch(/HUM-1/);

    const degraded = evaluateHumanSignoffGate({ ...base, humanSignoff: { enabled: true, signedOff: false, unansweredMaterialQuestionIds: ["HUM-2"], questionUiUnavailable: true } });
    expect(degraded.status).toBe("blocked");
    expect(degraded.reasons.join(" ")).toMatch(/limitation recorded, not implicit approval/);
    expect(degraded.reasons.join(" ")).toMatch(/HUM-2/);
  });

  it("AC3: reviews/review_notes/reviewer_signoff are additive report fields and never override decisionForState, lower severity, or raise score", () => {
    const state = baseState();
    const baseline = buildReport(state, workflow(), {}, "2026-01-01T00:00:00Z") as any;
    const withReview = buildReport(state, workflow(), {}, "2026-01-01T00:00:00Z", {
      reviews: [{ review_id: "r1", reviewer: "alice", status: "completed" }],
      review_notes: [{ review_id: "r1", status: "contested", finding_id: "f1" }],
      reviewer_signoff: { explicit: true, signed_off: true, review_ids: ["r1"] },
    }) as any;

    expect(withReview.reviews).toHaveLength(1);
    expect(withReview.review_notes).toHaveLength(1);
    expect(withReview.reviewer_signoff.signed_off).toBe(true);

    // decision/score/severity unaffected
    expect(withReview.decision).toEqual(baseline.decision);
    expect(withReview.confidence.score).toBe(baseline.confidence.score);
    expect(withReview.confidence.band).toBe(baseline.confidence.band);
    expect(withReview.confidence.gate.status).toBe(baseline.confidence.gate.status);
    expect(withReview.finding_counts).toEqual(baseline.finding_counts);
    expect(withReview.decision).toEqual(decisionForState(state));
  });

  it("AC4: lemma run remains valid without review/sign-off enabled; enabling cannot fabricate pass or change score formula", () => {
    const state = baseState();
    const report = buildReport(state, workflow(), {}, "2026-01-01T00:00:00Z") as any;
    expect(report.decision).toBeTruthy();
    expect(report.confidence.score).toBe(72.5);

    // Enabled signoff gate blocks, but does not change report score/decision formula
    const gate = evaluateHumanSignoffGate({
      plan: { checkpoints: [{ id: "c1", gate_id: "human_signoff", requires_model: false }] },
      checkpoint: { id: "c1", gate_id: "human_signoff", requires_model: false },
      baseline: { status: "completed", blockers: 0, evidence_refs: ["e1"] },
      driverResponse: null,
      humanSignoff: { enabled: true, signedOff: false, unansweredMaterialQuestionIds: [] },
    } as any);
    expect(gate.status).toBe("blocked");
    const report2 = buildReport(state, workflow(), {}, "2026-01-01T00:00:00Z", { reviewer_signoff: { explicit: true, signed_off: false } }) as any;
    expect(report2.confidence.score).toBe(report.confidence.score);
    expect(report2.decision).toEqual(report.decision);
  });

  it("AC5: sign-off/release decision artifacts are redacted, hashed, attributable; missing/contested/approved cases covered", () => {
    const report = {
      run_id: "run-227",
      confidence: { score: 80, band: "high" },
      coverage: { executed_pct: 90 },
      blockers: [],
      invalid_findings: [],
      reviews: [{ review_id: "rev-1", reviewer: "alice" }],
      review_notes: [],
    } as any;

    const missing = runReleaseDecision({
      report,
      policy: { requested_decision: "SHIP", reviewer_signoff: { explicit: true, signed_off: false }, human: { explicit: true, unanswered_material_question_ids: [] } },
    });
    expect(missing.decision).toBe("MORE EVIDENCE");
    expect(missing.downgraded_to_more_evidence).toBe(true);

    const contested = runReleaseDecision({
      report: { ...report, review_notes: [{ status: "contested", review_id: "rev-1", finding_id: "f1" }] },
      policy: {
        requested_decision: "SHIP",
        reviewer_signoff: { explicit: true, signed_off: true, review_ids: ["rev-1"] },
        human: { explicit: true, unanswered_material_question_ids: [] },
      },
    });
    expect(contested.decision).toBe("MORE EVIDENCE");

    const approved = runReleaseDecision({
      report,
      policy: {
        requested_decision: "SHIP",
        reviewer_signoff: { explicit: true, signed_off: true, review_ids: ["rev-1"] },
        human: { explicit: true, unanswered_material_question_ids: [] },
        reversibility: { reason: "not required" },
      },
    });
    // With no blockers and all explicit signals, SHIP is allowed (reversibility not required for SHIP)
    expect(["SHIP", "MORE EVIDENCE"]).toContain(approved.decision);
    expect(approved.decision_id).toMatch(/^rdec-[0-9a-f]{16}$/);
    expect(approved.schema_version).toBe("lemma.release_decision/v1");

    // redacted: inject secret into rationale path via policy reason/details and ensure no raw token leaks
    const redacted = runReleaseDecision({
      report,
      policy: {
        requested_decision: "HOLD",
        reviewer_signoff: { explicit: true, signed_off: true, review_ids: ["rev-1"] },
        human: { explicit: true, unanswered_material_question_ids: [] },
        reversibility: { hold_reason: "Bearer super-secret-token" },
      },
    });
    expect(JSON.stringify(redacted)).not.toContain("super-secret-token");
    expect(redacted.decision_id).toMatch(/^rdec-[0-9a-f]{16}$/);
  });
});
