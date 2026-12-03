/**
 * LEM-228: CLI-owned model port for `lemma orchestrate`.
 *
 * The core checkpoint orchestrator owns ordering, gates, scoring, and the
 * decision. This module only builds the bounded `CheckpointDriver` port that
 * @testradius/agent supplies to it. There are two explicit configurations:
 *
 * 1. `--driver <executable> [--driver-arg <arg> ...]` — a local bridge that
 *    reads a prompt on stdin and writes one JSON decision on stdout.
 * 2. `LEMMA_LLM_API_KEY` — an opt-in OpenAI-compatible chat-completions call.
 *
 * With neither configured, `createCliCheckpointDriver` returns null and the
 * orchestrator keeps its fail-closed `model_invocation_unavailable` behavior.
 */
import { spawn } from "node:child_process";

import { createAgentCheckpointDriver, type AgentDeps } from "@testradius/agent";
import { ModelInvocationUnavailableError, redactText, type CheckpointDriver } from "@testradius/core";

import { CliUsageError, type CliIO } from "./index-types.js";

export const DEFAULT_DRIVER_TIMEOUT_MS = 30_000;
const MAX_DRIVER_OUTPUT_CHARS = 512_000;
const MAX_DRIVER_ERROR_CHARS = 8_000;

const DRIVER_SYSTEM_PROMPT = [
  "You are the Lemma checkpoint judge.",
  "Return exactly one JSON decision object.",
  "Allowed shapes: {\"done\":true,\"summary\":\"...\",\"fixes\":[\"...\"]} or {\"command\":\"<allowlisted harness command>\",\"test_plan\":\"...\"}.",
  "You may not set findings, score, confidence, gate, decision, or evidence fields.",
  "Do not repeat a command that has already been executed.",
].join(" ");

export type CliCheckpointDriverConfig =
  | { kind: "command"; command: string; args: string[]; timeoutMs: number }
  | { kind: "api"; apiKey: string; baseUrl: string; model: string; timeoutMs: number };

type Flags = Record<string, string | boolean | string[]>;

function firstStringFlag(flags: Flags, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = flags[name];
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value)) {
      const first = value.find((v) => typeof v === "string" && v.trim());
      if (typeof first === "string") return first;
    }
    if (value === true) throw new CliUsageError(`Missing value for --${name}`, { flag: name });
  }
  return undefined;
}

function stringListFlag(flags: Flags, names: readonly string[]): string[] {
  for (const name of names) {
    const value = flags[name];
    if (typeof value === "string") return value.trim() ? [value] : [];
    if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  }
  return [];
}

function readTimeoutMs(flags: Flags, env: NodeJS.ProcessEnv): number {
  const raw = firstStringFlag(flags, ["driver-timeout-ms"]) ?? env.LEMMA_LLM_DRIVER_TIMEOUT_MS;
  if (raw === undefined) return DEFAULT_DRIVER_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new CliUsageError(`Invalid integer for --driver-timeout-ms: ${raw}`, { flag: "driver-timeout-ms", value: raw });
  }
  return parsed;
}

/** Resolve an explicit model port. Environment key presence is the API opt-in. */
export function readDriverConfig(flags: Flags, env: NodeJS.ProcessEnv = process.env): CliCheckpointDriverConfig | null {
  const timeoutMs = readTimeoutMs(flags, env);
  const command = firstStringFlag(flags, ["driver", "llm-command"]) ?? env.LEMMA_LLM_DRIVER;
  if (command) {
    return {
      kind: "command",
      command,
      args: stringListFlag(flags, ["driver-arg", "llm-arg"]),
      timeoutMs,
    };
  }
  const apiKey = env.LEMMA_LLM_API_KEY;
  if (apiKey && apiKey.trim()) {
    return {
      kind: "api",
      apiKey,
      baseUrl: env.LEMMA_LLM_BASE_URL ?? "https://api.openai.com/v1",
      model: env.LEMMA_LLM_MODEL ?? "gpt-4o-mini",
      timeoutMs,
    };
  }
  return null;
}

function invokeCommandDriver(
  config: Extract<CliCheckpointDriverConfig, { kind: "command" }>,
  prompt: string,
  cwd: string = process.cwd(),
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(config.command, config.args, {
      cwd,
      env: { ...process.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let overflow = false;
    let settled = false;

    const fail = (error: ModelInvocationUnavailableError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      reject(error);
    };

    const timer = setTimeout(() => {
      fail(new ModelInvocationUnavailableError("Checkpoint driver timed out", {
        details: { timeout_ms: config.timeoutMs },
      }));
    }, config.timeoutMs);

    child.on("error", (error) => {
      fail(new ModelInvocationUnavailableError("Checkpoint driver could not be started", {
        details: { reason: redactText(error.message) },
      }));
    });

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
      if (stdout.length > MAX_DRIVER_OUTPUT_CHARS) {
        overflow = true;
        child.kill("SIGTERM");
      }
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
      if (stderr.length > MAX_DRIVER_ERROR_CHARS) {
        overflow = true;
        child.kill("SIGTERM");
      }
    });
    child.stdin.on("error", () => {
      // A bridge may close stdin early after reading the prompt; ignore EPIPE.
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (overflow || code !== 0) {
        reject(new ModelInvocationUnavailableError("Checkpoint driver failed", {
          details: {
            code: typeof code === "number" ? code : null,
            reason: redactText(stderr.slice(0, MAX_DRIVER_ERROR_CHARS)),
          },
        }));
        return;
      }
      const decision = stdout.trim();
      if (!decision) {
        reject(new ModelInvocationUnavailableError("Checkpoint driver returned no decision"));
        return;
      }
      resolve(redactText(decision));
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

async function invokeApiDriver(
  config: Extract<CliCheckpointDriverConfig, { kind: "api" }>,
  prompt: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  try {
    const endpoint = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: DRIVER_SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        temperature: 0,
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!response.ok) {
      throw new ModelInvocationUnavailableError("Checkpoint model API rejected the request", {
        details: { status: response.status },
      });
    }
    const body = (await response.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = body.choices?.[0]?.message?.content;
    const decision = typeof content === "string" ? content.trim() : "";
    if (!decision) throw new ModelInvocationUnavailableError("Checkpoint model API returned no decision");
    return redactText(decision);
  } catch (error) {
    if (error instanceof ModelInvocationUnavailableError) throw error;
    throw new ModelInvocationUnavailableError("Checkpoint model API call failed", {
      details: { reason: redactText(error instanceof Error ? error.message : String(error)) },
    });
  }
}

export interface CliCheckpointDriverDeps {
  config: CliCheckpointDriverConfig | null;
  io: CliIO;
  runHarness: AgentDeps["runHarness"];
  cwd?: string;
  personasDir?: string;
  maxIterations?: number;
  stateKeyPrefix?: string;
  fetchImpl?: typeof fetch;
}

/** Build the injected model port; null means the fail-closed default remains. */
export function createCliCheckpointDriver(deps: CliCheckpointDriverDeps): CheckpointDriver | null {
  const { config, io, runHarness } = deps;
  if (!config) return null;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const askLlm = config.kind === "command"
    ? (prompt: string) => invokeCommandDriver(config, prompt, deps.cwd)
    : (prompt: string) => invokeApiDriver(config, prompt, fetchImpl);

  const agentDeps: AgentDeps = {
    askLlm,
    runHarness,
    progress: (message) => {
      io.stderr(`[lemma] ${redactText(message)}\n`);
    },
    sendFinal: (text) => {
      io.stderr(`${redactText(text).slice(0, 4000)}\n`);
      return Promise.resolve();
    },
  };

  return createAgentCheckpointDriver({
    ...(deps.cwd !== undefined ? { cwd: deps.cwd } : {}),
    ...(deps.personasDir !== undefined ? { personasDir: deps.personasDir } : {}),
    ...(deps.maxIterations !== undefined ? { maxIterations: deps.maxIterations } : {}),
    ...(deps.stateKeyPrefix !== undefined ? { stateKeyPrefix: deps.stateKeyPrefix } : {}),
  }, agentDeps);
}
