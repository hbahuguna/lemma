import { describe, expect, it } from "vitest";

import { ASSAY_COMMAND_CATALOG } from "../src/index.js";
import {
  renderAllCatalogCommandTemplates,
  renderCatalogCommandTemplate,
  renderLemmaSkillTemplate,
  renderOperationalCommandTemplate,
  renderPromptTemplates,
} from "../src/templates.js";

describe("LEM-106 shared prompt/skill/command templates", () => {
  it("renders deterministic catalog command templates with mode semantics", () => {
    const all = renderAllCatalogCommandTemplates({ cli: "lemma", personasDir: "./personas" });
    expect(all).toHaveLength(ASSAY_COMMAND_CATALOG.length);

    const browser = renderCatalogCommandTemplate("assay-browser", { cli: "lemma", personasDir: "./personas" });
    expect(browser?.kind).toBe("browser");
    expect(browser?.markdown).toContain("Require a reachable `http(s)` URL");
    expect(browser?.markdown).toContain("Do not substitute");
    expect(browser?.markdown).toContain("lemma browser <URL>");
    expect(browser?.markdown).toContain("lemma plan --target <URL>");
    expect(browser?.markdown).toContain("--command browser");
    expect(browser?.markdown).toContain("test_plan");
    expect(browser?.markdown).toContain("Feature/flow focus");
    expect(browser?.markdown).toContain('--feature "<text>"');
    expect(browser?.markdown).toContain("--feature \"<feature/flow>\"");
    expect(browser?.markdown).toContain("--summary");
    expect(browser?.markdown).toContain("--summary` keeps stdout small");
    expect(browser?.markdown).toContain("Focused request: free text follows the URL");
    expect(browser?.markdown).toContain("Single-page request: URL has a non-root path and no focus text");
    expect(browser?.markdown).toContain("Only run the full-surface command for a root URL with no focus text and no `--crawl`");
    expect(browser?.markdown).toContain("If the URL has a non-root path, that page is the scope");
    expect(browser?.markdown).toContain("Do not crawl, do not run the full-surface mission");
    expect(browser?.markdown).toContain("focus_unmatched");
    expect(browser?.markdown).toContain("/lemma-browser http://localhost:3000/checkout empty cart flow");
    expect(browser?.markdown).toContain("Step 1");
    expect(browser?.markdown).toContain("Step 2");
    expect(browser?.markdown).not.toContain("Context gathering");
    expect(browser?.markdown).not.toContain("context protocol");
    expect(browser?.markdown).not.toContain("/Users/");

    const demo = renderCatalogCommandTemplate("assay-demo", { cli: "lemma", personasDir: "./personas" });
    expect(demo?.kind).toBe("demo");
    expect(demo?.markdown).toContain("If no URL is provided");
    expect(demo?.markdown).toContain("static");
    expect(demo?.markdown).toContain("live browser");
    expect(demo?.markdown).toContain("--no-browser");
    expect(demo?.markdown).toContain("lemma plan --target <TARGET_OR_URL>");
    expect(demo?.markdown).toContain("--command demo");

    const security = renderCatalogCommandTemplate("assay-security", { cli: "lemma", personasDir: "./personas" });
    expect(security?.kind).toBe("static");
    expect(security?.markdown).toContain("Run a Lemma **security** assessment");
    expect(security?.markdown).toContain(
      "lemma browser <URL> --no-crawl --check browser.security --check browser.links",
    );
    expect(security?.markdown).toContain("lemma plan --target <TARGET_OR_URL>");
    expect(security?.markdown).toContain("--command security");
    expect(security?.markdown).toContain("test_plan");
    expect(security?.markdown).not.toContain("Context gathering");
    expect(security?.markdown).not.toContain("context protocol");
  });

  it("renders help as an information-only command catalog", () => {
    const help = renderCatalogCommandTemplate("assay-help", { cli: "lemma", personasDir: "./personas" });
    expect(help?.kind).toBe("help");
    expect(help?.description).toBe("List available Lemma commands and usage");
    expect(help?.markdown).toContain("information-only");
    expect(help?.markdown).toContain("`$ARGUMENTS` is an optional command selector or topic, never a target");
    expect(help?.markdown).toContain("`/lemma:lemma-help`");
    expect(help?.markdown).toContain("`/lemma:lemma-browser`");
    expect(help?.markdown).toContain("`/lemma:lemma-security`");
    expect(help?.markdown).toContain("`/lemma:lemma-status`");
    expect(help?.markdown.match(/^- `\/lemma/gm) ?? []).toHaveLength(68);
    expect(help?.markdown).toContain("`/lemma:lemma-memory`");
    expect(help?.markdown).toContain("`/lemma:lemma-orchestrate`");
    expect(help?.markdown).toContain("`/lemma:lemma-replay`");
    expect(help?.markdown).not.toContain("lemma plan --target");
    expect(help?.markdown).not.toContain("lemma run --target");
    expect(help?.markdown).not.toContain("lemma browser <URL>");
    expect(help?.markdown).not.toContain("test_plan");
  });

  it("bounds security browser evidence without widening other static intents", () => {
    const security = renderCatalogCommandTemplate("assay-security", { cli: "lemma", personasDir: "./personas" });
    expect(security?.markdown).not.toMatch(/^ {3}lemma browser <URL>\s*$/m);
    expect(security?.markdown).not.toContain("lemma browser <URL> --crawl --max-pages 80");
    expect(security?.markdown).toContain("Do **not** run a crawl");
    expect(security?.markdown).toContain("full route/feature coverage belongs to `/lemma-browser`");

    const usability = renderCatalogCommandTemplate("assay-usability", { cli: "lemma", personasDir: "./personas" });
    expect(usability?.markdown).toMatch(/^ {3}lemma browser <URL>\s*$/m);
    expect(usability?.markdown).not.toContain("--check browser.security");

    const browser = renderCatalogCommandTemplate("assay-browser", { cli: "lemma", personasDir: "./personas" });
    expect(browser?.markdown).toContain(
      "lemma browser <URL> --crawl --max-pages 80 --timeout-ms 120000 --mobile-pack",
    );
    expect(browser?.markdown).toContain("desktop (1440x900), tablet (768x1024), and mobile (390x844)");
    expect(browser?.markdown).toContain("viewport matrix from `viewports[]`");
  });

  it("renders key operational command templates", () => {
    const status = renderOperationalCommandTemplate("assay-status", { cli: "lemma", stateRoot: ".lemma" });
    expect(status.kind).toBe("operational");
    expect(status.markdown).toContain("lemma status --root .lemma");

    const report = renderOperationalCommandTemplate("assay-report", { cli: "lemma", stateRoot: ".lemma" });
    expect(report.markdown).toContain("lemma report --root .lemma");

    const abort = renderOperationalCommandTemplate("assay-abort", { cli: "lemma", stateRoot: ".lemma" });
    expect(abort.markdown).toContain("lemma abort --root .lemma");

    const verify = renderOperationalCommandTemplate("assay-verify-evidence", { cli: "lemma", stateRoot: ".lemma" });
    expect(verify.markdown).toContain("lemma verify-evidence --root .lemma");

    const memory = renderOperationalCommandTemplate("assay-memory", { cli: "lemma", stateRoot: ".lemma" });
    expect(memory.kind).toBe("operational");
    expect(memory.markdown).toContain("lemma memory status --root .lemma");

    const generic = renderOperationalCommandTemplate("assay", { cli: "lemma", personasDir: "./personas", stateRoot: ".lemma" });
    expect(generic.markdown).toContain("shared command builders/catalog");
  });

  it("reuses prompt primitives and renders skill template without context gathering", () => {
    const prompts = renderPromptTemplates();
    expect(prompts.contextProtocol).toBe("");
    expect("browserAgentPrompt" in prompts).toBe(false);

    const skill = renderLemmaSkillTemplate({ cli: "lemma", personasDir: "./personas" });
    expect(skill).toContain("name: lemma");
    expect(skill).toContain("60 Lemma commands");
    expect(skill).toContain("`lemma-help`: informational command catalog");
    expect(skill).toContain("desktop, tablet, and mobile viewports via `--mobile-pack`");
    expect(skill).toContain("--no-crawl --check browser.security --check browser.links");
    expect(skill).toContain("lemma memory status --root <state-root>");
    expect(skill).toContain("lemma orchestrate --target <TARGET_OR_URL>");
    expect(skill).toContain("gate-checked");
    expect(skill).toContain("per-scenario results from `test_plan`");
    expect(skill).not.toContain("Context protocol");
    expect(skill).not.toContain("Context gathering");
    expect(skill).toContain("Deterministic harness owns execution, evidence, and scoring");
    expect(skill).toContain("Blocked/skipped/errored/refused checks are coverage gaps");
    expect(skill).toContain("Never ask for, echo, or persist raw secrets/tokens/credentials");
    expect(skill).toContain("no repeated commands");
  });
});
