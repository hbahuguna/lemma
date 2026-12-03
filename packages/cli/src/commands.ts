import { ProjectState, runContinuous } from "@testradius/core";
import { promises as fs } from "node:fs";
import { accessSync, constants as fsConstants, lstatSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  EXIT_CODES,
  CHECKPOINT_PLAN_SCHEMA,
  CHECKPOINT_RUN_SCHEMA,
  CheckpointOrchestrator,
  EvidenceStore,
  MemoryPromotionError,
  MemoryScopeV1Schema,
  Orchestrator,

  deriveCheckpointPlan,
  createDefaultPhaseHandlers,
  runMore,
  runAutoLoop,
  runForever,
  initConfidenceWorkspace,
  runBrowserInspection,
  runHumanContext,
  runGenerate,
  manageTests,
  runReview,
  runUpgrade,
  RELEASE_CONFIDENCE,
  REPORT_SCHEMA,
  RunStatus,
  StateError,
  StateStore,
  SuppressionStore,
  buildJunit,
  buildReport,
  buildPartialReport,
  buildSarif,
  buildTestPlan,
  decisionForState,
  checkOwnership,
  lintPersonas,
  loadPersonas,
  replayReport,
  TestMemoryStore,
  diffMemorySnapshots,
  diffPlanVersions,
  diffReportMemoryDigest,
  inspectMemoryRaw,
  inspectMemorySync,
  resolveMemoryLogPath,
  validatePromotionEvidence,
  normalizeTarget,
  targetToDict,
  planChecks,
  analyzeRisk,
  SourceInspector,
  getMaxInventoryFiles,
  now as coreNow,
  runBugHunt,
  scaffoldPersona,
  severityRank,
  signReport,
  verifyEvidence,
  verifyReportSignature,
  writeCalibrationReport,
  loadSettings,
  saveSettings,
  validateSettings,
  serveStdioMcp,
  redactText,
  type MemoryScopeContext,
  type MemoryVerification,
  type PhaseHandlers,
  type RunProgressV1,
  type RunStateDomain,
  type TestMemoryEntryV1,
} from "@testradius/core";

import {
  CliUsageError,
  type CliCommandHandler,
  type CliCommandResult,
  type CliCommandSpec,
  type CliIO,
} from "./index-types.js";
import { createCliCheckpointDriver, readDriverConfig } from "./checkpoint-driver.js";
import { demoCommand } from "./demo.js";
import {
  DEFAULT_HOST_INSTALL_LAYOUTS,
  HOST_IDS,
  OPERATIONAL_COMMAND_TEMPLATE_NAMES,
  isHostId,
  type HostId,
} from "@testradius/adapters-sdk";
import {
  ASSAY_COMMAND_CATALOG,
  renderAllCatalogCommandTemplates,
  renderLemmaSkillTemplate,
  renderOperationalCommandTemplate,
} from "@testradius/agent";
import {
  ProUnavailableError,
  compareRevisions,
  getSpecialistCommand,
  historyRead,
  inventoryListCheck,
  inventoryRead,
  listRevisions,
  runModelEval,
  runPropertyProof,
  runSpecialistCommand,
} from "@testradius/pro";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asString(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return "";
}

function toInt(value: string | undefined, flag: string): number {
  if (value === undefined) throw new CliUsageError(`Missing value for ${flag}`, { flag });
  const n = Number(value);
  if (!Number.isInteger(n)) throw new CliUsageError(`Invalid integer for ${flag}: ${value}`, { flag, value });
  return n;
}

function toPositiveInt(value: string | undefined, flag: string): number {
  const n = toInt(value, flag);
  if (n <= 0) throw new CliUsageError(`${flag} must be a positive integer`, { flag, value });
  return n;
}

function csv(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

/** Run an agent-proposed harness command without emitting a second CLI report. */
async function captureHarnessInvocation(args: string[], io: CliIO): Promise<string> {
  const spec = coreCommandSpecs().find((c) => c.name === args[0]);
  if (!spec) {
    throw new CliUsageError(`Model proposed an unavailable harness command: ${args[0] ?? ""}`, {
      command: args[0] ?? null,
    });
  }
  const stdout: string[] = [];
  const nestedIo: CliIO = {
    stdout: (text) => { stdout.push(text); },
    stderr: (text) => { io.stderr(redactText(text)); },
  };
  const result = await spec.handler(args.slice(1), nestedIo);
  for (const line of result.stderrLines ?? []) io.stderr(redactText(`${line}\n`));
  return result.stdoutJson !== undefined ? JSON.stringify(result.stdoutJson) : stdout.join("");
}

function parseArgs(argv: string[]): { flags: Record<string, string | boolean | string[]>; positionals: string[] } {
  const flags: Record<string, string | boolean | string[]> = {};
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        const k = a.slice(2, eq);
        const v = a.slice(eq + 1);
        const prev = flags[k];
        if (prev === undefined) flags[k] = v;
        else if (Array.isArray(prev)) prev.push(v);
        else flags[k] = [String(prev), v];
        continue;
      }
      const k = a.slice(2);
      const next = argv[i + 1];
      // boolean-ish known flags handled by callers via getBool; default: consume next if value-like
      if (next !== undefined && !next.startsWith("-")) {
        flags[k] = next;
        i += 1;
      } else {
        flags[k] = true;
      }
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      const k = a.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags[k] = next;
        i += 1;
      } else {
        flags[k] = true;
      }
      continue;
    }
    positionals.push(a);
  }
  return { flags, positionals };
}

function getFlag(flags: Record<string, string | boolean | string[]>, ...names: string[]): string | boolean | string[] | undefined {
  for (const n of names) {
    if (Object.prototype.hasOwnProperty.call(flags, n)) return flags[n];
  }
  return undefined;
}

function getString(flags: Record<string, string | boolean | string[]>, ...names: string[]): string | undefined {
  const v = getFlag(flags, ...names);
  if (v === undefined || v === true || v === false) return undefined;
  return Array.isArray(v) ? v[v.length - 1] : v;
}

function getStringArray(flags: Record<string, string | boolean | string[]>, ...names: string[]): string[] {
  const out: string[] = [];
  for (const n of names) {
    const v = flags[n];
    if (v === undefined || v === true || v === false) continue;
    if (Array.isArray(v)) out.push(...v);
    else out.push(v);
  }
  return out;
}

function getBool(flags: Record<string, string | boolean | string[]>, ...names: string[]): boolean {
  const v = getFlag(flags, ...names);
  if (v === true) return true;
  if (v === false || v === undefined) return false;
  if (typeof v === "string") return v === "true" || v === "1" || v === "yes";
  return Boolean(v);
}

function normalizeCliTarget(raw: string): Record<string, unknown> {
  const value = raw.trim();
  const isUrl = /^https?:\/\//i.test(value);
  if (isUrl) {
    return { raw: value, kind: "url", resolved: value, source: null };
  }
  const resolved = path.resolve(value);
  let kind = "directory";
  try {
    const st = statSync(resolved);
    if (st.isFile()) kind = "file";
    else if (st.isDirectory()) kind = "directory";
  } catch {
    // leave as directory
  }
  return { raw: value, kind, resolved, source: null };
}

async function loadReportForState(root: string, state: RunStateDomain): Promise<Record<string, unknown>> {
  const evidence = new EvidenceStore(root, state.run_id);
  await evidence.init();
  let manifest: Record<string, unknown> | null = null;
  try {
    manifest = await evidence.finalize({ run_id: state.run_id });
  } catch {
    manifest = null;
  }
  const evSummary = evidence.summary();
  const summary: Record<string, unknown> = manifest && isRecord(manifest.summary) ? manifest.summary : (evSummary as unknown as Record<string, unknown>);
  const generatedAt = manifest && typeof manifest.generated_at === "string" ? manifest.generated_at : coreNow();
  return buildReport(state, RELEASE_CONFIDENCE, summary, generatedAt, { root });
}

async function loadLatestReport(root: string): Promise<Record<string, unknown>> {
  const store = new StateStore(root);
  if (!(await store.exists())) {
    throw new StateError("No .lemma/progress.json exists yet; run `lemma run` first.", { details: { root: store.root } });
  }
  const state = (await store.loadProgress<unknown>()) as RunStateDomain;
  return loadReportForState(root, state);
}

async function readKeyMaterial(value: string): Promise<string> {
  const p = path.resolve(process.cwd(), value);
  try {
    const st = await fs.stat(p);
    if (st.isFile()) return (await fs.readFile(p, "utf8")).trim();
  } catch {
    // treat as literal
  }
  const abs = path.isAbsolute(value) ? value : undefined;
  if (abs) {
    try {
      const st = await fs.stat(abs);
      if (st.isFile()) return (await fs.readFile(abs, "utf8")).trim();
    } catch {
      // literal
    }
  }
  return value;
}

/**
 * Older `/lemma-browser` implementations emitted `lemma run --target <url>
 * --crawl --mobile --headed --active --active-interactions`. `run` never knew
 * about those flags, so the command started a non-browser run and silently
 * skipped the whole interaction regression. Normalize that legacy shape to a
 * real `browser` invocation instead of letting it masquerade as browser
 * coverage.
 */
export function legacyBrowserRunArgs(flags: Record<string, string | boolean | string[]>): string[] | null {
  if (getBool(flags, "no-browser")) return null;
  const browserIntentFlags = ["crawl", "mobile", "mobile-pack", "responsive", "active", "active-interactions", "headed"];
  if (!browserIntentFlags.some((f) => Object.prototype.hasOwnProperty.call(flags, f))) return null;
  const target = getString(flags, "target", "t");
  if (!target || !/^https?:\/\//i.test(target)) return null;

  const args: string[] = [target];
  const maxPages = getString(flags, "max-pages", "maxPages");
  if (maxPages !== undefined) args.push("--max-pages", maxPages);
  if (getBool(flags, "no-crawl")) args.push("--no-crawl");
  args.push("--timeout-ms", getString(flags, "timeout-ms", "timeout") ?? "120000");
  return args;
}

export interface RunCommandDeps {
  /** Injected cancellation source for deterministic timeout tests and hosts. */
  signal?: AbortSignal | undefined;
  /** Optional phase-handler overrides; defaults fill every unowned phase. */
  handlers?: Partial<PhaseHandlers> | undefined;
}

export async function runCommandWithDeps(
  argv: string[],
  io: CliIO,
  deps: RunCommandDeps = {},
): Promise<CliCommandResult> {
  const { flags } = parseArgs(argv);
  const targetRaw = getString(flags, "target", "t");
  if (!targetRaw) throw new CliUsageError("Missing required --target", { flag: "target" });
  const legacyBrowser = legacyBrowserRunArgs(flags);
  if (legacyBrowser) {
    io.stderr(
      "[lemma] normalized legacy browser-intent 'run' invocation to the 'browser' subcommand (headed regression with interactions)\n",
    );
    return browserCommand(legacyBrowser, io);
  }
  const root = path.resolve(getString(flags, "root") ?? ".");
  const intent = getString(flags, "intent", "i") ?? "Assess release readiness of the target.";
  const command = getString(flags, "command") ?? "";
  const resume = getBool(flags, "resume");
  const quiet = getBool(flags, "quiet");
  const maxChecksStr = getString(flags, "max-checks");
  const maxChecks = maxChecksStr !== undefined ? toInt(maxChecksStr, "--max-checks") : 100;
  const timeoutMsStr = getString(flags, "timeout-ms");
  const timeoutMs = timeoutMsStr !== undefined ? toPositiveInt(timeoutMsStr, "--timeout-ms") : undefined;
  const runSize = (getString(flags, "run-size", "runSize") ?? "large") as "quick" | "medium" | "large";
  const deterministic = getBool(flags, "deterministic");
  const seedStr = getString(flags, "seed");
  const seed = seedStr !== undefined ? toInt(seedStr, "--seed") : (deterministic ? 0 : undefined);
  const clockMode = (getString(flags, "clock-mode") as "real" | "frozen" | undefined) ?? (deterministic ? "frozen" : undefined);
  const frozenClock = getString(flags, "frozen-clock") ?? (deterministic ? "1970-01-01T00:00:00Z" : undefined);
  const output = getString(flags, "output");
  const keepRunsStr = getString(flags, "keep-runs");
  const keepRuns = keepRunsStr !== undefined ? toInt(keepRunsStr, "--keep-runs") : undefined;
  const failOn = getString(flags, "fail-on") ?? "none";
  const minScoreStr = getString(flags, "min-score");
  const minScore = minScoreStr !== undefined ? toInt(minScoreStr, "--min-score") : undefined;

  const store = new StateStore(root);
  await store.ensure();
  // Ensure documented .lemma layout so `doctor` doesn't report missing directories after runs.
  try {
    await new ProjectState({ root }).ensureLayout();
  } catch {
    // best-effort; run can still proceed with core state store
  }
  const log = (msg: string) => {
    if (!quiet) io.stderr(`[lemma] ${msg}\n`);
  };
  const personasDirArg = getString(flags, "personas-dir");
  const resolvedPersonasDir = resolvePersonasDir(root, personasDirArg);
  const defaultHandlers = createDefaultPhaseHandlers({
    personasDir: resolvedPersonasDir,
    noBrowser: getBool(flags, "no-browser"),
  });
  const onProgress = quiet ? undefined : (event: RunProgressV1): void => {
    const phase = event.phase ? ` ${event.phase}` : "";
    io.stderr(`[lemma] ${event.event}${phase}: ${event.message}\n`);
  };
  const orch = new Orchestrator({
    store,
    handlers: deps.handlers ? { ...defaultHandlers, ...deps.handlers } : defaultHandlers,
    onProgress,
  });
  log(resume ? "Resuming run..." : "Starting run...");
  const state = await orch.run({
    target: normalizeTarget(normalizeCliTarget(targetRaw)),
    intent,
    workflow: RELEASE_CONFIDENCE,
    maxChecks,
    resume,
    runSize,
    ...(command ? { options: { command } } : {}),
    ...(resolvedPersonasDir ? { personasDir: resolvedPersonasDir } : {}),
    ...(getBool(flags, "no-browser") ? { noBrowser: true } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(clockMode ? { clockMode } : {}),
    ...(frozenClock !== undefined ? { frozenClock } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
  });
  if (keepRuns !== undefined) {
    await store.prune({ keepRuns });
  }

  const report = await loadReportForState(root, state);
  if (state.status === RunStatus.HALTED && /timed out/i.test(state.halted_reason)) {
    const generatedAt = typeof report.generated_at === "string" ? report.generated_at : coreNow();
    report.partial = await buildPartialReport(root, state, { reason: "timeout", generatedAt });
  }
  if (output) {
    const outPath = path.isAbsolute(output) ? output : path.resolve(process.cwd(), output);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, JSON.stringify(report, null, 2), "utf8");
  }

  let policyFailed = false;
  if (failOn && failOn !== "none") {
    const threshold = severityRank(failOn);
    const findings = Array.isArray(report.findings) ? report.findings : [];
    for (const f of findings) {
      if (!isRecord(f)) continue;
      const sev = asString(f.severity);
      if (sev && severityRank(sev) >= threshold) {
        policyFailed = true;
        break;
      }
    }
  }
  const confidence = isRecord(report.confidence) ? report.confidence : {};
  const score = typeof confidence.score === "number" ? confidence.score : 0;
  if (minScore !== undefined && score < minScore) policyFailed = true;

  let exitCode: 0 | 1 | 2 | 3 = EXIT_CODES.pass;
  if (policyFailed) exitCode = EXIT_CODES.policyThresholdFailed;
  else if (state.status === RunStatus.HALTED) exitCode = EXIT_CODES.killSwitchHalt;
  else if (state.status === RunStatus.FAILED) exitCode = EXIT_CODES.harnessError;

  return { exitCode, stdoutJson: report };
}

export const runCommand: CliCommandHandler = async (argv, io) => runCommandWithDeps(argv, io);

/**
 * LEM-221: checkpoint entry point. `--plan-only` is pure plan derivation;
 * a full run always executes a deterministic `lemma run` before any model step.
 */
export const orchestrateCommand: CliCommandHandler = async (argv, io) => {
  const { flags } = parseArgs(argv);
  const intent = getString(flags, "intent", "i") ?? "Assess release readiness of the target.";
  const targetRaw = getString(flags, "target", "t") ?? ".";
  const root = path.resolve(getString(flags, "root") ?? ".");
  const target = normalizeTarget(normalizeCliTarget(targetRaw));
  const resolved = targetToDict(target).resolved;
  const targetLabel = typeof resolved === "string" && resolved ? resolved : (target.raw || ".");
  const plan = deriveCheckpointPlan({ intent, target: targetLabel });
  const approve = getBool(flags, "approve", "approve-plan", "yes");
  const approvedBy = getString(flags, "approved-by", "approvedBy") ?? "cli";
  const resume = getBool(flags, "resume");
  const runId = getString(flags, "run-id", "runId");
  const approval = approve
    ? { approved: true as const, approved_by: approvedBy, approved_at: new Date().toISOString() }
    : null;

  if (getBool(flags, "plan-only")) {
    io.stderr(`[lemma] derived ${plan.checkpoints.length} checkpoints\n`);
    return {
      stdoutJson: {
        ok: true,
        schema_version: CHECKPOINT_PLAN_SCHEMA,
        command: "orchestrate",
        mode: "plan",
        plan,
        checkpoint_plan: plan,
        checkpoints: plan.checkpoints.map((c) => c.id),
      },
    };
  }

  const runResult = await runCommand([...argv.filter((a) => a !== "--plan-only" && a !== "--approve" && a !== "--approve-plan" && a !== "--resume" && !a.startsWith("--approved-by") && !a.startsWith("--run-id") && !a.startsWith("--driver") && !a.startsWith("--llm-")), "--quiet"], io);
  const store = new StateStore(root);
  const state = (await store.loadProgress<unknown>()) as RunStateDomain;
  const driverConfig = readDriverConfig(flags);
  const personasDir = resolvePersonasDir(root, getString(flags, "personas-dir"));
  const driver = createCliCheckpointDriver({
    config: driverConfig,
    cwd: root,
    personasDir,
    io,
    runHarness: (args) => captureHarnessInvocation([...args, "--root", root], io),
  });
  const orchestrator = new CheckpointOrchestrator({
    store,
    ...(driver ? { driver } : {}),
    runDeterministic: () => Promise.resolve({
      run_id: state.run_id,
      status: state.status,
      decision: decisionForState(state).decision,
      findings: Array.isArray(state.findings) ? state.findings.length : 0,
      blockers: Array.isArray(state.blockers) ? state.blockers.length : 0,
      evidence_refs: state.evidence_dir ? [state.evidence_dir] : [],
    }),
  });
  const result = await orchestrator.run({ intent, target, runId: runId ?? state.run_id, plan, approval, resume });
  return {
    exitCode: result.decision === "hold" ? EXIT_CODES.policyThresholdFailed : runResult.exitCode ?? EXIT_CODES.pass,
    stdoutJson: {
      ...result,
      ok: true,
      schema_version: CHECKPOINT_RUN_SCHEMA,
      command: "orchestrate",
      mode: "run",
      checkpoint_plan: result.plan,
      driver: {
        configured: driver !== null,
        kind: driverConfig?.kind ?? null,
      },
    },
  };
};

/**
 * Start the stdio MCP server. The JSON-RPC loop owns stdout completely, so this
 * handler must not return a second JSON report for `dispatch` to print.
 */
export const mcpCommand: CliCommandHandler = async (_argv, io) => {
  io.stderr("lemma MCP server started (stdio JSON-RPC on stdout)\n");
  await serveStdioMcp();
  return {};
};

export const statusCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const store = new StateStore(root);
  if (getBool(flags, "background")) {
    const bgDir = path.join(root, ".lemma", "background");
    const bgStatusPath = path.join(bgDir, "status.json");
    const bgEventsPath = path.join(bgDir, "events.jsonl");
    const bgSummaryPath = path.join(bgDir, "summary.json");
    const bgKillPath = path.join(bgDir, "KILL");
    const readJsonMaybe = async (p: string): Promise<unknown | null> => {
      try { return JSON.parse(await fs.readFile(p, "utf8")) as unknown; } catch { return null; }
    };
    const readEventsTail = async (p: string, limit = 50): Promise<unknown[]> => {
      try {
        const raw = await fs.readFile(p, "utf8");
        const lines = raw.split("\n").filter(Boolean);
        return lines.slice(-limit).map((line) => {
          try { return JSON.parse(line) as unknown; } catch { return { raw: line }; }
        });
      } catch { return []; }
    };
    const bgStatus = await readJsonMaybe(bgStatusPath);
    const bgSummary = await readJsonMaybe(bgSummaryPath);
    const bgEvents = await readEventsTail(bgEventsPath, 50);
    let bgKill: unknown = null;
    try {
      const k = await fs.readFile(bgKillPath, "utf8");
      bgKill = k.trim() ? (() => { try { return JSON.parse(k); } catch { return k.trim(); } })() : null;
    } catch { bgKill = null; }
    return {
      stdoutJson: {
        schema_version: REPORT_SCHEMA,
        status: "ok",
        background: {
          root: bgDir,
          status: bgStatus,
          summary: bgSummary,
          events: bgEvents,
          kill: bgKill,
          paths: {
            status: bgStatusPath,
            events: bgEventsPath,
            summary: bgSummaryPath,
            kill: bgKillPath,
          },
        },
      },
    };
  }
  if (getBool(flags, "all")) {
    const history = await store.loadHistory();
    const runs = history.runs ?? [];
    return {
      stdoutJson: {
        schema_version: REPORT_SCHEMA,
        status: "ok",
        count: runs.length,
        runs,
        root: store.root,
      },
    };
  }
  if (!(await store.exists())) {
    return {
      stdoutJson: {
        schema_version: REPORT_SCHEMA,
        status: "no_run",
        message: "No .lemma/progress.json exists yet.",
        blockers: [],
        blockers_by_persona: {},
        blockers_by_check: {},
        root: store.root,
      },
    };
  }
  const state = (await store.loadProgress<unknown>()) as RunStateDomain & Record<string, unknown>;
  const checks = Array.isArray(state.checks) ? state.checks : [];
  const findings = Array.isArray(state.findings) ? state.findings : [];
  const blockers = Array.isArray(state.blockers) ? state.blockers : [];
  const checksByStatus: Record<string, number> = {};
  for (const c of checks) {
    if (!isRecord(c)) continue;
    const s = asString(c.status) || "unknown";
    checksByStatus[s] = (checksByStatus[s] ?? 0) + 1;
  }
  const findingsBySeverity: Record<string, number> = {};
  for (const f of findings) {
    if (!isRecord(f)) continue;
    const sev = asString(f.severity) || "unknown";
    findingsBySeverity[sev] = (findingsBySeverity[sev] ?? 0) + 1;
  }
  const blockersByPersona: Record<string, number> = {};
  const blockersByCheck: Record<string, number> = {};
  for (const b of blockers) {
    if (!isRecord(b)) continue;
    const persona = asString(b.persona) || "unknown";
    const checkId = asString(b.check_id) || "unknown";
    blockersByPersona[persona] = (blockersByPersona[persona] ?? 0) + 1;
    blockersByCheck[checkId] = (blockersByCheck[checkId] ?? 0) + 1;
  }
  const target = isRecord(state.target) ? state.target : {};
  const runId = asString(state.run_id);
  const reportPath = path.join(store.evidenceRoot, runId, "manifest.json");
  return {
    stdoutJson: {
      schema_version: REPORT_SCHEMA,
      status: asString(state.status),
      run_id: runId,
      workflow_id: asString(state.workflow_id),
      workflow_version: asString(state.workflow_version),
      target,
      intent: asString(state.intent),
      current_phase: asString(state.current_phase),
      confidence: isRecord(state.confidence) ? state.confidence : {},
      checks_by_status: checksByStatus,
      findings_by_severity: findingsBySeverity,
      blockers,
      blockers_by_persona: blockersByPersona,
      blockers_by_check: blockersByCheck,
      kill_switch: isRecord(state.kill_switch) ? state.kill_switch : {},
      halted_reason: asString(state.halted_reason),
      report_path: reportPath,
      progress_path: store.progressPath,
      started_at: state.started_at ?? null,
      updated_at: state.updated_at ?? null,
      completed_at: state.completed_at ?? null,
    },
  };
};

export const reportCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const report = await loadLatestReport(root);
  return { stdoutJson: report };
};

export const replayCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const reportPathRaw = getString(flags, "report");
  const evidenceDirRaw = getString(flags, "evidence");
  if (!reportPathRaw) throw new CliUsageError("Missing required --report", { flag: "report" });
  if (!evidenceDirRaw) throw new CliUsageError("Missing required --evidence", { flag: "evidence" });
  const reportPath = path.resolve(reportPathRaw);
  const evidenceDir = path.resolve(evidenceDirRaw);
  const root = path.resolve(getString(flags, "root") ?? path.resolve(evidenceDir, "..", "..", ".."));
  let report: unknown;
  try {
    report = JSON.parse(await fs.readFile(reportPath, "utf8"));
  } catch (err) {
    throw new StateError(`Failed to read replay report: ${reportPath}`, {
      code: "state_error",
      details: { path: reportPath, error: err instanceof Error ? err.message : String(err) },
    });
  }
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    throw new StateError("Replay report must be a JSON object", { code: "state_error", details: { path: reportPath } });
  }
  const result = replayReport({
    report: report as Record<string, unknown>,
    evidenceDir,
    root,
  });
  return {
    stdoutJson: {
      schema_version: "lemma.replay/v1",
      ok: result.ok,
      equal: result.equal,
      tampered: result.tampered,
      diffs: result.diffs,
      recomputed: result.recomputed,
      reported: result.reported,
      memory: result.memory,
      evidence: result.evidence,
    },
    exitCode: result.ok ? 0 : 1,
  };
};

type MemoryStatusCounts = Record<"candidate" | "validated" | "stale" | "retired", number>;

function memoryStatusCounts(entries: readonly TestMemoryEntryV1[]): MemoryStatusCounts {
  const counts: MemoryStatusCounts = { candidate: 0, validated: 0, stale: 0, retired: 0 };
  for (const entry of entries) counts[entry.status] += 1;
  return counts;
}

function promotionFailureReason(error: unknown): string {
  if (error instanceof MemoryPromotionError) {
    const reason = error.toPayload().error.details?.reason;
    return typeof reason === "string" ? reason : "promotion_failed";
  }
  return "promotion_failed";
}

function parseMemoryScope(flags: Record<string, string | boolean | string[]>): MemoryScopeContext | undefined {
  const raw = getString(flags, "scope-json", "scope");
  if (!raw) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new CliUsageError("--scope-json must be valid JSON", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const parsed = MemoryScopeV1Schema.safeParse(value);
  if (!parsed.success) {
    throw new CliUsageError("--scope-json does not match lemma.test-memory/v1 scope", {
      issues: parsed.error.issues.map((issue) => issue.path.join(".")),
    });
  }
  return parsed.data;
}

function inspectMemory(
  root: string,
  stateDirName: string,
  scope: MemoryScopeContext | undefined,
) {
  const options: { stateDirName: string; scope?: MemoryScopeContext } = { stateDirName };
  if (scope) options.scope = scope;
  return inspectMemorySync(root, options);
}

async function loadBaselineMemory(
  raw: string,
  stateDirName: string,
  scope: MemoryScopeContext | undefined,
): Promise<MemoryVerification> {
  const baseline = path.resolve(raw);
  let isDirectory: boolean;
  try {
    isDirectory = statSync(baseline).isDirectory();
  } catch (error) {
    throw new StateError(`Failed to read memory baseline: ${baseline}`, {
      code: "state_error",
      details: { path: baseline, error: error instanceof Error ? error.message : String(error) },
    });
  }
  if (isDirectory) return inspectMemory(baseline, stateDirName, scope);
  const ndjson = await fs.readFile(baseline, "utf8");
  return inspectMemoryRaw(ndjson, scope);
}

function parsePlanVersionFlag(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new CliUsageError(`${name} must be a positive integer`, { [name]: raw });
  }
  return value;
}

function memoryPlanDiffCommand(
  flags: Record<string, string | boolean | string[]>,
  root: string,
  stateDirName: string,
  scope: MemoryScopeContext | undefined,
) {
  const planId = getString(flags, "plan-id");
  if (!planId) throw new CliUsageError("memory plan diff requires --plan-id <id>");
  const verification = inspectMemorySync(root, scope ? { stateDirName, scope } : { stateDirName });
  if (!verification.ok) {
    throw new StateError("Failed to read Test Memory for plan diff", {
      code: "state_error",
      details: { issues: verification.issues.length },
    });
  }
  const versions = verification.records
    .map((record) => record.entry)
    .filter((entry) => entry.kind === "plan"
      && entry.plan_version?.plan_id === planId
      && (entry.status === "candidate" || entry.status === "validated"))
    .map((entry) => Number(entry.plan_version?.version))
    .filter((value) => Number.isInteger(value) && value > 0)
    .sort((a, b) => a - b);
  if (versions.length < 2) {
    throw new StateError("Plan diff requires at least two versions", {
      code: "state_error",
      details: { plan_id: planId, versions: versions.length },
    });
  }

  const toRaw = getString(flags, "to");
  const fromRaw = getString(flags, "from");
  const to = toRaw ? parsePlanVersionFlag("--to", toRaw) : versions.at(-1) as number;
  const from = fromRaw
    ? parsePlanVersionFlag("--from", fromRaw)
    : [...versions].reverse().find((version) => version < to);
  if (from === undefined) {
    throw new StateError("No earlier plan version is available", {
      code: "state_error",
      details: { plan_id: planId, to_version: to },
    });
  }

  const diff = diffPlanVersions(root, planId, from, to, scope ? { stateDirName, scope } : { stateDirName });
  return {
    stdoutJson: diff,
    exitCode: EXIT_CODES.pass,
  };
}

export const memoryCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const isPlanDiff = positionals[0] === "plan" && positionals[1] === "diff";
  const action = isPlanDiff ? "plan-diff" : positionals[0];
  if (!action || !["status", "show", "verify", "diff", "plan-diff"].includes(action)) {
    if (positionals[0] === "plan") {
      throw new CliUsageError("memory plan requires action: diff", { action: positionals[1] });
    }
    throw new CliUsageError("memory requires action: status, show, verify, diff, or plan diff", { action });
  }
  const root = path.resolve(getString(flags, "root") ?? ".");
  const stateDirName = getString(flags, "state-dir-name") ?? ".lemma";
  const scope = parseMemoryScope(flags);

  if (action === "plan-diff") {
    return memoryPlanDiffCommand(flags, root, stateDirName, scope);
  }

  if (action === "status") {
    const verification = inspectMemory(root, stateDirName, scope);
    const byId = new Map<string, TestMemoryEntryV1>();
    for (const record of verification.records) byId.set(record.entry.id, record.entry);
    return {
      stdoutJson: {
        schema_version: "lemma.memory.status/v1",
        ok: verification.ok,
        verified: verification.ok,
        root,
        log_path: resolveMemoryLogPath(root, stateDirName),
        entry_count: verification.entry_count,
        digest: verification.digest,
        status_counts: memoryStatusCounts([...byId.values()]),
        issues: verification.issues,
      },
      exitCode: verification.ok ? EXIT_CODES.pass : EXIT_CODES.policyThresholdFailed,
    };
  }

  if (action === "show") {
    const storeOptions: { stateDirName: string; scope?: MemoryScopeContext } = { stateDirName };
    if (scope) storeOptions.scope = scope;
    const store = new TestMemoryStore(root, storeOptions);
    const byId = await store.current();
    const id = getString(flags, "id");
    if (id) {
      const record = byId.get(id);
      if (!record) {
        throw new StateError(`Test Memory entry not found: ${id}`, {
          code: "state_error",
          details: { id, path: store.logPath },
        });
      }
      return {
        stdoutJson: {
          schema_version: "lemma.memory.show/v1",
          ok: true,
          root,
          id,
          count: 1,
          entry: record.entry,
          entries: [record.entry],
        },
      };
    }
    const entries = [...byId.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, record]) => record.entry);
    return {
      stdoutJson: {
        schema_version: "lemma.memory.show/v1",
        ok: true,
        root,
        id: null,
        count: entries.length,
        entries,
      },
    };
  }

  if (action === "verify") {
    const verification = inspectMemory(root, stateDirName, scope);
    const evidence: Array<{ entry_id: string; ok: boolean; reason: string | null }> = [];
    const entries = new Map<string, TestMemoryEntryV1>();
    for (const record of verification.records) entries.set(record.entry.id, record.entry);

    if (verification.ok) {
      for (const [id, entry] of entries) {
        if (entry.status !== "validated") continue;
        try {
          validatePromotionEvidence(root, entry, { stateDirName });
          evidence.push({ entry_id: id, ok: true, reason: null });
        } catch (error) {
          evidence.push({ entry_id: id, ok: false, reason: promotionFailureReason(error) });
        }
      }
    }
    const ok = verification.ok && evidence.every((check) => check.ok);
    return {
      stdoutJson: {
        schema_version: "lemma.memory.verify/v1",
        ok,
        verified: verification.ok,
        root,
        digest: verification.digest,
        entry_count: verification.entry_count,
        issues: verification.issues,
        evidence,
      },
      exitCode: ok ? EXIT_CODES.pass : EXIT_CODES.policyThresholdFailed,
    };
  }

  const reportPath = getString(flags, "report");
  const baselineRaw = getString(flags, "baseline");
  if (!reportPath && !baselineRaw) {
    throw new CliUsageError("memory diff requires --report <path> or --baseline <dir-or-log>", {
      action,
    });
  }
  const current = inspectMemory(root, stateDirName, scope);
  let diffs;
  let comparison: "report" | "baseline";
  let expectedDigest: string | null = null;

  if (reportPath) {
    let report: unknown;
    try {
      report = JSON.parse(await fs.readFile(path.resolve(reportPath), "utf8")) as unknown;
    } catch (error) {
      throw new StateError(`Failed to read memory diff report: ${reportPath}`, {
        code: "state_error",
        details: { path: reportPath, error: error instanceof Error ? error.message : String(error) },
      });
    }
    if (!report || typeof report !== "object" || Array.isArray(report)) {
      throw new StateError("Memory diff report must be a JSON object", {
        code: "state_error",
        details: { path: reportPath },
      });
    }
    const proof = (report as { determinism?: { proof?: { memory_digest?: unknown } } }).determinism?.proof;
    expectedDigest = typeof proof?.memory_digest === "string" ? proof.memory_digest : null;
    diffs = diffReportMemoryDigest(expectedDigest, current.digest);
    comparison = "report";
  } else {
    const baseline = await loadBaselineMemory(baselineRaw ?? "", stateDirName, scope);
    expectedDigest = baseline.digest;
    diffs = diffMemorySnapshots(baseline, current);
    comparison = "baseline";
  }
  const ok = current.ok && diffs.length === 0;
  return {
    stdoutJson: {
      schema_version: "lemma.memory.diff/v1",
      ok,
      root,
      comparison,
      expected_digest: expectedDigest,
      actual_digest: current.digest,
      verified: current.ok,
      issues: current.issues,
      diffs,
    },
    exitCode: ok ? EXIT_CODES.pass : EXIT_CODES.policyThresholdFailed,
  };
};

export const abortCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const reason = getString(flags, "reason") ?? "Manual kill requested by the operator.";
  const store = new StateStore(root);
  await store.requestKill(reason);
  await store.appendEvent({ event: "manual_kill_requested", reason });
  return {
    stdoutJson: {
      schema_version: REPORT_SCHEMA,
      status: "kill_requested",
      reason,
      kill_path: store.killPath,
      requested_at: coreNow(),
    },
  };
};

export const pruneCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const keepRunsStr = getString(flags, "keep-runs");
  const olderStr = getString(flags, "older-than-days");
  const dryRun = getBool(flags, "dry-run");
  const keepRuns = keepRunsStr !== undefined ? toInt(keepRunsStr, "--keep-runs") : undefined;
  const olderThanDays = olderStr !== undefined ? toInt(olderStr, "--older-than-days") : undefined;
  const store = new StateStore(root);
  const pruneOpts: { keepRuns?: number; olderThanDays?: number; dryRun?: boolean } = { dryRun };
  if (keepRuns !== undefined) pruneOpts.keepRuns = keepRuns;
  if (olderThanDays !== undefined) pruneOpts.olderThanDays = olderThanDays;
  const result = await store.prune(pruneOpts);
  return {
    stdoutJson: {
      schema_version: REPORT_SCHEMA,
      status: dryRun ? "dry_run" : "pruned",
      root: store.root,
      removed: result.removed,
      retained: result.retained,
      count: result.retained.length,
    },
  };
};

function tryDir(p: string): string | null {
  try {
    return statSync(p).isDirectory() ? p : null;
  } catch {
    return null;
  }
}

function bundledPersonasDir(): string | null {
  // 1) Installed package resolution (production installs)
  try {
    const req = createRequire(import.meta.url);
    const pkgJson = req.resolve("@testradius/personas/package.json");
    const dir = tryDir(path.dirname(pkgJson));
    if (dir) return dir;
  } catch {
    // continue
  }
  // 2) Monorepo/dev fallback: locate packages/personas relative to this CLI module
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(here, "../../personas"),          // packages/cli/{dist,src} -> packages/personas
      path.resolve(here, "../../../packages/personas"),
      path.resolve(here, "../../../../packages/personas"),
    ];
    for (const c of candidates) {
      const d = tryDir(c);
      if (d && (tryDir(path.join(d, "src")) || existsPersonaMd(d))) return d;
    }
  } catch {
    // continue
  }
  // 3) Environment override fallback
  const envDir = process.env.LEMMA_PERSONAS_DIR;
  if (envDir) return tryDir(path.resolve(envDir));
  return null;
}

function existsPersonaMd(dir: string): boolean {
  try {
    return readdirSync(dir).some((f) => f.endsWith(".md"));
  } catch {
    return false;
  }
}

function resolvePersonasDir(root: string, personasDirArg: string | undefined): string {
  if (personasDirArg) {
    if (path.isAbsolute(personasDirArg)) return personasDirArg;
    return tryDir(path.resolve(process.cwd(), personasDirArg))
      ?? tryDir(path.resolve(root, personasDirArg))
      ?? path.resolve(root, personasDirArg);
  }

  // Default resolution: prefer local project personas, then bundled personas shipped with Lemma.
  return tryDir(path.resolve(root, "personas"))
    ?? tryDir(path.resolve(process.cwd(), "personas"))
    ?? tryDir(path.resolve(root, ".lemma", "personas"))
    ?? bundledPersonasDir()
    ?? path.resolve(root, "personas");
}

export const personasCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const personasDir = resolvePersonasDir(root, getString(flags, "personas-dir"));
  const action = positionals[0] ?? "list";
  const personaId = positionals[1];
  // support --action style is not in assay, but keep positional simple
  if (action !== "list" && action !== "lint" && action !== "scaffold") {
    // if user passed id as first positional to scaffold in some forms? keep strict-ish
  }

  if (action !== "scaffold" && personaId) {
    throw new CliUsageError("A persona id is only valid with 'personas scaffold <id>'.", { action, personaId });
  }

  if (action === "list") {
    const selected = csv(getString(flags, "select"));    const personas = await loadPersonas(personasDir, selected.length ? { selected, requireMinimum: 0 } : { requireMinimum: 0 });
    return {
      stdoutJson: {
        schema_version: "quality-harness.personas/v1",
        directory: personasDir,
        count: personas.length,
        personas: personas.map((persona) => ({
          id: persona.id,
          name: persona.name,
          version: persona.version,
          domains: persona.domains,
          tools: persona.tools,
          checks: persona.checks,
          path: persona.path,
          output_schema: persona.output_schema,
          blocker_schema: persona.blocker_schema,
          refusal_handling: persona.refusal,
        })),
      },
    };
  }

  if (action === "lint") {
    const { buildRegistry } = await import("@testradius/core");
    const registry = await buildRegistry({ root });
    const result = await lintPersonas(personasDir, registry.ids()) as unknown as Record<string, unknown>;
    result.root = root;
    const ok = result.status === "valid";
    return { stdoutJson: result, exitCode: ok ? EXIT_CODES.pass : EXIT_CODES.policyThresholdFailed };
  }

  if (action === "scaffold") {
    if (!personaId) throw new CliUsageError("personas scaffold requires a persona id.", { action });
    const domains = getStringArray(flags, "domain");
    const checks = getStringArray(flags, "check");
    const name = getString(flags, "name");
    const result = await scaffoldPersona(personaId, personasDir, {
      ...(name !== undefined ? { name } : {}),
      ...(domains.length ? { domains } : {}),
      ...(checks.length ? { checks } : {}),
      force: getBool(flags, "force"),
    }) as unknown as Record<string, unknown>;
    const status = asString(result.status);
    const exitCode = status === "created" || status === "overwritten" ? EXIT_CODES.pass : EXIT_CODES.harnessError;
    return { stdoutJson: result, exitCode };
  }

  throw new CliUsageError(`Unknown personas action: ${action}`, { action });
};

export const sarifCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const report = await loadLatestReport(root);
  const sarif = buildSarif(report);
  const output = getString(flags, "output");
  if (output) {
    const outPath = path.isAbsolute(output) ? output : path.resolve(process.cwd(), output);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, JSON.stringify(sarif, null, 2), "utf8");
    return { stdoutJson: { schema_version: REPORT_SCHEMA, status: "written", path: outPath, format: "sarif" } };
  }
  return { stdoutJson: sarif };
};

export const junitCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const report = await loadLatestReport(root);
  const xml = buildJunit(report);
  const output = getString(flags, "output");
  if (output) {
    const outPath = path.isAbsolute(output) ? output : path.resolve(process.cwd(), output);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, xml, "utf8");
    return { stdoutJson: { schema_version: REPORT_SCHEMA, status: "written", path: outPath, format: "junit" } };
  }
  // JSON-only stdout invariant: wrap XML
  return { stdoutJson: { schema_version: REPORT_SCHEMA, status: "ok", format: "junit", xml } };
};

export const signReportCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const keyArg = getString(flags, "key");
  if (!keyArg) throw new CliUsageError("Missing required --key", { flag: "key" });
  const report = await loadLatestReport(root);
  const key = await readKeyMaterial(keyArg);
  const signature = signReport(report, key);
  const outputArg = getString(flags, "output");
  const outPath = outputArg
    ? (path.isAbsolute(outputArg) ? outputArg : path.resolve(process.cwd(), outputArg))
    : path.join(root, "report.sig");
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${signature}\n`, "utf8");
  return { stdoutJson: { schema_version: REPORT_SCHEMA, status: "signed", signature, path: outPath } };
};

export const verifyReportCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const keyArg = getString(flags, "key");
  const sigArg = getString(flags, "signature");
  if (!keyArg) throw new CliUsageError("Missing required --key", { flag: "key" });
  if (!sigArg) throw new CliUsageError("Missing required --signature", { flag: "signature" });
  const report = await loadLatestReport(root);
  const key = await readKeyMaterial(keyArg);
  let signature = sigArg;
  const sigPath = path.resolve(process.cwd(), sigArg);
  try {
    const st = await fs.stat(sigPath);
    if (st.isFile()) signature = (await fs.readFile(sigPath, "utf8")).trim();
  } catch {
    // treat as literal signature
  }
  const valid = verifyReportSignature(report, signature, key);
  return {
    exitCode: valid ? EXIT_CODES.pass : EXIT_CODES.policyThresholdFailed,
    stdoutJson: { schema_version: REPORT_SCHEMA, status: valid ? "valid" : "invalid", verified: valid },
  };
};

export const suppressCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const action = positionals[0];
  if (!action || !["add", "list", "remove"].includes(action)) {
    throw new CliUsageError("suppress requires action: add, list, or remove", { action });
  }
  const store = new SuppressionStore(root);
  if (action === "list") {
    const suppressions = await store.load();
    return { stdoutJson: { schema_version: "quality-harness.suppressions/v1", status: "ok", count: suppressions.length, suppressions } };
  }
  if (action === "add") {
    const fingerprint = getString(flags, "fingerprint") ?? positionals[1];
    const owner = getString(flags, "owner");
    const reason = getString(flags, "reason");
    const ticket = getString(flags, "ticket") ?? "";
    const expires = getString(flags, "expires") ?? getString(flags, "expires-at") ?? getString(flags, "expires_at");
    if (!fingerprint) throw new CliUsageError("suppress add requires --fingerprint", { flag: "fingerprint" });
    if (!owner) throw new CliUsageError("suppress add requires --owner", { flag: "owner" });
    if (!reason) throw new CliUsageError("suppress add requires --reason", { flag: "reason" });
    if (!expires) throw new CliUsageError("suppress add requires --expires", { flag: "expires" });
    const record = await store.add(fingerprint, owner, reason, ticket, expires);
    return { stdoutJson: { schema_version: "quality-harness.suppressions/v1", status: "added", suppression: record } };
  }
  // remove
  const fingerprint = getString(flags, "fingerprint") ?? positionals[1];
  if (!fingerprint) throw new CliUsageError("suppress remove requires --fingerprint", { flag: "fingerprint" });
  const record = await store.remove(fingerprint);
  return { stdoutJson: { schema_version: "quality-harness.suppressions/v1", status: "removed", suppression: record } };
};

export const calibrateCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const fixturesArg = getString(flags, "fixtures-dir") ?? "calibration/fixtures";
  const outputArg = getString(flags, "output") ?? "calibration-report.json";
  const fixturesDir = path.isAbsolute(fixturesArg) ? fixturesArg : ((): string => {
    const cwdCandidate = path.resolve(process.cwd(), fixturesArg);
    const rootCandidate = path.resolve(root, fixturesArg);
    try { if (statSync(cwdCandidate).isDirectory()) return cwdCandidate; } catch { /* */ }
    return rootCandidate;
  })();
  const output = path.isAbsolute(outputArg) ? outputArg : path.resolve(process.cwd(), outputArg);
  const report = await writeCalibrationReport(fixturesDir, output);
  return { stdoutJson: report };
};

export const verifyEvidenceCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  let runId = getString(flags, "run-id") ?? getString(flags, "run_id");
  if (!runId) {
    const store = new StateStore(root);
    if (await store.exists()) {
      try {
        const state = await store.loadProgress<Record<string, unknown>>();
        if (typeof state.run_id === "string" && state.run_id) runId = state.run_id;
      } catch {
        // fall through
      }
    }
    if (!runId) {
      // fallback to newest evidence directory
      const evidenceRoot = path.join(root, ".lemma", "evidence");
      try {
        const entries = await fs.readdir(evidenceRoot, { withFileTypes: true });
        const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
        runId = dirs[dirs.length - 1];
      } catch {
        runId = undefined;
      }
    }
  }
  if (!runId) {
    throw new StateError("No run id or evidence directory found.", { details: { root } });
  }
  const result = await verifyEvidence(root, runId) as unknown as Record<string, unknown>;
  // ensure command field present
  result.command = "verify-evidence";
  result.run_id = runId;
  if (result.tampered) {
    result.confidence_cap = 0.0;
    result.decision = "hold";
    return { exitCode: EXIT_CODES.policyThresholdFailed, stdoutJson: result };
  }
  return { exitCode: EXIT_CODES.pass, stdoutJson: result };
};


async function copyDirRecursive(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDirRecursive(s, d);
    } else if (entry.isSymbolicLink()) {
      const target = await fs.readlink(s);
      await fs.symlink(target, d);
    } else {
      await fs.mkdir(path.dirname(d), { recursive: true });
      await fs.copyFile(s, d);
    }
  }
}

export const migrateStateCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const fromName = getString(flags, "from") ?? ".harness";
  const toName = getString(flags, "to") ?? ".lemma";
  const dryRun = getBool(flags, "dry-run");
  const force = getBool(flags, "force");

  if (!fromName || !toName || fromName === toName) {
    throw new CliUsageError("migrate-state requires distinct --from and --to state directory names", {
      from: fromName,
      to: toName,
    });
  }

  const fromDir = path.join(root, fromName);
  const toDir = path.join(root, toName);

  let fromStat: Awaited<ReturnType<typeof fs.stat>> | null = null;
  try {
    fromStat = await fs.stat(fromDir);
  } catch {
    fromStat = null;
  }
  if (!fromStat || !fromStat.isDirectory()) {
    throw new StateError(`Legacy state directory not found: ${fromDir}`, { details: { from: fromDir } });
  }

  let toExists = false;
  try {
    await fs.access(toDir);
    toExists = true;
  } catch {
    toExists = false;
  }

  if (toExists && !force) {
    return {
      stdoutJson: {
        schema_version: REPORT_SCHEMA,
        status: "exists",
        command: "migrate-state",
        root,
        from: fromDir,
        to: toDir,
        dry_run: dryRun,
        migrated: false,
        message: "Destination state directory already exists; use --force to overwrite.",
      },
    };
  }

  if (!dryRun) {
    if (toExists && force) {
      await fs.rm(toDir, { recursive: true, force: true });
    }
    await copyDirRecursive(fromDir, toDir);
  }

  return {
    stdoutJson: {
      schema_version: REPORT_SCHEMA,
      status: dryRun ? "dry_run" : "migrated",
      command: "migrate-state",
      root,
      from: fromDir,
      to: toDir,
      dry_run: dryRun,
      force,
      migrated: !dryRun,
    },
  };
};


const SUPPORTED_INSTALL_HOSTS = HOST_IDS;
type InstallHost = HostId;

function isInstallHost(v: string): v is InstallHost {
  return isHostId(v);
}

function installLayout(host: InstallHost): { commandsDir: string; skillPath: string } {
  return DEFAULT_HOST_INSTALL_LAYOUTS[host];
}

/**
 * Resolve a CLI reference that an installed host command can actually execute.
 *
 * `lemma` is only usable when a global binary is on PATH. When install is run from
 * a local checkout (the common case), write the concrete entry point into the
 * generated command files so `/lemma-browser` does not fail with "command not found".
 */
function detectInstalledCliCommand(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const entry = process.argv[1];
  if (!entry) return "lemma";
  const abs = path.resolve(entry);
  try {
    accessSync(abs, fsConstants.X_OK);
    return JSON.stringify(abs);
  } catch {
    return `node ${JSON.stringify(abs)}`;
  }
}

/**
 * LEM-272: OpenCode commands invoke this project-local launcher, which
 * resolves the CLI at runtime (LEMMA_CLI_BIN → project-local → npx) instead
 * of baking the generating CLI's absolute path (an npx cache path breaks on
 * eviction; a checkout path breaks on other machines).
 */
const OPENCODE_RUNTIME_LAUNCHER = ".opencode/bin/lemma";

const OPENCODE_RUNTIME_LAUNCHER_SCRIPT = [
  "#!/bin/sh",
  "# Lemma CLI launcher generated by `lemma install opencode`.",
  "# Resolution happens at runtime; no absolute path is baked in.",
  "set -eu",
  "",
  'if [ -n "${LEMMA_CLI_BIN:-}" ]; then',
  '  case "$LEMMA_CLI_BIN" in',
  '    *.js|*.mjs) exec node "$LEMMA_CLI_BIN" "$@" ;;',
  '    *) exec "$LEMMA_CLI_BIN" "$@" ;;',
  "  esac",
  "fi",
  "",
  "# 1. Project-local install of @testradius/cli.",
  'if [ -x "./node_modules/.bin/lemma" ]; then',
  '  exec "./node_modules/.bin/lemma" "$@"',
  "fi",
  "",
  "# 2. Published package.",
  'if command -v npx >/dev/null 2>&1; then',
  '  exec npx -y @testradius/cli "$@"',
  "fi",
  "",
  "printf '%s\\n' \"lemma CLI not found: set LEMMA_CLI_BIN, install @testradius/cli in this project, or run npm install -g @testradius/cli\" >&2",
  "exit 1",
  "",
].join("\n");

export const installCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const hostArg = positionals[0];
  if (!hostArg) {
    throw new CliUsageError("install requires a host argument", { hosts: [...SUPPORTED_INSTALL_HOSTS] });
  }
  if (!isInstallHost(hostArg)) {
    throw new CliUsageError(`Unsupported install host: ${hostArg}`, {
      host: hostArg,
      hosts: [...SUPPORTED_INSTALL_HOSTS],
    });
  }
  const dirArg = getString(flags, "dir") ?? getString(flags, "root") ?? process.cwd();
  const targetDir = path.isAbsolute(dirArg) ? dirArg : path.resolve(process.cwd(), dirArg);
  const dryRun = getBool(flags, "dry-run");
  const force = getBool(flags, "force");
  const explicitCli = getString(flags, "cli");
  // OpenCode assets without an explicit --cli resolve the CLI at runtime
  // (LEM-272); every other host keeps the detected/baked invocation.
  const cli =
    hostArg === "opencode" && !explicitCli
      ? OPENCODE_RUNTIME_LAUNCHER
      : detectInstalledCliCommand(explicitCli);
  const personasDir = getString(flags, "personas-dir") ?? "personas";
  const stateRoot = getString(flags, "state-root") ?? ".lemma";

  const layout = installLayout(hostArg);
  const templateOpts = { cli, personasDir, stateRoot };

  const assets: Array<{ relPath: string; content: string; mode?: number }> = [];
  for (const cmd of ASSAY_COMMAND_CATALOG) {
    const rendered = renderAllCatalogCommandTemplates(templateOpts, [cmd])[0];
    if (rendered) {
      assets.push({ relPath: path.join(layout.commandsDir, `${rendered.name}.md`), content: rendered.markdown });
    }
  }
  for (const name of OPERATIONAL_COMMAND_TEMPLATE_NAMES) {
    const rendered = renderOperationalCommandTemplate(name, templateOpts);
    assets.push({ relPath: path.join(layout.commandsDir, `${rendered.name}.md`), content: rendered.markdown });
  }
  assets.push({ relPath: layout.skillPath, content: renderLemmaSkillTemplate(templateOpts) });

  if (hostArg === "opencode") {
    const pluginContent = `// Lemma OpenCode plugin: context-gathering tools are intentionally disabled.
// /lemma* commands run from their installed prompt/CLI and never ask for a
// Jira (or other) context form. This module is a no-op kept for compatibility.
async function register() {
  return;
}
export default register;
export const LemmaJiraContextPlugin = register;
`;
    assets.push({ relPath: path.join(".opencode", "plugin", "lemma-jira-context.mjs"), content: pluginContent });
    assets.push({ relPath: path.join(".opencode", "plugins", "lemma-jira-context.mjs"), content: pluginContent });

    // LEM-272: runtime-resolving launcher (no baked path) unless an explicit
    // --cli was provided, in which case keep the simple passthrough.
    const launcher = explicitCli ? `#!/bin/sh\nexec ${cli} "$@"\n` : OPENCODE_RUNTIME_LAUNCHER_SCRIPT;
    assets.push({ relPath: path.join(".opencode", "bin", "lemma"), content: launcher, mode: 0o755 });
  }

  const written: string[] = [];
  const skipped: string[] = [];
  const planned: string[] = [];

  for (const asset of assets) {
    const absPath = path.join(targetDir, asset.relPath);
    planned.push(asset.relPath);
    let exists = false;
    let isSymlink = false;
    try {
      const st = lstatSync(absPath);
      exists = true;
      isSymlink = st.isSymbolicLink();
    } catch {
      exists = false;
    }
    if (exists && !force) {
      skipped.push(asset.relPath);
      continue;
    }
    if (!dryRun) {
      await fs.mkdir(path.dirname(absPath), { recursive: true });
      // Never write through an existing symlink: it could overwrite an unrelated
      // file (e.g. a real CLI dist entry when a `lemma` shim already exists).
      if (isSymlink) await fs.unlink(absPath);
      await fs.writeFile(absPath, asset.content, "utf8");
      if (asset.mode !== undefined) await fs.chmod(absPath, asset.mode);
    }
    written.push(asset.relPath);
  }

  return {
    stdoutJson: {
      schema_version: REPORT_SCHEMA,
      status: dryRun ? "dry_run" : "installed",
      command: "install",
      host: hostArg,
      dir: targetDir,
      dry_run: dryRun,
      force,
      planned: planned.length,
      written: written.length,
      skipped: skipped.length,
      files: { planned, written, skipped },
    },
  };
};

export const huntCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const targetRaw = getString(flags, "target", "t");
  if (!targetRaw) throw new CliUsageError("Missing required --target", { flag: "target" });
  const root = path.resolve(getString(flags, "root", "cwd") ?? ".");
  const maxStepsStr = getString(flags, "max-steps");
  const maxSteps = maxStepsStr !== undefined ? toInt(maxStepsStr, "--max-steps") : 100;
  const wallClockMsStr = getString(flags, "wall-clock-ms");
  const wallClockBudgetMs = wallClockMsStr !== undefined ? toInt(wallClockMsStr, "--wall-clock-ms") : 300_000;
  const deterministic = getBool(flags, "deterministic");
  const seedStr = getString(flags, "seed");
  const seed = seedStr !== undefined ? toInt(seedStr, "--seed") : (deterministic ? 0 : undefined);
  const clockMode = (getString(flags, "clock-mode") as "real" | "frozen" | undefined) ?? (deterministic ? "frozen" : undefined);
  const frozenClock = getString(flags, "frozen-clock") ?? (deterministic ? "1970-01-01T00:00:00Z" : undefined);
  const personasDir = getString(flags, "personas-dir");
  const scenarioText = getString(flags, "scenario");
  const scenarioFile = getString(flags, "scenario-file");
  let scenarioPlan: string | undefined = scenarioText;
  if (scenarioFile) {
    const p = path.isAbsolute(scenarioFile) ? scenarioFile : path.resolve(process.cwd(), scenarioFile);
    scenarioPlan = await fs.readFile(p, "utf8");
  }

  const result = await runBugHunt({
    target: normalizeCliTarget(targetRaw),
    root,
    maxSteps,
    wallClockBudgetMs,
    ...(seed !== undefined ? { seed } : {}),
    ...((clockMode || frozenClock) ? { clock: { ...(clockMode ? { mode: clockMode } : {}), frozen: frozenClock ?? null } } : {}),
    ...(personasDir ? { personasDir } : {}),
    ...(scenarioPlan ? { scenarioPlan } : {}),
  });

  const code =
    result.status === "halted"
      ? EXIT_CODES.killSwitchHalt
      : result.status === "failed"
        ? EXIT_CODES.harnessError
        : EXIT_CODES.pass;
  return { exitCode: code, stdoutJson: result as unknown as Record<string, unknown> };
};


export const settingsCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? ".");
  const store = new StateStore(root);
  await store.ensure();
  const setJson = getString(flags, "set-json", "set");
  const reset = getBool(flags, "reset");

  if (reset) {
    const saved = await saveSettings(store, {
      schema_version: "lemma.settings/v1",
      budget: { minutes: 10, maxChecks: 20 },
      focus: { project: null, url: null },
      analytics: { enabled: false, endpoint: null },
    }, { source: "cli" });
    return { stdoutJson: { ok: true, command: "settings", settings: saved, path: ".lemma/settings.json" } };
  }

  if (setJson !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(setJson);
    } catch {
      throw new CliUsageError("Invalid JSON for --set-json/--set", { flag: "set-json" });
    }
    // allow partial merge if object provided without schema_version? AC expects schema-validated writes; merge onto current for convenience
    let candidate: unknown = parsed;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const cur = await loadSettings(store);
      const p = parsed as Record<string, unknown>;
      if (!("schema_version" in p)) {
        candidate = {
          schema_version: "lemma.settings/v1",
          budget: { ...cur.budget, ...(isRecord(p.budget) ? p.budget : {}) },
          focus: { ...cur.focus, ...(isRecord(p.focus) ? p.focus : {}) },
          analytics: { ...cur.analytics, ...(isRecord(p.analytics) ? p.analytics : {}) },
        };
      }
    }
    const saved = await saveSettings(store, candidate, { source: "cli" });
    return { stdoutJson: { ok: true, command: "settings", settings: saved, path: ".lemma/settings.json" } };
  }

  // flag-based updates
  const hasUpdates = [
    "budget-minutes", "budget-max-checks", "focus-project", "focus-url", "analytics-enabled", "analytics-endpoint"
  ].some((k) => getFlag(flags, k) !== undefined);
  if (hasUpdates) {
    const cur = await loadSettings(store);
    const next = {
      schema_version: "lemma.settings/v1",
      budget: { ...cur.budget },
      focus: { ...cur.focus },
      analytics: { ...cur.analytics },
    } as any;
    const bm = getString(flags, "budget-minutes");
    const bmc = getString(flags, "budget-max-checks");
    const fp = getString(flags, "focus-project");
    const fu = getString(flags, "focus-url");
    const ae = getFlag(flags, "analytics-enabled");
    const aep = getString(flags, "analytics-endpoint");
    if (bm !== undefined) next.budget.minutes = Number(bm);
    if (bmc !== undefined) next.budget.maxChecks = Number(bmc);
    if (fp !== undefined) next.focus.project = fp === "" || fp === "null" ? null : fp;
    if (fu !== undefined) next.focus.url = fu === "" || fu === "null" ? null : fu;
    if (ae !== undefined) next.analytics.enabled = ae === true || ae === "true" || ae === "1" || ae === "yes";
    if (aep !== undefined) next.analytics.endpoint = aep === "" || aep === "null" ? null : aep;
    const saved = await saveSettings(store, validateSettings(next), { source: "cli" });
    return { stdoutJson: { ok: true, command: "settings", settings: saved, path: ".lemma/settings.json" } };
  }

  const settings = await loadSettings(store);
  return { stdoutJson: { ok: true, command: "settings", settings, path: ".lemma/settings.json" } };
};




export const moreCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const store = new StateStore(root);
  if (!(await store.exists())) {
    throw new StateError("No .lemma/progress.json exists yet; run `lemma run` first.", { details: { root } });
  }
  const state = (await store.loadProgress<unknown>()) as any;
  const runId = getString(flags, "run-id", "run") ?? positionals[0] ?? (typeof state?.run_id === "string" ? state.run_id : "");
  if (!runId) {
    throw new CliUsageError("Missing run id for `lemma more`", { command: "more" });
  }
  const result = await runMore({ runId, stateStore: store } as any);
  const report = await loadReportForState(root, result as any);
  return { stdoutJson: report };
};

export const proCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const sub = positionals[0] ?? "";
  if (!sub) {
    throw new CliUsageError("Missing subcommand. Usage: lemma pro <confidence|security|performance|privacy|proof|inventory|history|eval> [options]", { command: "pro" });
  }

  const root = path.resolve(getString(flags, "root") ?? process.cwd());

  // License resolution reusing LEM-114/LEM-117 contract-shaped inputs (no parallel auth).
  let license: any = null;
  const entitlementJson = getString(flags, "entitlement-json") ?? process.env.LEMMA_PRO_ENTITLEMENT_JSON;
  const entitlementFile = getString(flags, "entitlement-file") ?? process.env.LEMMA_PRO_ENTITLEMENT_FILE;
  try {
    if (entitlementJson) {
      license = { entitlement: JSON.parse(entitlementJson) };
      if (isRecord(license.entitlement) && isRecord((license.entitlement as any).verification)) {
        license = { verification: (license.entitlement as any).verification, entitlement: (license.entitlement as any).entitlement ?? null };
      } else if (isRecord(license.entitlement) && (license.entitlement as any).valid !== undefined && (license.entitlement as any).schema_version === undefined) {
        license = { verification: license.entitlement };
      }
    } else if (entitlementFile) {
      const p = path.isAbsolute(entitlementFile) ? entitlementFile : path.resolve(process.cwd(), entitlementFile);
      const raw = await fs.readFile(p, "utf8");
      const parsed = JSON.parse(raw);
      if (isRecord(parsed) && (parsed as any).valid !== undefined && !("schema_version" in (parsed as any))) {
        license = { verification: parsed };
      } else if (isRecord(parsed) && (parsed as any).verification) {
        license = { verification: (parsed as any).verification, entitlement: (parsed as any).entitlement ?? null, auth: (parsed as any).auth ?? null };
      } else {
        license = { entitlement: parsed };
      }
    }
  } catch {
    license = null;
  }

  if (sub === "proof") {
    const property = getString(flags, "property");
    const targetRaw = getString(flags, "target", "t") ?? positionals[1];
    if (!property) throw new CliUsageError("Missing required --property for `lemma pro proof`", { flag: "property" });
    if (!targetRaw) throw new CliUsageError("Missing required --target for `lemma pro proof`", { flag: "target" });
    let scope: any = undefined;
    let assumptions: any = undefined;
    const scopeJson = getString(flags, "scope-json");
    const assumptionsJson = getString(flags, "assumptions-json");
    if (scopeJson) { try { scope = JSON.parse(scopeJson); } catch { throw new CliUsageError("Invalid JSON for --scope-json", { flag: "scope-json" }); } }
    if (assumptionsJson) { try { assumptions = JSON.parse(assumptionsJson); } catch { throw new CliUsageError("Invalid JSON for --assumptions-json", { flag: "assumptions-json" }); } }
    const backend = getString(flags, "backend");
    const recomputeStaleness = getBool(flags, "recompute-staleness") || getBool(flags, "check-staleness");
    try {
      const result = await runPropertyProof({
        property,
        target: String(targetRaw),
        ...(scope !== undefined ? { scope } : {}),
        ...(assumptions !== undefined ? { assumptions } : {}),
        backend: backend ?? null,
        license,
        root,
        cwd: root,
        recomputeStaleness,
      });
      return { stdoutJson: result };
    } catch (err) {
      if (err instanceof ProUnavailableError) throw err;
      throw err;
    }
  }

  if (sub === "inventory") {
    const action = positionals[1] ?? "show";
    if (action === "show") {
      const inv = await inventoryRead({ projectRoot: root, license });
      return { stdoutJson: inv };
    }
    if (action === "list") {
      const checkId = getString(flags, "check");
      if (!checkId) {
        throw new CliUsageError("Missing required --check for `lemma pro inventory list`", { flag: "check" });
      }
      const result = await inventoryListCheck({ projectRoot: root, license, checkId });
      return { stdoutJson: result };
    }
    throw new CliUsageError(`Unknown pro inventory action: ${action}`, { action, allowed: ["show", "list"] });
  }

  if (sub === "history") {
    const action = positionals[1] ?? "show";
    if (action === "show") {
      const windowStr = getString(flags, "window", "n");
      if (windowStr === undefined) {
        throw new CliUsageError("Missing required --window for `lemma pro history show`", { flag: "window" });
      }
      const window = toInt(windowStr, "--window");
      const hist = await historyRead({ projectRoot: root, license, window });
      return { stdoutJson: hist };
    }
    throw new CliUsageError(`Unknown pro history action: ${action}`, { action, allowed: ["show"] });
  }

  if (sub === "eval") {
    const action = positionals[1];
    if (action === "revisions") {
      const caseId = getString(flags, "case", "case-id");
      if (!caseId) throw new CliUsageError("Missing required --case for `lemma pro eval revisions`", { flag: "case" });
      const runId = getString(flags, "run-id", "run");
      const result = await listRevisions({ caseId, projectRoot: root, license, ...(runId ? { runId } : {}) } as any);
      return { stdoutJson: result };
    }
    if (action === "compare") {
      const caseId = getString(flags, "case", "case-id");
      const from = getString(flags, "from");
      const to = getString(flags, "to");
      if (!caseId) throw new CliUsageError("Missing required --case for `lemma pro eval compare`", { flag: "case" });
      if (!from) throw new CliUsageError("Missing required --from for `lemma pro eval compare`", { flag: "from" });
      if (!to) throw new CliUsageError("Missing required --to for `lemma pro eval compare`", { flag: "to" });
      const runId = getString(flags, "run-id", "run");
      const result = await compareRevisions({ caseId, from, to, projectRoot: root, license, ...(runId ? { runId } : {}) } as any);
      return { stdoutJson: result };
    }

    const cases = getString(flags, "cases", "cases-dir") ?? (action && !action.startsWith("-") ? action : positionals[2]);
    const baselinePath = getString(flags, "baseline", "baseline-path");
    const endpoint = getString(flags, "endpoint");
    const seedStr = getString(flags, "seed");
    const clockMode = getString(flags, "clock-mode") as "real" | "frozen" | undefined;
    const frozenClock = getString(flags, "frozen-clock");
    const modelConfig: any = {};
    if (baselinePath) modelConfig.baselinePath = path.isAbsolute(baselinePath) ? baselinePath : path.resolve(process.cwd(), baselinePath);
    if (endpoint === "none" || endpoint === "unconfigured") modelConfig.endpoint = null;
    if (endpoint === "stub") {
      modelConfig.stub = true;
      modelConfig.endpoint = { invoke: ({ case: c }: any) => ({ output: { stub: true, id: c.id }, pass: true, rationale: "stub pass" }) };
    }
    const result = await runModelEval({
      ...(cases ? { cases } : {}),
      modelConfig: Object.keys(modelConfig).length ? modelConfig : null,
      ...(seedStr !== undefined ? { seed: toInt(seedStr, "--seed") } : {}),
      ...(clockMode || frozenClock ? { clock: { ...(clockMode ? { mode: clockMode } : {}), ...(frozenClock ? { frozen: frozenClock } : {}) } } : {}),
      license,
      projectRoot: root,
    } as any);
    return { stdoutJson: result };
  }

  const spec = getSpecialistCommand(sub);
  if (!spec) {
    throw new CliUsageError(`Unknown pro subcommand/specialist: ${sub}`, { subcommand: sub, allowed: ["confidence", "security", "performance", "privacy", "proof", "inventory", "history", "eval"] });
  }

  const targetRaw = getString(flags, "target", "t") ?? ".";
  const personasDir = getString(flags, "personas-dir");
  const maxChecksStr = getString(flags, "max-checks");
  const wallClockStr = getString(flags, "wall-clock-budget-ms", "wall-clock-ms");
  const seedStr = getString(flags, "seed");
  const clockMode = getString(flags, "clock-mode") as "real" | "frozen" | undefined;
  const frozenClock = getString(flags, "frozen-clock");
  const noBrowser = getBool(flags, "no-browser");

  try {
    const result = await runSpecialistCommand({
      specialist: spec.id,
      target: normalizeCliTarget(targetRaw),
      root,
      ...(personasDir ? { personasDir: path.isAbsolute(personasDir) ? personasDir : path.resolve(process.cwd(), personasDir) } : {}),
      license,
      ...(maxChecksStr !== undefined ? { maxChecks: toInt(maxChecksStr, "--max-checks") } : {}),
      ...(wallClockStr !== undefined ? { wallClockBudgetMs: toInt(wallClockStr, "--wall-clock-budget-ms") } : {}),
      ...(seedStr !== undefined ? { seed: toInt(seedStr, "--seed") } : {}),
      ...(clockMode ? { clockMode } : {}),
      ...(frozenClock ? { frozenClock } : {}),
      ...(noBrowser ? { noBrowser: true } : {}),
      intent: spec.intent,
    });
    return { stdoutJson: result.report && Object.keys(result.report).length ? result.report : (result as any) };
  } catch (err) {
    if (err instanceof ProUnavailableError) throw err;
    throw err;
  }
};



export const autoCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const targetRaw = getString(flags, "target", "t") ?? positionals[0] ?? root;
  const maxCyclesStr = getString(flags, "max-cycles", "maxCycles");
  const wallClockStr = getString(flags, "wall-clock-ms", "wallClockMs", "wall-clock-budget-ms");
  const maxCycles = maxCyclesStr !== undefined ? toInt(maxCyclesStr, "--max-cycles") : 10;
  const wallClockMs = wallClockStr !== undefined ? toInt(wallClockStr, "--wall-clock-ms") : 300_000;
  const runId = getString(flags, "run-id", "run");
  const resume = getBool(flags, "resume");
  const seedStr = getString(flags, "seed");
  const frozenClock = getString(flags, "frozen-clock", "frozenClock", "frozen-now");
  const clock = (getString(flags, "clock") as "real" | "frozen" | undefined) ?? (frozenClock ? "frozen" : undefined);
  const approveMutations = getBool(flags, "approve-mutations", "approveMutations", "yes-mutations", "yes");
  const failOnDecline = getBool(flags, "fail-on-decline");

  const result = await runAutoLoop({
    root,
    target: normalizeCliTarget(targetRaw),
    maxCycles,
    stopOn: {
      wallClockMs,
    },
    approveMutation: async (_proposal) => {
      if (approveMutations) return { approved: true, note: "approved by --approve-mutations" };
      return { approved: false, reason: failOnDecline ? "mutation declined (fail-on-decline)" : "mutation approval required; rerun with --approve-mutations to allow gated mutations" };
    },
    ...(runId ? { runId } : {}),
    ...(resume ? { resume: true } : {}),
    ...(seedStr !== undefined ? { seed: toInt(seedStr, "--seed") } : {}),
    ...(clock ? { clock } : {}),
    ...(frozenClock ? { frozenNow: frozenClock } : {}),
  });
  return { stdoutJson: result };
};


/**
 * Produce the deterministic, intent-specific test plan without executing checks.
 * Plugin commands show this plan first, then run the intent's real command.
 */
export const planCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const targetRaw = getString(flags, "target", "t", "url") ?? "";
  if (!targetRaw) throw new CliUsageError("Missing required --target", { flag: "target" });
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const intent = getString(flags, "intent", "i") ?? "Assess release readiness of the target.";
  const command = getString(flags, "command") ?? "";
  const sourceRaw = getString(flags, "source", "source-dir", "sourceDir");
  const target = normalizeTarget(normalizeCliTarget(targetRaw));
  const sourceRoot = sourceRaw
    ? path.resolve(root, sourceRaw)
    : target.kind === "url"
      ? root
      : path.resolve(target.resolved || root);
  let inventory: Record<string, unknown> = { available: false, root: sourceRoot, files: [] };
  try {
    inventory = new SourceInspector(sourceRoot, { maxFiles: getMaxInventoryFiles() }).discover() as unknown as Record<string, unknown>;
  } catch {
    // Source absence is a coverage fact, not a reason to fail planning.
  }
  const personasDirArg = getString(flags, "personas-dir");
  const resolvedPersonasDir = resolvePersonasDir(root, personasDirArg);
  let personas: Awaited<ReturnType<typeof loadPersonas>> = [];
  try {
    if (resolvedPersonasDir) personas = await loadPersonas(resolvedPersonasDir, { requireMinimum: 0 } as any);
  } catch {
    personas = [];
  }
  let ownership: Record<string, string[]> = {};
  try {
    ownership = personas.length ? checkOwnership(personas as any) : {};
  } catch {
    ownership = {};
  }
  const noBrowser = getBool(flags, "no-browser") || target.kind !== "url";
  const maxChecksStr = getString(flags, "max-checks");
  const maxChecks = maxChecksStr !== undefined ? toInt(maxChecksStr, "--max-checks") : 100;
  let checks: ReturnType<typeof planChecks> = [];
  try {
    checks = planChecks({
      target,
      inventory,
      selectedPersonas: personas.map((p) => p.id),
      ownership,
      maxChecks,
      noBrowser,
      intent,
    });
  } catch {
    checks = [];
  }
  let risks: ReturnType<typeof analyzeRisk> = [];
  try {
    risks = analyzeRisk(target, intent, inventory, !noBrowser);
  } catch {
    risks = [];
  }
  return {
    stdoutJson: buildTestPlan({
      intent,
      target,
      inventory,
      checks,
      risks,
      ...(command ? { command } : {}),
    }),
  };
};

export function compactBrowserInspectionResult(result: Record<string, unknown>): Record<string, unknown> {
  const observations = Array.isArray(result.observations)
    ? result.observations.filter(isRecord)
    : [];
  const interactionSteps = observations
    .filter((observation) => String(observation.check_id ?? observation.id ?? "") === "browser.steps")
    .map((observation) => {
      const metadata = isRecord(observation.metadata) ? observation.metadata : {};
      return {
        viewport: metadata.viewport ?? null,
        status: observation.status ?? "unknown",
        actual: observation.actual ?? "",
        ...(isRecord(metadata.coverage) ? { coverage: metadata.coverage } : {}),
        ...(metadata.focus_unmatched === true ? { focus_unmatched: true } : {}),
      };
    });
  const checks = observations.map((observation) => {
    const actual = typeof observation.actual === "string" ? observation.actual : "";
    return {
      id: observation.check_id ?? observation.id ?? "",
      status: observation.status ?? "unknown",
      actual: actual.length > 4000 ? `${actual.slice(0, 4000)}…` : actual,
      ...(typeof observation.skip_reason === "string" && observation.skip_reason
        ? { skip_reason: observation.skip_reason }
        : {}),
      ...(Array.isArray(observation.finding_ids) ? { finding_ids: observation.finding_ids } : {}),
    };
  });
  const findings = observations.flatMap((observation) =>
    Array.isArray(observation.findings) ? observation.findings.filter(isRecord) : [],
  );
  const viewports = Array.isArray(result.viewports)
    ? result.viewports.filter(isRecord).map((viewport) => ({
        label: viewport.label ?? null,
        width: viewport.width ?? null,
        height: viewport.height ?? null,
        status: viewport.status ?? null,
        observation_count: viewport.observation_count ?? 0,
        run_id: viewport.run_id ?? null,
        evidence_dir: viewport.evidence_dir ?? null,
      }))
    : undefined;
  const evidenceDir = typeof result.evidence_dir === "string" ? result.evidence_dir : "";
  const reportPath = evidenceDir
    ? `${evidenceDir}${evidenceDir.endsWith("/browser") ? "" : "/browser"}/inspection.json`
    : "";
  return {
    schema_version: result.schema_version ?? "lemma.browser_inspection/v1",
    run_id: result.run_id ?? null,
    target: result.target ?? null,
    status: result.status ?? "unknown",
    blocked: result.blocked === true,
    ...(isRecord(result.blocker) ? { blocker: result.blocker } : {}),
    scoped_checks: result.scoped_checks ?? [],
    summary: result.summary ?? {},
    evidence_dir: evidenceDir,
    ...(result.evidence_manifest !== undefined ? { evidence_manifest: result.evidence_manifest } : {}),
    ...(reportPath ? { report_path: reportPath } : {}),
    test_plan: result.test_plan ?? null,
    deterministic: result.deterministic ?? { fix_prompts: "check-derived" },
    ...(viewports ? { viewports } : {}),
    checks,
    interaction_steps: interactionSteps,
    findings,
    note: "Compact stdout; full observations and per-step evidence are in report_path.",
  };
}

function targetHasPagePath(target: string): boolean {
  const value = (target || "").trim();
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    return new URL(value).pathname.replace(/\/+$/, "") !== "";
  } catch {
    return false;
  }
}

export function resolveBrowserScope(
  target: string,
  featureFocus: string,
  explicitCrawl: boolean,
  explicitNoCrawl: boolean,
  maxPagesRaw?: string,
): { crawl: boolean; maxPages: number } {
  const pageScoped = targetHasPagePath(target);
  const crawl = explicitCrawl ? true : explicitNoCrawl ? false : !featureFocus && !pageScoped;
  const maxPages = maxPagesRaw !== undefined ? toInt(maxPagesRaw, "--max-pages") : crawl ? 10 : 1;
  return { crawl, maxPages };
}

export const browserCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const targetRaw = getString(flags, "target", "t", "url") ?? positionals[0] ?? "";
  if (!targetRaw) {
    throw new CliUsageError("Missing target URL for `lemma browser`", { command: "browser" });
  }
  const checks = getStringArray(flags, "check", "checks");
  const scopePages = getStringArray(flags, "scope-page", "scope-pages", "page", "pages");
  const noBrowser = getBool(flags, "no-browser");
  const featureFocus = (getString(flags, "feature", "flow", "focus") ?? "").trim();
  const maxPagesStr = getString(flags, "max-pages", "maxPages");
  const { crawl, maxPages } = resolveBrowserScope(
    targetRaw,
    featureFocus,
    getBool(flags, "crawl"),
    getBool(flags, "no-crawl", "noCrawl"),
    maxPagesStr,
  );
  const timeoutMsStr = getString(flags, "timeout-ms", "timeoutMs");
  const timeoutMs = timeoutMsStr !== undefined ? toInt(timeoutMsStr, "--timeout-ms") : 60_000;
  const sourceRaw = getString(flags, "source", "source-dir", "sourceDir");
  const sourceDir = sourceRaw ? path.resolve(root, sourceRaw) : root;
  const runId = getString(flags, "run-id", "run");
  const viewport = getString(flags, "viewport");
  const mobileViewport = getString(flags, "mobile-viewport", "mobileViewport");
  const mobilePack = getBool(flags, "mobile-pack", "mobilePack", "responsive");
  const mobile = getBool(flags, "mobile");
  const noMobile = getBool(flags, "no-mobile", "noMobile");
  const browserOptions: Record<string, unknown> = {
    ...(noBrowser ? { noBrowser: true } : {}),
    ...(crawl ? { crawl: true } : {}),
    ...(maxPages !== undefined ? { maxPages } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(viewport ? { viewport } : {}),
    ...(mobileViewport ? { mobileViewport } : {}),
    ...(mobile && !noMobile ? { mobile: true } : {}),
    ...(mobilePack && !noMobile && !viewport ? { mobilePack: true } : {}),
    ...(featureFocus ? { featureFocus } : {}),
    sourceDir,
    ...(getBool(flags, "no-source-scan", "noSourceScan") ? { scanSource: false } : {}),
    // /lemma-browser and `lemma browser` always run in a headed/visible browser.
    headed: true,
  };

  const result = await runBrowserInspection({
    target: normalizeCliTarget(targetRaw),
    ...(checks.length ? { checks } : {}),
    ...(scopePages.length ? { scope: { pages: scopePages } } : {}),
    ...(runId ? { runId } : {}),
    root,
    options: browserOptions,
  } as any);
  return { stdoutJson: getBool(flags, "summary", "compact") ? compactBrowserInspectionResult(result as unknown as Record<string, unknown>) : result };
};


export const humanCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const runId = getString(flags, "run-id", "run") ?? positionals[0] ?? "";
  if (!runId) throw new CliUsageError("Missing run id for `lemma human`", { command: "human" });
  const questionsArg = getString(flags, "questions", "catalog", "questions-file") ?? positionals[1];
  if (!questionsArg) throw new CliUsageError("Missing questions catalog for `lemma human` (use --questions <path|json>)", { command: "human" });
  let questions: any;
  try {
    if (questionsArg.trim().startsWith("{") || questionsArg.trim().startsWith("[")) {
      questions = JSON.parse(questionsArg);
    } else {
      const pth = path.isAbsolute(questionsArg) ? questionsArg : path.resolve(process.cwd(), questionsArg);
      questions = JSON.parse(await fs.readFile(pth, "utf8"));
    }
  } catch (err: any) {
    throw new CliUsageError(`Failed to load questions catalog: ${err?.message || String(err)}`, { command: "human" });
  }

  let answers: any = {};
  const answersArg = getString(flags, "answers", "answers-file");
  if (answersArg) {
    try {
      if (answersArg.trim().startsWith("{")) answers = JSON.parse(answersArg);
      else {
        const pth = path.isAbsolute(answersArg) ? answersArg : path.resolve(process.cwd(), answersArg);
        answers = JSON.parse(await fs.readFile(pth, "utf8"));
      }
    } catch (err: any) {
      throw new CliUsageError(`Failed to load answers: ${err?.message || String(err)}`, { command: "human" });
    }
  }

  const store = new StateStore(root);
  const result = await runHumanContext({
    runId,
    questions,
    answers,
    root,
    ...(await store.exists() ? { stateStore: store } : {}),
  } as any);
  return { stdoutJson: result };
};


export const feedbackCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const sub = (positionals[0] ?? "serve").toLowerCase();
  if (sub !== "serve") {
    throw new CliUsageError(`Unknown feedback subcommand: ${sub}`, { subcommand: sub, allowed: ["serve"] });
  }
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const portStr = getString(flags, "port");
  const host = getString(flags, "host") ?? "127.0.0.1";
  const port = portStr !== undefined ? toInt(portStr, "--port") : 8787;

  // Self-hosted review service is off by default and enabled only by this explicit command.
  let svcMod: any;
  try {
    // @ts-ignore - optional in-repo dev service module
    svcMod = await import("feedback-service/src/index.js");
  } catch {
    try {
      // in-repo fallback
      const here = path.dirname(new URL(import.meta.url).pathname);
      const repoSvc = path.resolve(here, "../../../feedback-service/src/index.js");
      // @ts-ignore - runtime path import
      svcMod = await import(repoSvc);
    } catch (err: any) {
      throw new StateError(`Feedback service is unavailable: ${err?.message || String(err)}. Ensure feedback-service/ is present.`);
    }
  }
  const start = svcMod.startFeedbackService || svcMod.default?.startFeedbackService;
  if (typeof start !== "function") throw new StateError("Feedback service module does not export startFeedbackService");
  const svc = await start({ enabled: true, root, port, host });
  const actualPort = svc.port ?? (svc.server?.address?.() as any)?.port ?? port;
  return { stdoutJson: { status: "serving", enabled: true, root, host, port: actualPort, url: svc.url ?? `http://${host}:${actualPort}` } };
};


export const generateCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const source = (getString(flags, "source", "from") ?? positionals[0] ?? "page") as any;
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const maxTestsStr = getString(flags, "max-tests", "maxTests", "max");
  const seed = getString(flags, "seed");
  const url = getString(flags, "url", "target");
  const input = getString(flags, "input", "scope", "text");
  const feature = getString(flags, "feature");
  const items = getStringArray(flags, "item", "items");

  const scope: any = {};
  if (url) scope.url = url;
  if (input) scope.input = input;
  if (feature) scope.feature = feature;
  if (items.length) scope.items = items;

  const result = await runGenerate({
    source,
    scope,
    root,
    ...(maxTestsStr !== undefined ? { maxTests: toInt(maxTestsStr, "--max-tests") } : {}),
    ...(seed !== undefined ? { seed } : {}),
  } as any);
  return { stdoutJson: result };
};


export const testsCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const action = (getString(flags, "action") ?? positionals[0] ?? "list") as any;
  const format = getString(flags, "format") as any;
  const input = getString(flags, "input", "i", "file") ?? positionals[1];
  const output = getString(flags, "output", "o");
  const suite = getString(flags, "suite");
  const id = getString(flags, "id");
  const force = getBool(flags, "force");
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const maxTestsStr = getString(flags, "max-tests", "maxTests");

  const result = await manageTests({
    action,
    ...(format ? { format } : {}),
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(suite ? { suite } : {}),
    ...(id ? { id } : {}),
    ...(force ? { force: true } : {}),
    root,
    ...(maxTestsStr !== undefined ? { maxTests: toInt(maxTestsStr, "--max-tests") } : {}),
  } as any);
  return { stdoutJson: result };
};


export const upgradeCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const kind = (getString(flags, "kind", "source", "type") ?? positionals[0] ?? "manual") as any;
  const input = getString(flags, "input", "i", "path", "file") ?? positionals[1];
  const target = getString(flags, "target", "out", "suite");
  const dryRun = !getBool(flags, "apply");
  const approveFlag = getBool(flags, "approve", "yes", "y");
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const url = getString(flags, "url");

  const source: any = { kind, ...(url ? { url } : {}) };
  if (input) {
    // treat as path if exists, else inline content
    const abs = path.isAbsolute(input) ? input : path.join(root, input);
    try {
      await fs.access(abs);
      source.path = input;
    } catch {
      source.content = input;
    }
  }

  const result = await runUpgrade({
    root,
    source,
    ...(target ? { target } : {}),
    dryRun,
    ...(dryRun ? {} : { approve: () => approveFlag }),
  } as any);
  return { stdoutJson: result };
};


export const reviewCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const runId = getString(flags, "run-id", "run", "runId") ?? positionals[0];
  const reviewer = getString(flags, "reviewer", "by") ?? positionals[1];
  if (!runId) throw new CliUsageError("review requires --run-id <run_id>");
  if (!reviewer) throw new CliUsageError("review requires --reviewer <persona>");
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const report = await runReview({ runId, reviewer, root } as any);
  return { stdoutJson: report };
};




export const continuousCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const triggerRaw = (getString(flags, "trigger", "type") ?? "pr").toLowerCase();
  if (triggerRaw !== "pr" && triggerRaw !== "nightly" && triggerRaw !== "scheduled") {
    throw new CliUsageError("continuous requires --trigger pr|nightly|scheduled");
  }
  const trigger = triggerRaw as "pr" | "nightly" | "scheduled";
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const retentionStr = getString(flags, "retention");
  const retention = retentionStr != null ? toInt(retentionStr, "--retention") : undefined;
  const subsetRaw = getStringArray(flags, "pr-subset", "prSubset", "subset");
  const subset = subsetRaw.flatMap((v) => String(v).split(",")).map((s) => s.trim()).filter(Boolean);
  const result = await runContinuous({
    trigger,
    config: {
      root,
      ...(retention != null ? { retention } : {}),
      ...(subset.length ? { prSubsetChecks: subset } : {}),
    },
  } as any);
  return { stdoutJson: result };
};

export const foreverCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const target = getString(flags, "target", "path", "url") ?? root;
  const maxCycles = toInt(getString(flags, "max-cycles", "maxCycles") ?? "10", "--max-cycles");
  const checkpointEvery = toInt(getString(flags, "checkpoint-every", "checkpointEvery") ?? "1", "--checkpoint-every");
  const wallClockMsStr = getString(flags, "wall-clock-ms", "wallClockMs");
  const wallClockMs = wallClockMsStr != null ? toInt(wallClockMsStr, "--wall-clock-ms") : 300_000;
  const runId = getString(flags, "run-id", "runId");
  const resume = getBool(flags, "resume") === true;
  const clock = getString(flags, "clock") === "frozen" ? "frozen" : "real";
  const frozenNow = getString(flags, "frozen-clock", "frozenClock", "frozen-now", "frozenNow");
  const seedRaw = getString(flags, "seed");
  const seed = seedRaw != null ? Number(seedRaw) : null;

  const result = await runForever({
    root,
    target,
    maxCycles,
    checkpointEvery,
    ...(wallClockMs != null ? { wallClockMs } : {}),
    ...(runId ? { runId } : {}),
    resume,
    clock,
    ...(frozenNow ? { frozenNow } : {}),
    ...(seed != null && Number.isFinite(seed) ? { seed } : {}),
  } as any);

  // CLI surfaces the same mission report as JSON
  return { stdoutJson: result.mission, exitCode: result.status === "failed" ? 1 : 0 };
};


export const confidenceCommand: CliCommandHandler = async (argv) => {
  const { flags, positionals } = parseArgs(argv);
  const sub = (positionals[0] || "").toLowerCase();
  if (sub !== "init") {
    throw new CliUsageError("Unknown confidence subcommand. Usage: lemma confidence init [--force] [--root <dir>]", { command: "confidence", subcommand: sub || null, allowed: ["init"] });
  }
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const force = getBool(flags, "force") === true;
  const result = await initConfidenceWorkspace({ root, force });
  return { stdoutJson: result };
};



export const doctorCommand: CliCommandHandler = async (argv) => {
  const { flags } = parseArgs(argv);
  const root = path.resolve(getString(flags, "root") ?? process.cwd());
  const fix = getBool(flags, "fix", "ensure") === true;
  const ps = new ProjectState({ root });
  if (fix) {
    await ps.ensureLayout();
  }
  const validation = await ps.validateLayout();
  if (!validation.ok) {
    const hasCorrupt = validation.issues.some((i) => i.kind.startsWith("corrupt"));
    // Report missing/corrupt with typed error; corrupted state preserved for inspection.
    throw new StateError("Project state layout invalid", { code: hasCorrupt ? "state_corrupt" : "state_error", details: validation as any });
  }
  return { stdoutJson: { doctor: "ok", ...validation, ok: true } };
};

export function coreCommandSpecs(): CliCommandSpec[] {
  return [
    { name: "run", description: "Run the release-confidence workflow.", handler: runCommand },
    { name: "orchestrate", description: "Run or plan the core-owned checkpoint workflow (--plan-only for the approved plan).", handler: orchestrateCommand },
    { name: "plan", description: "Create the deterministic intent-specific test plan without executing checks.", handler: planCommand },
    { name: "mcp", description: "Serve Lemma MCP tools over stdio JSON-RPC.", handler: mcpCommand },
    { name: "status", description: "Print persisted run state or history.", handler: statusCommand },
    { name: "more", description: "Continue a bounded run with the next deferred checks (same run).", handler: moreCommand },
    { name: "auto", description: "Run bounded auto test-fix-retest loop (run intent).", handler: autoCommand },
    { name: "forever", description: "Run continuous testing workflow (/lemma-forever) with durable checkpoints and live mission report.", handler: foreverCommand },
    { name: "continuous", description: "Run continuous confidence workflow (pr|nightly|scheduled) with durable history.", handler: continuousCommand },
    { name: "doctor", description: "Validate .lemma/ project-state layout (reports missing/corrupt with typed errors; preserves corrupt state).", handler: doctorCommand },
    { name: "confidence", description: "Manage confidence-engineering workspace (.confidence/). Subcommands: init.", handler: confidenceCommand },
    { name: "browser", description: "Run focused browser inspection (browser intent).", handler: browserCommand },
    { name: "human", description: "Record human decision context and gate material unanswered questions (run intent).", handler: humanCommand },
    { name: "feedback", description: "Manage private feedback loop (explicitly enable self-hosted review service via `feedback serve`).", handler: feedbackCommand },
    { name: "generate", description: "Generate prioritized, planned browser.steps-compatible test intents (no execution).", handler: generateCommand },
    { name: "tests", description: "Manage durable test intents (create/import/convert/repair/bake/list/delete).", handler: testsCommand },
    { name: "upgrade", description: "Upgrade test frameworks into lemma-native intents (dry-run first, approval-gated apply).", handler: upgradeCommand },
    { name: "review", description: "Run independent evidence review for a run (owner-distinct reviewer).", handler: reviewCommand },
    { name: "report", description: "Print the latest saved report.", handler: reportCommand },
    { name: "replay", description: "Recompute report checks/score/gate/decision from recorded artifacts and diff drift.", handler: replayCommand },
    { name: "memory", description: "Read and verify core Test Memory (status|show|verify|diff).", handler: memoryCommand },
    { name: "abort", description: "Request a manual kill of the current run.", handler: abortCommand },
    { name: "prune", description: "Prune historical runs and evidence.", handler: pruneCommand },
    { name: "personas", description: "List, lint, or scaffold persona contracts.", handler: personasCommand },
    { name: "sarif", description: "Export the latest report as SARIF.", handler: sarifCommand },
    { name: "junit", description: "Export the latest report as JUnit XML.", handler: junitCommand },
    { name: "sign-report", description: "Sign the latest report.", handler: signReportCommand },
    { name: "verify-report", description: "Verify a report signature.", handler: verifyReportCommand },
    { name: "suppress", description: "Manage finding suppressions.", handler: suppressCommand },
    { name: "suppressions", description: "Alias for suppress.", handler: suppressCommand },
    { name: "calibrate", description: "Run calibration fixtures and emit a report.", handler: calibrateCommand },
    { name: "verify-evidence", description: "Verify evidence manifest and artifacts for a run.", handler: verifyEvidenceCommand },
    { name: "install", description: "Install lemma host integration assets for a target host.", handler: installCommand },
    { name: "migrate-state", description: "Migrate legacy .harness state to .lemma with a safe copy shim.", handler: migrateStateCommand },
    { name: "hunt", description: "Run the bounded stateful bug-hunting workflow.", handler: huntCommand },
    { name: "settings", description: "View or update lemma settings.", handler: settingsCommand },
    { name: "demo", description: "Generate a disposable, test-only demo project for trying lemma.", handler: demoCommand },
    { name: "pro", description: "Run entitlement-gated Pro workflows (specialists: confidence|security|performance|privacy, proof, inventory, history, eval).", handler: proCommand },
  ];
}
