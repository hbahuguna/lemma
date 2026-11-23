import { z } from "zod";

export const CHECKPOINT_PLAN_SCHEMA_VERSION = "lemma.checkpoint-plan/v1" as const;

export const CheckpointGateSpecSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["behavior", "evidence_integrity", "adversarial_review", "human_signoff", "custom"]),
  required: z.boolean(),
  description: z.string().optional(),
}).passthrough();

export const CheckpointBudgetSchema = z.object({
  max_commands: z.number().int().min(0).optional(),
  max_minutes: z.number().min(0).optional(),
  max_tokens: z.number().int().min(0).optional(),
}).passthrough();

export const CheckpointRetryPolicySchema = z.object({
  max_attempts: z.number().int().min(0),
  on: z.array(z.enum(["fail", "blocked", "error"])),
}).passthrough();

export const CheckpointScopeSchema = z.object({
  in_scope: z.array(z.string()),
  out_of_scope: z.array(z.string()),
  notes: z.array(z.string()),
}).passthrough();

export const CheckpointDefinitionSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().min(1),
  title: z.string().min(1),
  intent: z.string(),
  gate_id: z.string().min(1),
  requires_model: z.boolean(),
  owner_persona_ids: z.array(z.string().min(1)),
  owner_check_ids: z.array(z.string().min(1)),
  allowed_commands: z.array(z.string().min(1)),
  gate_spec: CheckpointGateSpecSchema,
  budget: CheckpointBudgetSchema,
  retry_policy: CheckpointRetryPolicySchema,
  requires_signoff: z.boolean(),
  scope: CheckpointScopeSchema,
}).passthrough();

export const CheckpointPlanApprovalSchema = z.object({
  approved: z.literal(true),
  approved_by: z.string().min(1),
  approved_at: z.string().min(1),
  note: z.string().optional(),
}).passthrough();

export const CheckpointPlanV1Schema = z.object({
  schema_version: z.literal(CHECKPOINT_PLAN_SCHEMA_VERSION),
  plan_id: z.string().min(1),
  intent: z.string(),
  target: z.string(),
  created_at: z.string().optional(),
  checkpoints: z.array(CheckpointDefinitionSchema).min(1),
  approval: CheckpointPlanApprovalSchema.optional(),
}).passthrough();

export type CheckpointPlanV1 = z.infer<typeof CheckpointPlanV1Schema>;
