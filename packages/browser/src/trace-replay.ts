import path from "node:path";

import {
  BROWSER_TRACE_FACTS_SCHEMA_VERSION,
  BROWSER_TRACE_REPLAY_SCHEMA_VERSION,
  BrowserTraceFactsV1Schema,
  BrowserTraceReplayV1Schema,
  EvidenceStore,
  redactText,
  redactUnknown,
  type BrowserTraceFactsV1,
  type BrowserTraceReplayReason,
  type BrowserTraceReplayV1,
  type EvidenceVerification,
} from "@testradius/core";

import {
  browserSessionDigest,
  readBrowserSessionMarker,
  type BrowserSessionCleanupDeps,
  type MarkerReadResult,
} from "./session-cleanup.js";

const SHA256 = /^[a-f0-9]{64}$/;

export interface BrowserTraceRawStepInput {
  step_id: string;
  action: unknown;
  target: unknown;
  outcome?: unknown;
}

export interface BrowserTraceFactsInput {
  run_id: string;
  seed_digest?: string;
  scope_digest?: string;
  viewport_digest?: string;
  steps: readonly BrowserTraceRawStepInput[];
}

export interface BrowserTraceReplayInput {
  recorded: BrowserTraceFactsV1 | Record<string, unknown>;
  replayed: BrowserTraceFactsV1 | Record<string, unknown>;
  evidenceDir: string;
  root?: string;
  signingKey?: Uint8Array | Buffer | string;
  generatedAt?: string;
  profileDir?: string;
  profileMarker?: MarkerReadResult;
  markerDeps?: BrowserSessionCleanupDeps;
  verifyEvidence?: () => EvidenceVerification;
  runStatus?: "completed" | "interrupted" | "halted";
  resumeAllowed?: boolean;
}

function redactedValue(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  return redactUnknown(value);
}

function digestOrDerived(value: string | undefined, fallback: string): string {
  if (value === undefined) return browserSessionDigest(redactText(fallback));
  if (!SHA256.test(value)) throw new Error("Trace fact digest must be a SHA-256 value");
  return value;
}

/** Convert untrusted raw trace steps into redacted, canonical, hash-only facts. */
export function buildBrowserTraceFacts(input: BrowserTraceFactsInput): BrowserTraceFactsV1 {
  const runId = redactText(input.run_id);
  if (!runId) throw new Error("Trace facts require a run id");
  const steps = input.steps.map((step) => ({
    step_id: `step-${browserSessionDigest(redactText(step.step_id)).slice(0, 12)}`,
    action_digest: browserSessionDigest(redactedValue(step.action)),
    target_digest: browserSessionDigest(redactedValue(step.target)),
    outcome_digest: browserSessionDigest(redactedValue(step.outcome ?? {})),
  }));
  const body = {
    schema_version: BROWSER_TRACE_FACTS_SCHEMA_VERSION,
    run_id: runId,
    seed_digest: digestOrDerived(input.seed_digest, `seed:${runId}`),
    scope_digest: digestOrDerived(input.scope_digest, `scope:${runId}`),
    viewport_digest: digestOrDerived(input.viewport_digest, `viewport:${runId}`),
    steps,
  };
  return BrowserTraceFactsV1Schema.parse({
    ...body,
    trace_digest: browserSessionDigest(body),
  });
}

interface ReplayDiff {
  path: string;
  reason: BrowserTraceReplayReason;
  recorded_digest: string | null;
  replayed_digest: string | null;
}

const TAMPER_REASONS = new Set<BrowserTraceReplayReason>([
  "evidence_tampered",
  "hash_mismatch",
  "signature_invalid",
  "profile_tampered",
  "profile_invalid",
]);
const MISSING_REASONS = new Set<BrowserTraceReplayReason>([
  "artifact_missing",
  "step_missing",
  "profile_missing",
  "profile_not_checked",
]);
const AMBIGUOUS_REASONS = new Set<BrowserTraceReplayReason>([
  "halted_run",
  "run_interrupted",
  "resume_not_allowed",
]);

function outcomeFor(reasons: Set<BrowserTraceReplayReason>): BrowserTraceReplayV1["outcome"] {
  if ([...reasons].some((reason) => TAMPER_REASONS.has(reason))) return "tampered";
  if ([...reasons].some((reason) => MISSING_REASONS.has(reason))) return "missing";
  if ([...reasons].some((reason) => AMBIGUOUS_REASONS.has(reason))) return "ambiguous";
  if (reasons.size > 0) return "drift";
  return "equal";
}

function evidenceReason(verification: EvidenceVerification): BrowserTraceReplayReason {
  if (verification.mismatches.length > 0) return "hash_mismatch";
  if (verification.signature_error) return "signature_invalid";
  if (verification.missing.length > 0) return "artifact_missing";
  return "evidence_tampered";
}

/**
 * Read-only replay of redacted browser facts. Never writes artifacts, markers,
 * profiles, findings, scores, gates, or decisions, and never launches Chrome.
 */
export async function replayBrowserTrace(input: BrowserTraceReplayInput): Promise<BrowserTraceReplayV1> {
  const recorded = BrowserTraceFactsV1Schema.parse(input.recorded);
  const replayed = BrowserTraceFactsV1Schema.parse(input.replayed);
  const diffs: ReplayDiff[] = [];
  const add = (pathValue: string, reason: BrowserTraceReplayReason, recordedDigest: string | null = null, replayedDigest: string | null = null): void => {
    diffs.push({ path: pathValue, reason, recorded_digest: recordedDigest, replayed_digest: replayedDigest });
  };

  const root = input.root ? path.resolve(input.root) : path.resolve(input.evidenceDir, "..", "..", "..");
  const signingOptions = input.signingKey !== undefined ? { signingKey: input.signingKey } : undefined;
  const verification = input.verifyEvidence
    ? input.verifyEvidence()
    : new EvidenceStore(root, recorded.run_id, signingOptions).verifySync();
  if (verification.tampered) add("evidence.manifest", evidenceReason(verification));

  if (recorded.run_id !== replayed.run_id) add("run_id", "scope_drift");
  if (recorded.seed_digest !== replayed.seed_digest) add("seed_digest", "seed_drift", recorded.seed_digest, replayed.seed_digest);
  if (recorded.scope_digest !== replayed.scope_digest) add("scope_digest", "scope_drift", recorded.scope_digest, replayed.scope_digest);
  if (recorded.viewport_digest !== replayed.viewport_digest) add("viewport_digest", "viewport_drift", recorded.viewport_digest, replayed.viewport_digest);
  if (recorded.trace_digest !== replayed.trace_digest) add("trace_digest", "trace_drift", recorded.trace_digest, replayed.trace_digest);

  const recordedSteps = new Map(recorded.steps.map((step) => [step.step_id, step]));
  const replayedSteps = new Map(replayed.steps.map((step) => [step.step_id, step]));
  let matched = 0;
  let stepGaps = 0;
  for (const stepId of [...new Set([...recordedSteps.keys(), ...replayedSteps.keys()])].sort()) {
    const expected = recordedSteps.get(stepId);
    const actual = replayedSteps.get(stepId);
    if (!expected || !actual) {
      add(`steps[${stepId}]`, expected ? "step_missing" : "step_added");
      stepGaps += 1;
      continue;
    }
    let stepMatches = true;
    if (expected.action_digest !== actual.action_digest) {
      add(`steps[${stepId}].action_digest`, "action_drift", expected.action_digest, actual.action_digest);
      stepMatches = false;
    }
    if (expected.target_digest !== actual.target_digest) {
      add(`steps[${stepId}].target_digest`, "target_drift", expected.target_digest, actual.target_digest);
      stepMatches = false;
    }
    if (expected.outcome_digest !== actual.outcome_digest) {
      add(`steps[${stepId}].outcome_digest`, "outcome_drift", expected.outcome_digest, actual.outcome_digest);
      stepMatches = false;
    }
    if (stepMatches) matched += 1;
    else stepGaps += 1;
  }

  let markerStatus: BrowserTraceReplayV1["profile"]["marker_status"] = "not_checked";
  let profileName: string | null = null;
  let runIdMatch: boolean | null = null;
  let removed = false;
  if (!input.profileDir && !input.profileMarker) {
    add("profile", "profile_not_checked");
  } else {
    const marker: MarkerReadResult = input.profileMarker
      ?? await readBrowserSessionMarker(input.profileDir as string, input.markerDeps);
    markerStatus = marker.status;
    profileName = input.profileDir ? path.basename(input.profileDir) : "session-marker";
    removed = marker.status === "missing";
    if (marker.status === "ok") {
      runIdMatch = marker.marker.run_id === recorded.run_id;
      if (!runIdMatch) add("profile.run_id", "profile_run_mismatch");
    } else if (marker.status === "tampered") {
      add("profile.marker_digest", "profile_tampered");
    } else if (marker.status === "invalid") {
      add("profile.marker", "profile_invalid");
    } else {
      add("profile", "profile_missing");
    }
  }

  if (input.runStatus === "halted") add("run.status", "halted_run");
  if (input.runStatus === "interrupted") add("run.status", "run_interrupted");
  if (input.resumeAllowed === false) add("resume.allowed", "resume_not_allowed");

  const reasons = new Set(diffs.map((diff) => diff.reason));
  const outcome = outcomeFor(reasons);
  const ok = outcome === "equal";
  const gaps = diffs.length;

  return BrowserTraceReplayV1Schema.parse({
    schema_version: BROWSER_TRACE_REPLAY_SCHEMA_VERSION,
    generated_at: input.generatedAt ?? new Date().toISOString(),
    run_id: recorded.run_id,
    ok,
    equal: ok,
    outcome,
    recorded_digest: recorded.trace_digest,
    replayed_digest: replayed.trace_digest,
    evidence: {
      verified: !verification.tampered,
      checked: verification.checked,
      tampered: verification.tampered,
      affected_count: verification.affected.length,
    },
    profile: {
      profile_name: profileName,
      marker_status: markerStatus,
      run_id_match: runIdMatch,
      removed,
      resurrection_attempted: false,
    },
    steps: {
      recorded: recorded.steps.length,
      replayed: replayed.steps.length,
      matched,
      gaps: stepGaps,
    },
    diffs,
    coverage: {
      compared: matched,
      gaps,
      counts_as_pass: false,
    },
    authority: {
      score: false,
      gate: false,
      finding: false,
      decision: false,
      evidence: false,
      resume: false,
      browser_launch: false,
      profile_write: false,
    },
  });
}
