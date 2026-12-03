import {
  LEMMA_COMMAND_CATALOG,
  ASSAY_COMMAND_CATALOG,
  lemmaIntent,
  buildCatalogInvocation,
  getLemmaCommand,
  getCatalogCommandKind,
  type AssayCommand,
} from "./catalog.js";

export interface CommandTemplateOptions {
  /** CLI executable/command name. Defaults to "lemma". */
  cli?: string;
  /** Personas directory path or placeholder. */
  personasDir?: string;
  /** State/evidence root (e.g. .lemma) for operational commands. */
  stateRoot?: string;
  /** Optional command description override. */
  description?: string;
}

export interface RenderedCommandTemplate {
  name: string;
  description: string;
  markdown: string;
  kind: "browser" | "demo" | "static" | "operational" | "help";
}

function frontmatter(description: string, body: string): string {
  return `---\ndescription: ${description}\n---\n\n${body.trim()}\n`;
}

function shellArgs(args: string[]): string {
  return args
    .map((a) => (/^[A-Za-z0-9._/:=-]+$/.test(a) ? a : JSON.stringify(a)))
    .join(" ");
}

const HELP_OPERATIONAL_COMMANDS = [
  { name: "lemma", description: "Run the host-neutral Lemma agent flow" },
  { name: "lemma-status", description: "Show persisted Lemma status" },
  { name: "lemma-report", description: "Print the latest Lemma report" },
  { name: "lemma-abort", description: "Request abort for the active run" },
  { name: "lemma-verify-evidence", description: "Verify evidence manifests and hashes" },
  { name: "lemma-memory", description: "Inspect Test Memory with read-only status/show/verify/diff commands" },
  { name: "lemma-orchestrate", description: "Run checkpoint-orchestrated assessment with hard gates" },
  { name: "lemma-replay", description: "Replay and diff report determinism/evidence provenance" },
] as const;

function renderHelpCommandTemplate(cli: string): RenderedCommandTemplate {
  const catalogLines = LEMMA_COMMAND_CATALOG.map((c) => `- \`/lemma:${c.name}\` — ${c.label}`).join("\n");
  const operationalLines = HELP_OPERATIONAL_COMMANDS.map((c) => `- \`/lemma:${c.name}\` — ${c.description}`).join("\n");
  const description = "List available Lemma commands and usage";
  const body = [
    "Show the available Lemma commands for: $ARGUMENTS",
    "",
    "## Behavior",
    "- This is an **information-only** command. Do **not** create a test plan, run `lemma plan`, `lemma run`, `lemma browser`, or any other assessment command.",
    "- Do **not** inspect source, open a browser, read a target URL, or run shell commands. `$ARGUMENTS` is an optional command selector or topic, never a target.",
    "- With no arguments, print the catalog and usage examples below.",
    "- With a selector that matches a command, print only that command's name, description, and one usage example; do not execute it.",
    "- For an unknown selector, say the command was not found and print the full catalog. Never turn an unknown selector into an assessment goal.",
    `- If CLI flags are requested, point to \`${cli} --help\` as the canonical reference; do not run it.`,
    "",
    "## Usage",
    "```text",
    "/lemma:lemma-browser <URL>                 # full headed browser regression",
    "/lemma:lemma-security <URL|path>           # security assessment with bounded runtime evidence",
    "/lemma:lemma-demo [URL]                    # static demo, or live demo when a URL is given",
    "/lemma:lemma-status                        # inspect persisted run state",
    "```",
    "",
    `## Assessment commands (${LEMMA_COMMAND_CATALOG.length})`,
    catalogLines,
    "",
    `## Operational commands (${HELP_OPERATIONAL_COMMANDS.length})`,
    operationalLines,
    "",
    "## Notes",
    "- Claude Code namespaces plugin components with `lemma:`, so the full command name is `/lemma:lemma-help`.",
    "- This command never reports findings, confidence, or evidence because it executes no assessment.",
  ].join("\n");
  return { name: "lemma-help", description, markdown: frontmatter(description, body), kind: "help" };
}

/**
 * Security intent needs runtime-observable evidence, not a full regression.
 * Keep the full browser guidance for every other static catalog command.
 */
function browserEvidenceStep(cli: string, label: string): string[] {
  if (label === "security") {
    return [
      "5. **Collect bounded security runtime evidence when a URL is supplied** (security intent only): run",
      "   ```bash",
      `   ${cli} browser <URL> --no-crawl --check browser.security --check browser.links`,
      "   ```",
      "   - This landing-page-only inspection covers browser-observable security concerns (headers, mixed content, insecure exposure) and link safety. Do **not** run a crawl, `--max-pages 80`, or an interaction regression for `/lemma-security`; full route/feature coverage belongs to `/lemma-browser` and is an explicit gap here unless separately requested.",
      "   - Run from the target workspace in a **headed/visible browser**; never add `--headless` or `--no-browser`. Record command, run ID, status, and evidence paths; unavailable/blocked checks are coverage gaps, never passes.",
    ];
  }
  if (label === "accessibility") {
    return [
      "5. **Collect live/browser evidence when applicable** (for web/UI or runtime-observable concerns): run",
      "   ```bash",
      `   ${cli} browser <URL> --mobile-pack`,
      "   ```",
      "   from the target workspace in a **headed/visible browser** (never `--headless`, never `--no-browser`; requires Chrome/Chromium). `--mobile-pack` measures desktop (1440x900), tablet (768x1024), and mobile (390x844) so viewport-relevant results (`browser.accessibility`, `browser.overflow`, `browser.focus_order`) are not desktop-only. Record command, run ID, status, and evidence paths. If blocked/unavailable, report as a coverage gap.",
      "   - For a non-root URL path (for example `/forgot_password`), keep the run page-scoped with `--no-crawl --max-pages 1` unless the user explicitly asks to crawl. Do not turn a path request into a root-surface crawl.",
      "   - If a route captured badly — a `page_dom_not_ready` blocked outcome, or a report with empty title/body text while the page visibly renders — re-run that route with a longer `--timeout-ms` (for example `--timeout-ms 120000`) and a scoped `--check` before drawing conclusions. Never compute the page's properties yourself to fill in for a bad capture; report the bad capture as a gap if re-runs keep failing.",
    ];
  }
  return [
    "5. **Collect live/browser evidence when applicable** (for web/UI or runtime-observable concerns): run",
    "   ```bash",
    `   ${cli} browser <URL>`,
    "   ```",
    "   from the target workspace in a **headed/visible browser** (never `--headless`, never `--no-browser`; requires Chrome/Chromium). Record command, run ID, status, and evidence paths. If blocked/unavailable, report as a coverage gap.",
    "   - For a non-root URL path (for example `/forgot_password`), keep the run page-scoped with `--no-crawl --max-pages 1` unless the user explicitly asks to crawl. Do not turn a path request into a root-surface crawl.",
    "   - If a route captured badly — a `page_dom_not_ready` blocked outcome, or a report with empty title/body text while the page visibly renders — re-run that route with a longer `--timeout-ms` (for example `--timeout-ms 120000`) and a scoped `--check` before drawing conclusions. Never compute the page's properties yourself to fill in for a bad capture; report the bad capture as a gap if re-runs keep failing.",
  ];
}

export function renderBrowserPromptTemplateNotes(): string {
  return [
    "Do not ask for or persist raw secrets/tokens; prefer secure env/secret references.",
    "Deterministic harness owns execution, evidence, and scoring; coverage gaps never pass.",
  ].join("\n- ");
}

export function renderCatalogCommandTemplate(
  commandName: string,
  options: CommandTemplateOptions = {},
): RenderedCommandTemplate | null {
  const command = getLemmaCommand(commandName);
  if (!command) return null;
  const cli = options.cli ?? "lemma";
  const personasDir = options.personasDir ?? "<personas-dir>";
  const stateRoot = options.stateRoot ?? ".lemma";
  const kind = getCatalogCommandKind(command.name);
  const intent = lemmaIntent(command.label);

  if (command.label === "help") return renderHelpCommandTemplate(cli);

  if (kind === "browser") {
    const description = options.description ?? "Run long-running comprehensive Lemma browser regression (requires a URL; optional feature/flow focus)";
    const body = [
      `Run a **long-running, comprehensive, agent-driven full browser regression** for: $ARGUMENTS`,
      "",
      "## Step 1 — create and show the browser test plan first (do not skip)",
      "- **Create the deterministic browser test plan before any execution** and show it to the user. Run:",
      "  ```bash",
      `  ${cli} plan --target <URL> --intent "${intent}" --command browser`,
      "  ```",
      "- If the URL has a non-root path (for example `/forgot_password`), scope the displayed checklist to that page unless the user explicitly adds `--crawl`.",
      "- If feature/flow focus follows the URL, include it in the plan intent (for example `--intent \"Lemma browser assessment: <feature/flow>\"`) and scope the displayed checklist to that feature/flow. Do not present a full-surface plan for a focused request.",
      "- The plan must cover route discovery, navigation, page content, source-backed clicks/form fills/selects/toggles/sliders/scrolls, console/network classification, links/new-tab safety, responsive/overflow/focus behavior across desktop, tablet, and mobile viewports, auth/destructive gaps, and hashed evidence integrity.",
      "- Present the plan as a prioritized checklist with objective, preconditions, steps, expected result, automation status, and explicit coverage gaps. Do not execute the browser regression until the plan has been shown.",
      "",
      "## Step 2 — execute the planned browser regression once",
      "- **Start the planned execution** by running the Lemma browser CLI against the provided URL to open/capture the browser and collect evidence.",
      "- Run in a **headed/visible browser at all times** (never use `--headless`, never use `--no-browser`).",
      "- Choose **exactly one** command below. A URL with a non-root path is scoped to that page by default. If free text follows the URL, it is the feature/flow focus: run the focused command. Only run the full-surface command for a root URL with no focus text and no `--crawl`. Replace `<URL>` and `<feature/flow>` with values from `$ARGUMENTS`; do not pass the angle-bracket placeholders literally.",
      "- **Do not substitute** `lemma run`, `lemma hunt`, or any other subcommand. `/lemma-browser` must call the `browser` subcommand; only `lemma browser` executes the headed browser regression with clicks, form fills, toggles, scrolls, and navigation.",
      "- **Page path:** if the URL path is not `/` (for example `/forgot_password`), run only that page (`--no-crawl`, `--max-pages 1`) unless the user explicitly adds `--crawl`.",
      "- **Feature/flow focus:** if `$ARGUMENTS` contains free text after the URL (for example `/lemma-browser http://localhost:3000/checkout empty cart flow`), pass it as `--feature \"<text>\"`. Focused runs default to the target page (`--no-crawl`, `--max-pages 1`) and exercise only source features/live controls that match the focus text; add `--crawl` explicitly to search further routes. An unmatched focus is a skipped coverage gap, never a pass.",
      "- `--mobile-pack` runs the same interaction pass in three viewports: desktop (1440x900), tablet (768x1024), and mobile (390x844). Do not drop it unless the user explicitly supplies `--viewport`, `--mobile`, or `--no-mobile`.",
      "  ```bash",
      "  # Focused request: free text follows the URL",
      `  ${cli} browser <URL> --no-crawl --max-pages 1 --feature "<feature/flow>" --timeout-ms 120000 --mobile-pack --summary`,
      "  # Single-page request: URL has a non-root path and no focus text",
      `  ${cli} browser <URL> --no-crawl --max-pages 1 --timeout-ms 120000 --mobile-pack --summary`,
      "  # Full-surface request: root URL with no focus text",
      `  ${cli} browser <URL> --crawl --max-pages 80 --timeout-ms 120000 --mobile-pack --summary`,
      "  ```",
      "- `--summary` keeps stdout small so the final report can be produced quickly; `report_path` points to the full `inspection.json` on disk.",
      "- Record and report the command, run ID, status, and `.lemma/evidence/<run_id>/` path(s). If it fails or is blocked/unavailable, report the exact error/output as a coverage gap and continue with the best safe alternative.",
      "- **Verify the interaction regression actually ran:** confirm the summary's `interaction_steps` is non-empty and `checks` includes `browser.steps`; inspect `report_path` only when you need per-step detail. Also confirm `.lemma/evidence/<run_id>/` contains `feature-inventory.json` (source-derived features), `auto-interactions-*-interaction-plan.json`, `auto-interactions-*-interaction-results.json`, and per-step screenshots. If those artifacts are missing, no source-backed clicks/scrolls/form fills/toggles/navigation ran — report a coverage gap and rerun with the exact `browser` command above.",
      "- The browser harness scans the current repo source by default (use `--source <dir>` to point at a different checkout). It generates one unique interaction per discovered feature/route and deduplicates steps across crawled pages — do not rerun the same URL repeatedly to fake coverage.",
      "",
      "## Step 3 — run checkpoint gate checks (required on every assessment command)",
      "Run checkpoint orchestration gates before finalizing the assessment:",
      "```bash",
      ` ${cli} orchestrate --target <URL> --root ${stateRoot} --intent "${intent}" --plan-only`,
      ` ${cli} orchestrate --target <URL> --root ${stateRoot} --intent "${intent}" --approve --approved-by operator`,
      "```",
      "- Record gate results (behavior, evidence_integrity/static.test_integrity, adversarial_review, human_signoff). Review/signoff gates block only when enabled/configured; non-enabled defaults are recorded, not fabricated passes. Gate failure/blocked forces hold.",
      "",
      "## Default mission (apply unless user explicitly narrows scope)",
      "- Target the provided reachable `http(s)` URL (e.g. https://testradius.dev) and **test all user-facing features** only for a root URL with no feature/flow focus.",
      "- **If the URL has a non-root path, that page is the scope.** Do not crawl, do not run the full-surface mission, and do not claim full-surface coverage unless the user explicitly adds `--crawl`.",
      "- **If text follows the URL, that text is the scope.** Do not crawl, do not run the full-surface mission, and do not claim full-surface coverage unless the user explicitly adds `--crawl`. Run the focused command above.",
      "- If a page path or feature/flow focus scopes the run, treat it as **scoped**: do not claim full-surface coverage, and report the target path, focus text, matched features/controls, and unmatched focus gaps explicitly.",
      "- For full-surface requests, crawl all reachable same-origin pages/routes (nav, footer, docs/help, forms, modals, and key user journeys). **Do not stop at the homepage**.",
      "- If the target source repo/workspace is available locally, inspect it first (routes, components, configs, feature flags, forms, auth/API flows, docs/tests) to build a complete feature inventory and map features to browser scenarios.",
      "",
      "## Test planning contract",
      "- The CLI creates the plan deterministically in the fixed Test Planning phase before Execution; never hand-write results or let a model set status, evidence, or confidence.",
      "- Enrich the plan from local source and live discovery, but preserve its scenarios: landing/content, navigation, auth/signup/login/logout/reset if present, core workflows, forms/validation, search/filter/sort/pagination, CRUD actions, uploads/downloads, settings/profile, dashboards/reports, notifications/toasts, modals/dialogs, tabs/accordions/dropdowns/toggles, responsive/mobile behavior, error/empty states, and discoverable integrations.",
      "- Each scenario includes objective, preconditions/test data, steps, expected result, automation status, linked check IDs, and explicit coverage gaps. Auth-gated/destructive/environment-dependent/not-automatable cases are gaps (never guesses, never passes).",
      "",
      "## Execution (maximize automated coverage and runtime)",
      "- Run thorough, long browser passes in a **headed/visible browser at all times** (never `--headless`, never `--no-browser`). Use crawl/multi-page coverage and report results separately for desktop, tablet, and mobile viewports from `--mobile-pack`.",
      "- Collect evidence for every reachable page/route: navigation/load status and final URL, console/page errors, failed/4xx/5xx network requests, title/headings/content sanity, link integrity, and screenshots/DOM snapshots/manifests produced by Lemma.",
      "- Execute all automatable interaction flows supported by available Lemma browser/scenario tooling (clicks, navigation, form fills/submits, toggles/selects where supported). For flows not fully automatable, perform deepest safe verification possible and record exact gaps/blockers.",
      "- Prefer **one** `lemma browser` pass. Use crawl only for root URLs with no focus text; path URLs and focused runs stay on the target page (`--no-crawl`, `--max-pages 1`). The harness deduplicates source-backed steps across crawled pages; do not rerun the same URL/flags merely to extend runtime. A second pass is only justified for a distinct target, viewport, or explicitly missing coverage — record its command, run ID, status, and evidence paths.",
      "- Do not use real credentials or secrets. If auth/protected data is required, report blocked coverage gaps and test public/unauthenticated behavior. Use secure env/secret references only if explicitly configured.",
      "- Continue until all discovered public features/routes are tested or explicitly recorded as gaps.",
      "",
      "## Requirements",
      "- Require a reachable `http(s)` URL in $ARGUMENTS. If missing, explain that `/lemma-browser` needs a URL and stop.",
      "- Use the shared browser agent prompt/invariants. Continue iteratively in the same session; do not ask the user to rerun or restate the goal.",
      "- Never run with `--headless` or `--no-browser` for `/lemma-browser`; always use a headed/visible browser.",
      "- Never ask for raw tokens in prose; use secure env/secret references if credentials are explicitly required.",
      "",
      "## Invariants",
      "- Deterministic harness owns execution, evidence, and scoring (fixed phases). Blocked/skipped/errored/refused/unavailable are coverage gaps (never pass, never inflate confidence).",
      "- No repeated commands; do not invent findings, scores, decisions, or evidence.",
      "- Never persist or echo secrets/credentials/tokens.",
      "",
      "## Reporting",
      "- Return an evidence-backed regression report that starts with the comprehensive browser test plan, then a result table for every scenario (status, linked checks, evidence paths, findings, and gap reason), followed by the feature inventory, findings, console/network summary, coverage totals, pages/routes checked, run IDs, and `.lemma/evidence/<run_id>/` locations.",
      "- Read `test_plan` from the final browser JSON; use `checks` for console/network/link summaries. Do not invent or omit scenarios. Show blocked/skipped/errored/coverage-gap scenarios as gaps, never passes.",
      "- For focused runs, report the `feature_focus`, matched source features/live controls, and `focus_unmatched` coverage status from `interaction_steps`; never present an unmatched focus as full feature coverage.",
      "- Include a viewport matrix from `viewports[]` (desktop/tablet/mobile) with each viewport's run ID, evidence path, observation count, and scenario results; a blocked viewport is a coverage gap, never a pass.",
      `- Personas dir (if needed): \`${personasDir}\`. Intent: \`${intent}\`.`,
    ].join("\n");
    return { name: command.name, description, markdown: frontmatter(description, body), kind: "browser" };
  }

  if (kind === "demo") {
    const description = options.description ?? "Run Lemma demo assessment (optional URL for live checks)";
    const staticInv = buildCatalogInvocation(command.name, "", personasDir);
    const liveExample = buildCatalogInvocation(command.name, "https://example.test", personasDir);
    const body = [
      `Run the Lemma demo assessment for: $ARGUMENTS`,
      "",
      "Behavior:",
      "- First create and show the deterministic demo test plan with `lemma plan --target <TARGET_OR_URL> --intent \"${intent}\" --command demo`.",
      "- **Run checkpoint gate checks (required on every assessment command)**: `lemma orchestrate --target <TARGET_OR_URL> --root ${stateRoot} --intent \"${intent}\" --plan-only`, then `lemma orchestrate --target <TARGET_OR_URL> --root ${stateRoot} --intent \"${intent}\" --approve --approved-by operator`. Record gate results; review/signoff gates block only when enabled/configured.",
      "- If an `http(s)` URL is provided, run a **live browser** demo assessment with comprehensive browser defaults (no `--no-browser`).",
      "- If no URL is provided, run a **static** demo assessment (`--no-browser`).",
      "- Preserve explicit user flags/overrides and use shared command builders/catalog semantics.",
      "- Final report must show the plan first, then each scenario's result from `test_plan`, gate results/limitations, then findings and gaps.",
      "",
      "Reference invocations:",
      `- Static (no URL): \`${cli} ${shellArgs(staticInv?.invocation.args ?? [])}\``,
      `- Live (with URL): \`${cli} ${shellArgs((liveExample?.invocation.args ?? []).slice(0, 8))} ...\` (target becomes provided URL; no \`--no-browser\`)`,
      "",
      `Intent: \`${intent}\`  `,
      `Personas dir: \`${personasDir}\``,
    ].join("\n");
    return { name: command.name, description, markdown: frontmatter(description, body), kind: "demo" };
  }

  const description = options.description ?? `Run Lemma ${command.label} assessment`;
  const body = [
    `Run a Lemma **${command.label}** assessment for: $ARGUMENTS`,
    "",
    "## Goal",
    `- Produce a useful, evidence-backed assessment for this intent. If a lemma command produces 0 checks/evidence or an unscored result, do **not** substitute your own analysis for the assessment: re-run with a corrected lemma command (for example a scoped \`${cli} browser <URL> --no-crawl --max-pages 1 --check <check-id>\`), then record whatever lemma still cannot execute as an explicit lemma coverage gap with the exact unblock evidence.`,
    "- Include `--mobile-pack` in scoped re-runs of viewport-relevant checks (`browser.accessibility`, `browser.overflow`, `browser.focus_order`) so tablet and mobile viewports are measured, not just the default desktop viewport.",
    "- Attribute every executed result to lemma: report check ids, statuses, and `.lemma/` evidence paths from the report JSON. Never present host-computed analysis (manual calculations, your own browsing, or your own DOM reading) as assessment coverage, and never describe work as \"done by me instead of lemma\" — such analysis may only be clearly-labeled supplementary context that never changes scenario results, findings, coverage, or confidence.",
    "- The investigate/model gate stays blocked without model access (`LEMMA_LLM_API_KEY` env var or `--driver` bridge); report it as a limitation with that unblock action and never substitute your own model calls for the gate.",
    "- No secrets/tokens/credentials. Coverage gaps (blocked/skipped/errored/unavailable/refused) never pass and never inflate confidence.",
    "",
    "## Steps",
    "1. **Identify target/context**: parse `$ARGUMENTS` for URL(s), paths, scope, and goals. If a reachable `http(s)` URL is provided and relevant, treat it as a live target and also inspect local source in the current workspace.",
    `2. **Create and show the ${command.label} test plan first**: run`,
    "   ```bash",
    `   ${cli} plan --target <TARGET_OR_URL> --intent "${intent}" --command ${command.label}`,
    "   ```",
    `   Present the comprehensive ${command.label} plan (objective, preconditions, steps, expected results, automation status, and coverage gaps) before executing checks.`,
    "3. **Run checkpoint gate checks (required on every assessment command)**: run",
    "   ```bash",
    `   ${cli} orchestrate --target <TARGET_OR_URL> --root ${stateRoot} --intent "${intent}" --plan-only`,
    `   ${cli} orchestrate --target <TARGET_OR_URL> --root ${stateRoot} --intent "${intent}" --approve --approved-by operator`,
    "   ```",
    "   Record gate results (behavior, evidence_integrity/static.test_integrity, adversarial_review, human_signoff). Review/signoff gates block only when enabled/configured; non-enabled defaults are recorded, not fabricated passes. Gate failure/blocked forces hold.",
    "4. **Execute the plan**: run the selected command(s) and reconcile each plan scenario with observed results.",
    ...browserEvidenceStep(cli, command.label),
    `6. **Inspect project source/config/artifacts** relevant to **${command.label}**: use available tools to read and search code, configs, tests, CI, docs, and existing \`.lemma/\` reports/evidence. Ground observations in cited files/paths (and lines/snippets where useful).`,
    `7. **Assess and report**: show the plan first, then a per-scenario result table from the final JSON \`test_plan\`, followed by findings/issues (severity, impact, location/evidence, recommendation, verification), positive signals, and explicit coverage gaps/limitations. Tailor analysis to the **${command.label}** intent based on what can be observed.`,
    "8. **Optional CLI status** (if prior runs exist):",
    "   ```bash",
    `   ${cli} status --root .`,
    `   ${cli} report --root .`,
    "   ```",
    "   Use these to reference existing evidence; do not claim execution that did not occur.",
    "",
    "## Notes",
    `- Personas dir (if needed): \`${personasDir}\``,
    "- Do not invent findings, scores, decisions, or evidence. Prefer concrete, reproducible observations and clearly mark anything not executed/observable as a coverage gap.",
  ].join("\n");
  return { name: command.name, description, markdown: frontmatter(description, body), kind: "static" };
}

export function renderAllCatalogCommandTemplates(
  options: CommandTemplateOptions = {},
  catalog: readonly AssayCommand[] = LEMMA_COMMAND_CATALOG,
): RenderedCommandTemplate[] {
  return catalog
    .map((c) => renderCatalogCommandTemplate(c.name, options))
    .filter((t): t is RenderedCommandTemplate => Boolean(t));
}

export function renderOperationalCommandTemplate(
  name: string,
  options: CommandTemplateOptions = {},
): RenderedCommandTemplate {
  const cli = options.cli ?? "lemma";
  const stateRoot = options.stateRoot ?? ".lemma";
  const personasDir = options.personasDir ?? "<personas-dir>";
  const normalized = name.replace(/^assay-/, "lemma-").replace(/^assay$/, "lemma");

  if (normalized === "lemma") {
    const description = options.description ?? "Run Lemma autonomous assessment agent";
    const body = [
      "Run a Lemma assessment for: $ARGUMENTS",
      "",
      "- If the user asks for help/list/commands, show available Lemma command templates and usage.",
      "- For assessment goals, run through the host-neutral agent flow (bounded, deterministic-harness-owned, no invented findings/scores).",
      "- Use shared command builders/catalog; never request or persist raw secrets/tokens.",
      `- CLI: \`${cli}\`, personas dir: \`${personasDir}\`, state root: \`${stateRoot}\`.`,
    ].join("\n");
    return { name: "lemma", description, markdown: frontmatter(description, body), kind: "operational" };
  }

  if (normalized === "lemma-status") {
    const description = options.description ?? "Show Lemma run status";
    const body = [
      "Show persisted Lemma status.",
      "",
      "```bash",
      `${cli} status --root ${stateRoot}`,
      "```",
    ].join("\n");
    return { name: "lemma-status", description, markdown: frontmatter(description, body), kind: "operational" };
  }

  if (normalized === "lemma-report") {
    const description = options.description ?? "Print the Lemma report";
    const body = [
      "Print the latest (or specified) Lemma report.",
      "",
      "```bash",
      `${cli} report --root ${stateRoot}`,
      "```",
    ].join("\n");
    return { name: "lemma-report", description, markdown: frontmatter(description, body), kind: "operational" };
  }

  if (normalized === "lemma-abort") {
    const description = options.description ?? "Request a Lemma run abort/kill";
    const body = [
      "Request abort for the active Lemma run.",
      "",
      "```bash",
      `${cli} abort --root ${stateRoot} --reason "operator stop"`,
      "```",
    ].join("\n");
    return { name: "lemma-abort", description, markdown: frontmatter(description, body), kind: "operational" };
  }

  if (normalized === "lemma-memory") {
    const description = options.description ?? "Inspect Test Memory with read-only status/show/verify/diff commands";
    const body = [
      "Inspect Test Memory for: $ARGUMENTS",
      "",
      "## Read-only commands",
      "```bash",
      `${cli} memory status --root ${stateRoot}`,
      `${cli} memory show --root ${stateRoot} [--id <entry-id>]`,
      `${cli} memory verify --root ${stateRoot} [--scope-json <scope-json>]`,
      `${cli} memory diff --root ${stateRoot} --baseline <dir-or-log>`,
      `${cli} memory diff --root ${stateRoot} --report <report.json>`,
      "```",
      "",
      "## Behavior",
      "- These commands only read and validate `.lemma/memory/` state; they never append, promote, propose, retire, or create evidence.",
      "- Each command emits one JSON object; exit `0` means clean/equal, `1` means invalid/drift, and `2` means a typed usage/state error.",
      "- Treat every printed string as redacted; never expose credentials, cookies, authorization headers, private keys, provider tokens, raw evidence paths, or artifact content.",
      "- Candidates never raise confidence. Do not turn a memory result into a finding, score, gate, severity, or ship decision.",
    ].join("\n");
    return { name: "lemma-memory", description, markdown: frontmatter(description, body), kind: "operational" };
  }

  if (normalized === "lemma-orchestrate") {
    const description = options.description ?? "Run checkpoint-orchestrated Lemma assessment with hard gates";
    const body = [
      "Run a checkpoint-orchestrated Lemma assessment with hard gates for: $ARGUMENTS",
      "",
      "## Behavior",
      "- Use the core-owned checkpoint orchestrator (LEM-221+). Deterministic `lemma run` executes before any model step.",
      "- Hard gates are enforced: behavior, evidence_integrity (including static.test_integrity), adversarial_review, and human_signoff when configured/enabled. Coverage gaps/blocked checks never pass.",
      "- Create/show the plan first with `--plan-only`, then run with explicit approval.",
      "",
      "## Commands",
      "```bash",
      "# 1) Derive plan (no execution)",
      `${cli} orchestrate --target <TARGET_OR_URL> --root ${stateRoot} --intent "Assess release readiness" --plan-only`,
      "",
      "# 2) Run with explicit approval (required before checkpoint execution)",
      `${cli} orchestrate --target <TARGET_OR_URL> --root ${stateRoot} --intent "Assess release readiness" --approve --approved-by operator`,
      "```",
      "",
      "## Model driver",
      "- Without an explicit model port, `investigate`/`verify` stay blocked with `model_invocation_unavailable`; no pass is fabricated.",
      "- To let them complete, set `LEMMA_LLM_API_KEY` in the environment (optional `LEMMA_LLM_BASE_URL`, `LEMMA_LLM_MODEL`, `LEMMA_LLM_DRIVER_TIMEOUT_MS`) for an opt-in OpenAI-compatible driver.",
      "- Or pass `--driver <executable> [--driver-arg <arg> ...]` for a local bridge that reads a prompt on stdin and writes one JSON decision on stdout.",
      "- Keep keys in env references only; never echo or persist them.",
      "",
      "## Reporting",
      "- Report checkpoint plan, gate results, decision, limitations, run ID, and `.lemma/checkpoints/<run_id>/` artifacts.",
      "- Do not invent findings, scores, decisions, or evidence. Halted runs remain hold and never auto-resume.",
    ].join("\n");
    return { name: "lemma-orchestrate", description, markdown: frontmatter(description, body), kind: "operational" };
  }

  if (normalized === "lemma-replay") {
    const description = options.description ?? "Replay Lemma report and diff determinism/provenance drift";
    const body = [
      "Replay a Lemma report and check determinism/provenance for: $ARGUMENTS",
      "",
      "## Commands",
      "```bash",
      `${cli} replay --report <path-to-report.json> --evidence <path-to-evidence-dir> --root ${stateRoot}`,
      "```",
      "",
      "## Behavior",
      "- Recomputes checks/score/gate/decision from recorded artifacts.",
      "- Exit `0` means equal/no drift; exit `1` means drift/tamper/verification failure.",
      "- Report field-level diffs; never hide findings/checks/weights/score/gate/decision/blockers/coverage counts.",
    ].join("\n");
    return { name: "lemma-replay", description, markdown: frontmatter(description, body), kind: "operational" };
  }

  const description = options.description ?? "Verify Lemma evidence manifests and hashes";
  const body = [
    "Verify evidence manifests and hashes for a Lemma run.",
    "",
    "```bash",
    `${cli} verify-evidence --root ${stateRoot}`,
    "```",
  ].join("\n");
  return { name: "lemma-verify-evidence", description, markdown: frontmatter(description, body), kind: "operational" };
}

export function renderPromptTemplates() {
  return {
    contextProtocol: "",
  };
}

export function renderLemmaSkillTemplate(options: CommandTemplateOptions = {}): string {
  const cli = options.cli ?? "lemma";
  const personasDir = options.personasDir ?? "<personas-dir>";
  return [
    "---",
    "name: lemma",
    "description: Deterministic, evidence-backed release confidence assessments via Lemma CLI/agent workflows.",
    "---",
    "",
    "# Lemma skill",
    "",
    "Use Lemma to run deterministic, evidence-backed quality/release assessments. The harness owns phase ordering, execution, evidence, and scoring; agents/adapters must not invent findings, scores, or decisions.",
    "",
    "## Commands and modes",
    `- Primary CLI: \`${cli}\` (JSON report to stdout for \`run\`; progress/warnings to stderr).`,
    `- Personas dir (configurable): \`${personasDir}\`.`,
    "- All assessment commands are plan-first and gate-checked: create/show a deterministic plan, then execute through checkpoint-gated orchestration so hard gates run on every assessment command. The final report must contain the plan plus per-scenario results from `test_plan`.",
    "- Catalog assessments: 60 Lemma commands.",
    "  - `lemma-browser`: live browser assessment, requires `http(s)` URL; defaults to desktop, tablet, and mobile viewports via `--mobile-pack`.",
    "  - `lemma-help`: informational command catalog; never runs an assessment.",
    "  - `lemma-demo`: static when no URL, live browser when URL provided.",
    "  - `lemma-security` with a URL adds bounded landing-page runtime evidence (`--no-crawl --check browser.security --check browser.links`), not a full browser regression.",
    "  - Other catalog commands: static intent-driven runs (`Lemma <label> assessment`).",
    "- Operational commands include status/report/abort/verify-evidence/memory/orchestrate/replay and other management surfaces as available.",
    "- Read-only Test Memory: use `lemma memory status --root <state-root>`, `lemma memory show --root <state-root> [--id <entry-id>]`, `lemma memory verify --root <state-root>`, and `lemma memory diff --root <state-root> --baseline <dir-or-log>`; never write, promote, or mutate memory from a host prompt.",
    "",
    "## Gate checks (required on assessment commands)",
    "- For every assessment command, after planning run: `lemma orchestrate --target <TARGET_OR_URL> --root <state-root> --intent \"<Lemma label assessment>\" --plan-only`, then execute with explicit approval: `lemma orchestrate --target <TARGET_OR_URL> --root <state-root> --intent \"<Lemma label assessment>\" --approve --approved-by <operator>`.",
    "- Hard gates run in fixed order: behavior, evidence_integrity (including static.test_integrity), adversarial_review, human_signoff. Review/signoff are blocking only when enabled/configured; when not enabled they are recorded as non-blocking defaults.",
    "- Gate failure/blocked state forces hold and prevents later checkpoints; halted runs never auto-resume.",
    "- To let model-required checkpoints complete, configure the CLI model port before executing: `LEMMA_LLM_API_KEY` (env-only, optional base URL/model) or `--driver <executable> [--driver-arg ...]`; without it those checkpoints stay blocked with `model_invocation_unavailable`.",
    "- Use `lemma replay --report <report.json> --evidence <evidence-dir> --root <state-root>` to verify determinism/provenance drift when needed.",
    "",
    "## Safety and invariants",
    "- Deterministic harness owns execution, evidence, and scoring (fixed phases: Risk Analysis → Test Planning → Execution → Evidence Collection → Confidence Scoring).",
    "- Blocked/skipped/errored/refused checks are coverage gaps (never pass, never raise confidence).",
    "- Evidence must be hashed and attributable; do not claim unobserved behavior.",
    "- Never ask for, echo, or persist raw secrets/tokens/credentials; use secure env/secret references and redaction.",
    "- Bounded agent behavior: no repeated commands, respect allowlists/caps, report run IDs, executed work, gate results, gaps/limitations, and concrete fixes.",
    "",
  ].join("\n");
}

// compatibility export
export { ASSAY_COMMAND_CATALOG };
