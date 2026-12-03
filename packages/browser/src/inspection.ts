
import {
  CheckOutcome,
  CheckStatus,
  discoverFeatures,
  normalizeTarget,
  type SourceFeature,
  type Check,
  type FindingDraft,
  type Target,
  redactText,
} from "@testradius/core";

import {
  IMPLEMENTED_BROWSER_CHECKS,
  evaluateBrowserCheckAcrossViews,
  evaluateBrowserCheckForCheck,
  normalizePageView,
  type BrowserPageView,
} from "./checks.js";
import {
  BrowserUnavailableError,
  blockedBrowserOutcome,
  captureWithPlaywright,
  openCdpBrowserSession,
  probeBrowserRuntime,
  runAutomaticBrowserInteractionsForUrl,
  type BrowserRuntimeOptions,
} from "./runtime.js";
import { browserSessionDigest } from "./session-cleanup.js";

export interface BrowserInspectionEvidenceStore {
  saveJson(name: string, payload: unknown, kind?: string, description?: string, checkId?: string): Promise<string> | string;
  saveBytes?(name: string, data: Uint8Array | Buffer, kind?: string, description?: string, checkId?: string, suffix?: string): Promise<string> | string;
  saveScreenshot?(name: string, data: Uint8Array | Buffer, description?: string, checkId?: string): Promise<string> | string;
  readEvidenceArtifact?(relPath: string): Promise<{ data: Buffer; contentType: string } | null>;
}

export interface BrowserInspectionScope {
  /** Optional subset of page labels/urls/routes to include (best-effort match). */
  pages?: string[];
  /** Optional subset filter key; treated same as checks when provided. */
  only?: string[];
}

export interface BrowserInspectionInput {
  target: Target | string | Record<string, unknown>;
  checks?: string[];
  scope?: BrowserInspectionScope;
  runId?: string;
  options?: BrowserRuntimeOptions & {
    runId?: string;
    root?: string;
    evidenceDir?: string;
  };
  evidence?: BrowserInspectionEvidenceStore;
  /** Injectable page views for deterministic/testing runs. */
  pageViews?: BrowserPageView[] | Array<Record<string, unknown>>;
  pageView?: BrowserPageView | Record<string, unknown>;
}

export interface BrowserInspectionObservation {
  check_id: string;
  status: string;
  actual: string;
  evidence: {
    screenshot?: string | null;
    console?: string | null;
    network?: string | null;
    refs: string[];
  };
  fix_prompt?: string;
  findings: Array<FindingDraft & { fix_prompt?: string }>;
  blocked?: boolean;
  blocker?: { id: string; check_id: string; reason: string; boundary: string; unblock_evidence: string[] };
  metadata: Record<string, unknown>;
}

export interface BrowserInspectionResult {
  schema_version: "lemma.browser_inspection/v1";
  run_id: string;
  target: { raw: string; kind: string; resolved: string; [key: string]: unknown };
  status: "completed" | "blocked";
  blocked: boolean;
  blocker?: { id: string; check_id: string; reason: string; boundary: string; unblock_evidence: string[] };
  scoped_checks: string[];
  observations: BrowserInspectionObservation[];
  evidence_dir: string;
  summary: { total: number; passed: number; failed: number; blocked: number; errored: number };
  deterministic: { fix_prompts: "check-derived" };
}

const FIX_PROMPTS: Record<string, string> = {
  "browser.load": "Ensure the target URL is reachable, returns a successful status, and renders visible page content without navigation errors.",
  "browser.console": "Resolve browser console errors and uncaught page exceptions shown in the console transcript.",
  "browser.network": "Fix failed or erroring network requests and ensure critical assets/API calls complete successfully.",
  "browser.content": "Provide clear, meaningful page content and required metadata so the page is readable and correctly identified.",
  "browser.links": "Repair broken, unsafe, or invalid links and ensure destinations/attributes are correct.",
  "browser.security": "Address reported browser-observable security issues (headers, mixed content, insecure exposure) for the inspected page.",
  "browser.accessibility": "Fix accessibility issues identified for the inspected page (semantics, labels, contrast/focus/structure as reported).",
  "browser.overflow": "Adjust layout/CSS so content does not overflow the viewport at the inspected size.",
  "browser.focus_order": "Ensure interactive elements follow a logical, visible keyboard focus order.",
  "browser.steps": "Update the scenario steps/selectors or page behavior so the scripted flow completes as expected.",
};

export function deterministicFixPrompt(checkId: string): string {
  return FIX_PROMPTS[checkId] ?? `Review evidence for ${checkId} and remediate the reported issue deterministically based on the observation.`;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v)).filter(Boolean);
}

function scopedCheckIds(all: Check[], checks?: string[], scope?: BrowserInspectionScope): Check[] {
  const scopeAny = scope as any;
  const explicit = new Set([
    ...(checks ?? []),
    ...normalizeStringArray(scopeAny?.checks),
    ...normalizeStringArray(scopeAny?.checkIds),
    ...normalizeStringArray(scope?.only),
  ]);
  if (explicit.size === 0) return all;
  // LEM-261: unknown check ids are a typed usage error, never a silent fallback.
  const unknown = Array.from(explicit).filter((id) => !IMPLEMENTED_BROWSER_CHECKS.has(id));
  if (unknown.length > 0) throw new BrowserCheckFilterError(unknown);
  const url = String(((all[0] as any)?.metadata ?? {}).url ?? "");
  return Array.from(explicit).map((id) => browserCheckStub(id, url));
}

/**
 * LEM-261: an explicit `--check` filter naming a check outside the implemented
 * browser set is a typed usage error, never a silent fallback to the default
 * set (the previous behavior ran the defaults while the caller believed a
 * scoped check — for example `browser.accessibility` — had executed).
 */
export class BrowserCheckFilterError extends Error {
  readonly unknownChecks: string[];
  constructor(unknown: string[]) {
    super(
      `Unknown browser check(s): ${unknown.join(", ")}. Implemented checks: ${Array.from(IMPLEMENTED_BROWSER_CHECKS).join(", ")}.`,
    );
    this.name = "BrowserCheckFilterError";
    this.unknownChecks = unknown;
  }
}

/** Shared check stub details for every implemented browser check id (LEM-261). */
const BROWSER_CHECK_DETAILS: Record<string, { title: string; domain: string; intent: string; expected: string }> = {
  "browser.load": { title: "browser.load", domain: "functional", intent: "Focused browser inspection", expected: "Observable browser behavior captured with evidence" },
  "browser.console": { title: "browser.console", domain: "functional", intent: "Focused browser inspection", expected: "Observable browser behavior captured with evidence" },
  "browser.network": { title: "browser.network", domain: "functional", intent: "Focused browser inspection", expected: "Observable browser behavior captured with evidence" },
  "browser.content": { title: "browser.content", domain: "functional", intent: "Focused browser inspection", expected: "Observable browser behavior captured with evidence" },
  "browser.links": { title: "browser.links", domain: "functional", intent: "Focused browser inspection", expected: "Observable browser behavior captured with evidence" },
  "browser.steps": {
    title: "Automated interaction regression (clicks, forms, toggles, scroll, navigation)",
    domain: "functional",
    intent: "Automatically exercise interactive UI flows (clicks, form fills/submits, toggles, selects, scrolling, navigation) and record evidence.",
    expected: "Interactive elements are exercised safely with evidence-backed step results; failures and coverage gaps are reported.",
  },
  "browser.security": {
    title: "Transport, headers, cookies, and forms use safe defaults",
    domain: "security",
    intent: "Reduce session theft, mixed-content injection, and clickjacking exposure.",
    expected: "HTTPS, baseline security headers, secure cookies, and no insecure form targets.",
  },
  "browser.accessibility": {
    title: "Rendered controls expose usable names and structure",
    domain: "accessibility",
    intent: "Ensure keyboard and assistive-technology users can identify and operate the page.",
    expected:
      "Images have alternatives, form controls have labels, controls have accessible names, IDs are unique, control boundaries meet 3:1 non-text contrast, and personal-data inputs declare their purpose (input type or autocomplete).",
  },
  "browser.overflow": {
    title: "The page does not overflow the mobile viewport",
    domain: "accessibility",
    intent: "Catch horizontal scrolling and clipped content on small screens.",
    expected: "No rendered element extends beyond the mobile viewport width.",
  },
  "browser.focus_order": {
    title: "Keyboard focus order follows the document order",
    domain: "accessibility",
    intent: "Keep keyboard and assistive-technology navigation predictable.",
    expected: "No positive tabindex values disturb the natural focus order.",
  },
};

function browserCheckStub(id: string, url: string): Check {
  const details = BROWSER_CHECK_DETAILS[id] ?? { title: id, domain: "functional", intent: "Focused browser inspection", expected: "Observable browser behavior captured with evidence" };
  return {
    id,
    title: details.title,
    domain: details.domain,
    kind: "browser",
    intent: details.intent,
    expected: details.expected,
    requires: "url",
    persona: "",
    status: "planned",
    evidence: [],
    finding_ids: [],
    metadata: { url },
  } as unknown as Check;
}

function defaultBrowserChecks(url: string): Check[] {
  // default inspection set now includes automated interaction regression (clicks/forms/toggles/scroll/navigation)
  return [
    "browser.load",
    "browser.console",
    "browser.network",
    "browser.content",
    "browser.links",
    "browser.steps",
  ].map((id) => browserCheckStub(id, url));
}

/**
 * Unique same-origin HTTP(S) targets for interaction passes. One pass per
 * captured route; no arbitrary 10-page cap and no browser error pages.
 */
export function collectInteractionTargets(url: string, views: BrowserPageView[] = []): string[] {
  const targetMap = new Map<string, string>();
  for (const candidate of [url, ...views.flatMap((v) => [v?.navigation?.finalUrl, v?.navigation?.url].filter(Boolean) as string[])]) {
    let parsed: URL;
    try { parsed = new URL(candidate); } catch { continue; }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    const key = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "") || "/"}`;
    if (!key || targetMap.has(key)) continue;
    targetMap.set(key, candidate);
  }
  return Array.from(targetMap.values());
}

function pickObservationEvidence(view: BrowserPageView | null, outcome: CheckOutcome): BrowserInspectionObservation["evidence"] {
  const refs = Array.isArray(outcome.evidence) ? outcome.evidence.filter((x): x is string => typeof x === "string") : [];
  const viewRefs = view?.evidenceRefs ?? {};
  const screenshot = (typeof viewRefs.screenshot === "string" && viewRefs.screenshot) ? viewRefs.screenshot : (refs.find((r) => /screenshot|\.png$|\.jpg$|\.jpeg$|\.webp$/i.test(r)) ?? null);
  const consoleRef = (typeof viewRefs.console === "string" && viewRefs.console) ? viewRefs.console : (refs.find((r) => /console/i.test(r)) ?? null);
  const networkRef = (typeof viewRefs.network === "string" && viewRefs.network) ? viewRefs.network : (refs.find((r) => /network|har/i.test(r)) ?? null);
  return { screenshot, console: consoleRef, network: networkRef, refs };
}

function toObservation(check: Check, outcome: CheckOutcome, view: BrowserPageView | null, blockedReason?: string): BrowserInspectionObservation {
  const fix = deterministicFixPrompt(check.id);
  const findings = (Array.isArray(outcome.findings) ? outcome.findings : []).map((f) => ({ ...(f as any), fix_prompt: fix }));
  const blocked = outcome.status === CheckStatus.BLOCKED || outcome.status === "blocked";
  const blocker = blocked
    ? {
        id: `blocker:${check.id}`,
        check_id: check.id,
        reason: blockedReason || outcome.actual || "Browser inspection blocked",
        boundary: "browser_runtime",
        unblock_evidence: ["Provide an available browser runtime (Playwright/Chromium) or run without --no-browser."],
      }
    : undefined;
  return {
    check_id: check.id,
    status: String(outcome.status),
    actual: String(outcome.actual ?? ""),
    evidence: pickObservationEvidence(view, outcome),
    fix_prompt: fix,
    findings,
    ...(blocked ? { blocked: true } : {}),
    ...(blocker ? { blocker } : {}),
    metadata: { ...(outcome.metadata ?? {}), fix_prompt: fix },
  };
}

interface SourceScanResult {
  features: SourceFeature[];
  publicRoutes: string[];
  authRoutes: string[];
  inventoryRef: string;
}

/** Canonical example catalogs outrank internal contract pages in a bounded crawl. */
export function prioritizeSourceRoutes(routeFeatures: SourceFeature[]): SourceFeature[] {
  const deduped = new Map<string, { feature: SourceFeature; priority: number; order: number }>();
  routeFeatures.forEach((feature, order) => {
    const existing = deduped.get(feature.label);
    const priority = /(?:^|\/)examples\.csv$/i.test(feature.source.path) ? 0 : 1;
    if (!existing || priority < existing.priority) {
      deduped.set(feature.label, { feature, priority, order });
    }
  });
  return Array.from(deduped.values())
    .sort((a, b) => a.priority - b.priority || a.order - b.order)
    .map((entry) => entry.feature);
}

/**
 * Scan repository source once for the whole run. Derives public frontend routes
 * (used to enrich the crawl target list) and records auth-gated routes as
 * explicit coverage information. Backend API routes are excluded upstream by
 * `discoverFeatures`.
 */
async function scanSourceForInspection(input: BrowserInspectionInput, options: BrowserRuntimeOptions): Promise<SourceScanResult> {
  const provided = options.sourceFeatures ?? [];
  const empty: SourceScanResult = { features: provided, publicRoutes: [], authRoutes: [], inventoryRef: "" };
  if (provided.length > 0 || options.scanSource === false) return empty;
  try {
    const root = options.sourceDir || (options as any).root || process.cwd();
    const inventory = discoverFeatures(root, {
      ...(options.maxSourceFiles !== undefined ? { maxFiles: options.maxSourceFiles } : {}),
      ...(options.maxSourceFileBytes !== undefined ? { maxFileBytes: options.maxSourceFileBytes } : {}),
    });
    let inventoryRef = "";
    if (input.evidence?.saveJson) {
      inventoryRef = await input.evidence.saveJson(
        "feature-inventory",
        inventory,
        "feature_inventory",
        `Source-derived testable features scanned from ${root}`,
      );
    }
    const routeFeatures = inventory.features.filter((f) => f.kind === "route" && !/[:*${]/.test(f.label));
    const orderedRoutes = prioritizeSourceRoutes(routeFeatures);
    const publicRoutes = orderedRoutes.filter((f) => !f.auth_required).map((f) => f.label);
    const authRoutes = orderedRoutes.filter((f) => f.auth_required).map((f) => f.label);
    return { features: inventory.features, publicRoutes, authRoutes, inventoryRef };
  } catch (error) {
    return {
      features: [],
      publicRoutes: [],
      authRoutes: [],
      inventoryRef: `source scan unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Keep only source features relevant to a specific target URL path. */
export function featuresForTarget(features: SourceFeature[], targetUrl: string): SourceFeature[] {
  let path = "";
  try { path = new URL(targetUrl).pathname.replace(/\/+$/, "") || "/"; } catch { return features; }
  const normalizedPath = path.replace(/\/+$/, "") || "/";
  const routesMatch = (routes: string[] | undefined): boolean =>
    Array.isArray(routes) && routes.some((r) => (r.replace(/\/+$/, "") || "/") === normalizedPath);
  return features.filter((f) => {
    if (f.kind === "route") return (f.label.replace(/\/+$/, "") || "/") === normalizedPath;
    // A link's `route_hint` is its destination, not the page that owns it.
    // Replaying homepage/example catalog links on every destination page caused
    // dozens of false "could not locate element" failures in the live run.
    if (f.kind === "link") return routesMatch(f.routes);
    if (f.route_hint) {
      const hint = f.route_hint.replace(/\/+$/, "") || "/";
      if (hint === normalizedPath) return true;
    }
    if (routesMatch(f.routes)) return true;
    // Unscoped/shared components (e.g. header, footer) apply everywhere.
    return !Array.isArray(f.routes) || f.routes.length === 0;
  });
}

export async function runBrowserInspectionInBrowser(input: BrowserInspectionInput): Promise<BrowserInspectionResult> {
  const runId = input.runId ?? String((input.options as any)?.runId || `browser-inspection-${Date.now()}`);
  const target = normalizeTarget(input.target as any);
  const url = target.resolved || target.raw;
  const evidenceDir = (input.options as any)?.evidenceDir
    ? String((input.options as any).evidenceDir)
    : `.lemma/evidence/${runId}/browser`;
  const allChecks = defaultBrowserChecks(url);
  const selected = scopedCheckIds(allChecks, input.checks, input.scope);
  const scopedChecks = selected.map((c) => c.id);

  const options = input.options ?? {};
  // Scan source once up front so public routes can enrich the crawl target list
  // and the same inventory is reused for every interaction pass.
  const sourceScan = await scanSourceForInspection(input, options);
  const probe = await probeBrowserRuntime(options);
  if (!probe.available) {
    const reason = probe.reason ?? "Browser runtime is unavailable.";
    const observations = selected.map((check) => {
      const outcome = blockedBrowserOutcome(check, reason);
      // no fabricated screenshot: ensure no screenshot ref
      if (Array.isArray(outcome.evidence)) {
        outcome.evidence = outcome.evidence.filter((r) => !/screenshot|\.png$|\.jpg$|\.jpeg$|\.webp$/i.test(String(r)));
      }
      return toObservation(check, outcome, null, reason);
    });
    const blocker = observations[0]?.blocker ?? {
      id: `blocker:browser-runtime`,
      check_id: selected[0]?.id ?? "browser.load",
      reason,
      boundary: "browser_runtime",
      unblock_evidence: ["Install or make discoverable Google Chrome/Chromium (or set LEMMA_CHROME_PATH/CHROME_PATH), then rerun."],
    };
    return {
      schema_version: "lemma.browser_inspection/v1",
      run_id: runId,
      target: target as any,
      status: "blocked",
      blocked: true,
      blocker,
      scoped_checks: scopedChecks,
      observations,
      evidence_dir: evidenceDir,
      summary: { total: observations.length, passed: 0, failed: 0, blocked: observations.length, errored: 0 },
      deterministic: { fix_prompts: "check-derived" },
    };
  }

  let views: BrowserPageView[] = [];
  // Reuse one persistent Chrome CDP session across capture and all interaction
  // passes instead of spawning/killing Chrome per page.
  let sharedSession: Awaited<ReturnType<typeof openCdpBrowserSession>> | null = null;
  const usesInjectedViews = (Array.isArray(input.pageViews) && input.pageViews.length > 0) || !!input.pageView;
  const captureOptions: BrowserRuntimeOptions = {
    ...options,
    sessionRunId: options.sessionRunId ?? runId,
    sessionSeedDigest: options.sessionSeedDigest
      ?? browserSessionDigest(redactText(String(options.sessionRunId ?? runId))),
    sessionScopeDigest: options.sessionScopeDigest
      ?? browserSessionDigest(redactText(JSON.stringify({ target, scope: input.scope ?? null }))),
    ...(sourceScan.publicRoutes.length > 0 ? { extraRoutes: sourceScan.publicRoutes } : {}),
  };
  if (!usesInjectedViews) {
    try {
      sharedSession = await openCdpBrowserSession(captureOptions);
      captureOptions.cdpSession = sharedSession;
    } catch {
      sharedSession = null; // captureWithPlaywright will fall back to its own session
    }
  }
  const finishSession = async (): Promise<void> => {
    if (sharedSession) await sharedSession.close().catch(() => {});
    sharedSession = null;
  };
  try {
  if (usesInjectedViews) {
    if (Array.isArray(input.pageViews) && input.pageViews.length > 0) views = input.pageViews.map(normalizePageView);
    else if (input.pageView) views = [normalizePageView(input.pageView)];
  } else {
    try {
      views = await captureWithPlaywright(url, probe.playwright, captureOptions, input.evidence as any);
    } catch (err) {
      const reason = err instanceof BrowserUnavailableError ? err.reason : (err instanceof Error ? err.message : String(err));
      const observations = selected.map((check) => toObservation(check, blockedBrowserOutcome(check, reason), null, reason));
      const blocker = observations[0]?.blocker;
      return {
        schema_version: "lemma.browser_inspection/v1",
        run_id: runId,
        target: target as any,
        status: "blocked",
        blocked: true,
        ...(blocker ? { blocker } : {}),
        scoped_checks: scopedChecks,
        observations,
        evidence_dir: evidenceDir,
        summary: { total: observations.length, passed: 0, failed: 0, blocked: observations.length, errored: 0 },
        deterministic: { fix_prompts: "check-derived" },
      };
    }
  }

  const primary = views[0] ?? null;
  const observations: BrowserInspectionObservation[] = [];
  for (const check of selected) {
    if (!IMPLEMENTED_BROWSER_CHECKS.has(check.id)) {
      const out = blockedBrowserOutcome(check, `Browser check ${check.id} is not implemented in this runtime.`);
      observations.push(toObservation(check, out, primary));
      continue;
    }
    if (check.id === "browser.steps") {
      try {
        // Run automated interaction regression (clicks, forms, toggles, scrolls, navigation)
        // on every captured/crawled page. Public source routes were already injected via
        // `extraRoutes` during capture, so views include them.
        const targets = collectInteractionTargets(url, views);

        const allFeatures = sourceScan.features.length > 0 ? sourceScan.features : (options.sourceFeatures ?? []);
        const dedupe = new Set<string>();
        const multiTargetRun = targets.length > 1;

        const outcomes = [];
        for (let i = 0; i < targets.length; i++) {
          const t = targets[i]!;
          const interactionOptions: BrowserRuntimeOptions = {
            ...(options ?? {}),
            ...(sharedSession ? { cdpSession: sharedSession } : {}),
            multiTargetRun,
            // Route-matched + shared/unscoped features only; this prevents
            // cross-route actions (e.g. login form on pricing route) while still
            // allowing global layout components.
            sourceFeatures: featuresForTarget(allFeatures, t),
            interactionDedupe: dedupe,
          };
          outcomes.push(await runAutomaticBrowserInteractionsForUrl(t, interactionOptions, input.evidence as any, `auto-interactions-${i + 1}`));
        }
        // aggregate
        const merged = outcomes[0] ?? blockedBrowserOutcome(check, "No interaction targets available.");
        if (outcomes.length > 0) {
          const allPassed = outcomes.every((o) => o.status === CheckStatus.PASSED || o.status === "passed");
          const anyFailed = outcomes.some((o) => o.status === CheckStatus.FAILED || o.status === "failed");
          const anyBlocked = outcomes.every((o) => o.status === CheckStatus.BLOCKED || o.status === "blocked");
          merged.status = anyBlocked ? CheckStatus.BLOCKED : anyFailed ? CheckStatus.FAILED : allPassed ? CheckStatus.PASSED : CheckStatus.SKIPPED;
          merged.actual = outcomes.map((o, i) => `[${targets[i]}] ${o.actual}`).join(" | ");
          merged.evidence = Array.from(new Set(outcomes.flatMap((o) => o.evidence ?? [])));
          merged.findings = outcomes.flatMap((o) => o.findings ?? []);
          const coverageFor = (o: CheckOutcome): Record<string, unknown> | null => {
            const value = (o.metadata as Record<string, unknown> | undefined)?.coverage;
            return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
          };
          const coverages = outcomes.map(coverageFor).filter((c): c is Record<string, unknown> => c !== null);
          merged.metadata = {
            ...(merged.metadata ?? {}),
            interaction_targets: targets,
            interaction_target_count: targets.length,
            per_target: outcomes.map((o) => ({
              status: o.status,
              actual: o.actual,
              coverage: coverageFor(o) ?? {},
            })),
            covered_by_crawl: coverages.flatMap((c) => (Array.isArray(c.covered_by_crawl) ? c.covered_by_crawl : [])),
            skipped_source_features: coverages.flatMap((c) =>
              Array.isArray(c.skipped_source_features) ? c.skipped_source_features : [],
            ),
            source_features: allFeatures.length,
            source_feature_kinds: Array.from(new Set(allFeatures.map((f) => f.kind))),
            feature_inventory_ref: sourceScan.inventoryRef,
            deduped_steps: dedupe.size,
            dedupe_enabled: true,
            public_source_routes: sourceScan.publicRoutes,
            auth_gated_routes: sourceScan.authRoutes,
          };
        }
        observations.push(toObservation(check, merged, primary));
      } catch (err) {
        const reason = err instanceof BrowserUnavailableError ? err.reason : (err instanceof Error ? err.message : String(err));
        observations.push(toObservation(check, blockedBrowserOutcome(check, reason), primary, reason));
      }
      continue;
    }
    const out = primary
      ? evaluateBrowserCheckForCheck(check, primary)
      : blockedBrowserOutcome(check, "No browser page view could be captured.");
    if (primary && views.length > 1) {
      // Findings stay scoped to the landing page: fixture pages have different
      // semantics (empty frames, missing headings, deliberate errors). Crawled
      // views still contribute their classified non-blocking observations so
      // intentional errors are never silently replaced by a clean pass.
      const across = evaluateBrowserCheckAcrossViews(check, views);
      const classified = across.metadata.classified_non_blocking;
      if (Array.isArray(classified) && classified.length > 0) {
        const seen = new Set<string>();
        const unique = classified.filter((entry) => {
          const e = entry as Record<string, unknown>;
          const key = `${String(e.kind ?? "")}|${String(e.reason ?? "")}|${String(e.detail ?? "")}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        out.metadata = {
          ...(out.metadata ?? {}),
          classified_non_blocking: unique,
          classified_route_count: views.length,
        };
      }
    }
    // ensure observation references include screenshot/console/network when captured
    observations.push(toObservation(check, out, primary));
  }

  const summary = observations.reduce(
    (acc, o) => {
      acc.total += 1;
      if (o.status === "passed") acc.passed += 1;
      else if (o.status === "failed") acc.failed += 1;
      else if (o.status === "blocked") acc.blocked += 1;
      else if (o.status === "error" || o.status === "errored") acc.errored += 1;
      return acc;
    },
    { total: 0, passed: 0, failed: 0, blocked: 0, errored: 0 },
  );
  const anyBlocked = summary.blocked > 0 && summary.failed === 0 && summary.passed === 0;

  return {
    schema_version: "lemma.browser_inspection/v1",
    run_id: runId,
    target: target as any,
    status: anyBlocked ? "blocked" : "completed",
    blocked: anyBlocked,
    ...((() => { const b = observations.find((o) => o.blocker)?.blocker; return b ? { blocker: b } : {}; })()),
    scoped_checks: scopedChecks,
    observations,
    evidence_dir: evidenceDir,
    summary,
    deterministic: { fix_prompts: "check-derived" },
  };
  } finally {
    await finishSession();
  }
}
