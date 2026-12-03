import { describe, expect, it } from "vitest";

import { CheckStatus, Severity, type Check, type CheckOutcome } from "@testradius/core";
import { evaluateBrowserCheck, runBrowserChecks, type BrowserPageView } from "../src/index.js";

function makeCheck(id: string, title = id): Check {
  return {
    id,
    title,
    domain: "accessibility",
    persona: "accessibility",
    kind: "browser",
    intent: "test",
    expected: "test",
    base_weight: 1,
    status: CheckStatus.PLANNED,
    weight: 1,
    actual: "",
    evidence: [],
    finding_ids: [],
    skip_reason: "",
    metadata: {},
  };
}

const evidenceRefs = {
  screenshot: "evidence/shot.png",
  headers: "evidence/headers.json",
  console: "evidence/console.json",
  network: "evidence/network.json",
  snapshot: "evidence/snapshot.json",
  cookies: "evidence/cookies.json",
  navigation: "evidence/navigation.json",
};

function accessibleView(overrides: Partial<BrowserPageView> = {}): BrowserPageView {
  return {
    navigation: { url: "https://example.test/", finalUrl: "https://example.test/", status: 200 },
    snapshot: {
      title: "Accessible page",
      bodyTextLength: 200,
      h1s: ["Hello"],
      lang: "en",
      positiveTabindex: 0,
      images: [{ selector: "img.logo", altPresent: true }],
      inputs: [
        { selector: "input#name", type: "text", hasLabel: true },
        { selector: "input#hidden", type: "hidden", hasLabel: false },
        { selector: "input#submit", type: "submit", hasLabel: false },
      ],
      controls: [{ selector: "button.save", name: "Save" }],
      duplicateIds: [],
      links: [],
    },
    consoleMessages: [],
    pageErrors: [],
    networkEntries: [],
    cookies: [],
    evidenceRefs,
    ...overrides,
  };
}

describe("LEM-053 browser.accessibility evaluator", () => {
  it("passes clean pages but always marks manual review required with summary actual", () => {
    const outcome = evaluateBrowserCheck("browser.accessibility", accessibleView());
    expect(outcome.status).toBe(CheckStatus.PASSED);
    expect(outcome.findings).toEqual([]);
    expect(outcome.actual).toBe("0 image(s) without alt; 0 unlabeled control(s); 0 unnamed control(s); 0 duplicate id(s); 0 low-contrast control boundary(ies); 0 personal-data input(s) without declared purpose.");
    expect(outcome.metadata.manual_review_required).toBe(true);
    expect(outcome.evidence).toContain(evidenceRefs.snapshot);
  });

  it("flags images missing alt attributes", () => {
    const outcome = evaluateBrowserCheck(
      "browser.accessibility",
      accessibleView({
        snapshot: {
          ...accessibleView().snapshot,
          images: [
            { selector: "img.hero", altPresent: false },
            { selector: "img.icon", altPresent: false },
          ],
        },
      }),
    );
    expect(outcome.status).toBe(CheckStatus.FAILED);
    const finding = outcome.findings.find((f) => f.title === "2 image(s) are missing an alt attribute");
    expect(finding).toBeTruthy();
    expect(finding?.severity).toBe(Severity.MEDIUM);
    expect(finding?.domain).toBe("accessibility");
    expect(finding?.strength).toBe("observed");
    expect(finding?.tags).toEqual(["a11y", "images"]);
    expect(finding?.location).toBe("img.hero, img.icon");
    expect(outcome.actual).toContain("2 image(s) without alt");
  });

  it("flags unlabeled form controls excluding hidden/submit/button/reset/image types", () => {
    const outcome = evaluateBrowserCheck(
      "browser.accessibility",
      accessibleView({
        snapshot: {
          ...accessibleView().snapshot,
          inputs: [
            { selector: "input#email", type: "email", hasLabel: false },
            { selector: "textarea#msg", type: "textarea", hasLabel: false },
            { selector: "input#hid", type: "hidden", hasLabel: false },
            { selector: "input#sub", type: "submit", hasLabel: false },
            { selector: "input#btn", type: "button", hasLabel: false },
            { selector: "input#rst", type: "reset", hasLabel: false },
            { selector: "input#img", type: "image", hasLabel: false },
            { selector: "input#ok", type: "text", hasLabel: true },
          ],
        },
      }),
    );
    expect(outcome.status).toBe(CheckStatus.FAILED);
    const finding = outcome.findings.find((f) => f.title === "2 form control(s) may lack a programmatic label");
    expect(finding).toBeTruthy();
    expect(finding?.tags).toEqual(["a11y", "forms"]);
    expect(finding?.location).toContain("input#email");
    expect(finding?.location).toContain("textarea#msg");
    expect(finding?.location).not.toContain("input#hid");
  });

  it("flags low-contrast control boundaries (WCAG 1.4.11 non-text contrast)", () => {
    const outcome = evaluateBrowserCheck(
      "browser.accessibility",
      accessibleView({
        snapshot: {
          ...accessibleView().snapshot,
          borderSamples: [
            { selector: "input#email", fg: "rgb(204, 204, 204)", bg: "rgb(255, 255, 255)", width: 1 },
            { selector: "input#stone", fg: "rgb(200, 200, 190)", bg: "rgb(255, 255, 255)", width: 1 },
            { selector: "input#strong", fg: "rgb(105, 105, 105)", bg: "rgb(255, 255, 255)", width: 1 },
          ],
        },
      }),
    );
    expect(outcome.status).toBe(CheckStatus.FAILED);
    const findings = outcome.findings.filter((f) => f.title.includes("Control boundary contrast"));
    expect(findings).toHaveLength(2);
    expect(findings[0]?.title).toContain("1.61:1 fails WCAG AA (3:1 non-text)");
    expect(findings[1]?.title).toContain("1.69:1 fails WCAG AA (3:1 non-text)");
    expect(findings.every((f) => f.severity === Severity.MEDIUM)).toBe(true);
    expect(findings.every((f) => f.tags.join(",") === "a11y,contrast,contrast-non-text")).toBe(true);
    expect(findings[0]?.location).toContain("input#email");
    expect(findings[1]?.location).toContain("input#stone");
    expect(findings.every((f) => !f.location.includes("input#strong"))).toBe(true);
    const contrast = outcome.metadata.non_text_contrast as
      | { sample_count: number; violations: Array<Record<string, unknown>> }
      | undefined;
    expect(contrast?.sample_count).toBe(3);
    expect(contrast?.violations).toHaveLength(2);
    expect(contrast?.violations[0]?.threshold).toBe(3);
    expect(outcome.actual).toContain("2 low-contrast control boundary(ies)");
  });

  it("detects the real the-internet /forgot_password email-field findings (WCAG 1.3.5 + 1.4.11)", () => {
    // Snapshot captured from https://the-internet.herokuapp.com/forgot_password
    // (run run-630d5f5ad6): one labeled type="text" email input, stone-colored
    // field boundary, every control named (GitHub fork link via img alt).
    const outcome = evaluateBrowserCheck(
      "browser.accessibility",
      accessibleView({
        snapshot: {
          ...accessibleView().snapshot,
          h2s: ["Forgot Password"],
          inputs: [
            { selector: "#email", id: "email", name: "email", type: "text", autocomplete: "", label: "E-mail", hasLabel: true, required: false },
          ],
          controls: [
            { selector: "html > body > a:nth-of-type(1)", tag: "a", role: "", name: "Skip to content", tabindex: "" },
            { selector: "body > div:nth-of-type(2) > nav > a", tag: "a", role: "", name: "Fork me on GitHub", tabindex: "" },
            { selector: "#email", tag: "input", role: "", name: "E-mail", tabindex: "" },
            { selector: "#form_submit", tag: "button", role: "", name: "Retrieve password", tabindex: "" },
          ],
          borderSamples: [
            { selector: "#email", fg: "rgb(200, 200, 190)", bg: "rgb(255, 255, 255)", width: 1 },
            { selector: "#form_submit", fg: "rgb(25, 35, 25)", bg: "rgb(255, 255, 255)", width: 1 },
          ],
          screenReaderHints: { duplicateLandmarks: [], interactiveWithoutName: [], contradictoryNames: [], manualReviewRequired: [] },
        },
      }),
    );
    expect(outcome.status).toBe(CheckStatus.FAILED);
    const purpose = outcome.findings.find((f) => f.title.includes("collect email data"));
    expect(purpose?.location).toBe("#email");
    expect(purpose?.remediation).toContain('autocomplete="email"');
    const boundary = outcome.findings.find((f) => f.title.includes("Control boundary contrast"));
    expect(boundary?.title).toContain("1.69:1");
    expect(boundary?.location).toBe("#email");
    expect(outcome.findings).toHaveLength(2);
    expect(outcome.findings.some((f) => f.title.includes("unnamed"))).toBe(false);
    expect(outcome.actual).toBe("0 image(s) without alt; 0 unlabeled control(s); 0 unnamed control(s); 0 duplicate id(s); 1 low-contrast control boundary(ies); 1 personal-data input(s) without declared purpose.");
  });

  it("flags undeclared personal-data text inputs and honors type/autocomplete declarations (WCAG 1.3.5)", () => {
    const flagged = evaluateBrowserCheck(
      "browser.accessibility",
      accessibleView({
        snapshot: {
          ...accessibleView().snapshot,
          inputs: [
            { selector: "#email", id: "email", name: "email", type: "text", autocomplete: "", label: "E-mail", hasLabel: true },
            { selector: "#contact-phone", name: "contact_phone", type: "text", autocomplete: "off", label: "Phone number", hasLabel: true },
            { selector: "#homepage", name: "homepage_url", type: "input", autocomplete: "", hasLabel: false },
            { selector: "#typed-email", type: "email", hasLabel: true, autocomplete: "" },
            { selector: "#token-email", name: "email", type: "text", autocomplete: "section-account email", hasLabel: true },
            { selector: "#site", type: "url", hasLabel: true },
            { selector: "#name", type: "text", hasLabel: true },
            { selector: "#search", name: "search", type: "text", hasLabel: true },
          ],
        },
      }),
    );
    expect(flagged.status).toBe(CheckStatus.FAILED);
    const emailFinding = flagged.findings.find((f) => f.title.includes("collect email data"));
    expect(emailFinding?.severity).toBe(Severity.MEDIUM);
    expect(emailFinding?.tags).toEqual(["a11y", "forms", "input-purpose"]);
    expect(emailFinding?.location).toBe("#email");
    expect(emailFinding?.remediation).toContain('autocomplete="email"');
    expect(emailFinding?.remediation).toContain('type="email"');
    const telFinding = flagged.findings.find((f) => f.title.includes("collect tel data"));
    expect(telFinding?.location).toBe("#contact-phone");
    const urlFinding = flagged.findings.find((f) => f.title.includes("collect url data"));
    expect(urlFinding?.location).toBe("#homepage");
    const purpose = flagged.metadata.input_purpose as { violations: Array<Record<string, unknown>> } | undefined;
    expect(purpose?.violations).toHaveLength(3);
    expect(purpose?.violations[0]?.wcag_criterion).toBe("1.3.5");
    expect(flagged.actual).toContain("3 personal-data input(s) without declared purpose");

    const clean = evaluateBrowserCheck(
      "browser.accessibility",
      accessibleView({
        snapshot: {
          ...accessibleView().snapshot,
          inputs: [
            { selector: "#email", type: "email", hasLabel: true, autocomplete: "" },
            { selector: "#email-token", type: "text", hasLabel: true, autocomplete: "email" },
            { selector: "#name", type: "text", hasLabel: true },
          ],
        },
      }),
    );
    expect(clean.findings.some((f) => f.title.includes("declaring its purpose"))).toBe(false);
    expect(clean.metadata.input_purpose).toBeUndefined();
  });

  it("flags unnamed interactive controls, duplicate ids, positive tabindex, and missing lang", () => {
    const outcome = evaluateBrowserCheck(
      "browser.accessibility",
      accessibleView({
        navigation: { url: "https://example.test/page", finalUrl: "https://example.test/page", status: 200 },
        snapshot: {
          ...accessibleView().snapshot,
          controls: [
            { selector: "button.icon", name: "" },
            { selector: "a.nav", name: "  " },
          ],
          duplicateIds: ["main", "cta", "cta"],
          positiveTabindex: 2,
          lang: "",
        },
      }),
    );
    expect(outcome.status).toBe(CheckStatus.FAILED);
    expect(outcome.findings.some((f) => f.title === "2 interactive control(s) have no accessible name" && f.tags.join(",") === "a11y,controls")).toBe(true);
    expect(outcome.findings.some((f) => f.title === "3 duplicate element id(s) were found" && f.location === "main, cta, cta")).toBe(true);
    expect(outcome.findings.some((f) => f.title === "Positive tabindex values change the natural focus order" && f.tags.join(",") === "a11y,keyboard")).toBe(true);
    expect(outcome.findings.some((f) => f.title === "The document language is not declared" && f.tags.join(",") === "a11y,language")).toBe(true);
    expect(outcome.actual).toBe("0 image(s) without alt; 0 unlabeled control(s); 2 unnamed control(s); 3 duplicate id(s); 0 low-contrast control boundary(ies); 0 personal-data input(s) without declared purpose.");
    expect(outcome.metadata.manual_review_required).toBe(true);
  });
});

describe("LEM-053 runtime integration", () => {
  it("evaluates browser.accessibility from injected observations (implemented, not blocked)", async () => {
    const outcomes = new Map<string, CheckOutcome>();
    await runBrowserChecks({
      url: "https://example.test/",
      checks: [makeCheck("browser.accessibility", "Accessibility")],
      options: {
        playwrightLoader: () => Promise.resolve({ chromium: { launch: () => Promise.resolve({}) } }),
      },
      pageView: accessibleView(),
      onOutcome: (c, o) => outcomes.set(c.id, o),
    });
    expect(outcomes.get("browser.accessibility")?.status).toBe(CheckStatus.PASSED);
    expect(outcomes.get("browser.accessibility")?.metadata.manual_review_required).toBe(true);
    expect(outcomes.get("browser.accessibility")?.metadata?.not_implemented).not.toBe(true);
  });
});
