import { describe, expect, it } from "vitest";

import { CheckStatus } from "@testradius/core";
import { evaluateBrowserCheck, type BrowserPageView } from "../src/index.js";

const evidenceRefs = {
  snapshot: "evidence/dom-snapshot.json",
  navigation: "evidence/navigation.json",
  console: "evidence/console.json",
  network: "evidence/network.json",
};

/** The mid-parse capture shape observed in run-167d5f3154: lang parsed, no content. */
function notReadyView(): BrowserPageView {
  return {
    navigation: { url: "https://the-internet.herokuapp.com/forgot_password", finalUrl: "https://the-internet.herokuapp.com/forgot_password", status: 200 },
    snapshot: {
      title: "",
      bodyTextLength: 0,
      lang: "en",
      links: [],
      images: [],
      inputs: [],
      controls: [],
      duplicateIds: [],
      positiveTabindex: 0,
      pageReadiness: { ready: false, ready_state: "loading", waited_ms: 15000 },
    },
    consoleMessages: [{ type: "error", text: "boom" }],
    pageErrors: [],
    networkEntries: [{ url: "https://the-internet.herokuapp.com/forgot_password", status: 200, failed: false, method: "GET" }],
    cookies: [],
    evidenceRefs,
  };
}

describe("LEM-263 page-readiness gating", () => {
  it("blocks DOM-dependent checks on an empty (mid-parse) capture instead of passing or failing", () => {
    for (const id of ["browser.load", "browser.content", "browser.links", "browser.accessibility", "browser.overflow", "browser.focus_order"]) {
      const outcome = evaluateBrowserCheck(id, notReadyView());
      expect(outcome.status, id).toBe(CheckStatus.BLOCKED);
      expect(outcome.findings, id).toEqual([]);
      expect(String(outcome.blocker?.boundary ?? ""), id).toMatch(/DOM was never ready/i);
      expect(outcome.blocker?.unblock_evidence?.[0] ?? "", id).toMatch(/--timeout-ms/);
      expect(outcome.metadata?.blocked_by, id).toBe("page_readiness");
      expect(outcome.actual, id).toContain("HTTP 200 was received");
    }
  });

  it("still evaluates transport/runtime checks on the same empty capture", () => {
    for (const id of ["browser.console", "browser.network", "browser.security"]) {
      const outcome = evaluateBrowserCheck(id, notReadyView());
      expect(outcome.status, id).not.toBe(CheckStatus.BLOCKED);
    }
    const consoleOutcome = evaluateBrowserCheck("browser.console", notReadyView());
    expect(consoleOutcome.status).toBe(CheckStatus.FAILED);
  });

  it("does not gate populated captures", () => {
    const view = notReadyView();
    const outcome = evaluateBrowserCheck("browser.accessibility", {
      ...view,
      snapshot: {
        ...view.snapshot,
        title: "The Internet",
        bodyTextLength: 101,
        inputs: [{ selector: "#email", id: "email", name: "email", type: "text", autocomplete: "", label: "E-mail", hasLabel: true }],
        controls: [{ selector: "#email", tag: "input", role: "", name: "E-mail", tabindex: "" }],
        pageReadiness: { ready: true, ready_state: "complete", waited_ms: 300 },
      },
    });
    expect(outcome.status).toBe(CheckStatus.FAILED);
    expect(outcome.findings.length).toBeGreaterThan(0);
    expect(outcome.metadata?.blocked_by).toBeUndefined();
  });

  it("keeps the navigation-failure rule ahead of the readiness gate", () => {
    const view = notReadyView();
    const outcome = evaluateBrowserCheck("browser.accessibility", {
      ...view,
      navigation: { ...view.navigation, error: "net::ERR_CONNECTION_REFUSED" },
    });
    expect(outcome.status).toBe(CheckStatus.BLOCKED);
    expect(String(outcome.blocker?.boundary ?? "")).toMatch(/Navigation did not complete/);
  });

  it("records the observed readiness state in the blocked detail", () => {
    const outcome = evaluateBrowserCheck("browser.content", notReadyView());
    expect(outcome.actual).toContain("document readyState: loading");
  });

  it("leaves legacy views without the readiness marker evaluable (backward compatible)", () => {
    const view = notReadyView();
    const legacy = { ...view, snapshot: { ...view.snapshot, pageReadiness: undefined } };
    const outcome = evaluateBrowserCheck("browser.accessibility", legacy);
    expect(outcome.status).toBe(CheckStatus.PASSED);
    expect(outcome.findings).toEqual([]);
  });

  it("evaluates a not-ready capture that still recorded DOM content", () => {
    const view = notReadyView();
    const outcome = evaluateBrowserCheck("browser.accessibility", {
      ...view,
      snapshot: { ...view.snapshot, title: "The Internet", bodyTextLength: 90, pageReadiness: { ready: false, ready_state: "loading", waited_ms: 15000 } },
    });
    expect(outcome.status).not.toBe(CheckStatus.BLOCKED);
  });
});
