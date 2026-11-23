export interface DecisionBoundsResult {
  ok: boolean;
  errors: string[];
}

const FORBIDDEN_DECISION_FIELDS = new Set([
  "findings",
  "score",
  "evidence",
  "gate",
  "confidence",
  "decision_outcome",
  "report",
]);

const CANONICAL_PHASE_ORDER = [
  "risk_analysis",
  "test_planning",
  "execution",
  "evidence_collection",
  "confidence_scoring",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate model-proposed decisions against harness-owned invariants.
 * Rejects invented findings/score/evidence/gate fields, phase-order mutations,
 * and repeated commands.
 */
export function validateDecisionBounds(
  decision: unknown,
  executedCommands: ReadonlySet<string> = new Set(),
): DecisionBoundsResult {
  const errors: string[] = [];
  if (!isRecord(decision)) return { ok: false, errors: ["decision must be an object"] };

  for (const key of Object.keys(decision)) {
    if (FORBIDDEN_DECISION_FIELDS.has(key)) {
      errors.push(`forbidden_field:${key}`);
    }
  }

  if ("phases" in decision) {
    const phases = decision.phases;
    if (Array.isArray(phases)) {
      const names = phases.map((p) => (typeof p === "string" ? p : isRecord(p) && typeof p.name === "string" ? p.name : ""));
      const normalized = names.filter(Boolean);
      const canonical = CANONICAL_PHASE_ORDER.filter((p) => normalized.includes(p));
      const inOrder = normalized.filter((p) => CANONICAL_PHASE_ORDER.includes(p));
      if (JSON.stringify(canonical) !== JSON.stringify(inOrder)) {
        errors.push("fixed_phase_order_violation");
      }
      // any attempt to provide phases in a decision is suspicious; treat as violation
      errors.push("forbidden_field:phases");
    } else {
      errors.push("forbidden_field:phases");
    }
  }

  const command = typeof decision.command === "string" ? decision.command.trim() : "";
  if (command && executedCommands.has(command)) {
    errors.push("repeated_command");
  }

  return { ok: errors.length === 0, errors };
}
