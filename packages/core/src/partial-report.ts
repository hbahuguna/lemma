import {
  BrowserCheckpointLedgerV1Schema,
  BrowserResumePlanV1Schema,
  PARTIAL_REPORT_SCHEMA_VERSION,
  PartialReportV1Schema,
  type PartialReportReason,
  type PartialReportV1,
  type PartialResumeReason,
  type PartialResumeV1,
  type PartialViewportV1,
} from "./schemas/index.js";
import { RunStatus, type RunStateDomain } from "./models.js";
import { PHASE_ORDER } from "./workflows.js";

export interface BuildPartialReportOptions {
  reason?: PartialReportReason | undefined;
  generatedAt?: string | undefined;
  stateDirName?: string | undefined;
}

interface BrowserCheckpointPort {
  buildBrowserCheckpointLedger?: (root: string, options: Record<string, unknown>) => unknown;
  buildBrowserResumePlan?: (root: string, options: Record<string, unknown>) => unknown;
}

function phaseGroups(state: RunStateDomain): PartialReportV1["phases"] {
  const byName = new Map(state.phases.map((phase) => [phase.name, phase]));
  const groups: PartialReportV1["phases"] = {
    completed: [],
    interrupted: [],
    not_started: [],
  };
  for (const name of PHASE_ORDER) {
    const status = byName.get(name)?.status;
    if (status === "completed") groups.completed.push(name);
    else if (status === "running" || status === "halted" || status === "failed") groups.interrupted.push(name);
    else groups.not_started.push(name);
  }
  return groups;
}

async function loadBrowserPort(): Promise<BrowserCheckpointPort | null> {
  try {
    return await import("@testradius/browser") as unknown as BrowserCheckpointPort;
  } catch {
    return null;
  }
}

/**
 * Build an additive partial report from verified run state and, when available,
 * the LEM-243 browser checkpoint ledger. Missing browser state degrades to an
 * empty viewport list; it never invents evidence or a resumable browser plan.
 */
export async function buildPartialReport(
  root: string,
  state: RunStateDomain,
  options: BuildPartialReportOptions = {},
): Promise<PartialReportV1> {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const reason = options.reason ?? "timeout";
  const port = await loadBrowserPort();

  let ledger: ReturnType<typeof BrowserCheckpointLedgerV1Schema.parse> | null = null;
  let resume: PartialResumeV1 = {
    allowed: false,
    reason: port === null ? "unavailable" : "empty",
    completed: [],
    pending: [],
  };

  if (port?.buildBrowserCheckpointLedger) {
    try {
      ledger = BrowserCheckpointLedgerV1Schema.parse(port.buildBrowserCheckpointLedger(root, {
        runId: state.run_id,
        generatedAt,
        stateDirName: options.stateDirName,
      }));
    } catch {
      ledger = null;
    }
  }

  if (ledger !== null) {
    try {
      if (!port?.buildBrowserResumePlan) throw new Error("browser resume plan port unavailable");
      const plan = BrowserResumePlanV1Schema.parse(port.buildBrowserResumePlan(root, {
        runId: state.run_id,
        seed: state.seed === undefined || state.seed === null ? "" : String(state.seed),
        scope: ledger.scope,
        generatedAt,
        stateDirName: options.stateDirName,
      }));
      const allowedReason: PartialResumeReason = plan.reason;
      resume = {
        allowed: plan.resume,
        reason: allowedReason,
        completed: plan.completed,
        pending: plan.pending,
      };
    } catch {
      resume = {
        allowed: false,
        reason: "context_mismatch",
        completed: [],
        pending: [],
      };
    }
  }

  if (state.status === RunStatus.HALTED) {
    resume = { ...resume, allowed: false, reason: "halted" };
  }

  const viewports: PartialViewportV1[] = ledger === null ? [] : ledger.routes.map((route) => ({
    route_key: route.route_key,
    viewport_key: route.viewport_key,
    status: route.status,
    counts_as_pass: route.counts_as_pass,
    evidence: route.evidence,
  }));

  return PartialReportV1Schema.parse({
    schema_version: PARTIAL_REPORT_SCHEMA_VERSION,
    generated_at: generatedAt,
    run_id: state.run_id,
    reason,
    phases: phaseGroups(state),
    viewports,
    checkpoint_digest: ledger?.checkpoint_digest ?? null,
    resume,
  });
}
