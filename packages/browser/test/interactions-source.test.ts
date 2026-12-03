import { describe, expect, it } from "vitest";

import { discoverInteractionPlan } from "../src/interactions.js";
import type { SourceFeature } from "@testradius/core";

const features: SourceFeature[] = [
  { id: "route-dashboard", kind: "route", label: "/dashboard", selector_hint: "", route_hint: "/dashboard", source: { path: "src/App.tsx", line: 2 } },
  { id: "button-save", kind: "button", label: "Save changes", selector_hint: '[data-testid="save-btn"]', route_hint: "", source: { path: "src/App.tsx", line: 3 } },
  { id: "toggle-dark", kind: "toggle", label: "Dark mode", selector_hint: '[role="switch"]', route_hint: "", source: { path: "src/App.tsx", line: 6 } },
  { id: "input-search", kind: "input", label: "Search", selector_hint: '[aria-label="Search"]', route_hint: "", source: { path: "src/App.tsx", line: 4 } },
  { id: "select-region", kind: "select", label: "Region", selector_hint: '[name="region"]', route_hint: "", option_hint: "EU", source: { path: "src/App.tsx", line: 5 } },
];

function fakePage(liveDom = false): any {
  return {
    refreshUrl: async () => {},
    evaluate: async (expression: string) => {
      if (String(expression).includes("const buttons =")) {
        return {
          liveDom,
          url: "https://example.test/",
          title: "Example",
          // Generic DOM controls intentionally differ from source features.
          buttons: [{ text: "Generic button", selector: "#generic" }],
          links: [],
          inputs: [{ type: "text", label: "Generic field", selector: "#generic-input" }],
          selects: [],
          toggles: [],
          forms: [],
          scrollHeight: 500,
          innerHeight: 900,
        };
      }
      return false;
    },
  };
}

describe("source-backed interaction planning", () => {
  it("uses source features as dedicated, named steps", async () => {
    const plan = await discoverInteractionPlan(fakePage(), "https://example.test", features, new Set());
    const names = plan.steps.map((s) => s.name);
    expect(names.some((n) => n.includes("Source route: /dashboard"))).toBe(true);
    expect(names.some((n) => n.includes("Source button: Save changes"))).toBe(true);
    expect(names.some((n) => n.includes("Source toggle: Dark mode"))).toBe(true);
    expect(names.some((n) => n.includes("Source input: Search"))).toBe(true);
    expect(names.some((n) => n.includes("Source select: Region"))).toBe(true);
    expect(names.some((n) => n.includes("Generic button"))).toBe(false);
    expect(names.some((n) => n.includes("Generic field"))).toBe(false);
    expect(plan.source).toBe("source-backed+cdp-auto");
  });

  it("narrows source-backed steps and live controls to a feature/flow focus", async () => {
    const plan = await discoverInteractionPlan(fakePage(), "https://example.test", features, new Set(), {
      featureFocus: "save changes",
    });
    const names = plan.steps.map((s) => s.name);
    expect(names.some((n) => n.includes("Source button: Save changes"))).toBe(true);
    expect(names.some((n) => n.includes("Source route: /dashboard"))).toBe(false);
    expect(names.some((n) => n.includes("Source toggle: Dark mode"))).toBe(false);
    expect(names.some((n) => n.includes("Generic field"))).toBe(false);
    expect(plan.coverage).toMatchObject({
      feature_focus: "save changes",
      focus_terms: ["save", "changes"],
      focus_matched_source_features: 1,
      focus_matched_live_controls: 0,
      focus_unmatched: false,
    });
    expect(plan.title).toContain("[focus: save changes]");
  });

  it("keeps live controls whose text matches the focus even without a source feature", async () => {
    const plan = await discoverInteractionPlan(fakePage(true), "https://example.test", features, new Set(), {
      featureFocus: "generic",
    });
    const names = plan.steps.map((s) => s.name);
    expect(names.some((n) => n.includes("Generic button"))).toBe(true);
    expect(names.some((n) => n.includes("Generic field"))).toBe(true);
    expect(names.some((n) => n.startsWith("Source "))).toBe(false);
    expect(plan.coverage).toMatchObject({
      focus_matched_source_features: 0,
      focus_matched_live_controls: 2,
      focus_unmatched: false,
    });
  });

  it("selects a custom combobox option that matches the feature focus", async () => {
    const page: any = {
      refreshUrl: async () => {},
      evaluate: async (expression: string) => {
        if (String(expression).includes("const buttons =")) {
          return {
            liveDom: true,
            url: "https://example.test/custom_dropdown",
            title: "Custom dropdown",
            buttons: [],
            links: [],
            inputs: [],
            selects: [
              {
                tag: "div",
                label: "Fruit",
                selector: "#fruit-combo",
                options: ["Apple", "Banana", "Mango", "Orange"],
              },
            ],
            toggles: [],
            forms: [],
            scrollHeight: 500,
            innerHeight: 900,
          };
        }
        return false;
      },
    };

    const plan = await discoverInteractionPlan(page, "https://example.test/custom_dropdown", [], new Set(), {
      featureFocus: "select Orange from the drop down",
    });
    const select = plan.steps.find((s) => s.action === "select");

    expect(select?.target).toBe("#fruit-combo");
    expect(select?.value).toBe("Orange");
    expect(plan.coverage).toMatchObject({
      focus_terms: ["orange"],
      focus_matched_live_controls: 1,
      focus_unmatched: false,
    });
  });

  it("marks unmatched feature focus as an explicit coverage gap", async () => {
    const plan = await discoverInteractionPlan(fakePage(), "https://example.test", features, new Set(), {
      featureFocus: "empty cart flow",
    });
    expect(plan.steps.some((s) => s.name.startsWith("Source "))).toBe(false);
    expect(plan.coverage).toMatchObject({
      feature_focus: "empty cart flow",
      focus_terms: ["empty", "cart"],
      focus_matched_source_features: 0,
      focus_matched_live_controls: 0,
      focus_unmatched: true,
    });
  });

  it("keeps a focused source route probe and marks it as matched", async () => {
    const plan = await discoverInteractionPlan(fakePage(), "https://example.test", features, new Set(), {
      featureFocus: "dashboard",
    });
    expect(plan.steps.some((s) => s.name.includes("Source route: /dashboard"))).toBe(true);
    expect(plan.coverage).toMatchObject({
      focus_matched_source_routes: 1,
      focus_unmatched: false,
    });
  });

  it("uses valid native picker values and skips readonly fields", async () => {
    const page: any = {
      refreshUrl: async () => {},
      evaluate: async (expression: string) => {
        if (String(expression).includes("const buttons =")) {
          return {
            liveDom: true,
            url: "https://example.test/date_pickers",
            title: "Date pickers",
            buttons: [],
            links: [],
            inputs: [
              { type: "date", label: "Date", selector: "#date" },
              { type: "time", label: "Time", selector: "#time" },
              { type: "datetime-local", label: "Date and time", selector: "#datetime" },
              { type: "month", label: "Month", selector: "#month" },
              { type: "week", label: "Week", selector: "#week" },
              { type: "text", label: "Appointment", selector: "#widget-date", readonly: true },
            ],
            selects: [],
            toggles: [],
            forms: [],
            scrollHeight: 500,
            innerHeight: 900,
          };
        }
        return false;
      },
    };

    const plan = await discoverInteractionPlan(page, "https://example.test/date_pickers", [], new Set());
    const fills = plan.steps.filter((s) => s.action === "fill");

    expect(fills.find((s) => s.target === "#date")?.value).toBe("2026-06-15");
    expect(fills.find((s) => s.target === "#time")?.value).toBe("14:30");
    expect(fills.find((s) => s.target === "#datetime")?.value).toBe("2026-06-15T14:30");
    expect(fills.find((s) => s.target === "#month")?.value).toBe("2026-06");
    expect(fills.find((s) => s.target === "#week")?.value).toBe("2026-W25");
    expect(fills.some((s) => s.target === "#widget-date")).toBe(false);
  });

  it("does not repeat the same feature across crawled pages", async () => {
    const dedupe = new Set<string>();
    const first = await discoverInteractionPlan(fakePage(), "https://example.test", features, dedupe);
    const second = await discoverInteractionPlan(fakePage(), "https://example.test/about", features, dedupe);
    const key = (s: { action: string; target: string; value: string }) => `${s.action}|${s.target}|${s.value}`;
    const firstFeatureSteps = first.steps.filter((s) => s.name.startsWith("Source "));
    const secondFeatureSteps = second.steps.filter((s) => s.name.startsWith("Source "));
    expect(firstFeatureSteps.length).toBeGreaterThan(0);
    expect(secondFeatureSteps.length).toBe(0);
    expect(new Set(firstFeatureSteps.map(key)).size).toBe(firstFeatureSteps.length);
  });
});
