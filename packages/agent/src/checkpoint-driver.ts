/**
 * LEM-221: LLM-backed CheckpointDriver adapter.
 *
 * The model is a bounded tool of the core orchestrator. It may propose a
 * command; it never receives or returns a gate, score, severity, or finding.
 */
import {
  ModelInvocationUnavailableError,
  redactText,
  type CheckpointDriver,
  type CheckpointDriverRequest,
  type CheckpointDriverResponse,
} from "@testradius/core";

import type { AgentDeps } from "./index.js";
import type { SummaryCitationGate } from "./summary-citations.js";

export interface AgentCheckpointDriverOptions {
  /** Persist/resume bounded agent state under this root. */
  cwd?: string;
  personasDir?: string;
  initialEnv?: Record<string, string | undefined>;
  maxIterations?: number;
  stateKeyPrefix?: string;
  /** LEM-249 gate applied to model-authored summaries before response construction. */
  summaryCitationGate?: SummaryCitationGate;
}

/**
 * Adapt the strict-judge loop into the injected model port. The initial
 * harness step is `report` (read-only); the deterministic `run` is always
 * executed by CheckpointOrchestrator before this driver is invoked.
 */
export function createAgentCheckpointDriver(
  options: AgentCheckpointDriverOptions = {},
  deps: AgentDeps,
): CheckpointDriver {
  return {
    async invoke(request: CheckpointDriverRequest): Promise<CheckpointDriverResponse> {
      let finalText = "";
      let modelFailed = false;
      const wrappedDeps: AgentDeps = {
        ...deps,
        askLlm: async (prompt: string) => {
          try {
            return await deps.askLlm(prompt);
          } catch (error) {
            modelFailed = true;
            throw error;
          }
        },
        sendFinal: async (text: string) => {
          finalText = text;
          await deps.sendFinal(text);
        },
      };
      try {
        // Dynamic import avoids a load-time cycle with the loop's own exports.
        const { runStrictJudgeLoop } = await import("./index.js");
        const state = await runStrictJudgeLoop({
          goal: `Checkpoint ${request.checkpoint.id}: ${request.checkpoint.title}. ${request.instruction}`,
          initialArgs: ["report"],
          ...(options.initialEnv !== undefined ? { initialEnv: options.initialEnv } : {}),
          ...(options.personasDir !== undefined ? { personasDir: options.personasDir } : {}),
          ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
          stateKey: `${options.stateKeyPrefix ?? "agent-checkpoint"}:${request.checkpoint.id}:${request.run_id}`,
          maxIterations: options.maxIterations ?? 2,
          minHarnessRuns: 1,
          ...(options.summaryCitationGate !== undefined
            ? { summaryCitationGate: options.summaryCitationGate }
            : {}),
        }, wrappedDeps);
        if (modelFailed) {
          throw new ModelInvocationUnavailableError("Model invocation failed for checkpoint", {
            checkpoint_id: request.checkpoint.id,
          });
        }
        const summary = state.runSummaries.at(-1) ?? finalText;
        return {
          summary: redactText(summary).slice(0, 4000),
          commands: state.executedCommands.map((c) => redactText(c)),
          decision: "continue",
          evidence_refs: [],
        };
      } catch (error) {
        // Never surface a raw provider error (it may contain a credential).
        throw new ModelInvocationUnavailableError("Model invocation failed for checkpoint", {
          checkpoint_id: request.checkpoint.id,
          type: error instanceof Error ? error.name : "unknown",
        });
      }
    },
  };
}
