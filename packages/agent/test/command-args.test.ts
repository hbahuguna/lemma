import { describe, expect, it } from "vitest";

import {
  SUBCOMMANDS,
  assayInvocation,
  browserInvocation,
  browserViewportOptions,
  demoInvocation,
  extractUrl,
  isUrl,
} from "../src/index.js";

const PERSONAS = "/tmp/personas";

describe("LEM-088 command argument builders", () => {
  it("extracts and validates URLs", () => {
    expect(extractUrl("please check https://example.com/app?x=1 now")).toBe("https://example.com/app?x=1");
    expect(extractUrl("no url here")).toBeNull();
    expect(isUrl("http://localhost:3000")).toBe(true);
    expect(isUrl("https://example.com")).toBe(true);
    expect(isUrl("ftp://example.com")).toBe(false);
    expect(isUrl(".")).toBe(false);
  });

  it("browserInvocation requires explicit http(s) URL", () => {
    const empty = browserInvocation("", PERSONAS);
    expect(empty.args).toEqual([]);
    expect(empty.error).toMatch(/needs a reachable URL/);
    const dir = browserInvocation("./my-app", PERSONAS);
    expect(dir.args).toEqual([]);
    expect(dir.error).toBeTruthy();
  });

  it("browserInvocation calls the browser subcommand with interaction defaults", () => {
    const invocation = browserInvocation("http://localhost:3000", PERSONAS);
    expect(invocation.args).toEqual([
      "browser",
      "http://localhost:3000",
      "--crawl",
      "--max-pages",
      "80",
      "--timeout-ms",
      "120000",
      "--mobile-pack",
    ]);
    expect(invocation.args[0]).toBe("browser");
    expect(invocation.args).not.toContain("run");
    expect(invocation.args).not.toContain("--no-browser");
    expect(invocation.args).not.toContain("--headless");
  });

  it("browserInvocation scopes a bare path URL to that page by default", () => {
    const invocation = browserInvocation("https://the-internet.herokuapp.com/forgot_password", PERSONAS);
    expect(invocation.args).toEqual([
      "browser",
      "https://the-internet.herokuapp.com/forgot_password",
      "--no-crawl",
      "--max-pages",
      "1",
      "--timeout-ms",
      "120000",
      "--mobile-pack",
    ]);
    expect(invocation.args).not.toContain("--crawl");

    const explicitCrawl = browserInvocation(
      "https://the-internet.herokuapp.com/forgot_password --crawl",
      PERSONAS,
    );
    expect(explicitCrawl.args.filter((arg) => arg === "--crawl")).toHaveLength(1);
    expect(explicitCrawl.args).not.toContain("--no-crawl");
    expect(explicitCrawl.args[explicitCrawl.args.indexOf("--max-pages") + 1]).toBe("80");
  });

  it("browserInvocation forwards an explicit source checkout", () => {
    const invocation = browserInvocation("http://localhost:3000 --source ../my-app", PERSONAS);
    expect(invocation.args).toContain("--source");
    expect(invocation.args[invocation.args.indexOf("--source") + 1]).toBe("../my-app");
    expect(invocation.args[0]).toBe("browser");
  });

  it("browserInvocation passes safe browser flags and never swaps the target", () => {
    const passthrough = browserInvocation(
      "http://localhost:3000 --viewport 390x844 --no-browser --target https://evil.example",
      PERSONAS,
    );
    expect(passthrough.args).toContain("--viewport");
    expect(passthrough.args[passthrough.args.indexOf("--viewport") + 1]).toBe("390x844");
    expect(passthrough.args).not.toContain("--no-browser");
    expect(passthrough.args).not.toContain("--mobile-pack");
    expect(passthrough.args.filter((arg) => arg === "browser").length).toBe(1);
    expect(passthrough.args).not.toContain("--target");
    expect(passthrough.args).not.toContain("https://evil.example");
  });

  it("browserInvocation treats trailing text after the URL as a feature/flow focus", () => {
    const focused = browserInvocation("http://localhost:3000/checkout empty cart flow", PERSONAS);
    expect(focused.args).toEqual([
      "browser",
      "http://localhost:3000/checkout",
      "--no-crawl",
      "--max-pages",
      "1",
      "--timeout-ms",
      "120000",
      "--mobile-pack",
      "--feature",
      "empty cart flow",
    ]);
    expect(focused.args).not.toContain("--crawl");

    const explicitCrawl = browserInvocation(
      "http://localhost:3000/checkout --crawl empty cart flow",
      PERSONAS,
    );
    expect(explicitCrawl.args).toContain("--crawl");
    expect(explicitCrawl.args[explicitCrawl.args.indexOf("--max-pages") + 1]).toBe("80");
    expect(explicitCrawl.args[explicitCrawl.args.indexOf("--feature") + 1]).toBe("empty cart flow");

    const explicitFlag = browserInvocation(
      'http://localhost:3000/checkout --feature "empty cart" --no-crawl',
      PERSONAS,
    );
    expect(explicitFlag.args.filter((arg) => arg === "--feature")).toHaveLength(1);
    expect(explicitFlag.args[explicitFlag.args.indexOf("--feature") + 1]).toBe("empty cart");
    expect(explicitFlag.args).toContain("--no-crawl");
  });

  it("browserViewportOptions scopes focused runs to the target page by default", () => {
    expect(browserViewportOptions("/lemma-browser http://localhost:3000/checkout empty cart flow")).toMatchObject({
      headed: true,
      crawl: false,
      maxPages: 1,
      timeoutMs: 120000,
      mobilePack: true,
      featureFocus: "empty cart flow",
    });
    expect(
      browserViewportOptions("/lemma-browser http://localhost:3000/checkout --crawl empty cart flow"),
    ).toMatchObject({
      crawl: true,
      maxPages: 80,
      featureFocus: "empty cart flow",
    });
    expect(browserViewportOptions("/lemma-browser https://example.test/forgot_password")).toMatchObject({
      headed: true,
      crawl: false,
      maxPages: 1,
      mobilePack: true,
    });
    expect(browserViewportOptions("/lemma-browser https://example.test/forgot_password --crawl")).toMatchObject({
      crawl: true,
      maxPages: 80,
    });
  });

  it("browserViewportOptions defaults to mobile pack and honors explicit overrides", () => {
    expect(browserViewportOptions("/lemma-browser http://localhost:3000")).toMatchObject({
      headed: true,
      crawl: true,
      maxPages: 80,
      timeoutMs: 120000,
      mobilePack: true,
    });
    expect(browserViewportOptions("/lemma-browser http://localhost:3000 --no-mobile")).not.toHaveProperty("mobilePack");
    expect(browserViewportOptions("/lemma-browser http://localhost:3000 --mobile")).toMatchObject({ mobile: true });
    expect(browserViewportOptions("/lemma-browser http://localhost:3000 --mobile")).not.toHaveProperty("mobilePack");
    expect(browserViewportOptions("/lemma-browser http://localhost:3000 --viewport 390x844")).toMatchObject({
      viewport: "390x844",
    });
    expect(browserViewportOptions("/lemma-browser http://localhost:3000 --viewport 390x844")).not.toHaveProperty("mobilePack");
    expect(browserViewportOptions("/lemma-browser http://localhost:3000 --responsive")).toMatchObject({
      mobilePack: true,
    });
  });

  it("assayInvocation and demoInvocation follow ported semantics", () => {
    expect(SUBCOMMANDS.has("run")).toBe(true);
    expect(SUBCOMMANDS.has("report")).toBe(true);

    const url = assayInvocation("check https://example.com", PERSONAS);
    expect(url.args).not.toContain("--no-browser");
    expect(url.args[url.args.indexOf("--target") + 1]).toBe("https://example.com");

    const staticDefault = assayInvocation("review release readiness", PERSONAS);
    expect(staticDefault.args).toContain("--no-browser");
    expect(staticDefault.args[staticDefault.args.indexOf("--target") + 1]).toBe(".");

    const passthrough = assayInvocation("status --root .harness", PERSONAS);
    expect(passthrough.args).toEqual(["status", "--root", ".harness"]);

    const demoStatic = demoInvocation("", PERSONAS);
    expect(demoStatic.args).toEqual([
      "run",
      "--target",
      ".",
      "--no-browser",
      "--personas-dir",
      PERSONAS,
      "--intent",
      "Lemma demo assessment",
    ]);

    const demoUrl = demoInvocation("http://localhost:3000 --no-crawl --headless", PERSONAS);
    expect(demoUrl.args[demoUrl.args.indexOf("--target") + 1]).toBe("http://localhost:3000");
    expect(demoUrl.args).not.toContain("--no-browser");
    expect(demoUrl.args).toContain("--no-crawl");
    expect(demoUrl.args).toContain("--headless");
    expect(demoUrl.args).not.toContain("--crawl");
    expect(demoUrl.args).not.toContain("--headed");
  });
});
