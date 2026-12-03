import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type * as LemmaCore from "@testradius/core";

const { browserRunSpy } = vi.hoisted(() => ({
  browserRunSpy: vi.fn((_params: Record<string, unknown>) => ({
    schema_version: "lemma.browser_inspection/v1",
    run_id: "browser-viewport-route",
    target: {},
    status: "completed",
    blocked: false,
    scoped_checks: [],
    observations: [],
    evidence_dir: ".lemma/evidence/browser-viewport-route/browser",
    summary: {},
    test_plan: { summary: { total: 0 } },
    deterministic: { fix_prompts: "check-derived" },
  })),
}));

vi.mock("@testradius/core", async (importOriginal) => {
  const actual = await importOriginal<typeof LemmaCore>();
  return { ...actual, runBrowserInspection: browserRunSpy };
});

import { ManagerSession } from "../../src/manager-session.js";

const tempDirs: string[] = [];
afterEach(async () => {
  browserRunSpy.mockClear();
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe("LEM-220 OpenCode browser slash route", () => {
  it("runs the three-viewport browser matrix for a bare /lemma-browser", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "lemma-mgr-browser-viewports-"));
    tempDirs.push(cwd);
    const session = new ManagerSession({
      cwd,
      goal: "/lemma-browser https://example.test",
      sink: () => {},
      determinism: { seed: 1, clockMode: "frozen", frozenClock: "2026-11-16T00:00:00Z" },
    });

    const state = await session.run({
      runHarness: () => Promise.resolve(JSON.stringify({ ok: true })),
      askLlm: () => Promise.resolve(JSON.stringify({ done: true })),
      sendFinal: () => Promise.resolve(),
    });

    expect(state.status).toBe("completed");
    expect(browserRunSpy).toHaveBeenCalledTimes(1);
    const params = browserRunSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params.target).toBe("https://example.test");
    expect(params.options).toMatchObject({
      headed: true,
      crawl: true,
      mobilePack: true,
    });
  });

  it("forwards explicit viewport overrides from the slash command", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "lemma-mgr-browser-override-"));
    tempDirs.push(cwd);
    const session = new ManagerSession({
      cwd,
      goal: "/lemma-browser https://example.test --no-mobile",
      sink: () => {},
      determinism: { seed: 1, clockMode: "frozen", frozenClock: "2026-11-16T00:00:00Z" },
    });

    await session.run({
      runHarness: () => Promise.resolve(JSON.stringify({ ok: true })),
      askLlm: () => Promise.resolve(JSON.stringify({ done: true })),
      sendFinal: () => Promise.resolve(),
    });

    const params = browserRunSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    const options = params.options as Record<string, unknown>;
    expect(options).not.toHaveProperty("mobilePack");
    expect(options).not.toHaveProperty("mobile");
  });
});
