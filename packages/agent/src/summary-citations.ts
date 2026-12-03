import {
  SUMMARY_CITATION_RESULT_SCHEMA_VERSION,
  SummaryCitationResultV1Schema,
  verifySummaryCitations,
  type MemoryScopeContext,
  type SummaryCitationCandidateV1,
  type SummaryCitationResultV1,
} from "@testradius/core";

export interface SummaryCitationGateOptions {
  root: string;
  /** Authoritative candidate refs; core admits only validated coverage evidence. */
  citations: readonly SummaryCitationCandidateV1[];
  report?: unknown;
  scope?: MemoryScopeContext;
  stateDirName?: string;
  clock?: () => string;
}

export interface SummaryCitationGate {
  verify(summary: string): SummaryCitationResultV1;
  blockedText(result: SummaryCitationResultV1): string;
}

export interface GatedSummary {
  accepted: boolean;
  text: string;
  result: SummaryCitationResultV1;
}

/**
 * Agent boundary for model-authored prose. Verification and token admission are
 * entirely core-owned; this gate only withholds text that core rejected.
 */
export function createSummaryCitationGate(options: SummaryCitationGateOptions): SummaryCitationGate {
  return {
    verify(summary: string): SummaryCitationResultV1 {
      return verifySummaryCitations(summary, {
        root: options.root,
        citations: options.citations,
        ...(options.report !== undefined ? { report: options.report } : {}),
        ...(options.scope !== undefined ? { scope: options.scope } : {}),
        ...(options.stateDirName !== undefined ? { stateDirName: options.stateDirName } : {}),
        ...(options.clock !== undefined ? { clock: options.clock } : {}),
      });
    },
    blockedText(result: SummaryCitationResultV1): string {
      const checked = SummaryCitationResultV1Schema.parse(result);
      if (checked.schema_version !== SUMMARY_CITATION_RESULT_SCHEMA_VERSION || checked.accepted) {
        return "[summary withheld: unverified citations]";
      }
      return `[summary withheld: ${checked.reasons.join(", ")}]`;
    },
  };
}

/** Replace rejected model prose with typed, non-secret fallback text. */
export function applySummaryCitationGate(
  gate: SummaryCitationGate,
  summary: string,
): GatedSummary {
  const result = gate.verify(summary);
  if (result.accepted) return { accepted: true, text: summary, result };
  return { accepted: false, text: gate.blockedText(result), result };
}
