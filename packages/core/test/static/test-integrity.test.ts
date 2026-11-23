import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  CheckStatus,
  EvidenceStore,
  Severity,
  SourceInspector,
  StaticCheckRunner,
} from "../../src/index.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-test-integrity-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function touch(file: string, content = "") {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

describe("LEM-223 static.test_integrity", () => {
  it("captures a pre-run baseline and passes on unchanged test files", async () => {
    await withTempDir(async (root) => {
      await touch(path.join(root, "tests", "app.test.ts"), "test('ok', () => { expect(1).toBe(1); });\n");
      const inventory = new SourceInspector(root).discover();
      const evidence = new EvidenceStore(root, "run-integrity");
      const runner = new StaticCheckRunner(root, inventory, evidence);

      const capture = await runner.run({ id: "static.test_integrity" });
      expect(capture.status).toBe(CheckStatus.PASSED);
      expect(capture.actual).toContain("Captured test integrity baseline");
      expect(capture.metadata?.test_integrity).toEqual({ mode: "capture", files: 1 });

      const verify = await runner.run({ id: "static.test_integrity" });
      expect(verify.status).toBe(CheckStatus.PASSED);
      expect(verify.actual).toContain("Test integrity verified");
      expect(verify.metadata?.test_integrity).toEqual({ mode: "verify", files: 1 });
    });
  });

  it("fails when a baseline test file is modified", async () => {
    await withTempDir(async (root) => {
      const testFile = path.join(root, "tests", "app.test.ts");
      await touch(testFile, "test('ok', () => { expect(1).toBe(1); });\n");
      const inventory = new SourceInspector(root).discover();
      const evidence = new EvidenceStore(root, "run-integrity-mod");
      const runner = new StaticCheckRunner(root, inventory, evidence);

      await runner.run({ id: "static.test_integrity" });
      await touch(testFile, "test('ok', () => { expect(true).toBe(true); });\n");

      const verify = await runner.run({ id: "static.test_integrity" });
      expect(verify.status).toBe(CheckStatus.FAILED);
      expect(verify.findings.some((f) => f.title.includes("modified"))).toBe(true);
      expect(verify.findings[0]?.severity).toBe(Severity.HIGH);
    });
  });

  it("fails when a baseline test file is deleted", async () => {
    await withTempDir(async (root) => {
      const testFile = path.join(root, "tests", "app.test.ts");
      await touch(testFile, "test('ok', () => { expect(1).toBe(1); });\n");
      const inventory = new SourceInspector(root).discover();
      const evidence = new EvidenceStore(root, "run-integrity-del");
      const runner = new StaticCheckRunner(root, inventory, evidence);

      await runner.run({ id: "static.test_integrity" });
      await rm(testFile);

      const verify = await runner.run({ id: "static.test_integrity" });
      expect(verify.status).toBe(CheckStatus.FAILED);
      expect(verify.findings.some((f) => f.title.includes("deleted"))).toBe(true);
    });
  });

  it("fails when a baseline test file gains a new skip", async () => {
    await withTempDir(async (root) => {
      const testFile = path.join(root, "tests", "app.test.ts");
      await touch(testFile, "test('ok', () => { expect(1).toBe(1); });\n");
      const inventory = new SourceInspector(root).discover();
      const evidence = new EvidenceStore(root, "run-integrity-skip");
      const runner = new StaticCheckRunner(root, inventory, evidence);

      await runner.run({ id: "static.test_integrity" });
      await touch(testFile, "test.skip('ok', () => { expect(1).toBe(1); });\n");

      const verify = await runner.run({ id: "static.test_integrity" });
      expect(verify.status).toBe(CheckStatus.FAILED);
      expect(verify.findings.some((f) => f.title.includes("new_skip") || f.tags.includes("new_skip"))).toBe(true);
    });
  });

  it("returns blocked when baseline cannot be captured", async () => {
    await withTempDir(async (root) => {
      // Create a test file in inventory, then remove it before capture to force read error
      await touch(path.join(root, "tests", "app.test.ts"), "test('ok', () => {});\n");
      const inventory = new SourceInspector(root).discover();
      await rm(path.join(root, "tests", "app.test.ts"));

      const evidence = new EvidenceStore(root, "run-integrity-blocked");
      const runner = new StaticCheckRunner(root, inventory, evidence);
      const outcome = await runner.run({ id: "static.test_integrity" });
      expect(outcome.status).toBe(CheckStatus.BLOCKED);
      expect(outcome.actual).toContain("Could not capture test integrity baseline");
    });
  });
});
