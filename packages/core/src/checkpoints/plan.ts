import { createHash } from "node:crypto";

import { z } from "zod";

import { HarnessError, StateError } from "../errors.js";
import { now } from "../determinism.js";

export const CHECKPOINT_PLAN_SCHEMA = "lemma.checkpoint-plan/v1" as const;

export const CheckpointGateSpecSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["behavior", "evidence_integrity", "adversarial_review", "human_signoff", "custom"]),
  required: z.boolean().default(true),
  description: z.string().optional(),
}).passthrough();

export const CheckpointBudgetSchema = z.object({
  max_commands: z.number().int().min(0).optional(),
  max_minutes: z.number().min(0).optional(),
  max_tokens: z.number().int().min(0).optional(),
}).passthrough();

export const CheckpointRetryPolicySchema = z.object({
  max_attempts: z.number().int().min(0).default(0),
  on: z.array(z.enum(["fail", "blocked", "error"])).default([]),
}).passthrough();

export const CheckpointScopeSchema = z.object({
  in_scope: z.array(z.string()).default([]),
  out_of_scope: z.array(z.string()).default([]),
  notes: z.array(z.string()).default([]),
}).passthrough();

export const CheckpointDefinitionSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().min(1),
  title: z.string().min(1),
  intent: z.string(),
  gate_id: z.string().min(1),
  requires_model: z.boolean(),
  owner_persona_ids: z.array(z.string().min(1)).default([]),
  owner_check_ids: z.array(z.string().min(1)).default([]),
  allowed_commands: z.array(z.string().min(1)).default([]),
  gate_spec: CheckpointGateSpecSchema,
  budget: CheckpointBudgetSchema.default({}),
  retry_policy: CheckpointRetryPolicySchema.default({ max_attempts: 0, on: [] }),
  requires_signoff: z.boolean().default(false),
  scope: CheckpointScopeSchema.default({ in_scope: [], out_of_scope: [], notes: [] }),
}).passthrough();

export const CheckpointPlanApprovalSchema = z.object({
  approved: z.literal(true),
  approved_by: z.string().min(1),
  approved_at: z.string().min(1),
  note: z.string().optional(),
}).passthrough();

export const CheckpointPlanSchema = z.object({
  schema_version: z.literal(CHECKPOINT_PLAN_SCHEMA),
  plan_id: z.string().min(1),
  intent: z.string(),
  target: z.string(),
  created_at: z.string().optional(),
  checkpoints: z.array(CheckpointDefinitionSchema).min(1),
  approval: CheckpointPlanApprovalSchema.optional(),
}).passthrough();

export type CheckpointGateSpec = z.infer<typeof CheckpointGateSpecSchema>;
export type CheckpointBudget = z.infer<typeof CheckpointBudgetSchema>;
export type CheckpointRetryPolicy = z.infer<typeof CheckpointRetryPolicySchema>;
export type CheckpointScope = z.infer<typeof CheckpointScopeSchema>;
export type CheckpointDefinition = z.infer<typeof CheckpointDefinitionSchema>;
export type CheckpointPlanApproval = z.infer<typeof CheckpointPlanApprovalSchema>;
export type CheckpointPlan = z.infer<typeof CheckpointPlanSchema>;

export const CHECKPOINT_RUN_SCHEMA = "lemma.checkpoint-run/v1" as const;
export const GATE_RESULT_SCHEMA = "lemma.gate-result/v1" as const;
export const CHECKPOINT_APPROVAL_SCHEMA = "lemma.checkpoint-approval/v1" as const;

export const LIMITATION_APPROVAL_UNAVAILABLE = "approval_ui_unavailable";
export const LIMITATION_CHECKPOINT_RESUME_MISMATCH = "checkpoint_resume_mismatch";

export interface CheckpointResumeContext {
  seed: number | null;
  clock_mode: string;
  run_size: string;
  execution_mode: string;
  registry_fingerprint: string;
}

export const CheckpointResumeContextSchema = z.object({
  seed: z.number().int().nullable(),
  clock_mode: z.string(),
  run_size: z.string(),
  execution_mode: z.string(),
  registry_fingerprint: z.string(),
}).passthrough();

export type CheckpointResumeContextValue = z.infer<typeof CheckpointResumeContextSchema>;

interface CheckpointTemplate {
  id: string;
  title: string;
  intent: string;
  requires_model: boolean;
}

const CHECKPOINT_TEMPLATES: ReadonlyArray<CheckpointTemplate> = [
  {
    id: "baseline",
    title: "Baseline assessment",
    intent: "Review the deterministic baseline and confirm the target evidence set is complete.",
    requires_model: false,
  },
  {
    id: "investigate",
    title: "Investigate and remediate",
    intent: "Use the smallest bounded step that addresses the baseline evidence, then stop for a gate.",
    requires_model: true,
  },
  {
    id: "verify",
    title: "Verify after changes",
    intent: "Re-run deterministic checks and confirm the evidence still supports the release decision.",
    requires_model: true,
  },
];

function planFingerprint(input: { intent: string; target: string; ids: string[] }): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 12);
}

/** Deterministic plan derivation: no clock, entropy, host, or model input. */
export function deriveCheckpointPlan(input: {
  intent: string;
  target: string;
  steps?: ReadonlyArray<string>;
}): CheckpointPlan {
  const intent = typeof input.intent === "string" ? input.intent.trim() : "";
  const target = typeof input.target === "string" ? input.target.trim() : "";
  const requested = Array.isArray(input.steps) ? input.steps.map((s) => String(s).trim()).filter(Boolean) : [];
  const templates = requested.length > 0
    ? requested.map((id) => CHECKPOINT_TEMPLATES.find((t) => t.id === id) ?? {
      id,
      title: id,
      intent: `Checkpoint ${id}`,
      requires_model: true,
    })
    : CHECKPOINT_TEMPLATES;
  const checkpoints: CheckpointDefinition[] = templates.map((t, i) => ({
    id: t.id,
    order: i + 1,
    title: t.title,
    intent: `${t.intent}${intent ? ` Intent: ${intent}` : ""}`.trim(),
    gate_id: "behavior",
    requires_model: t.requires_model,
    owner_persona_ids: [],
    owner_check_ids: [],
    allowed_commands: [],
    gate_spec: { id: "behavior", kind: "behavior", required: true, description: "Behavior gate must pass before the next checkpoint." },
    budget: {},
    retry_policy: { max_attempts: 0, on: [] },
    requires_signoff: false,
    scope: { in_scope: [], out_of_scope: [], notes: [] },
  }));
  const plan: CheckpointPlan = {
    schema_version: CHECKPOINT_PLAN_SCHEMA,
    plan_id: `cp-${planFingerprint({ intent, target, ids: checkpoints.map((c) => c.id) })}`,
    intent,
    target,
    checkpoints,
  };
  return CheckpointPlanSchema.parse(plan);
}

export function parseCheckpointPlan(input: unknown): CheckpointPlan {
  const parsed = CheckpointPlanSchema.safeParse(input);
  if (!parsed.success) {
    throw new HarnessError("Invalid checkpoint plan", {
      code: "run_error",
      details: { issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) },
    });
  }
  const seen = new Set<string>();
  for (const cp of parsed.data.checkpoints) {
    if (seen.has(cp.id)) {
      throw new HarnessError(`Duplicate checkpoint id: ${cp.id}`, { code: "run_error" });
    }
    seen.add(cp.id);
  }
  return parsed.data;
}

export function checkpointPlanIdentity(plan: CheckpointPlan): string {
  return createHash("sha256").update(JSON.stringify({
    schema_version: plan.schema_version,
    plan_id: plan.plan_id,
    intent: plan.intent,
    target: plan.target,
    checkpoints: plan.checkpoints.map((c) => ({
      id: c.id,
      order: c.order,
      gate_id: c.gate_id,
      requires_model: c.requires_model,
      owner_persona_ids: c.owner_persona_ids,
      owner_check_ids: c.owner_check_ids,
      allowed_commands: c.allowed_commands,
      gate_spec: c.gate_spec,
      budget: c.budget,
      retry_policy: c.retry_policy,
      requires_signoff: c.requires_signoff,
      scope: c.scope,
    })),
  })).digest("hex");
}

export function assertCheckpointResumeContext(
  saved: CheckpointResumeContextValue,
  requested: CheckpointResumeContextValue,
): void {
  const mismatches: string[] = [];
  const keys: Array<keyof CheckpointResumeContextValue> = ["seed", "clock_mode", "run_size", "execution_mode", "registry_fingerprint"];
  for (const key of keys) {
    if (saved[key] !== requested[key]) mismatches.push(key);
  }
  if (mismatches.length > 0) {
    throw new StateError("Checkpoint resume context does not match the saved checkpoint run", {
      code: "state_error",
      details: { mismatches, saved, requested },
    });
  }
}

export function assertCheckpointPlanMatch(saved: CheckpointPlan, requested: CheckpointPlan): void {
  const a = checkpointPlanIdentity(saved);
  const b = checkpointPlanIdentity(requested);
  if (a !== b) {
    throw new StateError("Checkpoint plan does not match the saved checkpoint run", {
      code: "state_error",
      details: { saved_plan_id: saved.plan_id, requested_plan_id: requested.plan_id },
    });
  }
}

export function normalizeCheckpointApproval(input: unknown): CheckpointPlanApproval | null {
  if (input == null) return null;
  const parsed = CheckpointPlanApprovalSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}
