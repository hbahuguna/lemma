import { createHash } from "node:crypto";

import type { z } from "zod";

import { MemoryValidationError } from "../errors.js";
import { diffCanonicalSnapshots } from "./diff.js";
import { validatePromotionEvidence } from "./lifecycle.js";
import {
  PLAN_VERSION_DIFF_SCHEMA_VERSION,
  PlanVersionDiffV1Schema,
  TestPlanLinkV1Schema,
  type PlanVersionDiffV1,
  type TestPlanLinkV1,
} from "../schemas/plan-versions.js";
import type { MemoryRefV1Schema } from "../schemas/memory.js";
import {
  TEST_MEMORY_SCHEMA_VERSION,
  TestMemoryEntryV1Schema,
  type TestMemoryEntryInput,
  type TestMemoryEntryV1,
  type TestMemoryStatus,
} from "../schemas/memory.js";
import { redactMemoryEntryInput, type MemoryScopeContext } from "./policy.js";
import {
  canonicalMemoryJson,
  inspectMemorySync,
  TestMemoryStore,
} from "./store.js";
import { redactUnknown } from "../redaction.js";

type MemoryRefInput = z.input<typeof MemoryRefV1Schema>;

export interface RecordPlanVersionOptions {
  /** Active run context. Required so a plan version is bound to its run scope. */
  scope: MemoryScopeContext;
  /** Run identifier recorded in provenance. */
  runId: string;
  /** Injected clock for `created_at`. */
  generatedAt?: string;
  /** Optional human/core actor. Defaults to `core`. */
  actor?: string;
  /** Optional provenance note. */
  note?: string | null;
  /** Hashed evidence refs. Supplying any promotes the version to `validated`. */
  evidenceRefs?: readonly MemoryRefInput[];
  /** State directory name. Defaults to `.lemma`. */
  stateDirName?: string;
}

export interface PlanVersionDiffOptions {
  stateDirName?: string;
  scope?: MemoryScopeContext;
}

export interface PlanVersionSnapshot {
  entry_id: string;
  version: number;
  previous_version: number | null;
  plan_digest: string;
  status: TestMemoryStatus;
  scope: MemoryScopeContext;
  link: TestPlanLinkV1;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function recordValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/** Deterministic plan identity derived from the redacted plan's intent/profile/target. */
export function planIdentity(plan: unknown): { plan_id: string; plan_digest: string } {
  const snapshot = redactUnknown(plan) as Record<string, unknown>;
  const intent = stringValue(snapshot.intent);
  const profile = stringValue(snapshot.profile);
  const target = stringValue(recordValue(snapshot.target).resolved);
  return {
    plan_id: sha256(`${intent}|${profile}|${target}`).slice(0, 16),
    plan_digest: sha256(canonicalMemoryJson(snapshot)),
  };
}

function parsePlanLink(entry: TestMemoryEntryV1, planId: string): TestPlanLinkV1 {
  if (entry.kind !== "plan" || !entry.plan_version) {
    throw new MemoryValidationError("Test Memory entry is not a versioned plan", {
      entry_id: entry.id,
    });
  }
  const parsed = TestPlanLinkV1Schema.safeParse(entry.plan_version);
  if (!parsed.success) {
    throw new MemoryValidationError("Invalid plan version link", { entry_id: entry.id });
  }
  if (parsed.data.plan_id !== planId) {
    throw new MemoryValidationError("Plan id mismatch", { entry_id: entry.id });
  }
  const computed = sha256(canonicalMemoryJson(parsed.data.snapshot));
  if (computed !== parsed.data.plan_digest) {
    throw new MemoryValidationError("Plan snapshot digest mismatch", { entry_id: entry.id });
  }
  return parsed.data;
}

/**
 * Core-owned, append-only plan versioning. A repeated identical plan returns the
 * existing active version; a changed plan gets the next integer version.
 */
export async function recordPlanVersion(
  root: string,
  plan: unknown,
  options: RecordPlanVersionOptions,
): Promise<TestMemoryEntryV1> {
  const stateDirName = options.stateDirName ?? ".lemma";
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const identity = planIdentity(plan);
  const verification = inspectMemorySync(root, { stateDirName, scope: options.scope });
  if (!verification.ok) {
    throw new MemoryValidationError("Plan versioning requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }

  const versions = verification.records
    .map((record) => record.entry)
    .filter((entry) => entry.kind === "plan" && entry.plan_version?.plan_id === identity.plan_id)
    .map((entry) => ({ entry, link: TestPlanLinkV1Schema.parse(entry.plan_version) }))
    .sort((a, b) => a.link.version - b.link.version);

  const active = versions.filter(
    ({ entry }) => entry.status === "candidate" || entry.status === "validated",
  );
  const latestActive = active.at(-1);
  if (latestActive?.link.plan_digest === identity.plan_digest) return latestActive.entry;

  const version = (versions.at(-1)?.link.version ?? 0) + 1;
  const snapshot = redactUnknown(plan) as Record<string, unknown>;
  const scenarios = Array.isArray(snapshot.scenarios) ? snapshot.scenarios : [];
  const scenarioIds = scenarios
    .map((scenario) => stringValue(recordValue(scenario).id))
    .filter((id) => id.length > 0);
  const evidenceRefs = options.evidenceRefs ?? [];
  const status = evidenceRefs.length > 0 ? "validated" : "candidate";
  const link: TestPlanLinkV1 = {
    plan_id: identity.plan_id,
    version,
    previous_version: latestActive?.link.version ?? null,
    plan_digest: identity.plan_digest,
    intent: stringValue(snapshot.intent),
    profile: stringValue(snapshot.profile),
    title: stringValue(snapshot.title),
    scenario_ids: scenarioIds,
    scenario_count: scenarios.length,
    snapshot,
  };
  const input: TestMemoryEntryInput = {
    id: `plan:${identity.plan_id}:v${version}`,
    kind: "plan",
    status,
    scope: { ...options.scope },
    source_refs: [{ path: "test-plan", sha256: identity.plan_digest }],
    evidence_refs: evidenceRefs.map((ref) => ({ ...ref })),
    provenance: {
      source: "core",
      run_id: options.runId,
      actor: options.actor ?? "core",
      note: options.note ?? null,
    },
    created_at: generatedAt,
    title: stringValue(snapshot.title, "Test plan version"),
    body: `Version ${version} of ${stringValue(snapshot.intent, "test")} plan (${scenarios.length} scenarios).`,
    tags: ["test-plan", `plan-id:${identity.plan_id}`, `version:${version}`],
    plan_version: link,
  };

  const redacted = redactMemoryEntryInput(input);
  const entry = TestMemoryEntryV1Schema.parse({
    ...redacted,
    schema_version: TEST_MEMORY_SCHEMA_VERSION,
    created_at: generatedAt,
  });
  if (status === "validated") {
    validatePromotionEvidence(root, entry, { stateDirName });
  }

  const store = new TestMemoryStore(root, {
    clock: () => generatedAt,
    scope: options.scope,
    stateDirName,
  });
  const record = await store.append(input);
  return record.entry;
}

/**
 * Read-only list of verified plan versions. No run scope is applied here:
 * drift is detected separately so a stale baseline can degrade to a full
 * replan instead of failing the whole request.
 */
export function listPlanVersions(
  root: string,
  planId: string,
  options: { stateDirName?: string } = {},
): PlanVersionSnapshot[] {
  const stateDirName = options.stateDirName ?? ".lemma";
  const verification = inspectMemorySync(root, { stateDirName });
  if (!verification.ok) {
    throw new MemoryValidationError("Plan version listing requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }
  return verification.records
    .map((record) => record.entry)
    .filter((entry) => entry.kind === "plan" && entry.plan_version?.plan_id === planId)
    .map((entry) => {
      const link = parsePlanLink(entry, planId);
      return {
        entry_id: entry.id,
        version: link.version,
        previous_version: link.previous_version,
        plan_digest: link.plan_digest,
        status: entry.status,
        scope: entry.scope,
        link,
      } satisfies PlanVersionSnapshot;
    })
    .sort((a, b) => a.version - b.version);
}

/** Latest verified plan version for a plan id, regardless of status. */
export function readLatestPlanVersion(
  root: string,
  planId: string,
  options: { stateDirName?: string } = {},
): PlanVersionSnapshot | null {
  return listPlanVersions(root, planId, options).at(-1) ?? null;
}

/** Deterministic, hashed comparison of two active plan versions. */
export function diffPlanVersions(
  root: string,
  planId: string,
  fromVersion: number,
  toVersion: number,
  options: PlanVersionDiffOptions = {},
): PlanVersionDiffV1 {
  if (!Number.isInteger(fromVersion) || fromVersion < 1 || !Number.isInteger(toVersion) || toVersion < 1) {
    throw new MemoryValidationError("Plan versions must be positive integers", {
      from_version: fromVersion,
      to_version: toVersion,
    });
  }
  const stateDirName = options.stateDirName ?? ".lemma";
  const inspectionOptions: { stateDirName: string; scope?: MemoryScopeContext } = { stateDirName };
  if (options.scope !== undefined) inspectionOptions.scope = options.scope;
  const verification = inspectMemorySync(root, inspectionOptions);
  if (!verification.ok) {
    throw new MemoryValidationError("Plan diff requires verified Test Memory", {
      issues: verification.issues.length,
    });
  }

  const candidates = verification.records
    .map((record) => record.entry)
    .filter(
      (entry) =>
        entry.kind === "plan"
        && entry.plan_version?.plan_id === planId
        && (entry.status === "candidate" || entry.status === "validated"),
    );

  const find = (version: number): TestMemoryEntryV1 => {
    const matches = candidates.filter((entry) => entry.plan_version?.version === version);
    if (matches.length !== 1) {
      throw new MemoryValidationError("Plan version not found or ambiguous", {
        plan_id: planId,
        version,
        matches: matches.length,
      });
    }
    return matches[0] as TestMemoryEntryV1;
  };

  const from = find(fromVersion);
  const to = find(toVersion);
  const fromLink = parsePlanLink(from, planId);
  const toLink = parsePlanLink(to, planId);
  const changes = diffCanonicalSnapshots(fromLink.snapshot, toLink.snapshot, "plan");

  return PlanVersionDiffV1Schema.parse({
    schema_version: PLAN_VERSION_DIFF_SCHEMA_VERSION,
    ok: true,
    root,
    plan_id: planId,
    from_version: fromVersion,
    to_version: toVersion,
    from_digest: fromLink.plan_digest,
    to_digest: toLink.plan_digest,
    scenario_changes: changes.filter((change) => change.path.startsWith("plan.scenarios")).length,
    changes,
  });
}
