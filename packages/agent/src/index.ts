/**
 * @testradius/agent — Host-neutral agent loop and command catalog.
 *
 * LEM-086: strict-judge loop core (cap 7, allowlist, dedupe).
 * LEM-087: persisted agent state and in-session resume.
 * LEM-088: command argument builders.
 * LEM-089: 59-command catalog and intent mapping (LEM-148 extends catalog with hunt).
 * LEM-090: browser agent prompt and invariants.
 * LEM-091: context protocol and question flow.
 */

import { createHash } from "node:crypto";
import path from "node:path";

import { atomicWriteJson, ensureDir, readJsonFile } from "@testradius/core";

import { browserInvocation, browserViewportOptions, demoInvocation, rejectForbiddenModelCommandArgs, FORBIDDEN_MODEL_COMMAND_FLAGS, findForbiddenModelCommandFlags } from "./command-args.js";
import { validateDecisionBounds } from "./decision-schema.js";
import { formatHelpMessage, isSlashCommand, routeSlashCommand } from "./slash-commands.js";
import { applySummaryCitationGate, type SummaryCitationGate } from "./summary-citations.js";

export const PACKAGE_NAME = "@testradius/agent" as const;

export {
  SUBCOMMANDS,
  assayInvocation,
  lemmaInvocation,
  browserInvocation,
  browserViewportOptions,
  browserFeatureFocus,
  demoInvocation,
  extractUrl,
  isUrl,
} from "./command-args.js";
export type { Invocation } from "./command-args.js";

export { createAgentCheckpointDriver } from "./checkpoint-driver.js";
export type { AgentCheckpointDriverOptions } from "./checkpoint-driver.js";

export { createMemoryProposalPort } from "./memory-proposal.js";
export type {
  MemoryProposalPort,
  MemoryProposalPortDeps,
  MemoryProposalPortOptions,
  MemoryProposalStore,
} from "./memory-proposal.js";

export { applySummaryCitationGate, createSummaryCitationGate } from "./summary-citations.js";
export type {
  GatedSummary,
  SummaryCitationGate,
  SummaryCitationGateOptions,
} from "./summary-citations.js";

export {
  ASSAY_COMMAND_CATALOG,
  LEMMA_COMMAND_CATALOG,
  assayIntent,
  lemmaIntent,
  buildCatalogInvocation,
  getAssayCommand,
  getLemmaCommand,
  getCatalogCommandKind,
} from "./catalog.js";
export type { AssayCommand, CatalogCommandKind, CatalogInvocationResult } from "./catalog.js";

export { CONTEXT_PROTOCOL, buildBrowserAgentPrompt, shellQuote } from "./browser-agent-prompt.js";
export type { BrowserAgentPromptInput } from "./browser-agent-prompt.js";

export {
  adfToText,
  buildJiraFormFields,
  collectJiraForm,
  createHttpFormApi,
  fetchJiraIssue,
  formatJiraContext,
  getJiraFormApi,
  normalizeJiraSite,
  parseJiraTarget,
  readLocalServiceConfig,
  redactSecrets,
  registerJiraContextTool,
  sanitizeError,
  summarizeJiraIssue,
} from "./jira-context.js";
export type {
  JiraContextToolContext,
  JiraContextToolDefinition,
  JiraFormApi,
  JiraFormDetail,
  JiraFormField,
  JiraFormInfo,
  JiraFormPayload,
  JiraFormPrefill,
  JiraIssueContext,
  LocalServiceConfig,
} from "./jira-context.js";

export {
  renderAllCatalogCommandTemplates,
  renderBrowserPromptTemplateNotes,
  renderCatalogCommandTemplate,
  renderLemmaSkillTemplate,
  renderOperationalCommandTemplate,
  renderPromptTemplates,
} from "./templates.js";
export type { CommandTemplateOptions, RenderedCommandTemplate } from "./templates.js";

export interface HarnessInvocation {
  args: string[];
  env?: Record<string, string | undefined>;
  error?: string;
}

export interface AgentDeps {
  runHarness: (args: string[], env?: Record<string, string | undefined>) => Promise<string>;
  askLlm: (prompt: string) => Promise<string>;
  progress?: (message: string) => void | Promise<void>;
  sendFinal: (text: string) => Promise<void>;
  /** Discover available MCP resources (optional, host-provided). May return display strings or a raw MCP listing object. */
  listMcpResources?: () => Promise<unknown>;
  /** Ask user for in-session reply to a pending context request (interactive mode). */
  requestUserInput?: (prompt: string) => Promise<string>;
}

export const CONTEXT_SOURCES = ["jira", "slack", "github", "doc", "url", "text"] as const;
export type ContextSource = (typeof CONTEXT_SOURCES)[number];
export const CONTEXT_METHODS = ["paste", "mcp", "token"] as const;
export type ContextMethod = (typeof CONTEXT_METHODS)[number];

export type PendingContext =
  | {
      kind: "need_context";
      type?: string;
      question?: string;
      requested?: string[];
      reason?: string;
      [key: string]: unknown;
    }
  | {
      kind: "need_method";
      type: string;
      question?: string;
      requested?: string[];
      reason?: string;
      [key: string]: unknown;
    }
  | {
      // compatibility with simple pending objects
      kind?: string;
      question?: string;
      requested?: string[];
      reason?: string;
      type?: string;
      [key: string]: unknown;
    };

export interface ParsedContextReply {
  skip?: boolean;
  source?: string;
  method?: string;
  envRef?: string;
  id?: string;
  server?: string;
  text?: string;
}

export interface AgentOptions {
  goal: string;
  personasDir?: string;
  initialArgs?: string[];
  initialEnv?: Record<string, string | undefined>;
  maxIterations?: number;
  minHarnessRuns?: number;
  /** Persist/resume agent state under this root (uses <cwd>/.lemma/agent). */
  cwd?: string;
  /** Stable key for persisted state across invocations. Defaults to goal+initial args signature. */
  stateKey?: string;
  /** Session identifier stored in persisted state. */
  sessionID?: string;
  /** User reply/context text to apply when resuming a pending context request. */
  userInput?: string;
  /** Enable interactive in-session context wait when requestUserInput is available. */
  interactive?: boolean;
  /** When false, the model loop must not be invoked; deterministic run only. */
  modelInvoke?: boolean;
  /** Adapter SDK stop flag: stop agent loop after deterministic run. */
  stopAgentLoopAfterDeterministicRun?: boolean;
  /** Isolated worktree path/flag. False/unset means isolation unavailable. */
  isolatedWorktree?: boolean | string;
  /** LEM-249 core-backed citation gate for model-authored completion summaries. */
  summaryCitationGate?: SummaryCitationGate;
}

export interface AgentState {
  testPlan: string;
  executedCommands: string[];
  runSummaries: string[];
  currentReport: string;
  /** Total completed harness-execution iterations including initial run. */
  iteration: number;
  /** Total loop/consultation steps consumed (including initial run step). */
  step: number;
  pending?: PendingContext | null;
  contextLog?: string[];
  sessionID?: string;
  runIds?: string[];
  /** Explicit limitations recorded by the agent loop; never a pass. */
  limitations?: string[];
}

export interface PersistedAgentState extends AgentState {
  version: 1;
  key: string;
  goal: string;
  initialArgs?: string[];
  initialDone: boolean;
  updatedAt: string;
}

export type AgentDecision =
  | { type: "need_user_context"; test_plan?: string; need_user_context: Record<string, unknown>; reason?: string }
  | { type: "command"; test_plan?: string; command: string; reason?: string }
  | { type: "done"; test_plan?: string; summary?: string; fixes?: string[]; reason?: string }
  | { type: "invalid"; raw: string };

export const DEFAULT_MAX_ITERATIONS = 7;
export const DEFAULT_MIN_HARNESS_RUNS = 1;
export const AGENT_STATE_VERSION = 1 as const;

export const ALLOWED_COMMANDS = ["run", "report", "status", "abort", "assay-browser", "assay-demo"] as const;
export type AllowedCommand = (typeof ALLOWED_COMMANDS)[number];

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const BEARER_TOKEN = /\b(Bearer)\s+[A-Za-z0-9._~+-]+=*/gi;
const SENSITIVE_KV = /\b(authorization|cookie|token|secret|password|api[_-]?key|session|bearer)\b\s*[:=]\s*("?)([^\s,;"'\n]+)("?)/gi;

export function redactTranscriptText(value: string): string {
  return String(value || "")
    .replace(PRIVATE_KEY_BLOCK, "[REDACTED PRIVATE KEY]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED]")
    .replace(SENSITIVE_KV, (_m, key: string, q1: string, _val: string, q2: string) => `${key}=${q1}[REDACTED]${q2}`);
}

export function parseDecision(text: string): AgentDecision {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { type: "invalid", raw: text };
  try {
    const obj = JSON.parse(match[0]) as Record<string, unknown>;
    const test_plan = typeof obj.test_plan === "string" ? obj.test_plan : undefined;
    if (obj.need_user_context && typeof obj.need_user_context === "object") {
      return {
        type: "need_user_context",
        ...(test_plan !== undefined ? { test_plan } : {}),
        need_user_context: obj.need_user_context as Record<string, unknown>,
        ...(typeof obj.reason === "string" ? { reason: obj.reason } : {}),
      };
    }
    if (typeof obj.command === "string") {
      return {
        type: "command",
        ...(test_plan !== undefined ? { test_plan } : {}),
        command: obj.command.trim(),
        ...(typeof obj.reason === "string" ? { reason: obj.reason } : {}),
      };
    }
    if (obj.done === true) {
      const fixes = Array.isArray(obj.fixes) ? obj.fixes.filter((f): f is string => typeof f === "string") : [];
      return {
        type: "done",
        ...(test_plan !== undefined ? { test_plan } : {}),
        ...(typeof obj.summary === "string" ? { summary: obj.summary } : {}),
        fixes,
        ...(typeof obj.reason === "string" ? { reason: obj.reason } : {}),
      };
    }
    return { type: "invalid", raw: text };
  } catch {
    return { type: "invalid", raw: text };
  }
}

export function isAllowedCommand(command: string): boolean {
  return /^(run|browser|report|status|abort|lemma-browser|lemma-demo|assay-browser|assay-demo)\b/.test(command.trim());
}

export function commandToArgs(command: string, personasDir = "personas"): HarnessInvocation {
  const trimmed = command.trim();
  if (!trimmed) return { args: [], error: "Empty command" };

  // Single source of truth: reject model-proposed forbidden flags from raw command tokens.
  const rawTokens = trimmed.split(/\s+/).filter(Boolean);
  const rawRejection = rejectForbiddenModelCommandArgs(rawTokens);
  if (!rawRejection.ok) return { args: [], error: rawRejection.error };

  let built: HarnessInvocation;
  if (trimmed === "lemma-browser" || trimmed.startsWith("lemma-browser ")) {
    built = browserInvocation(trimmed.slice("lemma-browser".length).trim(), personasDir);
  } else if (trimmed === "assay-browser" || trimmed.startsWith("assay-browser ")) {
    built = browserInvocation(trimmed.slice("assay-browser".length).trim(), personasDir);
  } else if (trimmed === "lemma-demo" || trimmed.startsWith("lemma-demo ")) {
    built = demoInvocation(trimmed.slice("lemma-demo".length).trim(), personasDir);
  } else if (trimmed === "assay-demo" || trimmed.startsWith("assay-demo ")) {
    built = demoInvocation(trimmed.slice("assay-demo".length).trim(), personasDir);
  } else if (trimmed === "assay" || trimmed.startsWith("assay ")) {
    const rest = trimmed === "assay" ? "" : trimmed.slice("assay ".length).trim();
    const tokens = rest.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) built = { args: ["run", "--target", ".", "--no-browser", "--personas-dir", personasDir] };
    else {
      const first = tokens[0] ?? "";
      if (first === "--version" || first === "-v") built = { args: ["--version"] };
      else if (first === "help" || first === "--help" || first === "-h") built = { args: ["--help"] };
      else if (/^(run|status|report|abort|personas|verify-evidence|auth|quota|ledger|signup|billing|calibrate|sarif|junit|sign-report|verify-report|prune)$/.test(first)) {
        built = { args: tokens };
      } else {
        const urlMatch = /https?:\/\/[^\s"'`<>]+/i.exec(rest);
        const url = urlMatch ? urlMatch[0].replace(/[),.;:!?]+$/g, "") : null;
        if (url) built = { args: ["run", "--target", url, "--personas-dir", personasDir, "--intent", rest] };
        else built = { args: ["run", "--target", ".", "--no-browser", "--personas-dir", personasDir, "--intent", rest] };
      }
    }
  } else {
    built = { args: trimmed.split(/\s+/).filter(Boolean) };
  }
  return built;
}

export function commandSignature(args: string[], env?: Record<string, string | undefined>): string {
  const relevantEnv = env?.QH_SSRF_ALLOWLIST ? `|QH_SSRF_ALLOWLIST=${env.QH_SSRF_ALLOWLIST}` : "";
  return `${args.join(" ")}${relevantEnv}`;
}

export function agentStateKey(options: Pick<AgentOptions, "goal" | "initialArgs" | "stateKey">): string {
  if (options.stateKey) return options.stateKey;
  return `${options.goal}|${JSON.stringify(options.initialArgs ?? [])}`;
}

export function agentStatePath(cwd: string, key: string): string {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return path.join(cwd, ".lemma", "agent", `${hash}.json`);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export async function loadAgentState(cwd: string, key: string): Promise<PersistedAgentState | null> {
  const p = agentStatePath(cwd, key);
  try {
    const raw = await readJsonFile<unknown>(p);
    if (!isRecord(raw)) return null;
    if (raw.version !== AGENT_STATE_VERSION) return null;
    if (raw.key !== key) return null;
    if (typeof raw.goal !== "string") return null;
    const state: PersistedAgentState = {
      version: 1,
      key,
      goal: raw.goal,
      testPlan: typeof raw.testPlan === "string" ? raw.testPlan : "",
      executedCommands: asStringArray(raw.executedCommands),
      runSummaries: asStringArray(raw.runSummaries),
      currentReport: typeof raw.currentReport === "string" ? raw.currentReport : "",
      iteration: typeof raw.iteration === "number" && Number.isFinite(raw.iteration) ? raw.iteration : 0,
      step: typeof raw.step === "number" && Number.isFinite(raw.step) ? raw.step : 0,
      pending: raw.pending && isRecord(raw.pending) ? raw.pending : null,
      contextLog: asStringArray(raw.contextLog),
      runIds: asStringArray(raw.runIds),
      ...(typeof raw.sessionID === "string" ? { sessionID: raw.sessionID } : {}),
      ...(Array.isArray(raw.initialArgs) && raw.initialArgs.every((x) => typeof x === "string") ? { initialArgs: raw.initialArgs } : {}),
      initialDone: raw.initialDone === true,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    };
    return state;
  } catch {
    return null;
  }
}

function sanitizeForPersistence(state: PersistedAgentState): PersistedAgentState {
  return {
    ...state,
    currentReport: redactTranscriptText(state.currentReport),
    runSummaries: state.runSummaries.map((s) => redactTranscriptText(s)),
    contextLog: (state.contextLog ?? []).map((s) => redactTranscriptText(s)),
    pending: state.pending
      ? (JSON.parse(redactTranscriptText(JSON.stringify(state.pending))) as PendingContext | null)
      : null,
    updatedAt: new Date().toISOString(),
  };
}

export async function saveAgentState(cwd: string, state: PersistedAgentState): Promise<string> {
  const p = agentStatePath(cwd, state.key);
  await ensureDir(path.dirname(p));
  await atomicWriteJson(p, sanitizeForPersistence(state));
  return p;
}

// ---- Context protocol (LEM-091) ----

export function isContextReply(input: string): boolean {
  const raw = String(input || "");
  const lower = raw.trim().toLowerCase();
  return (
    /\[context:skip\]/i.test(raw) ||
    /\[?source\s*[:=]\s*(?:jira|slack|github|doc|url|text)\]?/i.test(raw) ||
    /\[?method\s*[:=]\s*(?:paste|mcp|token|secret-ref|secret_ref)\]?/i.test(raw) ||
    /\[(?:env|secret_ref|secret-ref|id|server|mcp_server|mcp-server)\s*:/i.test(raw) ||
    /\bskip\s+context\b/i.test(lower) ||
    /^(skip|none|no|n\/a|na)$/i.test(raw.trim())
  );
}

export function parseContextReply(input: string): ParsedContextReply {
  const raw = String(input || "");
  const lower = raw.trim().toLowerCase();
  const out: ParsedContextReply = {};
  if (/\[context:skip\]/i.test(raw) || /\bskip\s+context\b/i.test(lower) || /^(skip|none|no|n\/a|na)$/i.test(raw.trim())) out.skip = true;
  const sourceM =
    raw.match(/\[?source\s*[:=]\s*(jira|slack|github|doc|url|text)\]?/i) ||
    lower.match(/\bsource\s*[:=]\s*(jira|slack|github|doc|url|text)\b/i);
  if (sourceM?.[1]) out.source = sourceM[1].toLowerCase();
  const methodM =
    raw.match(/\[?method\s*[:=]\s*(paste|mcp|token|secret-ref|secret_ref)\]?/i) ||
    lower.match(/\bmethod\s*[:=]\s*(paste|mcp|token|secret-ref|secret_ref)\b/i);
  if (methodM?.[1]) {
    const m = methodM[1].toLowerCase();
    out.method = m === "secret-ref" || m === "secret_ref" ? "token" : m;
  }
  const envM = raw.match(/\[?(?:env|secret_ref|secret-ref)\s*:\s*([^\]\s]+)\]?/i);
  if (envM?.[1]) out.envRef = envM[1].trim();
  const idM = raw.match(/\[?id\s*:\s*([^\]\s]+)\]?/i);
  if (idM?.[1]) out.id = idM[1].trim();
  const serverM = raw.match(/\[?(?:server|mcp_server|mcp-server)\s*:\s*([^\]\s]+)\]?/i);
  if (serverM?.[1]) out.server = serverM[1].trim();
  const text = raw
    .replace(/\[(?:[^\]]*(?:context|source|method|env|secret_ref|secret-ref|id|server|mcp_server|mcp-server)\s*:[^\]]*)\]/gi, "")
    .replace(/\bsource\s*[:=]\s*(?:jira|slack|github|doc|url|text)\b/gi, "")
    .replace(/\bmethod\s*[:=]\s*(?:paste|mcp|token|secret-ref|secret_ref)\b/gi, "")
    .replace(/\bskip\s+context\b/gi, "")
    .trim();
  if (text) out.text = redactTranscriptText(text);
  return out;
}

export function formatContextRequest(pending: PendingContext, goal: string, mcpResources: string[] = []): string {
  const kind = pending.kind === "need_method" ? "need_method" : "need_context";
  const requestedType = String(pending.type || "jira").toLowerCase();
  const type = (CONTEXT_SOURCES as readonly string[]).includes(requestedType) ? requestedType : "text";
  const question = String(pending.question || "Additional context is needed before the next step.");
  const requested = Array.isArray(pending.requested) && pending.requested.length
    ? pending.requested.map((x) => `- ${String(x)}`)
    : ["- Relevant acceptance criteria, flows, expected behavior, or constraints"];
  const reason = String(pending.reason || "Current evidence is insufficient to plan precise verification.");
  const mcpSection = mcpResources.length
    ? `\n## Available MCP resources (if relevant)\n${mcpResources.map((r) => `- ${redactTranscriptText(String(r))}`).join("\n")}`
    : `\n## Available MCP resources\n- None discovered in this session.`;

  if (kind === "need_method") {
    return `## How would you like to provide ${type} context?

**Goal/intent:** ${goal}
**Source selected:** ${type}
**Why:** ${reason}

**Question:** ${question}

## Suggested details
${requested.join("\n")}
${mcpSection}

## Choose a method (reply in this chat)
1. **Plain text paste (recommended):** reply with \`[source:${type} method:paste] <paste the context here>\`
2. **Connect via MCP:** reply with \`[source:${type} method:mcp server:<name> id:<identifier>]\` (provide exact ID/URL/resource)
3. **Safely submitted API token (opt-in):** reply with \`[source:${type} method:token env:<ENV_VAR_OR_SECRET_REF> id:<identifier>]\` — do **not** paste tokens/secrets into chat.
4. **Skip this context:** reply with \`[context:skip]\``;
  }

  return `## Context requested before next step

**Goal/intent:** ${goal}
**Suggested source (priority):** ${type} (order: Jira → Slack → GitHub → Doc → URL/Text)
**Why:** ${reason}

**Question:** ${question}

## Suggested details
${requested.join("\n")}
${mcpSection}

## Your choice (reply in this chat)
1. **Skip this context:** reply with \`[context:skip]\`
2. **Provide context** (choose source: Jira/Slack/GitHub/Doc/URL/Text), e.g.:
   - \`[source:jira] <brief note>\`
   - \`[source:jira method:paste] <paste AC/story>\`
   - \`[source:slack method:mcp server:<name> id:<thread>]\`

## Method options when providing third-party context
- **Plain text paste (recommended)**, **MCP**, or **secure env/secret reference** (never paste secrets).`;
}

export interface ApplyContextResult {
  progressed: boolean;
  message?: string;
}

export function applyContextResponse(state: AgentState, input: string): ApplyContextResult {
  if (!state.pending) return { progressed: false };
  const resp = parseContextReply(input);
  const raw = String(input || "").trim();
  const pending = state.pending;
  const kind = pending.kind === "need_method" ? "need_method" : "need_context";
  if (!Array.isArray(state.contextLog)) state.contextLog = [];

  if (kind === "need_method") {
    if (resp.skip) {
      state.contextLog.push(`step ${state.step}: ${String(pending.type || "context")} context skipped by user`);
      state.pending = null;
      state.step += 1;
      return { progressed: true };
    }
    let method = resp.method;
    if (!method) {
      const lower = raw.toLowerCase();
      if (/^(paste|text)$/.test(lower)) method = "paste";
      else if (/^(mcp)$/.test(lower)) method = "mcp";
      else if (/^(token|api token)$/.test(lower)) method = "token";
      else if (resp.text || (raw && !/^\[/.test(raw))) method = "paste";
    }
    if (!method) {
      return { progressed: false, message: "Please choose a method: paste, mcp, or token (secure env ref), or reply `skip`." };
    }
    const type = String(pending.type || resp.source || "text");
    if (method === "token") {
      state.contextLog.push(`step ${state.step}: ${type} context via token/secret-ref (${resp.envRef || "env ref not provided"}${resp.id ? ", id provided" : ""})`);
    } else if (method === "mcp") {
      state.contextLog.push(`step ${state.step}: ${type} context via MCP (server=${resp.server || "?"}, id=${resp.id || "?"})${resp.text ? ` note=${redactTranscriptText(resp.text).slice(0, 200)}` : ""}`);
    } else {
      const snippet = redactTranscriptText(resp.text || raw).slice(0, 800);
      state.contextLog.push(`step ${state.step}: ${type} context via paste${snippet ? `: ${snippet}` : ""}`);
    }
    state.pending = null;
    state.step += 1;
    return { progressed: true };
  }

  // need_context
  if (resp.skip) {
    state.contextLog.push(`step ${state.step}: context skipped by user`);
    state.pending = null;
    state.step += 1;
    return { progressed: true };
  }
  const source = resp.source || String(pending.type || "text");
  const hasFreeText = !!(resp.text && !resp.method);
  if (!resp.method && hasFreeText) {
    state.contextLog.push(`step ${state.step}: ${source} context via paste: ${redactTranscriptText(resp.text || "").slice(0, 800)}`);
    state.pending = null;
    state.step += 1;
    return { progressed: true };
  }
  if (!resp.method) {
    const next: PendingContext = { kind: "need_method", type: source };
    if (typeof pending.question === "string") next.question = pending.question;
    if (Array.isArray(pending.requested)) next.requested = pending.requested;
    if (typeof pending.reason === "string") next.reason = pending.reason;
    state.pending = next;
    return { progressed: true };
  }
  // source + method provided together -> treat as method stage with source
  const next: PendingContext = { kind: "need_method", type: source };
  if (typeof pending.question === "string") next.question = pending.question;
  if (Array.isArray(pending.requested)) next.requested = pending.requested;
  if (typeof pending.reason === "string") next.reason = pending.reason;
  state.pending = next;
  return applyContextResponse(state, input);
}

function toMcpLabel(entry: unknown, prefix: "resource" | "template"): string | null {
  if (typeof entry === "string") {
    const s = redactTranscriptText(entry).trim();
    return s || null;
  }
  if (!isRecord(entry)) return null;
  const server = typeof entry.server === "string" && entry.server ? entry.server : "?";
  const name =
    (typeof entry.name === "string" && entry.name) ||
    (typeof entry.uri === "string" && entry.uri) ||
    (typeof entry.uriTemplate === "string" && entry.uriTemplate) ||
    "?";
  return `${prefix}: ${redactTranscriptText(server)}/${redactTranscriptText(name)}`;
}

/**
 * Normalize heterogeneous MCP resource listing results into bounded, redacted display strings.
 * Accepts display-string arrays or raw listing shapes (resources/resourceTemplates/templates),
 * including common nested `data` wrappers.
 */
export function normalizeMcpResourceEntries(value: unknown, limit = 30): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) {
      if (typeof item === "string") {
        const s = redactTranscriptText(item).trim();
        if (s) out.push(s);
      } else {
        const label = toMcpLabel(item, "resource");
        if (label) out.push(label);
      }
      if (out.length >= limit) return out;
    }
    return out;
  }
  if (!isRecord(value)) return [];

  const obj = value;
  const data = isRecord(obj.data) ? obj.data : undefined;
  const resourcesRaw = Array.isArray(obj.resources)
    ? obj.resources
    : data && Array.isArray(data.resources)
      ? data.resources
      : [];
  const templatesRaw = Array.isArray(obj.resourceTemplates)
    ? obj.resourceTemplates
    : Array.isArray(obj.templates)
      ? obj.templates
      : data && Array.isArray(data.resourceTemplates)
        ? data.resourceTemplates
        : data && Array.isArray(data.templates)
          ? data.templates
          : [];

  const out: string[] = [];
  for (const item of resourcesRaw) {
    const label = toMcpLabel(item, "resource");
    if (label) out.push(label);
    if (out.length >= limit) return out;
  }
  for (const item of templatesRaw) {
    const label = toMcpLabel(item, "template");
    if (label) out.push(label);
    if (out.length >= limit) return out;
  }

  // Fallback: some hosts may return a single wrapped list
  if (out.length === 0 && Array.isArray(obj.data)) return normalizeMcpResourceEntries(obj.data, limit);
  return out;
}

export async function discoverMcpResources(
  deps: Pick<AgentDeps, "listMcpResources"> | (() => Promise<unknown>) | undefined,
): Promise<string[]> {
  try {
    const fn = typeof deps === "function" ? deps : deps?.listMcpResources;
    if (!fn) return [];
    const items = await fn();
    return normalizeMcpResourceEntries(items, 30);
  } catch {
    // ignore discovery failures
  }
  return [];
}

// ---- Loop ----

function defaultInitialArgs(goal: string, personasDir: string): string[] {
  return ["run", "--target", ".", "--personas-dir", personasDir, "--intent", goal];
}

function parseHarnessJsonOutput(output: string): Record<string, unknown> | null {
  const trimmed = String(output || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    const m = trimmed.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      const parsed = JSON.parse(m[0]) as unknown;
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}

export function extractRunIds(output: string): string[] {
  const ids: string[] = [];
  const pattern = /"run_id"\s*:\s*"([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(String(output || ""))) !== null) {
    const id = match[1];
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function summarizeRunOutput(output: string): string {
  const report = parseHarnessJsonOutput(output);
  if (!report) {
    const text = redactTranscriptText(String(output || ""));
    return text.length > 1200 ? `${text.slice(0, 1200)}\n...[truncated]` : text;
  }
  const runId = typeof report.run_id === "string" ? report.run_id : "unknown";
  const status = typeof report.status === "string" ? report.status : "unknown";
  const decisionObj = isRecord(report.decision) ? report.decision : null;
  const decision =
    (decisionObj && typeof decisionObj.decision === "string" ? decisionObj.decision : undefined) ||
    (typeof report.decision === "string" ? report.decision : undefined) ||
    "n/a";
  const confidence = isRecord(report.confidence) ? report.confidence : null;
  const score = confidence && typeof confidence.score === "number" ? confidence.score : undefined;
  const coverage = confidence && typeof confidence.coverage === "number" ? confidence.coverage : undefined;

  const lines: string[] = [`Run ${runId}: status=${status}, decision=${decision}`];
  if (score !== undefined || coverage !== undefined) {
    lines.push(`  confidence=${score ?? "n/a"} coverage=${coverage ?? "n/a"}`);
  }

  const checks = Array.isArray(report.checks) ? report.checks : [];
  if (checks.length) {
    const counts: Record<string, number> = {};
    for (const c of checks) {
      const s = isRecord(c) && typeof c.status === "string" ? c.status : "unknown";
      counts[s] = (counts[s] || 0) + 1;
    }
    lines.push(`  checks=${checks.length} (${Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(", ")})`);
    for (const c of checks) {
      if (!isRecord(c)) continue;
      const id = typeof c.id === "string" ? c.id : "check";
      const st = typeof c.status === "string" ? c.status : "unknown";
      const meta = isRecord(c.metadata) ? c.metadata : null;
      const routesVal = meta?.routes ?? meta?.route ?? meta?.crawled;
      const pageCount = meta && typeof meta.page_count === "number" ? meta.page_count : undefined;
      const routeCount = Array.isArray(meta?.routes) ? meta.routes.length : routesVal ? 1 : undefined;
      const routes = routesVal ? ` routes=${pageCount ?? routeCount ?? 1}` : "";
      const evidenceCount = Array.isArray(c.evidence) ? c.evidence.length : 0;
      const ev = evidenceCount ? ` evidence=${evidenceCount}` : "";
      const skip = typeof c.skip_reason === "string" ? c.skip_reason : "";
      const lim = skip ? ` note=${redactTranscriptText(skip).slice(0, 120)}` : "";
      lines.push(`  - ${id}: ${st}${routes}${ev}${lim}`);
      if (typeof c.actual === "string" && c.actual) {
        lines.push(`    actual: ${redactTranscriptText(c.actual).slice(0, 240)}`);
      }
    }
  }

  const findings = Array.isArray(report.findings) ? report.findings : [];
  if (findings.length) {
    lines.push(`  findings=${findings.length}`);
    for (const f of findings.slice(0, 10)) {
      if (!isRecord(f)) continue;
      const sev = typeof f.severity === "string" ? f.severity : "?";
      const title = typeof f.title === "string" ? f.title : typeof f.id === "string" ? f.id : "finding";
      const checkId = typeof f.check_id === "string" ? f.check_id : "n/a";
      lines.push(`  - [${sev}] ${redactTranscriptText(title)} (${checkId})`);
    }
  }

  const evidence = isRecord(report.evidence) ? report.evidence : null;
  if (evidence && typeof evidence.directory === "string") {
    lines.push(`  evidence_dir=${redactTranscriptText(evidence.directory)}`);
  }
  if (Array.isArray(report.limitations) && report.limitations.length) {
    lines.push(
      `  limitations: ${report.limitations
        .slice(0, 5)
        .map((x) => redactTranscriptText(String(x)))
        .join(" | ")}`,
    );
  }
  return lines.join("\n");
}

export function extractTestPlanSummary(output: string): string | null {
  const report = parseHarnessJsonOutput(output);
  const plan = report?.test_plan;
  if (!isRecord(plan) || !Array.isArray(plan.scenarios)) return null;
  const title = typeof plan.title === "string" ? plan.title : "Comprehensive test plan";
  const objective = typeof plan.objective === "string" ? plan.objective : "";
  const lines = [`${title}${objective ? `\n${objective}` : ""}`];
  for (const raw of plan.scenarios) {
    if (!isRecord(raw)) continue;
    const id = typeof raw.id === "string" ? raw.id : "scenario";
    const scenarioTitle = typeof raw.title === "string" ? raw.title : id;
    const result = isRecord(raw.result) ? raw.result : null;
    const status = result && typeof result.status === "string" ? result.status : "planned";
    const evidence = result && Array.isArray(result.evidence) ? result.evidence.length : 0;
    const detail = result && typeof result.coverage_gap_reason === "string" ? result.coverage_gap_reason : "";
    lines.push(`- [${status}] ${id}: ${redactTranscriptText(scenarioTitle)} (evidence=${evidence})${detail ? ` — ${redactTranscriptText(detail)}` : ""}`);
  }
  return lines.join("\n");
}

export function buildExecutionSummary(state: AgentState): string {
  const runIds = Array.isArray(state.runIds) ? state.runIds : [];
  const runSummaries = Array.isArray(state.runSummaries) ? state.runSummaries : [];
  const contextLog = Array.isArray(state.contextLog) ? state.contextLog : [];
  const planMsg = state.testPlan ? `\n\n## Test plan\n${redactTranscriptText(state.testPlan)}` : "";
  const details = runSummaries.length
    ? `\n\n## What was executed (all runs/checks)\n${runSummaries.map((s) => redactTranscriptText(s)).join("\n\n")}`
    : "";
  const ctx = contextLog.length
    ? `\n\n## Context decisions\n${contextLog.map((c) => `- ${redactTranscriptText(c)}`).join("\n")}`
    : "";
  return `${planMsg}${details}${ctx}\n\n## Run IDs\n${runIds.join(", ") || "(none)"}`;
}

function buildPrompt(options: AgentOptions, state: AgentState, executed: Set<string>): string {
  const goal = options.goal;
  const planSection = state.testPlan ? `\nTest plan:\n${state.testPlan}\n` : "\nTest plan: (none)\n";
  const report = state.currentReport.length > 12000 ? `${state.currentReport.slice(0, 12000)}\n...[truncated]` : state.currentReport;
  const ctx = (state.contextLog ?? []).length ? `\nContext decisions:\n${(state.contextLog ?? []).map((c) => `- ${c}`).join("\n")}\n` : "";
  return `You are a strict assay judge for the quality-harness agent. Goal: ${goal}

Latest harness report:
${report || "(none)"}
${planSection}${ctx}
Executed commands so far (DO NOT repeat any of these): ${Array.from(executed).join(" || ") || "(none)"}

Rules:
- NEVER run the same test/command again. No two iterations may execute the same command/args.
- Only choose commands from the allowlist: run, report, status, abort, assay-browser, assay-demo.
- Prefer a UNIQUE command that adds evidence. Reject duplicate commands.
- Do not ask the user for context, tickets, tokens, or forms; proceed with safe evidence-backed checks and record gaps instead.
- Do not submit real forms/transactions, create accounts, brute-force, or access other tenants' data.

Allowed commands (must be unique/not previously executed): run, assay-browser, assay-demo, report, status, abort.

Output ONLY one JSON object, no markdown:
{"command":"<full NEW command>","reason":"<why this unique step adds evidence>"}
or
{"done":true,"summary":"<assessment>","fixes":["<fix>"]}`;
}

async function maybePersist(cwd: string | undefined, state: PersistedAgentState | null): Promise<void> {
  if (!cwd || !state) return;
  await saveAgentState(cwd, state);
}

async function requestContextAndMaybeWait(
  state: PersistedAgentState,
  goal: string,
  deps: AgentDeps,
  options: AgentOptions,
): Promise<boolean> {
  const sendFinal = deps.sendFinal ?? (async () => {});
  const cwd = options.cwd;
  const resources = await discoverMcpResources(deps);
  const pending = state.pending;
  if (!pending) return false;
  await sendFinal(`${formatContextRequest(pending, goal, resources)}${buildExecutionSummary(state)}`);
  await maybePersist(cwd, state);

  if (options.interactive && deps.requestUserInput) {
    while (state.pending) {
      const reply = await deps.requestUserInput("awaiting context");
      if (String(reply) === "__ASSAY_WAIT_TIMEOUT__") {
        await sendFinal("Still waiting for your reply in this chat to continue. Reply with `skip`, paste context, or a `[source:... method:...]` tag.");
        await maybePersist(cwd, state);
        return false;
      }
      const applied = applyContextResponse(state, String(reply || ""));
      await maybePersist(cwd, state);
      if (applied.message) {
        await sendFinal(applied.message);
        await maybePersist(cwd, state);
        continue;
      }
      if (applied.progressed) return true;
      if (state.pending) {
        await sendFinal(`${formatContextRequest(state.pending, goal, await discoverMcpResources(deps))}${buildExecutionSummary(state)}`);
      }
      await maybePersist(cwd, state);
    }
    return true;
  }
  return false;
}

export async function runStrictJudgeLoop(options: AgentOptions, deps: AgentDeps): Promise<AgentState> {
  const maxIterations = Math.max(1, Math.min(options.maxIterations ?? DEFAULT_MAX_ITERATIONS, DEFAULT_MAX_ITERATIONS));
  const minHarnessRuns = Math.max(1, options.minHarnessRuns ?? DEFAULT_MIN_HARNESS_RUNS);
  const personasDir = options.personasDir ?? "personas";
  const progressCb = deps.progress;
  const log = async (message: string): Promise<void> => { if (progressCb) await progressCb(message); };
  const sendFinal = deps.sendFinal ?? (async () => {});
  const key = agentStateKey(options);
  const cwd = options.cwd;
  const userInput = String(options.userInput || "");

  let persisted: PersistedAgentState | null = null;
  if (cwd) {
    const loaded = await loadAgentState(cwd, key);
    if (loaded) {
      const hasContextResponse = isContextReply(userInput) || !!userInput.trim();
      // Fresh interactive invocation without an explicit reply should not resume stale pending state.
      if (options.interactive && loaded.pending && !hasContextResponse) {
        persisted = null;
      } else {
        persisted = loaded;
        if (options.sessionID) persisted.sessionID = options.sessionID;
        if (userInput) {
          applyContextResponse(persisted, userInput);
        }
      }
    }
  }

  const initialArgs = options.initialArgs ?? persisted?.initialArgs ?? defaultInitialArgs(options.goal, personasDir);
  const state: PersistedAgentState = persisted ?? {
    version: 1,
    key,
    goal: options.goal,
    testPlan: "",
    executedCommands: [],
    runSummaries: [],
    currentReport: "",
    iteration: 0,
    step: 0,
    pending: null,
    contextLog: [],
    runIds: [],
    limitations: [],
    ...(options.sessionID ? { sessionID: options.sessionID } : {}),
    initialArgs,
    initialDone: false,
    updatedAt: new Date().toISOString(),
  };

  if (!Array.isArray(state.runIds)) state.runIds = [];
  if (!Array.isArray(state.runSummaries)) state.runSummaries = [];
  if (!Array.isArray(state.contextLog)) state.contextLog = [];
  if (!Array.isArray(state.limitations)) state.limitations = [];

  const executed = new Set<string>(state.executedCommands);
  const recordLimitation = async (limitation: string): Promise<void> => {
    const msg = String(limitation);
    if (!state.limitations) state.limitations = [];
    if (!state.limitations.includes(msg)) state.limitations.push(msg);
    await maybePersist(cwd, state);
  };
  if (options.isolatedWorktree !== true && typeof options.isolatedWorktree !== "string") {
    await recordLimitation("isolated_worktree_unavailable: behavior-gate integrity baseline is mandatory (LEM-223)");
  }

  // LEM-154: honor slash-command routing decisions in the agent loop (no fabricated execution)
  const slashGoal = String(options.goal || "").trim();
  if (isSlashCommand(slashGoal)) {
    const routed = routeSlashCommand(slashGoal);
    if (routed.decision.kind === "unknown") {
      await sendFinal(routed.message || formatHelpMessage());
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }
    const d = routed.decision;
    if (d.command === "/lemma-help" || d.intent === "manager.help") {
      await sendFinal(formatHelpMessage());
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }
    const lemmaReview = (d as any).lemma_review === true;
    if (lemmaReview) {
      try {
        const { runReview } = await import("@testradius/core");
        const runId = (d as any).review_run_id || String(state.runSummaries[state.runSummaries.length - 1] || "");
        const reviewer = (d as any).review_reviewer || "independent-reviewer";
        const result = await runReview({ runId, reviewer, root: cwd || process.cwd() } as any);
        state.runSummaries.push(`Review ${result.review_id} completed`);
        await sendFinal(`Review ${result.review_id} completed (${result.disagreements?.length || 0} contested).${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const lemmaUpgrade = (d as any).lemma_upgrade === true;
    if (lemmaUpgrade) {
      try {
        const { runUpgrade } = await import("@testradius/core");
        const result = await runUpgrade({
          root: cwd || process.cwd(),
          source: { kind: ((d as any).upgrade_kind || "manual") as any },
          dryRun: true,
        } as any);
        state.runSummaries.push(`Upgrade dry-run ${result.status}`);
        await sendFinal(`Upgrade dry-run ${result.status} (${result.counts?.planned ?? 0} planned).${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const lemmaTests = (d as any).lemma_tests === true;
    if (lemmaTests) {
      try {
        const { manageTests } = await import("@testradius/core");
        await manageTests({
          action: (d as any).tests_action || "list",
          ...((d as any).tests_format ? { format: (d as any).tests_format } : {}),
          ...((d as any).tests_suite ? { suite: (d as any).tests_suite } : {}),
          root: cwd || process.cwd(),
        } as any);
        state.runSummaries.push(`Test intents ${(d as any).tests_action || "list"} ok`);
        await sendFinal(`Test intents ${(d as any).tests_action || "list"} completed.${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const lemmaGenerate = (d as any).lemma_generate === true;
    if (lemmaGenerate) {
      try {
        const source = (d as any).generate_source || "page";
        const maxTests = (d as any).generate_max_tests;
        const url = (d as any).generate_url;
        const { runGenerate } = await import("@testradius/core");
        const result = await runGenerate({ source, root: cwd || process.cwd(), ...(url ? { scope: { url } } : {}), ...(Number.isFinite(maxTests) ? { maxTests: Number(maxTests) } : {}) } as any);
        state.runSummaries.push(`Generated ${result.counts.generated} test intent(s)`);
        await sendFinal(`Generated ${result.counts.generated} test intent(s) (${result.counts.not_generated} not generated) in ${result.output_dir}.${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const lemmaHuman = (d as any).lemma_human === true;
    if (lemmaHuman) {
      const runId = (d as any).human_run_id || (state.runIds.length ? state.runIds[state.runIds.length - 1] : "");
      try {
        if (!runId) throw new Error("Missing run id for /lemma-human.");
        const qArg = (d as any).human_questions;
        const aArg = (d as any).human_answers;
        if (!qArg) throw new Error("Missing --questions catalog for /lemma-human.");
        const fsMod = await import("node:fs/promises");
        const pathMod = await import("node:path");
        const loadJson = async (v: string) => {
          const s = String(v || "").trim();
          if (s.startsWith("{") || s.startsWith("[")) return JSON.parse(s);
          const pth = pathMod.isAbsolute(s) ? s : pathMod.resolve(cwd || process.cwd(), s);
          return JSON.parse(await fsMod.readFile(pth, "utf8"));
        };
        const questions = await loadJson(qArg);
        const answers = aArg ? await loadJson(aArg) : {};
        const { StateStore, runHumanContext } = await import("@testradius/core");
        const store = new StateStore(cwd || process.cwd());
        const result = await runHumanContext({ runId, questions, answers, root: cwd || process.cwd(), ...(await store.exists() ? { stateStore: store } : {}) } as any);
        state.runSummaries.push(`Human context ${result.decision}: ${result.run_id}`);
        await sendFinal(`Human decision context ${result.decision} for run ${result.run_id} (unanswered material: ${result.unanswered_material_question_ids.join(", ") || "none"}).${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const lemmaBrowser = (d as any).lemma_browser === true;
    if (lemmaBrowser) {
      const target = (d as any).browser_target || "";
      const checks = Array.isArray((d as any).browser_checks) ? (d as any).browser_checks : undefined;
      try {
        if (!target) throw new Error("Missing target URL for /lemma-browser.");
        const routedOptions = (d as any).browser_options;
        const options = routedOptions && typeof routedOptions === "object" && !Array.isArray(routedOptions)
          ? routedOptions as Record<string, unknown>
          : browserViewportOptions(String((d as any).raw ?? ""));
        const { runBrowserInspection } = await import("@testradius/core");
        const result = await runBrowserInspection({ target, ...(checks ? { checks } : {}), root: cwd || process.cwd(), options } as any);
        if (!state.runIds.includes(result.run_id)) state.runIds.push(result.run_id);
        state.runSummaries.push(`Browser inspection ${result.status}: ${result.run_id}`);
        await sendFinal(`Browser inspection ${result.status} for run ${result.run_id}.${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const lemmaAuto = (d as any).lemma_auto === true;
    if (lemmaAuto) {
      const runId = (d as any).auto_run_id || `auto-${Date.now()}`;
      try {
        const { runAutoLoop } = await import("@testradius/core");
        const result = await runAutoLoop({
          root: cwd || process.cwd(),
          target: { kind: "directory", resolved: cwd || process.cwd() },
          ...(Number.isFinite((d as any).auto_max_cycles) ? { maxCycles: Number((d as any).auto_max_cycles) } : {}),
          ...(runId ? { runId } : {}),
          ...(((d as any).auto_resume) ? { resume: true } : {}),
          approveMutation: async () => ({ approved: false, reason: "mutation approval required in agent session; run `lemma auto --approve-mutations` in CLI to allow gated mutations" }),
        } as any);
        if (!state.runIds.includes(result.run_id)) state.runIds.push(result.run_id);
        state.runSummaries.push(`Auto loop ${result.status}: ${result.run_id} (${result.stop_reason})`);
        await sendFinal(`Auto loop ${result.status} for run ${result.run_id} (stop: ${result.stop_reason}, cycles: ${result.cycles_completed}).${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const lemmaMore = (d as any).lemma_more === true;
    if (lemmaMore) {
      const runId = (d as any).more_run_id || (state.runIds.length ? state.runIds[state.runIds.length - 1] : undefined);
      try {
        if (!runId) throw new Error("No run id available to continue with /lemma-more.");
        const { StateStore, runMore, buildReport, EvidenceStore, RELEASE_CONFIDENCE } = await import("@testradius/core");
        const store = new StateStore(cwd || process.cwd());
        const result = await runMore({ runId, stateStore: store } as any);
        let report: any = null;
        try {
          const evidence = new EvidenceStore(cwd || process.cwd(), result.run_id);
          await evidence.init();
          let manifest: any = null;
          try { manifest = await evidence.finalize({ run_id: result.run_id }); } catch { manifest = null; }
          const summary: any = manifest && manifest.summary ? manifest.summary : evidence.summary();
          report = buildReport(result as any, RELEASE_CONFIDENCE, summary, manifest?.generated_at || "");
        } catch { /* ignore */ }
        if (!state.runIds.includes(result.run_id)) state.runIds.push(result.run_id);
        state.runSummaries.push(`Continued deferred checks: ${result.run_id}`);
        if (report) state.currentReport = JSON.stringify(report, null, 2);
        await sendFinal(`Continued deferred checks for run ${result.run_id}.${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const proModelEval = (d as any).pro_model_eval === true;
    if (proModelEval) {
      const cases = (d as any).model_eval_cases || d.parsed?.named?.["cases"] || (d.args.join(" ").trim() || undefined);
      try {
        const { runModelEval } = await import("@testradius/pro");
        const result = await runModelEval({
          ...(cases ? { cases } : {}),
          modelConfig: null,
          projectRoot: cwd || process.cwd(),
          license: null,
        } as any);
        if (!state.runIds.includes(result.run_id)) state.runIds.push(result.run_id);
        state.runSummaries.push(`Pro model eval: ${JSON.stringify({ run_id: result.run_id, summary: result.summary, endpoint_configured: result.endpoint_configured })}`);
        state.currentReport = JSON.stringify(result, null, 2);
        await sendFinal(`Pro model eval completed (${result.summary.total} case(s)).${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const proProof = (d as any).pro_proof === true;
    if (proProof) {
      const property = String((d as any).proof_property || "").trim();
      const targetArg = String((d as any).proof_target || d.parsed?.named?.["target_or_args"] || d.args.join(" ") || ".").trim() || ".";
      try {
        if (!property) throw new Error('Missing required property for proof workflow. Use /lemma-proof --property "<property>" --target "<path|url>".');
        const { runPropertyProof } = await import("@testradius/pro");
        const result = await runPropertyProof({
          property,
          target: targetArg,
          cwd: cwd || process.cwd(),
          root: cwd || process.cwd(),
          license: null,
        } as any);
        if (!state.runIds.includes(result.run_id)) state.runIds.push(result.run_id);
        state.runSummaries.push(`Pro proof: ${property}\\n${JSON.stringify({ proof_id: result.proof_id, status: result.status, run_id: result.run_id })}`);
        state.currentReport = JSON.stringify(result, null, 2);
        await sendFinal(`Pro proof ${result.status}.${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }

    const proSpecialist = (d as any).pro_specialist as string | undefined;
    if (proSpecialist) {
      const targetArg = String((d as any).pro_target || d.parsed?.named?.["target_or_args"] || d.args.join(" ") || ".").trim() || ".";
      try {
        const { runSpecialistCommand } = await import("@testradius/pro");
        const result = await runSpecialistCommand({
          specialist: proSpecialist,
          target: targetArg,
          cwd: cwd || process.cwd(),
          root: cwd || process.cwd(),
          personasDir,
          license: null,
        } as any);
        if (!state.runIds.includes(result.run_id)) state.runIds.push(result.run_id);
        state.runSummaries.push(`Pro specialist: ${proSpecialist}\n${JSON.stringify(result.report ?? { run_id: result.run_id, status: result.status })}`);
        state.currentReport = JSON.stringify(result.report ?? {}, null, 2);
        await sendFinal(`Pro ${proSpecialist} investigation complete.${buildExecutionSummary(state)}`);
      } catch (err: any) {
        const msg = err && typeof err.message === "string" ? err.message : String(err);
        await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      }
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }
    if (d.target === "dashboard") {
      const route = d.dashboard_route || "/";
      const msg = [
        `Opening ${d.command} dashboard route: ${route}`,
        "A token-protected dashboard URL is provided via the manager/host UI channel (token never shown in transcript).",
      ].join("\n");
      await sendFinal(`${msg}${buildExecutionSummary(state)}`);
      state.step = Math.max(state.step, 1);
      await maybePersist(cwd, state);
      return state;
    }
    if (d.target === "catalog" && d.catalog_intent) {
      // Map catalog slash command to a catalog assessment intent for the loop.
      const targetArg = d.parsed.named["target_or_args"] || d.args.join(" ") || ".";
      const urlLike = /^https?:\/\//i.test(targetArg);
      state.testPlan = state.testPlan || `Slash command ${d.command} routed to catalog intent: ${d.catalog_intent}`;
      options = {
        ...options,
        goal: `${d.catalog_intent}${targetArg && targetArg !== "." ? ` (${targetArg})` : ""}`,
        initialArgs: urlLike
          ? ["run", "--target", targetArg, "--personas-dir", personasDir, "--intent", d.catalog_intent]
          : ["run", "--target", targetArg || ".", ...(urlLike ? [] : ["--no-browser"]), "--personas-dir", personasDir, "--intent", d.catalog_intent],
      };
    } else if (d.target === "manager") {
      // Normalize manager slash commands into manager assessment/help goals.
      const argGoal = d.parsed.named["goal"] || d.parsed.named["action"] || d.args.join(" ");
      if (d.intent === "manager.background") {
        options = { ...options, goal: argGoal ? `Background supervisor ${argGoal}` : "Background supervisor status" };
      } else if (d.command !== "/lemma" && d.command !== "/jay") {
        options = { ...options, goal: argGoal || d.intent };
      } else {
        options = { ...options, goal: argGoal || options.goal || "lemma assessment" };
      }
    }
  }

  if (state.pending) {
    const continued = await requestContextAndMaybeWait(state, options.goal, deps, options);
    if (!continued) return state;
  }

  if (!state.initialDone) {
    const initialSig = commandSignature(initialArgs, options.initialEnv);
    if (!executed.has(initialSig)) {
      await log("Iteration 1: running initial assessment...");
      executed.add(initialSig);
      state.executedCommands = [...executed];
      const output = await deps.runHarness(initialArgs, options.initialEnv);
      state.currentReport = output;
      const deterministicPlan = extractTestPlanSummary(output);
      if (deterministicPlan && (!state.testPlan || state.testPlan.startsWith("Slash command"))) {
        state.testPlan = deterministicPlan;
      }
      for (const id of extractRunIds(output)) if (!state.runIds.includes(id)) state.runIds.push(id);
      state.runSummaries.push(`Command: ${initialArgs.join(" ")}\n${summarizeRunOutput(output)}`);
    } else {
      state.runSummaries.push(`NOTE: initial command already executed: ${initialArgs.join(" ")}`);
    }
    state.initialDone = true;
    state.iteration = Math.max(state.iteration, 1);
    state.step = Math.max(state.step, 1);
    await maybePersist(cwd, state);
  }

  const stopAfterDeterministic = options.modelInvoke === false || options.stopAgentLoopAfterDeterministicRun === true;
  if (stopAfterDeterministic) {
    await recordLimitation("model_invocation_unavailable");
    await sendFinal(`Agent stopped after deterministic run.${buildExecutionSummary(state)}`);
    await maybePersist(cwd, state);
    return state;
  }

  while (state.step < maxIterations) {
    if (state.pending) {
      const continued = await requestContextAndMaybeWait(state, options.goal, deps, options);
      if (!continued) return state;
    }

    await log(`Iteration ${state.step + 1}: consulting strict judge...`);
    const prompt = buildPrompt(options, state, executed);
    let llmText = "";
    try {
      llmText = await deps.askLlm(prompt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await log("LLM call failed; stopping.");
      await recordLimitation(`llm_failure: ${msg}`);
      state.step += 1;
      await maybePersist(cwd, state);
      break;
    }
    const rawMatch = llmText.match(/\{[\s\S]*\}/);
    let rawObj: Record<string, unknown> | null = null;
    if (rawMatch) {
      try { rawObj = JSON.parse(rawMatch[0]) as Record<string, unknown>; } catch { rawObj = null; }
    }
    if (rawObj) {
      const bounds = validateDecisionBounds(rawObj, executed);
      if (!bounds.ok) {
        const reason = bounds.errors.join(", ");
        if (bounds.errors.includes("repeated_command")) {
          await log(`Skipping duplicate command (already executed): ${String(rawObj.command ?? "")}`);
          state.runSummaries.push(`NOTE: duplicate skipped: ${redactTranscriptText(String(rawObj.command ?? ""))}`);
        } else {
          await log(`Rejected decision: ${reason}`);
        }
        await recordLimitation(`decision_bounds_violation: ${reason}`);
        state.step += 1;
        await maybePersist(cwd, state);
        continue;
      }
    }
    const decision = parseDecision(llmText);
    if (decision.type === "invalid") {
      await log("Could not parse LLM decision; stopping.");
      await recordLimitation("unparsable_decision");
      state.step += 1;
      await maybePersist(cwd, state);
      break;
    }
    if (decision.test_plan && decision.test_plan.trim()) {
      state.testPlan = decision.test_plan.trim();
      await log("Test plan updated.");
    }

    if (decision.type === "done") {
      if (state.iteration < minHarnessRuns) {
        await log(`Rejecting early completion (${state.iteration}/${minHarnessRuns} runs).`);
        state.pending = {
          kind: "need_context",
          type: "jira",
          question: "More evidence is required before finishing. Provide context for the next unique step or skip.",
          requested: ["Acceptance criteria / expected behavior", "Areas to prioritize next"],
          reason: `Completion rejected: only ${state.iteration} of ${minHarnessRuns} required harness run(s) completed.`,
        };
        await maybePersist(cwd, state);
        const continued = await requestContextAndMaybeWait(state, options.goal, deps, options);
        if (!continued) return state;
        continue;
      }
      await log("Agent decided it is done.");
      const fixes = decision.fixes ?? [];
      let modelSummary = decision.summary ?? "Assessment complete.";
      if (options.summaryCitationGate) {
        const gated = applySummaryCitationGate(options.summaryCitationGate, modelSummary);
        modelSummary = gated.text;
        if (!gated.accepted) {
          await log(`Summary withheld: ${gated.result.reasons.join(", ")}`);
          await recordLimitation(`summary_citations_invalid:${gated.result.reasons.join(",")}`);
        }
      }
      await sendFinal(
        `${modelSummary}${buildExecutionSummary(state)}\n\n## Suggested fixes\n${fixes.map((f) => `- ${f}`).join("\n") || "- (none)"}`,
      );
      await maybePersist(cwd, state);
      return state;
    }

    if (decision.type === "need_user_context") {
      const ctx = decision.need_user_context ?? {};
      const typeVal = typeof ctx.type === "string" ? ctx.type : "jira";
      const questionVal = typeof ctx.question === "string" ? ctx.question : "What context can you provide for the next step?";
      const requestedVal = Array.isArray(ctx.requested) ? ctx.requested.map(String) : [];
      state.pending = {
        kind: "need_context",
        type: typeVal,
        question: questionVal,
        requested: requestedVal,
        ...(decision.reason ? { reason: decision.reason } : {}),
      };
      await maybePersist(cwd, state);
      const continued = await requestContextAndMaybeWait(state, options.goal, deps, options);
      if (!continued) return state;
      continue;
    }

    const cmd = decision.command.trim();
    if (!cmd) {
      await log("Empty command; stopping.");
      await recordLimitation("empty_command");
      state.step += 1;
      await maybePersist(cwd, state);
      break;
    }
    if (!isAllowedCommand(cmd)) {
      await log(`Rejected disallowed command: ${cmd}`);
      state.runSummaries.push(`NOTE: rejected disallowed command: ${redactTranscriptText(cmd)}`);
      state.step += 1;
      await maybePersist(cwd, state);
      continue;
    }
    const invocation = commandToArgs(cmd, personasDir);
    if (invocation.error) {
      const errMsg = redactTranscriptText(invocation.error);
      await log(errMsg);
      await recordLimitation(errMsg);
      state.runSummaries.push(`NOTE: rejected command: ${redactTranscriptText(cmd)}: ${errMsg}`);
      state.step += 1;
      await maybePersist(cwd, state);
      continue;
    }
    const sig = commandSignature(invocation.args, invocation.env);
    if (executed.has(sig)) {
      await log(`Skipping duplicate command (already executed): ${cmd}`);
      state.runSummaries.push(`NOTE: duplicate skipped: ${redactTranscriptText(cmd)}`);
      state.step += 1;
      await maybePersist(cwd, state);
      continue;
    }

    await log(`Executing unique step: ${cmd}`);
    executed.add(sig);
    state.executedCommands = [...executed];
    const output = await deps.runHarness(invocation.args, invocation.env);
    state.currentReport = output;
    const deterministicPlan = extractTestPlanSummary(output);
    if (deterministicPlan && !state.testPlan) state.testPlan = deterministicPlan;
    for (const id of extractRunIds(output)) if (!state.runIds.includes(id)) state.runIds.push(id);
    state.runSummaries.push(`Command: ${cmd}\n${summarizeRunOutput(output)}`);
    state.iteration += 1;
    state.step += 1;
    await maybePersist(cwd, state);
  }

  await log(`Agent reached iteration cap (${maxIterations}).`);
  await sendFinal(`Agent reached iteration cap (${maxIterations}).${buildExecutionSummary(state)}`);
  await maybePersist(cwd, state);
  return state;
}

export {
  FORBIDDEN_MODEL_COMMAND_FLAGS,
  findForbiddenModelCommandFlags,
  rejectForbiddenModelCommandArgs,
  validateDecisionBounds,
};
export {
  ManagerSession,
  loadManagerSessionState,
  managerStatePath,
  redactManagerMessage,
} from "./manager-session.js";
export type {
  ManagerMessage,
  ManagerMessageSink,
  ManagerMessageType,
  ManagerSessionOptions,
  ManagerSessionState,
} from "./manager-session.js";


export {
  formatHelpMessage,
  getSlashCommandCatalog,
  isSlashCommand,
  listSlashCommandHints,
  resolveDashboardUrl,
  routeSlashCommand,
} from "./slash-commands.js";
export type {
  SlashCommandArgSpec,
  SlashCommandCatalog,
  SlashCommandDecision,
  SlashCommandKnownDecision,
  SlashCommandRouteResult,
  SlashCommandSpec,
  SlashCommandTarget,
  SlashCommandUnknownDecision,
} from "./slash-commands.js";

export * from "./slash-commands.js";
