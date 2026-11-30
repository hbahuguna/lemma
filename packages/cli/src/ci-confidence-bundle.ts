import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const CONFIDENCE_BUNDLE_SCHEMA_VERSION = "lemma.ci.confidence-bundle/v1" as const;

export interface BundleCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type BundleCommandRunner = (
  args: readonly string[],
  cwd: string,
) => Promise<BundleCommandResult>;

export interface VerifyConfidenceBundleOptions {
  bundleDir: string;
  cliPath?: string;
  repoRoot?: string;
  runner?: BundleCommandRunner;
}

export interface BundleCheck {
  name: string;
  command: string;
  ok: boolean;
  exit_code: number;
  schema_version: string | null;
  reason_codes: string[];
}

export interface ConfidenceBundleVerification {
  schema_version: typeof CONFIDENCE_BUNDLE_SCHEMA_VERSION;
  ok: boolean;
  run_id: string | null;
  report_schema_version: string | null;
  memory_digest: string | null;
  evidence_dir: string | null;
  checks: BundleCheck[];
}

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonObject(text: string): JsonObject | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isJsonObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function pushReason(reasons: string[], reason: string): void {
  if (!reasons.includes(reason)) reasons.push(reason);
}

function stringField(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function nestedString(value: unknown, ...keys: readonly string[]): string | null {
  let current: unknown = value;
  for (const key of keys) {
    if (!isJsonObject(current)) return null;
    current = current[key];
  }
  return stringField(current);
}

export function createCliBundleRunner(cliPath: string): BundleCommandRunner {
  return async (args, cwd) => {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [cliPath, ...args], {
        cwd,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      return { exitCode: 0, stdout, stderr };
    } catch (error: unknown) {
      const err = error as {
        code?: unknown;
        stdout?: unknown;
        stderr?: unknown;
        message?: unknown;
      };
      const code = typeof err.code === "number" ? err.code : 1;
      const stdout = typeof err.stdout === "string" ? err.stdout : "";
      const stderr =
        typeof err.stderr === "string"
          ? err.stderr
          : typeof err.message === "string"
            ? err.message
            : error instanceof Error
              ? error.message
              : "verification command failed";
      return { exitCode: code, stdout, stderr };
    }
  };
}

function shapeCheck(ok: boolean, reasons: readonly string[]): BundleCheck {
  return {
    name: "bundle-shape",
    command: "bundle-shape",
    ok,
    exit_code: ok ? 0 : 1,
    schema_version: null,
    reason_codes: [...reasons],
  };
}

function emptyVerification(reasons: readonly string[]): ConfidenceBundleVerification {
  return {
    schema_version: CONFIDENCE_BUNDLE_SCHEMA_VERSION,
    ok: false,
    run_id: null,
    report_schema_version: null,
    memory_digest: null,
    evidence_dir: null,
    checks: [shapeCheck(false, reasons)],
  };
}

function commandCheck(
  name: string,
  command: string,
  result: BundleCommandResult,
  failureReason: string,
): { check: BundleCheck; output: JsonObject | null } {
  const output = parseJsonObject(result.stdout);
  const reasons: string[] = [];
  if (result.exitCode !== 0) pushReason(reasons, failureReason);
  if (!output) pushReason(reasons, "invalid_verification_output");
  if (output && output.ok === false && reasons.length === 0) pushReason(reasons, failureReason);
  if (output?.tampered === true) pushReason(reasons, "tampered_artifacts");

  return {
    check: {
      name,
      command,
      ok: result.exitCode === 0 && output !== null && output.ok !== false,
      exit_code: result.exitCode,
      schema_version: stringField(output?.schema_version),
      reason_codes: reasons,
    },
    output,
  };
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
}

export async function verifyConfidenceBundle(
  options: VerifyConfidenceBundleOptions,
): Promise<ConfidenceBundleVerification> {
  const bundleDir = path.resolve(options.bundleDir);
  const repoRoot =
    options.repoRoot ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const cliPath = options.cliPath ?? path.join(repoRoot, "packages", "cli", "dist", "cli.js");
  const runner = options.runner ?? createCliBundleRunner(cliPath);

  if (!(await isDirectory(bundleDir))) return emptyVerification(["bundle_missing"]);

  const reportPath = path.join(bundleDir, "report.json");
  if (!(await isFile(reportPath))) return emptyVerification(["report_missing"]);

  let reportText: string;
  try {
    reportText = await readFile(reportPath, "utf8");
  } catch {
    return emptyVerification(["report_unreadable"]);
  }
  const report = parseJsonObject(reportText);
  if (!report) return emptyVerification(["report_invalid_json"]);

  const reportSchemaVersion = stringField(report.schema_version);
  if (
    reportSchemaVersion !== "quality-harness.report/v1" &&
    reportSchemaVersion !== "lemma.report/v1"
  ) {
    return {
      ...emptyVerification(["report_schema_unexpected"]),
      report_schema_version: reportSchemaVersion,
    };
  }

  const runId = stringField(report.run_id);
  if (!runId) {
    return { ...emptyVerification(["run_id_missing"]), report_schema_version: reportSchemaVersion };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)) {
    return {
      ...emptyVerification(["run_id_invalid"]),
      report_schema_version: reportSchemaVersion,
      run_id: runId,
    };
  }

  const memoryDigest = nestedString(report, "determinism", "proof", "memory_digest");
  if (!memoryDigest || !/^[a-f0-9]{64}$/.test(memoryDigest)) {
    return {
      ...emptyVerification(["memory_digest_missing"]),
      report_schema_version: reportSchemaVersion,
      run_id: runId,
    };
  }

  const evidenceDir = path.join(bundleDir, ".lemma", "evidence", runId);
  if (!(await isDirectory(evidenceDir))) {
    return {
      ...emptyVerification(["evidence_dir_missing"]),
      report_schema_version: reportSchemaVersion,
      run_id: runId,
      memory_digest: memoryDigest,
      evidence_dir: `.lemma/evidence/${runId}`,
    };
  }

  const invocations: ReadonlyArray<readonly [string, string, string, readonly string[]]> = [
    [
      "replay",
      "replay",
      "replay_drift",
      ["replay", "--report", reportPath, "--evidence", evidenceDir, "--root", bundleDir],
    ],
    [
      "verify-evidence",
      "verify-evidence",
      "evidence_verification_failed",
      ["verify-evidence", "--run-id", runId, "--root", bundleDir],
    ],
    [
      "memory-verify",
      "memory verify",
      "memory_verification_failed",
      ["memory", "verify", "--root", bundleDir],
    ],
    [
      "memory-diff",
      "memory diff",
      "memory_digest_drift",
      ["memory", "diff", "--root", bundleDir, "--report", reportPath],
    ],
  ];

  const checks: BundleCheck[] = [shapeCheck(true, [])];
  for (const [name, command, failureReason, args] of invocations) {
    let result: BundleCommandResult;
    try {
      result = await runner(args, repoRoot);
    } catch {
      result = { exitCode: 1, stdout: "", stderr: "verification runner failed" };
    }
    checks.push(commandCheck(name, command, result, failureReason).check);
  }

  return {
    schema_version: CONFIDENCE_BUNDLE_SCHEMA_VERSION,
    ok: checks.every((check) => check.ok),
    run_id: runId,
    report_schema_version: reportSchemaVersion,
    memory_digest: memoryDigest,
    evidence_dir: `.lemma/evidence/${runId}`,
    checks,
  };
}
