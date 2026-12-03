/**
 * LEM-221: core-owned checkpoint orchestration.
 *
 * The orchestrator owns ordering, gating, and persistence. A model is an
 * injected port: it can propose a next step, but it cannot set a gate, a
 * score, a decision, or an evidence entry. No host SDK or LLM client is
 * imported here; see docs/adr/0007-checkpoint-orchestration-and-hard-gates.md.
 */
import path from "node:path";

import { HarnessError, ModelInvocationUnavailableError, StateError } from "../errors.js";
import { now } from "../determinism.js";
import { redactText } from "../redaction.js";
import { atomicWriteJson, ensureDir, readJsonFile } from "../state.js";
import { normalizeTarget, targetToDict } from "../models.js";
import type { StateStore } from "../state-store.js";
import {
  CHECKPOINT_APPROVAL_SCHEMA,
  CHECKPOINT_PLAN_SCHEMA,
  CHECKPOINT_RUN_SCHEMA,
  LIMITATION_APPROVAL_UNAVAILABLE,
  assertCheckpointPlanMatch,
  assertCheckpointResumeContext,
  checkpointPlanIdentity,
  deriveCheckpointPlan,
  normalizeCheckpointApproval,
  parseCheckpointPlan,
  type CheckpointPlan,
  type CheckpointPlanApproval,
  type CheckpointDefinition,
  type CheckpointResumeContextValue,
} from "./plan.js";
import {
  GATE_RESULT_SCHEMA,
  type GateStatus,
  type GateResult,
  type ReviewGateInput,
  type HumanSignoffGateInput,
  evaluateAdversarialReviewGate,
  evaluateEvidenceIntegrityGate,
  evaluateHumanSignoffGate,
  BEHAVIOR_GATE_ID,
} from "./gates.js";

export {
  CHECKPOINT_APPROVAL_SCHEMA,
  CHECKPOINT_PLAN_SCHEMA,
  CHECKPOINT_RUN_SCHEMA,
  GATE_RESULT_SCHEMA,
  LIMITATION_APPROVAL_UNAVAILABLE,
  assertCheckpointPlanMatch,
  assertCheckpointResumeContext,
  checkpointPlanIdentity,
  deriveCheckpointPlan,
  normalizeCheckpointApproval,
  parseCheckpointPlan,
};
export {
  evaluateAdversarialReviewGate,
  evaluateEvidenceIntegrityGate,
  evaluateHumanSignoffGate,
  makeGateResult,
} from "./gates.js";
export type { CheckpointPlan, CheckpointPlanApproval, CheckpointDefinition, CheckpointResumeContextValue, GateResult, GateStatus, ReviewGateInput, HumanSignoffGateInput };

export const LIMITATION_MODEL_UNAVAILABLE = "model_invocation_unavailable";
export const LIMITATION_INVALID_GATE_RESULT = "invalid_gate_result";
export const LIMITATION_DETERMINISTIC_BASELINE_INCOMPLETE = "deterministic_baseline_incomplete";

export type CheckpointStatus = "pending" | "running" | "completed" | "blocked" | "skipped";
export type CheckpointRunStatus = "completed" | "blocked" | "halted";
export type CheckpointDecision = "ship" | "review" | "hold";

export interface DeterministicRunSummary {
  run_id: string;
  status: string;
  decision: string;
  findings: number;
  blockers: number;
  evidence_refs: string[];
}

export type DeterministicRunner = (request: {
  intent: string;
  target: string;
  runId?: string;
  options?: Record<string, unknown>;
}) => Promise<DeterministicRunSummary>;

export interface CheckpointDriverRequest {
  run_id: string;
  plan: CheckpointPlan;
  checkpoint: CheckpointDefinition;
  baseline: DeterministicRunSummary;
  instruction: string;
}

export interface CheckpointDriverResponse {
  summary: string;
  commands?: string[];
  decision?: "continue" | "done";
  evidence_refs?: string[];
}

/**
 * Injected model port. The response type deliberately has no score, severity,
 * gate, decision-for-release, or finding field: those belong to the harness.
 */
export interface CheckpointDriver {
  invoke(request: CheckpointDriverRequest): Promise<CheckpointDriverResponse>;
}

export interface GateRunnerRequest {
  plan: CheckpointPlan;
  checkpoint: CheckpointDefinition;
  baseline: DeterministicRunSummary;
  driverResponse: CheckpointDriverResponse | null;
}

export type GateRunner = (request: GateRunnerRequest) => GateResult | Promise<GateResult>;

/** Fail-closed default: an absent model step or incomplete baseline blocks. */
export function createOutcomeGateRunner(): GateRunner {
  return ({ checkpoint, baseline, driverResponse }) => {
    const reasons: string[] = [];
    if (baseline.status !== "completed") reasons.push(`deterministic baseline status is ${baseline.status}`);
    if (baseline.blockers > 0) reasons.push(`${baseline.blockers} blocker(s) in the baseline report`);
    if (checkpoint.requires_model && !driverResponse) reasons.push("no model step recorded for this checkpoint");
    const status: GateStatus = reasons.length > 0 ? "blocked" : "pass";
    return {
      schema_version: GATE_RESULT_SCHEMA,
      gate_id: checkpoint.gate_id,
      checkpoint_id: checkpoint.id,
      status,
      reasons: reasons.length > 0 ? reasons : ["deterministic baseline has no blockers and a model step was recorded"],
      evidence_refs: ["deterministic:baseline", ...baseline.evidence_refs],
      evaluator: "lemma:outcome-gate-v1",
      evaluated_at: now(),
    };
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function validateGateResult(value: unknown, checkpoint: CheckpointDefinition): GateResult {
  if (!isRecord(value)) throw new HarnessError("Gate runner returned a non-object result", { code: "run_error" });
  const status = asString(value.status);
  if (status !== "pass" && status !== "fail" && status !== "blocked") {
    throw new HarnessError(`Gate runner returned an invalid status: ${status}`, { code: "run_error" });
  }
  const evaluator = asString(value.evaluator).trim();
  const evidenceRefs = Array.isArray(value.evidence_refs) ? value.evidence_refs.map((v) => asString(v)).filter(Boolean) : [];
  const reasons = Array.isArray(value.reasons) ? value.reasons.map((v) => asString(v)).filter(Boolean) : [];
  if (!evaluator || (status === "pass" && evidenceRefs.length === 0)) {
    throw new HarnessError("Gate result needs an evaluator and evidence refs before it can pass", { code: "run_error" });
  }
  return {
    schema_version: GATE_RESULT_SCHEMA,
    gate_id: asString(value.gate_id, checkpoint.gate_id),
    checkpoint_id: asString(value.checkpoint_id, checkpoint.id),
    status,
    reasons: reasons.map(redactText),
    evidence_refs: evidenceRefs.map(redactText),
    evaluator: redactText(evaluator),
    evaluated_at: asString(value.evaluated_at) || now(),
  };
}

function sanitizeDriverResponse(value: unknown): CheckpointDriverResponse {
  if (!isRecord(value)) throw new HarnessError("Model port returned a non-object result", { code: "run_error" });
  const commands = Array.isArray(value.commands) ? value.commands.map((c) => redactText(asString(c))).filter(Boolean) : [];
  const evidenceRefs = Array.isArray(value.evidence_refs) ? value.evidence_refs.map((c) => redactText(asString(c))).filter(Boolean) : [];
  const decision = value.decision === "done" ? "done" : "continue";
  return {
    summary: redactText(asString(value.summary)).slice(0, 4000),
    commands,
    decision,
    evidence_refs: evidenceRefs,
  };
}

function safeRunId(runId: string): string {
  const cleaned = runId.replace(/[^A-Za-z0-9._-]/g, "_");
  return cleaned.length > 0 ? cleaned.slice(0, 160) : "unknown-run";
}

export interface CheckpointResult {
  checkpoint_id: string;
  status: CheckpointStatus;
  started_at: string;
  completed_at: string;
  driver: {
    invoked: boolean;
    summary: string;
    commands: string[];
    decision: "continue" | "done";
    evidence_refs: string[];
  } | null;
  gate: GateResult | null;
  gates: GateResult[];
  limitation?: string;
}

export interface CheckpointRunResult {
  schema_version: typeof CHECKPOINT_RUN_SCHEMA;
  run_id: string;
  plan: CheckpointPlan;
  baseline: DeterministicRunSummary;
  status: CheckpointRunStatus;
  decision: CheckpointDecision;
  limitations: string[];
  checkpoints: CheckpointResult[];
  approval: CheckpointPlanApproval | null;
  resume_context: CheckpointResumeContextValue | null;
  artifacts: { directory: string; plan: string; results: string; approval: string };
}

export interface TestIntegrityGatePort {
  capture(): Promise<{ status: GateStatus; reasons: string[]; evidence_refs: string[]; evaluator: string }>;
  verify(): Promise<{ status: GateStatus; reasons: string[]; evidence_refs: string[]; evaluator: string }>;
}

export interface CheckpointOrchestratorConfig {
  store: StateStore;
  runDeterministic: DeterministicRunner;
  driver?: CheckpointDriver | null;
  gateRunner?: GateRunner | null;
  testIntegrity?: TestIntegrityGatePort | null;
  /** Optional adversarial review gate input. Disabled by default. */
  reviewGate?: ReviewGateInput | null;
  /** Optional human sign-off gate input. Disabled by default. */
  humanSignoffGate?: HumanSignoffGateInput | null;
}

export interface CheckpointRunOptions {
  intent: string;
  target: unknown;
  runId?: string;
  plan?: CheckpointPlan;
  options?: Record<string, unknown>;
  /** Explicit approval. If omitted, execution is blocked with approval_ui_unavailable. */
  approval?: CheckpointPlanApproval | null;
  /** Resume a checkpoint run at the first incomplete checkpoint. */
  resume?: boolean;
  /** Resume context used for mismatch validation (seed/clock/run_size/mode/fingerprint). */
  resumeContext?: CheckpointResumeContextValue | null;
}

/**
 * Owns the checkpoint sequence. Ports are injected so @testradius/core stays free
 * of host SDKs, LLM clients, and process execution.
 */
export class CheckpointOrchestrator {
  private readonly store: StateStore;
  private readonly runDeterministic: DeterministicRunner;
  private readonly driver: CheckpointDriver | null;
  private readonly gateRunner: GateRunner;
  private readonly testIntegrity: TestIntegrityGatePort | null;
  private readonly reviewGate: ReviewGateInput | null;
  private readonly humanSignoffGate: HumanSignoffGateInput | null;

  constructor(config: CheckpointOrchestratorConfig) {
    this.store = config.store;
    this.runDeterministic = config.runDeterministic;
    this.driver = config.driver ?? null;
    this.gateRunner = config.gateRunner ?? createOutcomeGateRunner();
    this.testIntegrity = config.testIntegrity ?? null;
    this.reviewGate = config.reviewGate ?? null;
    this.humanSignoffGate = config.humanSignoffGate ?? null;
  }

  async run(options: CheckpointRunOptions): Promise<CheckpointRunResult> {
    await this.store.ensure();
    const target = normalizeTarget(options.target);
    const targetLabel = asString(targetToDict(target).resolved) || asString(target.raw) || ".";
    const requestedPlan = parseCheckpointPlan(options.plan ?? deriveCheckpointPlan({ intent: options.intent, target: targetLabel }));
    const requestedRunId = options.runId?.trim() || `checkpoint-${now().replace(/[^A-Za-z0-9]/g, "").slice(0, 24)}`;
    const dir = path.join(this.store.lemmaDir, "checkpoints", safeRunId(requestedRunId));
    const planPath = path.join(dir, "plan.json");
    const resultsPath = path.join(dir, "results.json");
    const approvalPath = path.join(dir, "approval.json");

    let plan = requestedPlan;
    let effectiveRunId = requestedRunId;
    let effectiveDir = dir;
    let effectivePlanPath = planPath;
    let effectiveResultsPath = resultsPath;
    let effectiveApprovalPath = approvalPath;
    let resumeContext = options.resumeContext ?? null;
    let saved: CheckpointRunResult | null = null;
    let checkpoints: CheckpointResult[] = plan.checkpoints.map((c) => ({
      checkpoint_id: c.id,
      status: "pending",
      started_at: "",
      completed_at: "",
      driver: null,
      gate: null,
      gates: [],
    }));
    let limitations: string[] = [];
    let baseline: DeterministicRunSummary | null = null;
    let resumeFrom = 0;

    if (options.resume) {
      saved = await this.loadSavedResult(resultsPath);
      if (!saved) {
        throw new StateError(`No checkpoint run found to resume at ${resultsPath}`, { code: "state_error", details: { path: resultsPath } });
      }
      if (saved.status === "halted") {
        throw new StateError("Halted checkpoint runs cannot be resumed", { code: "state_error", details: { run_id: saved.run_id } });
      }
      plan = parseCheckpointPlan(saved.plan);
      assertCheckpointPlanMatch(plan, requestedPlan);
      const savedCtx = (saved.resume_context ?? null) as CheckpointResumeContextValue | null;
      if (resumeContext && savedCtx) {
        assertCheckpointResumeContext(savedCtx, resumeContext);
      }
      resumeContext = savedCtx ?? resumeContext;
      effectiveRunId = saved.run_id;
      effectiveDir = path.join(this.store.lemmaDir, "checkpoints", safeRunId(effectiveRunId));
      effectivePlanPath = path.join(effectiveDir, "plan.json");
      effectiveResultsPath = path.join(effectiveDir, "results.json");
      effectiveApprovalPath = path.join(effectiveDir, "approval.json");
      checkpoints = saved.checkpoints.map((cp) => {
        const gates = Array.isArray((cp as unknown as Record<string, unknown>).gates)
          ? ((cp as unknown as Record<string, unknown>).gates as GateResult[])
          : (cp.gate ? [cp.gate] : []);
        return { ...cp, gates };
      });
      limitations = [...saved.limitations];
      baseline = saved.baseline;
      resumeFrom = checkpoints.findIndex((cp) => cp.status !== "completed");
      if (resumeFrom < 0) resumeFrom = checkpoints.length;
    }

    await ensureDir(effectiveDir);
    await atomicWriteJson(effectivePlanPath, plan);

    let approval = normalizeCheckpointApproval(options.approval);
    if (!approval) {
      approval = await this.loadApproval(effectiveApprovalPath);
    }
    const persist = async (status: CheckpointRunStatus = "blocked", decision: CheckpointDecision = "hold", base = baseline): Promise<void> => {
      const result = this.buildResult({
        runId: effectiveRunId,
        plan,
        baseline: base,
        status,
        decision,
        limitations,
        checkpoints,
        approval,
        resumeContext,
        dir: effectiveDir,
        planPath: effectivePlanPath,
        resultsPath: effectiveResultsPath,
        approvalPath: effectiveApprovalPath,
      });
      await atomicWriteJson(effectiveResultsPath, result);
    };

    if (!approval) {
      limitations.push(LIMITATION_APPROVAL_UNAVAILABLE);
      for (const cp of checkpoints) {
        if (cp.status === "pending" || cp.status === "running") {
          cp.status = "blocked";
          cp.limitation = LIMITATION_APPROVAL_UNAVAILABLE;
          cp.completed_at = cp.completed_at || now();
        }
      }
      const blocked = this.buildResult({
        runId: effectiveRunId,
        plan,
        baseline,
        status: "blocked",
        decision: "hold",
        limitations,
        checkpoints,
        approval: null,
        resumeContext,
        dir: effectiveDir,
        planPath: effectivePlanPath,
        resultsPath: effectiveResultsPath,
        approvalPath: effectiveApprovalPath,
      });
      await atomicWriteJson(effectiveResultsPath, blocked);
      await this.store.appendEvent({ run_id: effectiveRunId, event: "checkpoint_approval_missing", plan_id: plan.plan_id });
      return blocked;
    }

    await atomicWriteJson(effectiveApprovalPath, { schema_version: CHECKPOINT_APPROVAL_SCHEMA, ...approval });

    // Step 0 is always the deterministic harness run, never a model step.
    if (!baseline || !options.resume) {
      baseline = await this.runDeterministic({
        intent: options.intent,
        target: targetLabel,
        ...(options.runId ? { runId: options.runId } : {}),
        ...(options.options ? { options: options.options } : {}),
      });
      if (!baseline || typeof baseline.run_id !== "string" || !baseline.run_id) {
        throw new HarnessError("Deterministic runner did not return a run id", { code: "run_error" });
      }
      effectiveRunId = baseline.run_id;
      effectiveDir = path.join(this.store.lemmaDir, "checkpoints", safeRunId(effectiveRunId));
      effectivePlanPath = path.join(effectiveDir, "plan.json");
      effectiveResultsPath = path.join(effectiveDir, "results.json");
      effectiveApprovalPath = path.join(effectiveDir, "approval.json");
      await ensureDir(effectiveDir);
      await atomicWriteJson(effectivePlanPath, plan);
      await atomicWriteJson(effectiveApprovalPath, { schema_version: CHECKPOINT_APPROVAL_SCHEMA, ...approval });
      await this.store.appendEvent({ run_id: effectiveRunId, event: "checkpoint_baseline_completed", status: baseline.status });
    }

    let status: CheckpointRunStatus = "completed";
    let integrityCaptured = false;
    let integrityResult: { status: GateStatus; reasons: string[]; evidence_refs: string[]; evaluator: string } | null = null;
    if (baseline.status !== "completed") {
      limitations.push(LIMITATION_DETERMINISTIC_BASELINE_INCOMPLETE);
      status = "blocked";
      for (const cp of checkpoints) {
        cp.status = "skipped";
        cp.completed_at = now();
      }
    } else {
      const killReason = await this.store.killRequest();
      if (killReason) {
        status = "halted";
        limitations.push("kill_switch_triggered");
        for (const cp of checkpoints) {
          if (cp.status !== "completed") {
            cp.status = "skipped";
            cp.completed_at = now();
          }
        }
      } else {
        for (let i = resumeFrom; i < plan.checkpoints.length; i++) {
          const checkpoint = plan.checkpoints[i]!;
          const result = checkpoints[i]!;
          if (result.status === "completed") continue;

          const checkpointKill = await this.store.killRequest();
          if (checkpointKill) {
            status = "halted";
            limitations.push("kill_switch_triggered");
            for (const cp of checkpoints) {
              if (cp.status !== "completed") {
                cp.status = "skipped";
                cp.completed_at = cp.completed_at || now();
              }
            }
            await persist(status, "hold", baseline);
            break;
          }

          result.status = "running";
          result.started_at = result.started_at || now();
          result.gates = result.gates ?? [];
          await persist("blocked", "hold", baseline);

          if (checkpoint.requires_model && !this.driver) {
            const blockedGate = validateGateResult({
              schema_version: GATE_RESULT_SCHEMA,
              gate_id: BEHAVIOR_GATE_ID,
              checkpoint_id: checkpoint.id,
              status: "blocked",
              reasons: [LIMITATION_MODEL_UNAVAILABLE],
              evidence_refs: ["deterministic:baseline", ...baseline.evidence_refs],
              evaluator: "lemma:behavior-gate-v1",
              evaluated_at: now(),
            }, checkpoint);
            result.gates.push(blockedGate);
            result.gate = blockedGate;
            result.status = "blocked";
            result.limitation = LIMITATION_MODEL_UNAVAILABLE;
            limitations.push(LIMITATION_MODEL_UNAVAILABLE);
            status = "blocked";
            await this.store.appendEvent({ run_id: effectiveRunId, event: "checkpoint_model_unavailable", checkpoint_id: checkpoint.id });
            await persist(status, "hold", baseline);
            break;
          }

          if (checkpoint.requires_model && this.testIntegrity && !integrityCaptured) {
            try {
              integrityResult = await this.testIntegrity.capture();
              integrityCaptured = true;
              await this.store.appendEvent({ run_id: effectiveRunId, event: "test_integrity_captured", checkpoint_id: checkpoint.id, status: integrityResult.status });
            } catch {
              integrityResult = { status: "blocked", reasons: ["test_integrity_baseline_unavailable"], evidence_refs: ["deterministic:baseline"], evaluator: "lemma:test-integrity-v1" };
              integrityCaptured = true;
            }
          }

          let driverResponse: CheckpointDriverResponse | null = null;
          if (checkpoint.requires_model && this.driver) {
            try {
              driverResponse = sanitizeDriverResponse(await this.driver.invoke({
                run_id: effectiveRunId,
                plan,
                checkpoint,
                baseline,
                instruction: checkpoint.intent,
              }));
              result.driver = {
                invoked: true,
                summary: driverResponse.summary,
                commands: driverResponse.commands ?? [],
                decision: driverResponse.decision ?? "continue",
                evidence_refs: driverResponse.evidence_refs ?? [],
              };
            } catch (error) {
              const limitation = error instanceof ModelInvocationUnavailableError
                ? LIMITATION_MODEL_UNAVAILABLE
                : LIMITATION_MODEL_UNAVAILABLE;
              result.status = "blocked";
              result.limitation = limitation;
              limitations.push(limitation);
              status = "blocked";
              await this.store.appendEvent({ run_id: effectiveRunId, event: "checkpoint_model_failed", checkpoint_id: checkpoint.id });
              await persist(status, "hold", baseline);
              break;
            }
          }

          if (checkpoint.requires_model && this.testIntegrity && integrityCaptured) {
            try {
              integrityResult = await this.testIntegrity.verify();
            } catch {
              integrityResult = { status: "blocked", reasons: ["test_integrity_verification_failed"], evidence_refs: ["deterministic:baseline"], evaluator: "lemma:test-integrity-v1" };
            }
          }

          const effectiveIntegrity = integrityResult ?? (this.testIntegrity
            ? { status: "pass" as GateStatus, reasons: ["test integrity baseline not yet captured"], evidence_refs: ["deterministic:baseline", ...baseline.evidence_refs], evaluator: "lemma:test-integrity-v1" }
            : { status: "pass" as GateStatus, reasons: ["test integrity port not configured"], evidence_refs: ["deterministic:baseline", ...baseline.evidence_refs], evaluator: "lemma:test-integrity-v1" });
          const normalizedDriverResponse = driverResponse
            ? {
                summary: driverResponse.summary,
                commands: driverResponse.commands ?? [],
                decision: driverResponse.decision ?? "continue",
                evidence_refs: driverResponse.evidence_refs ?? [],
              }
            : null;
          const gateContext = {
            plan,
            checkpoint,
            baseline,
            driverResponse: normalizedDriverResponse,
            testIntegrity: effectiveIntegrity,
            ...(this.reviewGate ? { review: this.reviewGate } : {}),
            ...(this.humanSignoffGate ? { humanSignoff: this.humanSignoffGate } : {}),
          };
          const gateDefs: Array<{ id: string; run: () => GateResult | Promise<GateResult> }> = [
            { id: BEHAVIOR_GATE_ID, run: () => this.gateRunner({ plan, checkpoint, baseline, driverResponse }) },
            { id: "evidence_integrity", run: () => evaluateEvidenceIntegrityGate(gateContext) },
            { id: "adversarial_review", run: () => evaluateAdversarialReviewGate(gateContext) },
            { id: "human_signoff", run: () => evaluateHumanSignoffGate(gateContext) },
          ];

          let blockedByGate = false;
          for (const gateDef of gateDefs) {
            let gate: GateResult;
            try {
              gate = validateGateResult(await gateDef.run(), checkpoint);
            } catch {
              result.status = "blocked";
              result.limitation = LIMITATION_INVALID_GATE_RESULT;
              limitations.push(LIMITATION_INVALID_GATE_RESULT);
              status = "blocked";
              await this.store.appendEvent({ run_id: effectiveRunId, event: "checkpoint_invalid_gate", checkpoint_id: checkpoint.id, gate_id: gateDef.id });
              await persist(status, "hold", baseline);
              blockedByGate = true;
              break;
            }
            result.gates.push(gate);
            result.gate = gate;
            await this.store.appendEvent({
              run_id: effectiveRunId,
              event: "checkpoint_gate_evaluated",
              checkpoint_id: checkpoint.id,
              gate_id: gate.gate_id,
              gate_status: gate.status,
            });
            if (gate.status !== "pass") {
              result.status = "blocked";
              status = "blocked";
              await persist(status, "hold", baseline);
              blockedByGate = true;
              break;
            }
          }
          if (blockedByGate) break;

          result.status = "completed";
          result.completed_at = now();
          await persist(status, status === "completed" ? "review" : "hold", baseline);
        }

        for (const cp of checkpoints) {
          if (cp.status === "pending" || cp.status === "running") {
            cp.status = status === "completed" ? "skipped" : "skipped";
            cp.completed_at = cp.completed_at || now();
          }
        }
      }
    }

    if (status === "completed" && checkpoints.some((c) => c.status !== "completed" && c.status !== "skipped")) {
      status = "blocked";
    }
    const decision: CheckpointDecision = status === "completed"
      ? (baseline.decision === "ship" ? "ship" : "review")
      : "hold";
    const result = this.buildResult({
      runId: effectiveRunId,
      plan,
      baseline,
      status,
      decision,
      limitations,
      checkpoints,
      approval,
      resumeContext,
      dir: effectiveDir,
      planPath: effectivePlanPath,
      resultsPath: effectiveResultsPath,
      approvalPath: effectiveApprovalPath,
    });
    await atomicWriteJson(effectiveResultsPath, result);
    await this.store.appendEvent({ run_id: effectiveRunId, event: "checkpoint_run_finished", status, decision });
    return result;
  }

  private async loadSavedResult(resultsPath: string): Promise<CheckpointRunResult | null> {
    try {
      return await readJsonFile<CheckpointRunResult>(resultsPath);
    } catch {
      return null;
    }
  }

  private async loadApproval(approvalPath: string): Promise<CheckpointPlanApproval | null> {
    try {
      const raw = await readJsonFile<unknown>(approvalPath);
      return normalizeCheckpointApproval(raw);
    } catch {
      return null;
    }
  }

  private buildResult(input: {
    runId: string;
    plan: CheckpointPlan;
    baseline: DeterministicRunSummary | null;
    status: CheckpointRunStatus;
    decision?: CheckpointDecision;
    limitations: string[];
    checkpoints: CheckpointResult[];
    approval: CheckpointPlanApproval | null;
    resumeContext: CheckpointResumeContextValue | null;
    dir: string;
    planPath: string;
    resultsPath: string;
    approvalPath: string;
  }): CheckpointRunResult {
    return {
      schema_version: CHECKPOINT_RUN_SCHEMA,
      run_id: input.runId,
      plan: input.plan,
      baseline: input.baseline ?? {
        run_id: input.runId,
        status: "pending",
        decision: "hold",
        findings: 0,
        blockers: 0,
        evidence_refs: [],
      },
      status: input.status,
      decision: input.decision ?? "hold",
      limitations: [...input.limitations],
      checkpoints: input.checkpoints.map((cp) => ({ ...cp, gates: [...(cp.gates ?? [])] })),
      approval: input.approval,
      resume_context: input.resumeContext,
      artifacts: {
        directory: input.dir,
        plan: input.planPath,
        results: input.resultsPath,
        approval: input.approvalPath,
      },
    };
  }
}
