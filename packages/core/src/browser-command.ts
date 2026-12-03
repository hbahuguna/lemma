import path from "node:path";
import { randomUUID } from "node:crypto";

import { EvidenceStore } from "./evidence.js";
import { StateError } from "./errors.js";
import { atomicWriteJson, ensureDir } from "./state.js";
import { normalizeTarget, type Check, type Target } from "./models.js";
import { buildTestPlan, finalizeTestPlan, checksFromObservations } from "./test-plan.js";

export interface RunBrowserInspectionParams {
  target: Target | string | Record<string, unknown>;
  checks?: string[];
  scope?: Record<string, unknown>;
  runId?: string;
  root?: string;
  /** Internal/test hooks */
  options?: Record<string, unknown>;
  pageViews?: unknown[];
  pageView?: unknown;
}

export interface BrowserInspectionCommandResult {
  schema_version: "lemma.browser_inspection/v1";
  run_id: string;
  target: Record<string, unknown>;
  status: "completed" | "blocked";
  blocked: boolean;
  blocker?: Record<string, unknown>;
  scoped_checks: string[];
  observations: Array<Record<string, unknown>>;
  evidence_dir: string;
  evidence_manifest?: string;
  summary: Record<string, unknown>;
  /** Deterministic intent-specific plan created before execution and linked to results. */
  test_plan: ReturnType<typeof buildTestPlan>;
  deterministic: { fix_prompts: "check-derived" };
  /** Present for multi-viewport runs (`--mobile-pack`). */
  viewports?: Array<Record<string, unknown>>;
  runs?: BrowserInspectionCommandResult[];
}

interface ViewportProfile {
  label: string;
  width: number;
  height: number;
  mobile: boolean;
}

const DESKTOP_VIEWPORT: ViewportProfile = { label: "desktop", width: 1440, height: 900, mobile: false };
const TABLET_VIEWPORT: ViewportProfile = { label: "tablet", width: 768, height: 1024, mobile: false };
const MOBILE_VIEWPORT: ViewportProfile = { label: "mobile", width: 390, height: 844, mobile: true };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseViewportString(value: unknown): ViewportProfile | null {
  if (typeof value !== "string") return null;
  const match = /^\s*(\d+)x(\d+)\s*$/i.exec(value);
  if (!match?.[1] || !match[2]) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { label: `${width}x${height}`, width, height, mobile: false };
}

function parseViewportProfile(value: unknown): ViewportProfile | null {
  if (!isRecord(value)) return null;
  const width = Number(value.width);
  const height = Number(value.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const label = typeof value.label === "string" && value.label.trim() ? value.label.trim() : `${width}x${height}`;
  return { label, width, height, mobile: value.mobile === true };
}

function viewportProfilesFromOptions(options: Record<string, unknown>): ViewportProfile[] {
  const explicit = options.viewports;
  if (Array.isArray(explicit) && explicit.length > 0) {
    const profiles = explicit.map(parseViewportProfile).filter((p): p is ViewportProfile => p !== null);
    if (profiles.length > 0) return profiles;
  }
  const single = parseViewportProfile(options.viewportProfile);
  if (single) return [single];

  const viewport = parseViewportString(options.viewport);
  if (viewport) return [viewport];
  const width = Number(options.viewportWidth);
  const height = Number(options.viewportHeight);
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return [{ label: `${width}x${height}`, width, height, mobile: options.mobile === true }];
  }
  if (options.mobilePack === true) return [DESKTOP_VIEWPORT, TABLET_VIEWPORT, MOBILE_VIEWPORT];
  if (options.mobile === true) return [MOBILE_VIEWPORT];
  const mobileViewport = parseViewportString(options.mobileViewport ?? options.mobile_viewport);
  if (mobileViewport) return [{ ...mobileViewport, label: "mobile", mobile: true }];
  return [DESKTOP_VIEWPORT];
}

function runtimeOptionsForProfile(options: Record<string, unknown>, profile: ViewportProfile): Record<string, unknown> {
  const size = `${profile.width}x${profile.height}`;
  return {
    ...options,
    viewports: undefined,
    viewportProfile: undefined,
    mobilePack: false,
    viewport: size,
    viewportWidth: profile.width,
    viewportHeight: profile.height,
    mobile: profile.mobile,
    ...(profile.mobile ? { mobileViewport: size } : {}),
  };
}

function withViewportMetadata(
  observation: Record<string, unknown>,
  profile: ViewportProfile,
): Record<string, unknown> {
  const metadata = isRecord(observation.metadata) ? { ...observation.metadata } : {};
  if (typeof metadata.viewport === "string" && metadata.viewport) metadata.runtime_viewport = metadata.viewport;
  metadata.viewport = profile.label;
  metadata.viewport_width = profile.width;
  metadata.viewport_height = profile.height;
  metadata.viewport_profile = { ...profile };
  return { ...observation, metadata };
}

function uniqueStrings(values: ReadonlyArray<readonly string[] | string[] | undefined>): string[] {
  const out = new Set<string>();
  for (const list of values) {
    for (const value of list ?? []) {
      if (typeof value === "string" && value) out.add(value);
    }
  }
  return [...out];
}

function checkStatusRank(status: string): number {
  const value = String(status || "").toLowerCase();
  if (value === "error" || value === "errored") return 6;
  if (value === "failed") return 5;
  if (value === "blocked") return 4;
  if (value === "skipped" || value === "refused") return 3;
  if (value === "planned" || value === "running") return 2;
  if (value === "passed") return 1;
  return 0;
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function checksFromViewportObservations(observations: readonly Record<string, unknown>[]): Check[] {
  return checksFromObservations(observations).map((check, index) => {
    const rawMetadata = observations[index]?.metadata;
    const metadata = isRecord(rawMetadata) ? rawMetadata : {};
    const viewport = typeof metadata.viewport === "string" ? metadata.viewport : "unknown";
    return {
      ...check,
      metadata: {
        ...check.metadata,
        viewports: [viewport],
        viewport_results: [{ viewport, status: check.status, actual: check.actual }],
      },
    };
  });
}

function mergeChecksForViewports(checks: readonly Check[]): Check[] {
  const merged = new Map<string, Check>();
  for (const incoming of checks) {
    const current = merged.get(incoming.id);
    if (!current) {
      merged.set(incoming.id, { ...incoming });
      continue;
    }
    if (checkStatusRank(incoming.status) > checkStatusRank(current.status)) current.status = incoming.status;
    current.evidence = uniqueStrings([current.evidence, incoming.evidence]);
    current.finding_ids = uniqueStrings([current.finding_ids, incoming.finding_ids]);
    current.actual = [current.actual, incoming.actual].filter(Boolean).join(" | ");
    if (!current.skip_reason && incoming.skip_reason) current.skip_reason = incoming.skip_reason;
    const viewports = uniqueStrings([
      Array.isArray(current.metadata.viewports) ? current.metadata.viewports as string[] : [],
      Array.isArray(incoming.metadata.viewports) ? incoming.metadata.viewports as string[] : [],
    ]);
    const results = [
      ...arrayValue(current.metadata.viewport_results),
      ...arrayValue(incoming.metadata.viewport_results),
    ];
    current.metadata = { ...current.metadata, viewports, viewport_results: results };
  }
  return [...merged.values()];
}

function summarizeViewportObservations(observations: readonly Record<string, unknown>[]): Record<string, number> {
  const summary: Record<string, number> = {
    total: observations.length,
    passed: 0,
    failed: 0,
    blocked: 0,
    skipped: 0,
    error: 0,
    errored: 0,
    planned: 0,
  };
  for (const observation of observations) {
    const status = typeof observation.status === "string" ? observation.status.toLowerCase() : "";
    if (status === "error" || status === "errored") {
      summary.error = (summary.error ?? 0) + 1;
      summary.errored = (summary.errored ?? 0) + 1;
    } else if (Object.prototype.hasOwnProperty.call(summary, status)) {
      summary[status] = (summary[status] ?? 0) + 1;
    }
  }
  return summary;
}

async function runMultiViewportInspection(
  params: RunBrowserInspectionParams,
  testPlan: ReturnType<typeof buildTestPlan>,
  profiles: readonly ViewportProfile[],
): Promise<BrowserInspectionCommandResult> {
  const root = params.root ?? process.cwd();
  const baseRunId = params.runId ?? `browser-${randomUUID()}`;
  const runs: BrowserInspectionCommandResult[] = [];
  for (const profile of profiles) {
    runs.push(await runBrowserInspection({
      ...params,
      runId: `${baseRunId}-${profile.label}`,
      options: {
        ...(params.options ?? {}),
        viewports: undefined,
        viewportProfile: profile,
      },
    }));
  }
  const observations = runs.flatMap((run, index) =>
    run.observations.map((observation) => withViewportMetadata(observation, profiles[index]!)),
  );
  const blockedRun = runs.find((run) => run.blocked);
  const result: BrowserInspectionCommandResult = {
    ...(runs[0] ?? {}),
    schema_version: "lemma.browser_inspection/v1",
    run_id: baseRunId,
    target: runs[0]?.target ?? {},
    status: blockedRun ? "blocked" : "completed",
    blocked: Boolean(blockedRun),
    ...(blockedRun?.blocker
      ? { blocker: { ...blockedRun.blocker, viewport: profiles[runs.indexOf(blockedRun)]?.label } }
      : {}),
    scoped_checks: uniqueStrings(runs.map((run) => run.scoped_checks)),
    observations,
    evidence_dir: `.lemma/evidence/${baseRunId}/browser`,
    summary: summarizeViewportObservations(observations),
    test_plan: finalizeTestPlan(testPlan, mergeChecksForViewports(checksFromViewportObservations(observations))),
    deterministic: { fix_prompts: "check-derived" },
    viewports: profiles.map((profile, index) => ({
      ...profile,
      run_id: runs[index]?.run_id ?? `${baseRunId}-${profile.label}`,
      evidence_dir: runs[index]?.evidence_dir ?? `.lemma/evidence/${baseRunId}-${profile.label}/browser`,
      status: runs[index]?.status ?? "blocked",
      observation_count: runs[index]?.observations.length ?? 0,
    })),
    runs,
  };
  const browserDir = path.join(root, ".lemma", "evidence", baseRunId, "browser");
  await ensureDir(browserDir);
  await atomicWriteJson(path.join(browserDir, "inspection.json"), result);
  return result;
}

export async function runBrowserInspection(params: RunBrowserInspectionParams): Promise<BrowserInspectionCommandResult> {
  const root = params.root ?? process.cwd();
  const runId = params.runId ?? `browser-${randomUUID()}`;
  const target = normalizeTarget(params.target as any) as any;
  const evidence = new EvidenceStore(root, runId);
  await evidence.init();

  const featureFocus = typeof params.options?.featureFocus === "string" ? params.options.featureFocus.trim() : "";
  // Created in the Test Planning phase, before any browser runtime is started.
  const testPlan = buildTestPlan({
    intent: featureFocus ? `Lemma browser assessment: ${featureFocus}` : "Lemma browser assessment",
    target,
    inventory: (params.options?.sourceDir ? { root: String(params.options.sourceDir) } : {}) as Record<string, unknown>,
    command: "browser",
    ...(featureFocus
      ? { scopeNotes: [
          `Feature/flow focus requested: ${featureFocus}. Interactions are scoped to matching source features and live controls; an unmatched focus is a coverage gap, not a pass.`,
        ] }
      : {}),
  });

  const profiles = viewportProfilesFromOptions(params.options ?? {});
  if (profiles.length > 1) return runMultiViewportInspection(params, testPlan, profiles);
  const profile = profiles[0] ?? DESKTOP_VIEWPORT;
  const runtimeOptions = runtimeOptionsForProfile(params.options ?? {}, profile);

  let browserMod: any;
  try {
    browserMod = await import("@testradius/browser");
  } catch (err) {
    // browser package unavailable -> blocked with explicit blocker, no fabricated screenshot
    const reason = `Browser inspection runtime unavailable: ${(err as Error)?.message || String(err)}`;
    const blocker = {
      id: `blocker:browser-runtime`,
      check_id: "browser.load",
      reason,
      boundary: "browser_runtime",
      unblock_evidence: ["Install/configure @testradius/browser and Playwright/Chromium, then rerun."],
    };
    const obs = (params.checks && params.checks.length ? params.checks : ["browser.load"]).map((id) =>
      withViewportMetadata({
        check_id: id,
        status: "blocked",
        actual: reason,
        evidence: { screenshot: null, console: null, network: null, refs: [] },
        fix_prompt: "Ensure @testradius/browser and a Playwright browser runtime are installed and available.",
        findings: [],
        blocked: true,
        blocker: { ...blocker, check_id: id, id: `blocker:${id}` },
        metadata: { blocked_by: "browser_runtime" },
      }, profile),
    );
    const result: BrowserInspectionCommandResult = {
      schema_version: "lemma.browser_inspection/v1",
      run_id: runId,
      target,
      status: "blocked",
      blocked: true,
      blocker,
      scoped_checks: obs.map((o) => (typeof o.check_id === "string" ? o.check_id : "")),
      observations: obs,
      evidence_dir: `.lemma/evidence/${runId}`,
      summary: { total: obs.length, passed: 0, failed: 0, blocked: obs.length, errored: 0 },
      test_plan: finalizeTestPlan(testPlan, checksFromViewportObservations(obs)),
      deterministic: { fix_prompts: "check-derived" },
      viewports: [{
        ...profile,
        run_id: runId,
        evidence_dir: `.lemma/evidence/${runId}/browser`,
        status: "blocked",
        observation_count: obs.length,
      }],
    };
    // persist durable inspection result under evidence/<run_id>/browser/
    const browserDir = path.join(root, ".lemma", "evidence", runId, "browser");
    await ensureDir(browserDir);
    await atomicWriteJson(path.join(browserDir, "inspection.json"), result);
    return result;
  }

  const runInspection = browserMod.runBrowserInspectionInBrowser as ((input: any) => Promise<any>) | undefined;
  if (typeof runInspection !== "function") {
    throw new StateError("Browser inspection is not available in @testradius/browser runtime");
  }

  const inspection = await runInspection({
    target,
    checks: params.checks,
    scope: params.scope,
    runId,
    options: { ...runtimeOptions, runId, root },
    evidence,
    pageViews: params.pageViews,
    pageView: params.pageView,
  });

  // persist durable evidence under .lemma/evidence/<run_id>/browser/
  const browserDir = path.join(root, ".lemma", "evidence", runId, "browser");
  await ensureDir(browserDir);
  const observations = (Array.isArray(inspection?.observations)
    ? inspection.observations as Array<Record<string, unknown>>
    : []).map((observation) => withViewportMetadata(observation, profile));
  const out: BrowserInspectionCommandResult = {
    ...inspection,
    run_id: runId,
    evidence_dir: `.lemma/evidence/${runId}/browser`,
    observations,
    test_plan: finalizeTestPlan(testPlan, checksFromViewportObservations(observations)),
    viewports: [{
      ...profile,
      run_id: runId,
      evidence_dir: `.lemma/evidence/${runId}/browser`,
      status: String(inspection?.status ?? (inspection?.blocked ? "blocked" : "completed")),
      observation_count: observations.length,
    }],
  };
  await atomicWriteJson(path.join(browserDir, "inspection.json"), out);
  // also checkpoint evidence manifest if supported
  try { await (evidence as any).checkpoint?.(); } catch { /* best effort */ }

  return out;
}
