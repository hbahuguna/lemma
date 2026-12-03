/**
 * Command argument builders ported from Lemma command-args semantics.
 * Pure/host-neutral: URL extraction and invocation builders for agent/adapter use.
 */

export const SUBCOMMANDS = new Set([
  "run",
  "plan",
  "status",
  "report",
  "abort",
  "personas",
  "verify-evidence",
  "auth",
  "quota",
  "ledger",
  "signup",
  "billing",
  "calibrate",
  "sarif",
  "junit",
  "sign-report",
  "verify-report",
  "prune",
]);

const BROWSER_BOOLEAN_FLAGS = new Set([
  "--headed",
  "--headless",
  "--mobile",
  "--mobile-pack",
  "--responsive",
  "--no-mobile",
  "--crawl",
  "--no-crawl",
  "--comprehensive",
  "--active",
  "--no-active",
  "--active-interactions",
  "--no-active-interactions",
  "--browser-har",
  "--browser-trace",
  "--browser-video",
]);

const BROWSER_VALUE_FLAGS = new Set([
  "--viewport",
  "--mobile-viewport",
  "--timeout",
  "--timeout-ms",
  "--kill-on",
  "--max-checks",
  "--max-pages",
  "--source",
  "--source-dir",
  "--fail-on",
  "--min-score",
  "--seed",
]);

const BROWSER_FOCUS_FLAGS = new Set(["--feature", "--flow", "--focus"]);

interface BrowserRemainder {
  args: string[];
  freeText: string;
  explicitFocus: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseBrowserRemainder(text: string, url: string): BrowserRemainder {
  const index = text.indexOf(url);
  const remainder = index >= 0 ? text.slice(index + url.length) : text;
  const tokens = remainder.split(/\s+/).filter(Boolean);
  const args: string[] = [];
  const free: string[] = [];
  let explicitFocus = "";
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    if (BROWSER_FOCUS_FLAGS.has(token)) {
      const collected: string[] = [];
      let next = i + 1;
      while (next < tokens.length && !tokens[next]?.startsWith("--")) {
        collected.push(tokens[next]!);
        next += 1;
      }
      const value = unquote(collected.join(" "));
      if (value) {
        args.push(token, value);
        explicitFocus = value;
      }
      i = next - 1;
      continue;
    }
    if (BROWSER_BOOLEAN_FLAGS.has(token)) {
      args.push(token);
    } else if (BROWSER_VALUE_FLAGS.has(token)) {
      const next = tokens[i + 1];
      if (next && !next.startsWith("-")) {
        args.push(token, next);
        i += 1;
      }
    } else {
      free.push(token);
    }
  }
  return { args, freeText: unquote(free.join(" ")), explicitFocus };
}

export interface Invocation {
  args: string[];
  error?: string;
}

/** Return the first http(s) URL in a free-form request, if any. */
export function extractUrl(text: string): string | null {
  const match = /\bhttps?:\/\/[^\s"'`<>]+/i.exec(text || "");
  if (!match) return null;
  return match[0].replace(/[),.;:!?]+$/g, "");
}

/** Return true when the value is an absolute http(s) URL. */
export function isUrl(value: string): boolean {
  return /^https?:\/\//i.test((value || "").trim());
}

/** Return true for URLs that name a concrete page instead of only an origin root. */
function hasPagePath(url: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/+$/, "") !== "";
  } catch {
    return false;
  }
}

function browserExtraArgs(text: string, url: string): string[] {
  return parseBrowserRemainder(text, url).args;
}

/**
 * Extract CARBON-style free-form feature/flow text after the target URL, or an
 * explicit `--feature`/`--flow`/`--focus` value. Explicit flags win.
 */
export function browserFeatureFocus(text: string): string {
  const trimmed = (text || "").trim();
  const url = extractUrl(trimmed) ?? "";
  const parsed = parseBrowserRemainder(trimmed, url);
  return (parsed.explicitFocus || parsed.freeText).trim();
}

/**
 * Bare `/lemma-browser <url>` defaults to a full browser assessment:
 * crawl same-origin surface and run the desktop/tablet/mobile viewport pack.
 * Explicit viewport flags win.
 */
function browserDefaults(text: string, url: string): string[] {
  const extra = browserExtraArgs(text, url);
  const defaults: string[] = [];
  const hasCrawlChoice =
    extra.includes("--crawl") ||
    extra.includes("--no-crawl") ||
    extra.includes("--comprehensive");
  const hasMobileChoice =
    extra.includes("--mobile") ||
    extra.includes("--mobile-pack") ||
    extra.includes("--responsive") ||
    extra.includes("--no-mobile") ||
    extra.includes("--comprehensive");
  const hasHeadChoice = extra.includes("--headed") || extra.includes("--headless");
  const hasActiveChoice = extra.includes("--active") || extra.includes("--no-active");
  const hasActiveInteractionsChoice =
    extra.includes("--active-interactions") || extra.includes("--no-active-interactions");
  if (!hasCrawlChoice) defaults.push("--crawl");
  if (!extra.includes("--max-pages")) defaults.push("--max-pages", "8");
  if (!hasMobileChoice) defaults.push("--mobile");
  if (!hasHeadChoice) defaults.push("--headed");
  if (!hasActiveChoice) defaults.push("--active");
  if (!hasActiveInteractionsChoice) defaults.push("--active-interactions");
  return defaults;
}

function browserFlagValue(extra: readonly string[], flag: string): string | undefined {
  const index = extra.indexOf(flag);
  return index >= 0 ? extra[index + 1] : undefined;
}

/**
 * Shared browser execution options for host slash-command routes that call the
 * core browser command directly instead of going through the CLI. Bare
 * `/lemma-browser <url>` gets the same desktop/tablet/mobile pack as the CLI;
 * explicit viewport flags win.
 */
export function browserViewportOptions(text: string): Record<string, unknown> {
  const url = extractUrl(text) ?? "";
  const extra = browserExtraArgs(text, url);
  const featureFocus = browserFeatureFocus(text);
  const viewport = browserFlagValue(extra, "--viewport");
  const mobileViewport = browserFlagValue(extra, "--mobile-viewport");
  const noMobile = extra.includes("--no-mobile");
  const requestedMobile = extra.includes("--mobile");
  const requestedPack = extra.includes("--mobile-pack") || extra.includes("--responsive");
  const mobilePack = !noMobile && !viewport && !mobileViewport && (requestedPack || !requestedMobile);
  const mobile = !noMobile && !mobilePack && !viewport && !mobileViewport && requestedMobile;
  const crawl = extra.includes("--crawl")
    ? true
    : extra.includes("--no-crawl")
      ? false
      : !featureFocus && !hasPagePath(url);
  const defaultMaxPages = !crawl && (featureFocus || hasPagePath(url)) ? 1 : 80;
  return {
    headed: true,
    crawl,
    ...(extra.includes("--max-pages") ? {} : { maxPages: defaultMaxPages }),
    ...(extra.includes("--timeout-ms") || extra.includes("--timeout") ? {} : { timeoutMs: 120_000 }),
    ...(viewport ? { viewport } : {}),
    ...(mobileViewport ? { mobileViewport } : {}),
    ...(mobile ? { mobile: true } : {}),
    ...(mobilePack ? { mobilePack: true } : {}),
    ...(featureFocus ? { featureFocus } : {}),
  };
}

/**
 * Build a live browser regression run. `/lemma-browser` must call the `browser`
 * subcommand: only that path executes `browser.steps`, the deterministic
 * click/scroll/form/toggle/navigation regression with per-step evidence.
 * A generic `run --target … --active-interactions` never runs those checks.
 */
export function browserInvocation(text: string, _personasDir: string): Invocation {
  const trimmed = (text || "").trim();
  const url = extractUrl(trimmed);
  if (!url) {
    return {
      args: [],
      error:
        "`/lemma-browser` runs the live browser regression and needs a reachable URL.\n\n" +
        "Examples:\n\n```\n/lemma-browser http://localhost:3000\n" +
        "/lemma-browser http://localhost:3000/checkout empty cart flow\n```\n\n" +
        "Text after the URL is treated as a feature/flow focus (equivalent to `--feature`). " +
        "A directory target only records static scope. If a headed browser is unavailable, " +
        "the browser checks are reported as `blocked` coverage gaps, never as a pass.",
    };
  }
  const extra = browserExtraArgs(trimmed, url);
  const featureFocus = browserFeatureFocus(trimmed);
  const hasExplicitFocus = extra.some((flag) => BROWSER_FOCUS_FLAGS.has(flag));
  const pageScoped = hasPagePath(url);
  const crawl = extra.includes("--crawl")
    ? true
    : extra.includes("--no-crawl")
      ? false
      : !featureFocus && !pageScoped;
  const hasViewportChoice = extra.some((flag) =>
    ["--viewport", "--mobile-viewport", "--mobile", "--mobile-pack", "--responsive", "--no-mobile"].includes(flag),
  );
  return {
    args: [
      "browser",
      url,
      ...(crawl && !extra.includes("--crawl") ? ["--crawl"] : []),
      ...(!crawl && !extra.includes("--no-crawl") ? ["--no-crawl"] : []),
      ...(extra.includes("--max-pages") ? [] : ["--max-pages", !crawl && (featureFocus || pageScoped) ? "1" : "80"]),
      ...(extra.includes("--timeout-ms") || extra.includes("--timeout") ? [] : ["--timeout-ms", "120000"]),
      ...(hasViewportChoice ? [] : ["--mobile-pack"]),
      ...extra,
      ...(featureFocus && !hasExplicitFocus ? ["--feature", featureFocus] : []),
    ],
  };
}

/** Demo-surface inventory by default; with URL runs live browser checks. */
export function demoInvocation(text: string, personasDir: string): Invocation {
  const trimmed = (text || "").trim();
  const url = extractUrl(trimmed);
  if (url) {
    return {
      args: [
        "run",
        "--target",
        url,
        "--personas-dir",
        personasDir,
        "--intent",
        "Lemma demo assessment",
        ...browserDefaults(trimmed, url),
        ...browserExtraArgs(trimmed, url),
      ],
    };
  }
  return {
    args: [
      "run",
      "--target",
      ".",
      "--no-browser",
      "--personas-dir",
      personasDir,
      "--intent",
      "Lemma demo assessment",
    ],
  };
}

/** Build generic `/lemma` invocation from CLI-style or free-form input. */
export function lemmaInvocation(text: string, personasDir: string): Invocation {
  const trimmed = (text || "").trim();
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return { args: ["run", "--target", ".", "--no-browser", "--personas-dir", personasDir] };
  }
  const first = tokens[0];
  if (first === "--version" || first === "-v") return { args: ["--version"] };
  if (first === "help" || first === "--help" || first === "-h") return { args: ["--help"] };
  if (first && SUBCOMMANDS.has(first)) return { args: tokens };
  const url = extractUrl(trimmed);
  if (url) {
    return {
      args: ["run", "--target", url, "--personas-dir", personasDir, "--intent", trimmed],
    };
  }
  return {
    args: [
      "run",
      "--target",
      ".",
      "--no-browser",
      "--personas-dir",
      personasDir,
      "--intent",
      trimmed,
    ],
  };
}


/** @deprecated Use lemmaInvocation. */
export const FORBIDDEN_MODEL_COMMAND_FLAGS = new Set([
  "--root",
  "--output",
  "--policy",
  "--personas-dir",
  "--persona",
  "--personas",
]);

export function findForbiddenModelCommandFlags(args: readonly string[]): string[] {
  const hits: string[] = [];
  for (const arg of args) {
    const token = String(arg || "");
    const name = token.startsWith("--") ? (token.split("=", 1)[0] ?? token) : token;
    if (FORBIDDEN_MODEL_COMMAND_FLAGS.has(name)) hits.push(name);
  }
  return [...new Set(hits)];
}

export function rejectForbiddenModelCommandArgs(args: readonly string[]): { ok: true; args: string[] } | { ok: false; error: string; flags: string[] } {
  const flags = findForbiddenModelCommandFlags(args);
  if (flags.length > 0) {
    return {
      ok: false,
      flags,
      error: `forbidden_model_command_flag: model-proposed commands cannot set ${flags.join(", ")}`,
    };
  }
  return { ok: true, args: [...args] };
}

export { lemmaInvocation as assayInvocation };
