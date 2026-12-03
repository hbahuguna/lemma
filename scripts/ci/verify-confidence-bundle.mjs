#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCHEMA_VERSION = "lemma.ci.confidence-bundle/v1";

function failure(reasons) {
  return {
    schema_version: SCHEMA_VERSION,
    ok: false,
    run_id: null,
    report_schema_version: null,
    memory_digest: null,
    evidence_dir: null,
    checks: [
      {
        name: "bundle-shape",
        command: "bundle-shape",
        ok: false,
        exit_code: 1,
        schema_version: null,
        reason_codes: [...reasons],
      },
    ],
  };
}

function readFlags(argv) {
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") {
      flags.help = true;
      continue;
    }
    if (token !== "--bundle" && token !== "--cli") {
      throw new Error(`Unknown argument: ${token}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${token}`);
    }
    flags[token === "--bundle" ? "bundle" : "cli"] = value;
    index += 1;
  }
  return flags;
}

async function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "..", "..");

  let flags;
  try {
    flags = readFlags(process.argv.slice(2));
  } catch (error) {
    console.error(`[lemma] ${error instanceof Error ? error.message : String(error)}`);
    console.error(
      "Usage: node scripts/ci/verify-confidence-bundle.mjs --bundle <dir> [--cli <cli.js>]",
    );
    process.stdout.write(`${JSON.stringify(failure(["usage_error"]))}\n`);
    process.exitCode = 2;
    return;
  }

  if (flags.help) {
    console.error(
      "Usage: node scripts/ci/verify-confidence-bundle.mjs --bundle <dir> [--cli <cli.js>]",
    );
    process.stdout.write(`${JSON.stringify(failure(["help_requested"]))}\n`);
    process.exitCode = 2;
    return;
  }
  if (!flags.bundle) {
    console.error(
      "Usage: node scripts/ci/verify-confidence-bundle.mjs --bundle <dir> [--cli <cli.js>]",
    );
    process.stdout.write(`${JSON.stringify(failure(["bundle_missing"]))}\n`);
    process.exitCode = 2;
    return;
  }

  try {
    const entry = path.join(repoRoot, "packages", "cli", "dist", "index.js");
    const cliModule = await import(pathToFileURL(entry).href);
    const verifyConfidenceBundle = cliModule.verifyConfidenceBundle;
    if (typeof verifyConfidenceBundle !== "function") {
      throw new Error("Built @testradius/cli does not export verifyConfidenceBundle");
    }
    const cliPath = flags.cli
      ? path.resolve(process.cwd(), flags.cli)
      : path.join(repoRoot, "packages", "cli", "dist", "cli.js");
    const result = await verifyConfidenceBundle({
      bundleDir: path.resolve(process.cwd(), flags.bundle),
      cliPath,
      repoRoot,
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error(
      `[lemma] confidence-bundle verification could not start: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.stdout.write(`${JSON.stringify(failure(["verifier_unavailable"]))}\n`);
    process.exitCode = 2;
  }
}

await main();
