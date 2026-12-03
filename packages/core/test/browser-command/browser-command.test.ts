import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { runBrowserInspection } from "../../src/index.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lemma-browser-cmd-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function observationMetadata(observation: Record<string, unknown>): Record<string, unknown> {
  const value = observation.metadata;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

describe("LEM-167 browser inspection command (core)", () => {
  it("writes durable inspection evidence under .lemma/evidence/<run_id>/browser/ and scopes checks", async () => {
    await withTempDir(async (root) => {
      const result = await runBrowserInspection({
        target: "https://example.com",
        checks: ["browser.load"],
        runId: "run-browser-core-1",
        root,
        options: { noBrowser: true } as any,
      } as any);

      expect(result.run_id).toBe("run-browser-core-1");
      expect(result.scoped_checks).toEqual(["browser.load"]);
      expect(result.evidence_dir).toContain(path.join(".lemma", "evidence", "run-browser-core-1", "browser"));

      const inspectionPath = path.join(root, ".lemma", "evidence", "run-browser-core-1", "browser", "inspection.json");
      const raw = await fs.readFile(inspectionPath, "utf8");
      const persisted = JSON.parse(raw);
      expect(persisted.run_id).toBe("run-browser-core-1");
      expect(persisted.observations[0]?.check_id).toBe("browser.load");
      expect(persisted.observations[0]?.fix_prompt).toBeTruthy();
    });
  });

  it("blocked browser-unavailable run has explicit blocker and no fabricated screenshot", async () => {
    await withTempDir(async (root) => {
      const result = await runBrowserInspection({
        target: "https://example.com",
        checks: ["browser.load", "browser.console"],
        runId: "run-browser-core-blocked",
        root,
        options: { noBrowser: true } as any,
      } as any);

      expect(result.status).toBe("blocked");
      expect(result.blocked).toBe(true);
      expect(result.blocker?.reason || result.observations[0]?.blocker?.reason).toBeTruthy();
      for (const obs of result.observations) {
        expect(obs.evidence?.screenshot ?? null).toBeNull();
      }
    });
  });

  it("records a feature/flow focus in the deterministic test plan", async () => {
    await withTempDir(async (root) => {
      const result = await runBrowserInspection({
        target: "https://example.com/checkout",
        checks: ["browser.load"],
        runId: "run-browser-core-focus",
        root,
        options: { noBrowser: true, featureFocus: "empty cart flow" } as any,
      } as any);

      expect(result.test_plan.intent).toBe("Lemma browser assessment: empty cart flow");
      expect(result.test_plan.scope_notes.some((note) => note.includes("Feature/flow focus requested: empty cart flow"))).toBe(true);
    });
  });

  it("mobile-pack records desktop, tablet, and mobile viewport runs in one report", async () => {
    await withTempDir(async (root) => {
      const result = await runBrowserInspection({
        target: "https://example.com",
        checks: ["browser.load"],
        runId: "run-browser-core-viewports",
        root,
        options: { noBrowser: true, mobilePack: true },
      });

      expect(result.run_id).toBe("run-browser-core-viewports");
      expect((result.viewports ?? []).map((v) => v.label)).toEqual(["desktop", "tablet", "mobile"]);
      expect((result.viewports ?? []).map((v) => v.run_id)).toEqual([
        "run-browser-core-viewports-desktop",
        "run-browser-core-viewports-tablet",
        "run-browser-core-viewports-mobile",
      ]);
      expect(result.observations).toHaveLength(3);
      expect(result.observations.map((o) => {
        const viewport = observationMetadata(o).viewport;
        return typeof viewport === "string" ? viewport : "";
      })).toEqual(["desktop", "tablet", "mobile"]);
      expect(result.observations.map((o) => {
        const width = observationMetadata(o).viewport_width;
        return typeof width === "number" ? width : 0;
      })).toEqual([1440, 768, 390]);
      expect(result.scoped_checks).toEqual(["browser.load"]);
      expect(result.test_plan.summary.total).toBeGreaterThan(0);

      const parsed: unknown = JSON.parse(await fs.readFile(
        path.join(root, ".lemma", "evidence", "run-browser-core-viewports", "browser", "inspection.json"),
        "utf8",
      ));
      const persisted = parsed as Record<string, unknown>;
      expect(persisted.viewports).toHaveLength(3);
      expect(persisted.runs).toHaveLength(3);
    });
  });
});
