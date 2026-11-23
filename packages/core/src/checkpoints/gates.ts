import { HarnessError } from "../errors.js";
import { now } from "../determinism.js";
import { redactText } from "../redaction.js";

export const GATE_RESULT_SCHEMA = "lemma.gate-result/v1" as const;
export type GateStatus = "pass" | "fail" | "blocked";

export interface GateResult {
  schema_version: typeof GATE_RESULT_SCHEMA;
  gate_id: string;
  checkpoint_id: string;
  status: GateStatus;
  reasons: string[];
  evidence_refs: string[];
  evaluator: string;
  evaluated_at: string;
}

export interface GateCheckpointLike {
  id: string;
  gate_id: string;
  requires_model: boolean;
  requires_signoff?: boolean;
}

export interface GatePlanLike {
  checkpoints: GateCheckpointLike[];
}

export interface GateBaselineLike {
  status: string;
  blockers: number;
  evidence_refs: string[];
}

export const BEHAVIOR_GATE_ID = "behavior";
export const EVIDENCE_INTEGRITY_GATE_ID = "evidence_integrity";
export const ADVERSARIAL_REVIEW_GATE_ID = "adversarial_review";
export const HUMAN_SIGNOFF_GATE_ID = "human_signoff";

export const DEFAULT_GATE_ORDER = [
  BEHAVIOR_GATE_ID,
  EVIDENCE_INTEGRITY_GATE_ID,
  ADVERSARIAL_REVIEW_GATE_ID,
  HUMAN_SIGNOFF_GATE_ID,
] as const;

export type DefaultGateId = (typeof DEFAULT_GATE_ORDER)[number];

export interface ReviewGateInput {
  /** Whether adversarial review gate is enabled for this checkpoint/run. */
  enabled: boolean;
  /** Reviewer identities that have submitted reviews. */
  reviewerIdentities: string[];
  /** Originating check/finding owner identities (self-review forbidden). */
  ownerIdentities: string[];
  /** Additive review records (redacted/attributable). */
  reviews?: unknown[];
}

export interface HumanSignoffGateInput {
  /** Whether human sign-off gate is enabled for this checkpoint/run. */
  enabled: boolean;
  /** Explicit sign-off granted. */
  signedOff: boolean;
  /** Reviewer/sign-off identities. */
  signoffIdentities?: string[];
  /** Material unanswered HUM-* question IDs. */
  unansweredMaterialQuestionIds: string[];
  /** Host question UI unavailable/degraded; recorded as limitation, never implicit approval. */
  questionUiUnavailable?: boolean;
  /** Additive sign-off artifact refs. */
  evidenceRefs?: string[];
}

export interface GateEvaluationContext {
  plan: GatePlanLike;
  checkpoint: GateCheckpointLike;
  baseline: GateBaselineLike;
  driverResponse: { summary: string; commands: string[]; decision: "continue" | "done"; evidence_refs: string[] } | null;
  testIntegrity?: { status: GateStatus; reasons: string[]; evidence_refs: string[]; evaluator: string };
  review?: ReviewGateInput;
  humanSignoff?: HumanSignoffGateInput;
}

export function isKnownGateId(id: string): id is DefaultGateId {
  return (DEFAULT_GATE_ORDER as readonly string[]).includes(id);
}

export function makeGateResult(input: {
  gate_id: string;
  checkpoint_id: string;
  status: GateStatus;
  reasons: string[];
  evidence_refs: string[];
  evaluator: string;
  evaluated_at?: string;
}): GateResult {
  if (input.status === "pass" && input.evidence_refs.length === 0) {
    throw new HarnessError("Gate result needs evidence refs before it can pass", { code: "run_error" });
  }
  return {
    schema_version: GATE_RESULT_SCHEMA,
    gate_id: input.gate_id,
    checkpoint_id: input.checkpoint_id,
    status: input.status,
    reasons: input.reasons.map(redactText),
    evidence_refs: input.evidence_refs.map(redactText),
    evaluator: redactText(input.evaluator),
    evaluated_at: input.evaluated_at ?? now(),
  };
}

export function evaluateBehaviorGate(ctx: GateEvaluationContext): GateResult {
  const reasons: string[] = [];
  if (ctx.baseline.status !== "completed") reasons.push(`deterministic baseline status is ${ctx.baseline.status}`);
  if (ctx.baseline.blockers > 0) reasons.push(`${ctx.baseline.blockers} blocker(s) in the baseline report`);
  if (ctx.checkpoint.requires_model && !ctx.driverResponse) reasons.push("no model step recorded for this checkpoint");
  const status: GateStatus = reasons.length > 0 ? "blocked" : "pass";
  return makeGateResult({
    gate_id: BEHAVIOR_GATE_ID,
    checkpoint_id: ctx.checkpoint.id,
    status,
    reasons: reasons.length > 0 ? reasons : ["deterministic baseline has no blockers and the checkpoint recorded required evidence"],
    evidence_refs: ["deterministic:baseline", ...ctx.baseline.evidence_refs],
    evaluator: "lemma:behavior-gate-v1",
  });
}

export function evaluateEvidenceIntegrityGate(ctx: GateEvaluationContext): GateResult {
  const integrity = ctx.testIntegrity;
  if (!integrity) {
    return makeGateResult({
      gate_id: EVIDENCE_INTEGRITY_GATE_ID,
      checkpoint_id: ctx.checkpoint.id,
      status: "blocked",
      reasons: ["test integrity evidence is unavailable"],
      evidence_refs: ["deterministic:baseline"],
      evaluator: "lemma:evidence-integrity-gate-v1",
    });
  }
  return makeGateResult({
    gate_id: EVIDENCE_INTEGRITY_GATE_ID,
    checkpoint_id: ctx.checkpoint.id,
    status: integrity.status,
    reasons: integrity.reasons,
    evidence_refs: integrity.evidence_refs.length > 0 ? integrity.evidence_refs : ["deterministic:baseline"],
    evaluator: integrity.evaluator,
  });
}

export function evaluateAdversarialReviewGate(ctx: GateEvaluationContext): GateResult {
  const review = ctx.review;
  const enabled = review?.enabled === true;
  if (!enabled) {
    return makeGateResult({
      gate_id: ADVERSARIAL_REVIEW_GATE_ID,
      checkpoint_id: ctx.checkpoint.id,
      status: "pass",
      reasons: ["adversarial review gate not enabled; gate recorded as non-blocking default"],
      evidence_refs: ["deterministic:baseline", ...ctx.baseline.evidence_refs],
      evaluator: "lemma:adversarial-review-gate-v1",
    });
  }

  const identities = [...new Set((review?.reviewerIdentities ?? []).map((v) => String(v).trim()).filter(Boolean))];
  const owners = new Set((review?.ownerIdentities ?? []).map((v) => String(v).trim()).filter(Boolean));
  const reasons: string[] = [];
  if (identities.length < 2) {
    reasons.push("adversarial review requires two distinct named reviewer identities");
  }
  for (const id of identities) {
    if (owners.has(id)) reasons.push(`self-review is not allowed: reviewer '${id}' matches originating owner`);
  }
  if (new Set(identities).size !== identities.length) {
    reasons.push("reviewer identities must be distinct");
  }
  const status: GateStatus = reasons.length > 0 ? "blocked" : "pass";
  const evidenceRefs = ["deterministic:baseline", ...ctx.baseline.evidence_refs, ...identities.map((id) => `reviewer:${id}`)];
  return makeGateResult({
    gate_id: ADVERSARIAL_REVIEW_GATE_ID,
    checkpoint_id: ctx.checkpoint.id,
    status,
    reasons: reasons.length > 0 ? reasons : ["two distinct named reviewer identities recorded"],
    evidence_refs: evidenceRefs.length > 0 ? evidenceRefs : ["deterministic:baseline"],
    evaluator: "lemma:adversarial-review-gate-v1",
  });
}

export function evaluateHumanSignoffGate(ctx: GateEvaluationContext): GateResult {
  const signoff = ctx.humanSignoff;
  const enabled = signoff?.enabled === true || ctx.checkpoint.requires_signoff === true;
  if (!enabled) {
    return makeGateResult({
      gate_id: HUMAN_SIGNOFF_GATE_ID,
      checkpoint_id: ctx.checkpoint.id,
      status: "pass",
      reasons: ["human sign-off gate not enabled; gate recorded as non-blocking default"],
      evidence_refs: ["deterministic:baseline", ...ctx.baseline.evidence_refs],
      evaluator: "lemma:human-signoff-gate-v1",
    });
  }

  const reasons: string[] = [];
  const unanswered = [...new Set((signoff?.unansweredMaterialQuestionIds ?? []).map((v) => String(v).trim()).filter(Boolean))];
  if (unanswered.length > 0) reasons.push(`material unanswered human questions: ${unanswered.join(", ")}`);
  if (signoff?.questionUiUnavailable) reasons.push("host question UI unavailable; limitation recorded, not implicit approval");
  if (signoff?.signedOff !== true) reasons.push("missing required human sign-off");
  const status: GateStatus = reasons.length > 0 ? "blocked" : "pass";
  const evidenceRefs = ["deterministic:baseline", ...ctx.baseline.evidence_refs, ...(signoff?.evidenceRefs ?? [])];
  return makeGateResult({
    gate_id: HUMAN_SIGNOFF_GATE_ID,
    checkpoint_id: ctx.checkpoint.id,
    status,
    reasons: reasons.length > 0 ? reasons : ["human sign-off recorded and no material unanswered questions"],
    evidence_refs: evidenceRefs.length > 0 ? evidenceRefs : ["deterministic:baseline"],
    evaluator: "lemma:human-signoff-gate-v1",
  });
}

export function requiredGateIdsForCheckpoint(_checkpoint: GateCheckpointLike): string[] {
  // Behavior is mandatory and cannot be disabled. Evidence integrity is mandatory
  // for checkpoints that follow an agent-mutating/model step. Review/sign-off are
  // ordered and may be non-blocking unless configured.
  return [BEHAVIOR_GATE_ID, EVIDENCE_INTEGRITY_GATE_ID];
}