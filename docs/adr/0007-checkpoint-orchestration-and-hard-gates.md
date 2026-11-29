# ADR 0007: Checkpoint orchestration, hard gates, and deterministic replay

- **Status:** Accepted 2026-11-23 — operator sign-off authorizes LEM-221 first; remaining E25 cards stay in Backlog until promoted
- **Date:** 2026-11-23
- **Owners:** LEM-221 (ADR owner), LEM-221–LEM-228 (implementation cards)
- **Related:** `docs/architecture.md`, `BOARD.md` (E25, DL30–DL32), LEM-015, LEM-086, LEM-098, LEM-151, LEM-179, LEM-180, LEM-186, LEM-190

## Context

Lemma already implements the deterministic core of a Roast/Helix-style harness:

- fixed five-phase order validated in `packages/core/src/workflows.ts` and executed in `packages/core/src/orchestrator.ts`;
- no model invocation inside a core run; deterministic risk analysis, check planning, test planning, and `weighted-coverage-v1` scoring;
- injectable clock/entropy with seed and frozen-clock continuity across resume;
- hashed, HMAC-signed evidence with tamper hold, coverage-gap semantics, and a kill switch that forces `hold` and cannot auto-resume;
- a bounded strict-judge agent loop (cap 7, allowlist, dedupe, harness-owned first run) in `@lemma/agent`.

What is missing is the outer checkpoint skeleton that makes those guarantees hold *around* an AI coding agent:

1. **Control is inverted relative to Helix.** Host adapters register commands/prompts and the host agent calls `lemma run`; the orchestrator does not own a checkpoint sequence and does not call the agent as a tool. `runStrictJudgeLoop` is invoked only by `manager-session.ts` and tests, not by a production adapter.
2. **No checkpoint plan.** The unit of work is a `Check`; scenarios/steps are planning or report artifacts, not independently schedulable slices with their own gates. The `review`/`focused` execution modes are labels, not gates.
3. **No hard inter-checkpoint gates.** Failed checks are recorded and execution continues to the end of the run; only the kill switch is a hard stop. `--fail-on`/`--min-score` change the process exit code after the report, not progression. `static.test_integrity` is named as a default PR subset in `packages/core/src/continuous.ts` but has no runner implementation, so the agent is not prevented from deleting or weakening the failing test.
4. **Provenance guarantees are library-only.** Plugin evidence paths are validated, but generic finding/outcome paths accept arbitrary strings; the default execution handler copies findings directly and bypasses `findings` quarantine. The default evidence HMAC key is derived from the run ID, reports copy the score without recomputing it, and evidence is verified only on explicit `verify-evidence`.
5. **Several model bounds are prompt-only.** The adapter SDK declares `stopAgentLoopAfterDeterministicRun` but the agent loop does not consume it; an LLM failure or unparsable decision stops the loop without recording a limitation; the model-proposed command surface can reach `--root`/`--output`.
6. **Determinism is opt-in and unproven.** Production defaults use real clock/entropy; several state-store/history timestamps bypass the injected clock; browser timing is wall-clock; `LLMStepPlanner` performs a live model call even at `temperature: 0`. There is no replay check that recomputes a report from its recorded inputs.

This ADR defines how lemma becomes the generalizable version of that orchestration layer without weakening any existing product invariant.

## Decisions

### (a) Control inversion: the orchestrator owns the workflow

- Add a core-owned **`CheckpointOrchestrator`** under `packages/core/src/checkpoints/` with injectable ports: `CheckpointDriver` (model invocation), `GateRunner`, `StateStore`, and `EvidenceStore`. The `@lemma/agent` package supplies the LLM-backed driver; host adapters only register commands, render reports, and collect input.
- Add a `lemma orchestrate` CLI entry point. Adapters may launch it, but they may not drive checkpoints themselves. The existing `lemma run` remains the mandatory deterministic first step and is unchanged in behavior.
- Core still imports no host SDK, LLM client, or network dependency. This preserves the package graph in `docs/architecture.md` and the dependency-direction tests.
- The fixed phase order (Risk Analysis → Test Planning → Execution → Evidence Collection → Confidence Scoring) is unchanged. Checkpoints live inside `execution`/`evidence_collection`; no check or persona may reorder phases.

### (b) Versioned checkpoint plan with approval

- Define `lemma.checkpoint-plan/v1` as a zod-first schema with inferred types and a generated JSON Schema. Each checkpoint declares: stable id and order, intent, owning persona/check ids, allowed commands, gate specification, budget, retry policy, `requires_signoff`, and explicit in-scope/out-of-scope notes.
- Plans are derived from intent in the deterministic Test Planning phase, persisted atomically under `.lemma/checkpoints/<run_id>/plan.json`, and must be approved before any checkpoint executes. The plan artifact is additive to the report.
- Resume is checkpoint-granular: a crash continues at the exact checkpoint, with the same plan, seed, clock mode, run size, execution mode, and registry fingerprint.
- If the host has no approval UI, record `approval_ui_unavailable` as a limitation and block execution of gated checkpoints. Never treat silence as approval.

### (c) Hard gates between checkpoints

- Every checkpoint emits a typed `gate_result` with `status` (`pass` | `fail` | `blocked`), gate id, evidence references, reasons, and the identity of the evaluator. A checkpoint cannot be marked complete without one.
- Gate order is fixed: **behavior** → **evidence integrity** → **adversarial review** → **human sign-off**. Behavior is mandatory and cannot be skipped or configured off; the other gates may be enabled per checkpoint plan. Visual diff remains an optional evidence collector, not a default blocking gate.
- A failed or blocked gate stops the sequence: the current checkpoint is blocked, remaining checkpoints are marked `blocked`/`skipped` coverage gaps, the run decision is `hold`, and no later checkpoint or model step runs. The kill switch retains precedence over gates. A halted run is never auto-resumed.
- Review and sign-off gates annotate and downgrade only. They never fabricate a pass, lower a severity, adjust a score, or override the deterministic decision (`decisionForState`/`scoreConfidence` remain authoritative).
- Rationale for gate priority: independent analysis of Helix found the automated behavior gate was the only component with statistically significant quality improvement. Behavior and provenance therefore ship before additional AI reviewers.

### (d) Test-corpus integrity (the anti-gaming property)

- Implement `static.test_integrity`: hash the source test files before any agent-mutating step, record the baseline as evidence, and re-verify at the behavior gate.
- Deletion, modification, or a new skip of a baseline test file fails the behavior gate and is recorded as a coverage gap plus an explicit limitation. No severity is lowered to make the gate pass.
- Where a host supports worktrees, agent work runs in an isolated worktree; otherwise the integrity check is mandatory and a missing baseline is a blocked gate, never a pass.

### (e) Provenance is enforced on the default path

- All finding evidence paths must exist, be contained under `.lemma/evidence/<run_id>/`, and match a manifest entry with a SHA-256 hash. Invalid evidence routes the draft to `invalid_findings`/quarantine; it never becomes a finding.
- Default execution handlers call the shared outcome/finding recording functions so quarantine and contract-failure accounting apply to `lemma run`, not only to the plugin library API. A `PASSED` check with findings is rejected.
- The evidence signing key must not be derived solely from the run ID. Use a harness-held key or an injected secret reference; keep default verification fail-closed.
- Before emitting a report, verify the evidence manifest and recompute `scoreConfidence()` from the reported checks/findings; a mismatch forces `hold` with a typed provenance failure. Emit an additive `determinism.proof` field.

### (f) Model bounds are enforced in code

- Model-proposed commands may not set `--root`, `--output`, `--policy`, personas paths, or gate/policy fields. The command builder is the single source of truth; prompt text is not a security boundary.
- Wire `stopAgentLoopAfterDeterministicRun` into `runStrictJudgeLoop`. An LLM failure, unparsable decision, or missing model capability stops the loop and records an explicit limitation in the run summary/report.
- Mirror the prompt-only invariants (no invented findings/score/evidence, fixed phase order, no repeated commands) in the typed decision schema and harness-side validation, so a model cannot opt out by phrasing.

### (g) Determinism preset and replay proof

- Add a `--deterministic` preset: seed + frozen clock + all state/history/event timestamps through the injected clock, stable ordering, and browser timing fields treated as volatile. `LLMStepPlanner` becomes explicit opt-in and records provider, model, and temperature; `temperature: 0` is not represented as deterministic.
- Add `lemma replay`: given a report, evidence manifest, and recorded inputs, recompute checks, score, gate, and decision and byte-compare after documented normalization. Exit `0` on equal, nonzero on drift. The replay result, not the agent transcript, is the source of truth for verification.

### (h) Contract compatibility

- All report additions are **additive**: `checkpoint_plan`, `checkpoints[]`, `gates[]`, `reviewer_signoff`, `determinism.proof`, and new limitation codes. Existing `lemma.report/v1` consumers stay valid. Removing or retyping any field requires a version bump and migration note.

## Non-goals

- No reordering of the five phases; no model-owned ordering, budget, severity, scoring, or kill switch.
- No new required runtime dependency in `@lemma/core`; no host SDK or LLM client in core.
- No UI in the OSS core; approval flows use CLI/host input surfaces with honest degradation.
- No auto-resume of halted runs; no path that turns blocked/skipped/errored/refused work into a pass.
- No default blocking visual-diff gate; no Pro-tier gating of the behavior or provenance guarantees.

## Consequences

- Lemma gains the Helix property the evidence supports: an external, unbending gate between small checkpoints, with the agent as a bounded tool.
- Existing `lemma run` reports remain valid; checkpoint artifacts are additive and parity with `assay` is unaffected.
- More state is persisted under `.lemma/` (plan, checkpoint results, gate results), so atomic-write, redaction, and retention coverage must extend to those artifacts.
- Gate failures will stop runs earlier and more often. That is intentional: an early honest `hold` is preferable to a completed run with a false release signal.

## Verification

| Task | Acceptance test |
| --- | --- |
| LEM-221 | `pnpm exec vitest run packages/core/test/checkpoints/orchestrator.test.ts packages/agent/test/checkpoint-orchestrator/orchestrator.test.ts` |
| LEM-222 | `pnpm exec vitest run packages/core/test/checkpoints/checkpoint-plan.test.ts` |
| LEM-223 | `pnpm exec vitest run packages/core/test/checkpoints/behavior-gate.test.ts packages/core/test/static/test-integrity.test.ts` |
| LEM-224 | `pnpm exec vitest run packages/core/test/evidence/provenance.test.ts packages/core/test/findings/quarantine-default-path.test.ts packages/core/test/report/score-recomputation.test.ts` |
| LEM-225 | `pnpm exec vitest run packages/agent/test/checkpoint-orchestrator/model-bounds.test.ts` |
| LEM-226 | `pnpm exec vitest run packages/core/test/replay/replay.test.ts packages/core/test/determinism/full-preset.test.ts` |
| LEM-227 | `pnpm exec vitest run packages/core/test/release-decision/signoff-gates.test.ts packages/core/test/review/reviewer-distinctness.test.ts` |
| LEM-228 | `pnpm exec vitest run packages/cli/test/orchestrate-driver.test.ts packages/agent/test/checkpoint-orchestrator/orchestrator.test.ts` |

Full gate: `pnpm install && pnpm lint && pnpm typecheck && pnpm build && pnpm test && pnpm test:parity && pnpm parity:check`.

Baseline note (2026-11-23): this checkout currently fails `pnpm lint` (pre-existing ESLint errors in `packages/pro`, `pro-services`, and test files) and `pnpm test` (pre-existing browser timeouts, dependency-direction failures, and schema/path failures). `pnpm parity:check` and `packages/core/test/parity.test.ts` pass. These baseline failures are unrelated to this ADR; a claiming agent must restore a green baseline or record a blocker before marking any E25 card Done.

## Alternatives considered

- **Keep the agent as the outer loop and add more prompt instructions.** Rejected: prompt-only invariants are not deterministic verification and cannot survive a model reinterpretation.
- **Run the full regression suite once after the agent declares done.** Rejected: that is post-hoc regression, not checkpoint gating; failures are expensive to localize and the agent can still shape the narrative.
- **Implement all four Helix gates at once, including visual diff.** Rejected: the independent evidence supports the behavior gate; adding unproven gates first increases overhead without improving the release signal.
- **Move checkpoint logic into a new package.** Rejected: it would duplicate core state/evidence/scoring contracts and risk drift; the core checkpoint module with injected ports keeps one source of truth.
