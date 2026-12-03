import {
  MEMORY_PROPOSAL_RESULT_SCHEMA_VERSION,
  MemoryProposalResultV1Schema,
  MemoryScopeError,
  MemoryValidationError,
  redactText,
  sortMemoryProposalReasons,
  TestMemoryStore,
  validateMemoryProposalInput,
  type MemoryProposalReason,
  type MemoryProposalResultV1,
  type MemoryScopeContext,
  type TestMemoryProposalInput,
  type TestMemoryRecordV1,
} from "@testradius/core";

export interface MemoryProposalPortOptions {
  root: string;
  stateDirName?: string;
  scope?: MemoryScopeContext;
  generatedAt?: string;
  clock?: () => string;
}

/** Narrow write seam: candidate persistence only, owned by core. */
export interface MemoryProposalStore {
  propose(input: TestMemoryProposalInput): Promise<TestMemoryRecordV1>;
}

export interface MemoryProposalPortDeps {
  store?: MemoryProposalStore;
}

export interface MemoryProposalPort {
  submit(input: unknown): Promise<MemoryProposalResultV1>;
}

type ParsedInput =
  | { ok: true; value: unknown }
  | { ok: false; reasons: MemoryProposalReason[]; field_paths: string[] };

function parseModelJson(input: unknown): ParsedInput {
  if (typeof input !== "string") return { ok: true, value: input };
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, reasons: ["invalid_json"], field_paths: [] };
  }
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  const candidate = first >= 0 && last > first ? trimmed.slice(first, last + 1) : trimmed;
  try {
    return { ok: true, value: JSON.parse(candidate) as unknown };
  } catch {
    return { ok: false, reasons: ["invalid_json"], field_paths: [] };
  }
}

function authority(): MemoryProposalResultV1["authority"] {
  return {
    score: false,
    gate: false,
    severity: false,
    finding: false,
    decision: false,
    suppression: false,
    promotion: false,
    evidence_creation: false,
    phase_order: false,
    memory_write: false,
  };
}

function rejection(
  generatedAt: string,
  reasons: readonly MemoryProposalReason[],
  fieldPaths: readonly string[],
): MemoryProposalResultV1 {
  return MemoryProposalResultV1Schema.parse({
    schema_version: MEMORY_PROPOSAL_RESULT_SCHEMA_VERSION,
    generated_at: generatedAt,
    accepted: false,
    status: null,
    entry_id: null,
    entry_hash: null,
    proposal_digest: null,
    reasons: sortMemoryProposalReasons(reasons),
    field_paths: [...new Set(fieldPaths)].sort((left, right) => left.localeCompare(right)),
    redacted: false,
    authority: authority(),
  });
}

function mapStoreError(error: unknown): { reasons: MemoryProposalReason[]; field_paths: string[] } {
  if (error instanceof MemoryScopeError) {
    const payload = error.toPayload().error.details?.scope_mismatches;
    const fields = Array.isArray(payload) ? payload.filter((field): field is string => typeof field === "string") : [];
    return {
      reasons: ["scope_mismatch"],
      field_paths: fields.map((field) => `scope.${field}`),
    };
  }
  if (error instanceof MemoryValidationError) {
    const reason = error.details?.reason;
    const code = typeof reason === "string" ? reason : "";
    if (error.message.includes("Duplicate Test Memory entry id")) {
      return { reasons: ["duplicate_entry"], field_paths: ["id"] };
    }
    if (error.message.includes("verification") || error.message.includes("invalid Test Memory")) {
      return { reasons: ["memory_verification_failed"], field_paths: [] };
    }
    if (code === "proposal_must_be_candidate") {
      return { reasons: ["forbidden_authority_field"], field_paths: ["status"] };
    }
    return { reasons: ["core_validation_failed"], field_paths: [] };
  }
  return { reasons: ["proposal_rejected"], field_paths: [] };
}

/**
 * Agent-facing candidate port. It translates untrusted model JSON and maps
 * core outcomes to typed metadata; all validation, redaction, scope checks,
 * hashing, and persistence stay in `@testradius/core`.
 */
export function createMemoryProposalPort(
  options: MemoryProposalPortOptions,
  deps: MemoryProposalPortDeps = {},
): MemoryProposalPort {
  const store: MemoryProposalStore = deps.store ?? new TestMemoryStore(options.root, {
    ...(options.stateDirName !== undefined ? { stateDirName: options.stateDirName } : {}),
    ...(options.scope !== undefined ? { scope: options.scope } : {}),
    ...(options.clock !== undefined ? { clock: options.clock } : {}),
  });

  return {
    async submit(input: unknown): Promise<MemoryProposalResultV1> {
      const generatedAt = options.generatedAt ?? options.clock?.() ?? new Date().toISOString();
      const parsed = parseModelJson(input);
      if (!parsed.ok) return rejection(generatedAt, parsed.reasons, parsed.field_paths);

      const validated = validateMemoryProposalInput(parsed.value, {
        ...(options.scope !== undefined ? { scope: options.scope } : {}),
      });
      if (!validated.ok) return rejection(generatedAt, validated.reasons, validated.field_paths);

      try {
        const record = await store.propose(validated.proposal);
        return MemoryProposalResultV1Schema.parse({
          schema_version: MEMORY_PROPOSAL_RESULT_SCHEMA_VERSION,
          generated_at: generatedAt,
          accepted: true,
          status: "candidate",
          entry_id: redactText(record.entry.id),
          entry_hash: record.entry_hash,
          proposal_digest: validated.digest,
          reasons: [],
          field_paths: [],
          redacted: true,
          authority: authority(),
        });
      } catch (error) {
        const mapped = mapStoreError(error);
        return rejection(generatedAt, mapped.reasons, mapped.field_paths);
      }
    },
  };
}
