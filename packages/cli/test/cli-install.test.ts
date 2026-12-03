import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { DEFAULT_HOST_INSTALL_LAYOUTS, HOST_IDS } from "@testradius/adapters-sdk";
import { EXIT_CODES } from "@testradius/core";

import { main, type CliIO } from "../src/index.js";

function omitEnv(env: NodeJS.ProcessEnv, key: string): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...env };
  delete copy[key];
  return copy;
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-install-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeIo(): { io: CliIO; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { io: { stdout: (t) => stdout.push(t), stderr: (t) => stderr.push(t) }, stdout, stderr };
}

function parseSingleJson(stdout: string[]): Record<string, unknown> {
  expect(stdout).toHaveLength(1);
  return JSON.parse(stdout[0] ?? "{}") as Record<string, unknown>;
}

describe("LEM-107 install command", () => {
  it("installs deterministic host assets for opencode and reports JSON result", async () => {
    await withTempDir(async (dir) => {
      const { io, stdout, stderr } = makeIo();
      const code = await main(["install", "opencode", "--dir", dir, "--cli", "lemma"], io);
      expect(code).toBe(EXIT_CODES.pass);
      expect(stderr).toEqual([]);
      const payload = parseSingleJson(stdout);
      expect(payload.status).toBe("installed");
      expect(payload.command).toBe("install");
      expect(payload.host).toBe("opencode");
      expect(payload.dir).toBe(path.resolve(dir));
      expect(payload.dry_run).toBe(false);
      expect(payload.force).toBe(false);
      expect(payload.planned).toBe(72); // 60 catalog + 8 operational + 1 skill + 2 plugin assets + 1 launcher
      expect(payload.written).toBe(72);
      expect(payload.skipped).toBe(0);

      const commandsDir = path.join(dir, ".opencode", "commands");
      const files = await readdir(commandsDir);
      expect(files).toContain("lemma-browser.md");
      expect(files).toContain("lemma-security.md");
      expect(files).toContain("lemma-demo.md");
      expect(files).toContain("lemma.md");
      expect(files).toContain("lemma-status.md");
      expect(files).toContain("lemma-report.md");
      expect(files).toContain("lemma-abort.md");
      expect(files).toContain("lemma-verify-evidence.md");
      expect(files).toContain("lemma-orchestrate.md");
      expect(files).toContain("lemma-replay.md");
      expect(files).toContain("lemma-memory.md");
      expect(files.length).toBe(68);

      const browser = await readFile(path.join(commandsDir, "lemma-browser.md"), "utf8");
      expect(browser).toContain("Require a reachable `http(s)` URL");
      expect(browser).toContain("lemma browser <URL>");
      expect(browser).toContain("--mobile-pack");
      expect(browser).toContain("tablet (768x1024)");
      expect(browser).toContain("Do not substitute");
      expect(browser).not.toContain("/Users/");
      const demo = await readFile(path.join(commandsDir, "lemma-demo.md"), "utf8");
      expect(demo).toContain("static");
      expect(demo).toContain("live browser");
      const security = await readFile(path.join(commandsDir, "lemma-security.md"), "utf8");
      expect(security).toContain(
        "lemma browser <URL> --no-crawl --check browser.security --check browser.links",
      );
      expect(security).not.toMatch(/^ {3}lemma browser <URL>\s*$/m);
      const help = await readFile(path.join(commandsDir, "lemma-help.md"), "utf8");
      expect(help).toContain("information-only");
      expect(help).toContain("`/lemma:lemma-help`");
      expect(help).not.toContain("lemma plan --target");
      expect(help).not.toContain("lemma browser <URL>");
      const status = await readFile(path.join(commandsDir, "lemma-status.md"), "utf8");
      expect(status).toContain("lemma status --root .lemma");
      const memory = await readFile(path.join(commandsDir, "lemma-memory.md"), "utf8");
      expect(memory).toContain("lemma memory status --root .lemma");
      expect(memory).toContain("lemma memory show --root .lemma [--id <entry-id>]");
      expect(memory).toContain("lemma memory verify --root .lemma [--scope-json <scope-json>]");
      expect(memory).toContain("lemma memory diff --root .lemma --baseline <dir-or-log>");
      expect(memory).toContain("lemma memory diff --root .lemma --report <report.json>");
      for (const forbidden of [
        "lemma memory append",
        "lemma memory promote",
        "lemma memory propose",
        "lemma memory retire",
        "lemma memory sweep",
      ]) {
        expect(memory, forbidden).not.toContain(forbidden);
      }

      const skill = await readFile(path.join(dir, ".opencode", "skills", "lemma", "SKILL.md"), "utf8");
      expect(skill).toContain("name: lemma");
      expect(skill).toContain("60 Lemma commands");
      expect(skill).toContain("Deterministic harness owns execution, evidence, and scoring");

      const launcher = await readFile(path.join(dir, ".opencode", "bin", "lemma"), "utf8");
      expect(launcher).toContain("#!/bin/sh");
      expect(launcher).toContain("exec ");
      expect(launcher).toContain('"$@"');
    });
  });

  it("installs the read-only memory command for every supported host", async () => {
    await withTempDir(async (dir) => {
      for (const host of HOST_IDS) {
        const target = path.join(dir, host);
        const { io, stdout, stderr } = makeIo();
        const code = await main(["install", host, "--dir", target, "--cli", "lemma"], io);
        expect(code, host).toBe(EXIT_CODES.pass);
        expect(stderr, host).toEqual([]);
        expect(parseSingleJson(stdout).host, host).toBe(host);

        const commandPath = path.join(
          target,
          DEFAULT_HOST_INSTALL_LAYOUTS[host].commandsDir,
          "lemma-memory.md",
        );
        const memory = await readFile(commandPath, "utf8");
        expect(memory, host).toContain("lemma memory status --root .lemma");
        expect(memory, host).toContain("lemma memory diff --root .lemma --report <report.json>");
        for (const forbidden of [
          "lemma memory append",
          "lemma memory promote",
          "lemma memory propose",
          "lemma memory retire",
          "lemma memory sweep",
        ]) {
          expect(memory, `${host}:${forbidden}`).not.toContain(forbidden);
        }
      }
    });
  });

  it("resolves the CLI at runtime when --cli is omitted (no baked machine paths, LEM-272)", async () => {
    await withTempDir(async (dir) => {
      const { io, stdout } = makeIo();
      const code = await main(["install", "opencode", "--dir", dir], io);
      expect(code).toBe(EXIT_CODES.pass);
      parseSingleJson(stdout);
      const browser = await readFile(path.join(dir, ".opencode", "commands", "lemma-browser.md"), "utf8");
      expect(browser).toContain("--mobile-pack");
      const match = browser.match(/^\s{2}(.+?) browser <URL>/m);
      expect(match).toBeTruthy();
      // Commands invoke the project-local launcher, never a machine-local path.
      expect((match?.[1] ?? "").trim()).toBe(".opencode/bin/lemma");
      expect(browser).not.toContain("/Users/");
      const launcher = await readFile(path.join(dir, ".opencode", "bin", "lemma"), "utf8");
      expect(launcher).toContain("#!/bin/sh");
      expect(launcher).toContain('if [ -n "${LEMMA_CLI_BIN:-}" ]; then');
      expect(launcher).toContain('exec node "$LEMMA_CLI_BIN" "$@"');
      expect(launcher).toContain('exec "./node_modules/.bin/lemma" "$@"');
      expect(launcher).toContain("exec npx -y @testradius/cli");
      expect(launcher).not.toContain("/Users/");
    });
  });

  it("launcher resolves LEMMA_CLI_BIN first, then the project-local CLI (LEM-272)", async () => {
    await withTempDir(async (dir) => {
      const { io } = makeIo();
      const code = await main(["install", "opencode", "--dir", dir], io);
      expect(code).toBe(EXIT_CODES.pass);
      const launcher = path.join(dir, ".opencode", "bin", "lemma");

      // 1. LEMMA_CLI_BIN pointing at a .js entry runs it with node.
      const envStub = path.join(dir, "stub-cli.js");
      await writeFile(envStub, 'console.log("ENV_STUB", process.argv.slice(2).join(" "))\n', "utf8");
      const envRun = spawnSync(launcher, ["plan", "--help"], {
        env: { ...omitEnv(process.env, "LEMMA_CLI_BIN"), LEMMA_CLI_BIN: envStub },
      });
      expect(envRun.status).toBe(0);
      expect(String(envRun.stdout)).toContain("ENV_STUB plan --help");

      // 2. Without LEMMA_CLI_BIN, a project-local ./node_modules/.bin/lemma wins.
      const localBinDir = path.join(dir, "node_modules", ".bin");
      await mkdir(localBinDir, { recursive: true });
      const localStub = path.join(localBinDir, "lemma");
      await writeFile(localStub, '#!/bin/sh\necho "LOCAL_STUB $@"\n', "utf8");
      await chmod(localStub, 0o755);
      const localRun = spawnSync(launcher, ["status"], {
        cwd: dir,
        env: omitEnv(process.env, "LEMMA_CLI_BIN"),
      });
      expect(localRun.status).toBe(0);
      expect(String(localRun.stdout)).toContain("LOCAL_STUB status");
      // The npx fallback stays a content-level contract (executed only when no
      // override and no project-local CLI exist; running it here would hit the
      // network and violate the deterministic-tests rule).
    });
  });

  it("bakes a custom invocation when --cli is provided", async () => {
    await withTempDir(async (dir) => {
      const { io } = makeIo();
      const code = await main(["install", "opencode", "--dir", dir, "--cli", "docker run --rm cli"], io);
      expect(code).toBe(EXIT_CODES.pass);
      const browser = await readFile(path.join(dir, ".opencode", "commands", "lemma-browser.md"), "utf8");
      expect(browser).toContain("docker run --rm cli browser <URL>");
      const launcher = await readFile(path.join(dir, ".opencode", "bin", "lemma"), "utf8");
      expect(launcher).toContain('exec docker run --rm cli "$@"');
    });
  });

  it("does not write through an existing launcher symlink", async () => {
    await withTempDir(async (dir) => {
      const target = path.join(dir, "cli-target.js");
      await (await import("node:fs/promises")).writeFile(target, "REAL CLI\n", "utf8");
      const binDir = path.join(dir, ".opencode", "bin");
      await (await import("node:fs/promises")).mkdir(binDir, { recursive: true });
      await symlink(target, path.join(binDir, "lemma"));
      const { io } = makeIo();
      await main(["install", "opencode", "--dir", dir, "--cli", "lemma", "--force"], io);
      expect(await readFile(target, "utf8")).toBe("REAL CLI\n");
      const launcher = await readFile(path.join(binDir, "lemma"), "utf8");
      expect(launcher).toContain("#!/bin/sh");
    });
  });

  it("supports dry-run and skip/force overwrite behavior", async () => {
    await withTempDir(async (dir) => {
      const dry = makeIo();
      const dryCode = await main(["install", "opencode", "--dir", dir, "--dry-run"], dry.io);
      expect(dryCode).toBe(EXIT_CODES.pass);
      const dryPayload = parseSingleJson(dry.stdout);
      expect(dryPayload.status).toBe("dry_run");
      expect(dryPayload.written).toBe(72);
      expect(dryPayload.skipped).toBe(0);
      await expect(stat(path.join(dir, ".opencode"))).rejects.toBeTruthy();

      const first = makeIo();
      await main(["install", "opencode", "--dir", dir], first.io);
      const cmdPath = path.join(dir, ".opencode", "commands", "lemma.md");
      const before = await readFile(cmdPath, "utf8");

      const skip = makeIo();
      const skipCode = await main(["install", "opencode", "--dir", dir], skip.io);
      expect(skipCode).toBe(EXIT_CODES.pass);
      const skipPayload = parseSingleJson(skip.stdout);
      expect(skipPayload.status).toBe("installed");
      expect(skipPayload.written).toBe(0);
      expect(skipPayload.skipped).toBe(72);
      expect(await readFile(cmdPath, "utf8")).toBe(before);

      const forced = makeIo();
      const forcedCode = await main(["install", "opencode", "--dir", dir, "--force"], forced.io);
      expect(forcedCode).toBe(EXIT_CODES.pass);
      const forcedPayload = parseSingleJson(forced.stdout);
      expect(forcedPayload.written).toBe(72);
      expect(forcedPayload.skipped).toBe(0);
    });
  });

  it("rejects unsupported hosts as structured usage errors", async () => {
    await withTempDir(async (dir) => {
      const { io, stdout } = makeIo();
      const code = await main(["install", "unknown-host", "--dir", dir], io);
      expect(code).toBe(EXIT_CODES.harnessError);
      const payload = parseSingleJson(stdout);
      expect(payload.ok).toBe(false);
      const err = payload.error as Record<string, unknown>;
      expect(err.type).toBe("CliUsageError");
      expect(String(err.message)).toContain("Unsupported install host");
    });
  });
});
