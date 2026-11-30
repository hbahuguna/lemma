import { createHash } from "node:crypto";

import { redactText } from "../redaction.js";
import type { TestMemoryEntryV1 } from "../schemas/memory.js";
import {
  SUMMARY_CITATION_RESULT_SCHEMA_VERSION,
  SUMMARY_CITATION_REASONS,
  SummaryCitationCandidateV1Schema,
  SummaryCitationResultV1Schema,
  type SummaryCitationCandidateV1,
  type SummaryCitationReason,
  type SummaryCitationResultV1,
} from "../schemas/summary-citations.js";
import { buildCoverageLedger } from "./coverage.js";
import { validatePromotionEvidence } from "./lifecycle.js";
import type { MemoryScopeContext } from "./policy.js";
import { canonicalMemoryJson, inspectMemorySync } from "./store.js";

const CITATION_TOKEN = /\[cite:[^\]]*\]/g;
const VALID_CITATION_TOKEN = /^\[cite:[a-f0-9]{16}\]$/;
const SAFE_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface VerifySummaryCitationsOptions {
  root: string;
  citations: readonly SummaryCitationCandidateV1[];
  report?: unknown;
  scope?: MemoryScopeContext;
  stateDirName?: string;
  clock?: () => string;
}

function authority(): SummaryCitationResultV1["authority"] {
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

function sortedReasons(reasons: readonly SummaryCitationReason[]): SummaryCitationReason[] {
  const rank = new Map(SUMMARY_CITATION_REASONS.map((reason, index) => [reason, index]));
  return [...new Set(reasons)].sort((left, right) => (rank.get(left) ?? 0) - (rank.get(right) ?? 0));
}

function result(args: {
  generatedAt: string;
  accepted: boolean;
  sentenceCount: number;
  citedSentenceCount: number;
  reasons: readonly SummaryCitationReason[];
  sentenceIndices: readonly number[];
  citationIds: readonly string[];
  digest: string;
}): SummaryCitationResultV1 {
  return SummaryCitationResultV1Schema.parse({
    schema_version: SUMMARY_CITATION_RESULT_SCHEMA_VERSION,
    generated_at: args.generatedAt,
    accepted: args.accepted,
    sentence_count: args.sentenceCount,
    cited_sentence_count: args.citedSentenceCount,
    reasons: sortedReasons(args.reasons),
    sentence_indices: [...new Set(args.sentenceIndices)].sort((a, b) => a - b),
    citation_ids: [...new Set(args.citationIds)].sort((left, right) => left.localeCompare(right)),
    digest: args.digest,
    authority: authority(),
  });
}

function digestFor(sentences: readonly string[], citationIds: readonly string[]): string {
  const safeSentences = sentences.map((sentence) => redactText(sentence));
  const safeIds = [...new Set(citationIds)].sort((left, right) => left.localeCompare(right));
  return createHash("sha256")
    .update(canonicalMemoryJson({ citation_ids: safeIds, sentences: safeSentences }), "utf8")
    .digest("hex");
}

function evidenceRunId(refPath: string, stateDirName: string): string | null {
  const prefix = `${stateDirName}/evidence/`;
  if (!refPath.startsWith(prefix)) return null;
  const runId = refPath.slice(prefix.length).split("/")[0] ?? "";
  return SAFE_RUN_ID.test(runId) ? runId : null;
}

function factualSentences(text: string): string[] {
  return text
    .replace(/([.!?])\s+(\[cite:[^\]]*\])/g, "$1$2")
    .replace(/\r?\n\s*(\[cite:[^\]]*\])/g, "$1")
    .split(/\r?\n+|(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0)
    .filter((sentence) => !/^#{1,6}\s/.test(sentence))
    .filter((sentence) => {
      const stripped = sentence
        .replace(CITATION_TOKEN, "")
        .replace(/^\s*[-*+]\s+/, "")
        .trim();
      return stripped.length >= 12 && /[A-Za-z]{3}/.test(stripped);
    });
}

/**
 * Derive the opaque token for a citation. Raw evidence paths are never exposed
 * by the verifier or its result; only this short digest can appear in prose.
 */
export function summaryCitationId(ref: SummaryCitationCandidateV1): string {
  const parsed = SummaryCitationCandidateV1Schema.parse(ref);
  return createHash("sha256")
    .update(canonicalMemoryJson({ path: parsed.path, sha256: parsed.sha256 }), "utf8")
    .digest("hex")
    .slice(0, 16);
}

/**
 * Core-owned citation verifier. Only evidence from validated, manifest-verified
 * coverage records can produce an accepted result. This function never writes
 * state and has no score, gate, finding, decision, or evidence authority.
 */
export function verifySummaryCitations(
  summary: unknown,
  options: VerifySummaryCitationsOptions,
): SummaryCitationResultV1 {
  const generatedAt = options.clock?.() ?? new Date().toISOString();
  const stateDirName = options.stateDirName ?? ".lemma";
  if (typeof summary !== "string") {
    return result({
      generatedAt,
      accepted: false,
      sentenceCount: 0,
      citedSentenceCount: 0,
      reasons: ["invalid_summary"],
      sentenceIndices: [],
      citationIds: [],
      digest: digestFor([], []),
    });
  }

  let ledger;
  try {
    ledger = buildCoverageLedger(options.root, {
      ...(options.report !== undefined ? { report: options.report } : {}),
      ...(options.scope !== undefined ? { scope: options.scope } : {}),
      stateDirName,
      ...(options.clock !== undefined ? { clock: options.clock } : {}),
    });
  } catch {
    return result({
      generatedAt,
      accepted: false,
      sentenceCount: 0,
      citedSentenceCount: 0,
      reasons: ["coverage_unverified"],
      sentenceIndices: [],
      citationIds: [],
      digest: digestFor([], []),
    });
  }

  if (ledger.issues.some((issue) => issue.code === "evidence_verification_failed")) {
    return result({
      generatedAt,
      accepted: false,
      sentenceCount: 0,
      citedSentenceCount: 0,
      reasons: ["coverage_unverified"],
      sentenceIndices: [],
      citationIds: [],
      digest: digestFor([], []),
    });
  }

  const inspection = inspectMemorySync(options.root, {
    stateDirName,
    ...(options.scope !== undefined ? { scope: options.scope } : {}),
  });
  const entryById = new Map(inspection.records.map((record) => [redactText(record.entry.id), record.entry]));
  const verifiedRefs = new Map<string, SummaryCitationCandidateV1>();
  let evidenceInvalid = false;

  for (const record of ledger.coverage.filter((item) => item.validated)) {
    const entry: TestMemoryEntryV1 | undefined = entryById.get(record.entry_id);
    if (!entry) {
      evidenceInvalid = true;
      continue;
    }
    for (const ref of record.evidence) {
      const runId = evidenceRunId(ref.path, stateDirName);
      if (!runId) {
        evidenceInvalid = true;
        continue;
      }
      const scoped: TestMemoryEntryV1 = {
        ...entry,
        evidence_refs: [ref],
        provenance: { ...entry.provenance, run_id: runId },
      };
      try {
        validatePromotionEvidence(options.root, scoped, { stateDirName });
        verifiedRefs.set(summaryCitationId(ref), { path: ref.path, sha256: ref.sha256 });
      } catch {
        evidenceInvalid = true;
      }
    }
  }

  if (evidenceInvalid) {
    return result({
      generatedAt,
      accepted: false,
      sentenceCount: 0,
      citedSentenceCount: 0,
      reasons: ["coverage_unverified"],
      sentenceIndices: [],
      citationIds: [],
      digest: digestFor([], []),
    });
  }

  const allowed = new Map<string, SummaryCitationCandidateV1>();
  let invalidCandidate = false;
  for (const candidate of options.citations) {
    const parsed = SummaryCitationCandidateV1Schema.safeParse(candidate);
    if (!parsed.success) {
      invalidCandidate = true;
      continue;
    }
    const id = summaryCitationId(parsed.data);
    const verified = verifiedRefs.get(id);
    if (verified && summaryCitationId(verified) === id) allowed.set(id, parsed.data);
  }

  if (allowed.size === 0) {
    return result({
      generatedAt,
      accepted: false,
      sentenceCount: 0,
      citedSentenceCount: 0,
      reasons: ["no_validated_coverage"],
      sentenceIndices: [],
      citationIds: [],
      digest: digestFor([], []),
    });
  }

  const sentences = factualSentences(summary);
  const reasons: SummaryCitationReason[] = invalidCandidate ? ["invalid_citation"] : [];
  const sentenceIndices: number[] = [];
  const usedIds: string[] = [];

  for (const [index, sentence] of sentences.entries()) {
    const matches = [...sentence.matchAll(CITATION_TOKEN)];
    const malformed = matches.some((match) => !VALID_CITATION_TOKEN.test(match[0]));
    if (malformed) {
      reasons.push("invalid_citation");
      sentenceIndices.push(index);
    }
    const ids = matches
      .map((match) => match[0].slice("[cite:".length, -1))
      .filter((id) => VALID_CITATION_TOKEN.test(`[cite:${id}]`));
    const known = ids.filter((id) => allowed.has(id));
    const unknown = ids.filter((id) => !allowed.has(id));
    if (unknown.length > 0) {
      reasons.push("unknown_citation");
      sentenceIndices.push(index);
    }
    if (known.length === 0) {
      reasons.push("missing_citation");
      sentenceIndices.push(index);
    } else {
      usedIds.push(...known);
      sentenceIndices.push(index);
    }
  }

  for (const [index, sentence] of sentences.entries()) {
    if (redactText(sentence) !== sentence) {
      reasons.push("secret_in_summary");
      sentenceIndices.push(index);
    }
  }

  return result({
    generatedAt,
    accepted: reasons.length === 0,
    sentenceCount: sentences.length,
    citedSentenceCount: sentences.filter((sentence) =>
      [...sentence.matchAll(CITATION_TOKEN)].some((match) => allowed.has(match[0].slice(6, -1)))).length,
    reasons,
    sentenceIndices,
    citationIds: usedIds,
    digest: digestFor(sentences, usedIds),
  });
}
