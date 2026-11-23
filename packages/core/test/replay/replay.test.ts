import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  EvidenceStore,
  Orchestrator,
  StateStore,
  createDefaultPhaseHandlers,
  RELEASE_CONFIDENCE,
  ReportV1Schema,
  buildReport,
  replayReport,
  normalizeReplayReport,
} from "../../src/index.js";

async function makeTempDir(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "lemma-replay-"));
}

describe("LEM-226 replay proof", () => {
  it("recomputes checks, score, gate, and decision and exits equal on matching report", async () => {
    const root = await makeTempDir();
    try {
      await mkdir(path.join(root, "src"), { recursive: true });
      await writeFile(path.join(root, "src", "index.ts"), "export const ok = true;\n", "utf8");
      const store = new StateStore(root);
      const orch = new Orchestrator({ store, handlers: createDefaultPhaseHandlers({ noBrowser: true }) });
      const state = await orch.run({
        target: root,
        intent: "Assess release readiness of the target.",
        noBrowser: true,
        seed: 1,
        clockMode: "frozen",
        frozenClock: "2026-01-01T00:00:00Z",
      });
      const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });
      const evidenceDir = path.join(root, ".lemma", "evidence", state.run_id);
      const result = replayReport({ report: report as unknown as Record<string, unknown>, evidenceDir, root });

      expect(result.equal).toBe(true);
      expect(result.ok).toBe(true);
      expect(result.tampered).toBe(false);
      expect(result.diffs).toEqual([]);
      expect(result.recomputed.decision).toBe(String((report as any).decision.decision));
      expect(result.recomputed.score).toBe(Number((report as any).confidence.score));
      expect(result.recomputed.gate_status).toBe(String((report as any).confidence.gate.status));

      // AC6: replay results are additive to the report and covered by schema/contract tests
      const withReplay = { ...(report as any), replay: result };
      expect(() => ReportV1Schema.parse(withReplay)).not.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports field-level diff and nonzero-equivalent drift on tampered evidence", async () => {
    const root = await makeTempDir();
    try {
      await mkdir(path.join(root, "src"), { recursive: true });
      await writeFile(path.join(root, "src", "index.ts"), "export const ok = true;\n", "utf8");
      const store = new StateStore(root);
      const orch = new Orchestrator({ store, handlers: createDefaultPhaseHandlers({ noBrowser: true }) });
      const state = await orch.run({
        target: root,
        intent: "Assess release readiness of the target.",
        noBrowser: true,
        seed: 2,
        clockMode: "frozen",
        frozenClock: "2026-01-01T00:00:00Z",
      });
      const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root }) as unknown as Record<string, unknown>;
      const evidenceDir = path.join(root, ".lemma", "evidence", state.run_id);

      // Tamper with manifest to simulate evidence drift
      const manifestPath = path.join(evidenceDir, "manifest.json");
      const raw = await readFile(manifestPath, "utf8");
      const manifest = JSON.parse(raw);
      manifest.generated_at = "1999-01-01T00:00:00Z";
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

      const result = replayReport({ report, evidenceDir, root });
      expect(result.ok).toBe(false);
      expect(result.equal).toBe(false);
      expect(result.tampered).toBe(true);
      expect(result.diffs.some((d) => d.path === "evidence.manifest")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("CLI replay exit-code check: equal => 0, drift/tampered => 1", async () => {
    const root = await makeTempDir();
    try {
      await mkdir(path.join(root, "src"), { recursive: true });
      await writeFile(path.join(root, "src", "index.ts"), "export const ok = true;\n", "utf8");
      const store = new StateStore(root);
      const orch = new Orchestrator({ store, handlers: createDefaultPhaseHandlers({ noBrowser: true }) });
      const state = await orch.run({
        target: root,
        intent: "Assess release readiness of the target.",
        noBrowser: true,
        seed: 3,
        clockMode: "frozen",
        frozenClock: "2026-01-01T00:00:00Z",
      });
      const report = buildReport(state, RELEASE_CONFIDENCE, {}, undefined, { root });
      const reportPath = path.join(root, "report.json");
      await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
      const evidenceDir = path.join(root, ".lemma", "evidence", state.run_id);

      const { replayCommand } = await import("../../../cli/src/commands.js");
      const io = { stdout: () => {}, stderr: () => {} };
      const ok = await replayCommand(["--report", reportPath, "--evidence", evidenceDir, "--root", root], io);
      expect(ok.exitCode ?? 0).toBe(0);
      expect((ok.stdoutJson as any).ok).toBe(true);

      // Tamper evidence
      const manifestPath = path.join(evidenceDir, "manifest.json");
      const raw = await readFile(manifestPath, "utf8");
      const manifest = JSON.parse(raw);
      manifest.generated_at = "1999-01-01T00:00:00Z";
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
      const bad = await replayCommand(["--report", reportPath, "--evidence", evidenceDir, "--root", root], io);
      expect(bad.exitCode).toBe(1);
      expect((bad.stdoutJson as any).ok).toBe(false);
      expect((bad.stdoutJson as any).diffs.some((d: any) => d.path === "evidence.manifest")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
