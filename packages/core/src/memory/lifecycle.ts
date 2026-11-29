import { readFileSync } from "node:fs";
import path from "node:path";

import { MemoryPromotionError } from "../errors.js";
import { EvidenceStore } from "../evidence.js";
import type { TestMemoryEntryV1, TestMemoryStatus } from "../schemas/memory.js";

export const MEMORY_TRANSITIONS = [
  ["candidate", "validated"],
  ["candidate", "stale"],
  ["candidate", "retired"],
  ["validated", "stale"],
  ["validated", "retired"],
  ["stale", "retired"],
] as const satisfies ReadonlyArray<readonly [TestMemoryStatus, TestMemoryStatus]>;

const SAFE_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isAllowedMemoryTransition(
  from: TestMemoryStatus,
  to: TestMemoryStatus,
): boolean {
  return MEMORY_TRANSITIONS.some((rule) => rule[0] === from && rule[1] === to);
}

export interface PromotionEvidenceOptions {
  stateDirName?: string;
  signingKey?: Uint8Array | Buffer | string;
}

/**
 * Core-owned promotion gate. A candidate may only become validated when its
 * recorded run has a verified manifest and every referenced artifact is in that
 * manifest with a matching hash. Failure details never include artifact bytes.
 */
export function validatePromotionEvidence(
  root: string,
  entry: TestMemoryEntryV1,
  options: PromotionEvidenceOptions = {},
): void {
  const runId = entry.provenance.run_id;
  if (!runId || !SAFE_RUN_ID.test(runId)) {
    throw new MemoryPromotionError("missing_or_invalid_run_id", { entry_id: entry.id });
  }
  if (entry.evidence_refs.length === 0) {
    throw new MemoryPromotionError("no_evidence_refs", { entry_id: entry.id });
  }

  const stateDirName = options.stateDirName ?? ".lemma";
  const evidenceOptions: { stateDirName: string; signingKey?: Uint8Array | Buffer | string } = { stateDirName };
  if (options.signingKey !== undefined) evidenceOptions.signingKey = options.signingKey;

  const verification = new EvidenceStore(root, runId, evidenceOptions).verifySync();
  if (!verification.signature_valid || verification.tampered) {
    throw new MemoryPromotionError("evidence_verification_failed", {
      entry_id: entry.id,
      signature_valid: verification.signature_valid,
      missing: verification.missing,
      mismatch_count: verification.mismatches.length,
    });
  }

  const manifestPath = path.join(root, stateDirName, "evidence", runId, "manifest.json");
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  } catch (error) {
    throw new MemoryPromotionError("manifest_unreadable", {
      entry_id: entry.id,
      reason: error instanceof Error ? error.message : String(error),
    });
  }

  const evidenceRaw = manifest && typeof manifest === "object" && !Array.isArray(manifest)
    ? (manifest as { evidence?: unknown }).evidence
    : undefined;
  const byPath = new Map<string, string>();
  if (Array.isArray(evidenceRaw)) {
    for (const item of evidenceRaw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const record = item as { path?: unknown; sha256?: unknown };
      if (typeof record.path === "string" && typeof record.sha256 === "string") {
        byPath.set(record.path, record.sha256);
      }
    }
  }

  const prefix = `${stateDirName}/evidence/${runId}/`;
  for (const ref of entry.evidence_refs) {
    const rel = ref.path.replace(/\\/g, "/");
    if (!rel.startsWith(prefix) || rel.includes("..")) {
      throw new MemoryPromotionError("evidence_path_out_of_scope", {
        entry_id: entry.id,
        path: rel,
      });
    }
    const expected = byPath.get(ref.path);
    if (expected === undefined) {
      throw new MemoryPromotionError("evidence_not_in_manifest", {
        entry_id: entry.id,
        path: rel,
      });
    }
    if (expected !== ref.sha256) {
      throw new MemoryPromotionError("evidence_hash_mismatch", {
        entry_id: entry.id,
        path: rel,
      });
    }
  }
}
