# ADR 0008: Core-owned Test Memory beside the LLM

- **Status:** Accepted 2026-11-29 — operator sign-off authorizes LEM-229; E26 implementation cards remain in Backlog until promoted
- **Date:** 2026-11-29
- **Owners:** LEM-229 (ADR owner), LEM-230–LEM-253 (implementation cards)
- **Related:** `docs/architecture.md`, `BOARD.md` (E26, DL34), `TEST_MEMORY_BOARD.md`, [`docs/manual-testing-test-memory.md`](../manual-testing-test-memory.md), ADR 0007, LEM-008, LEM-010, LEM-016, LEM-021, LEM-224, LEM-226, LEM-228

## Context

Lemma already produces strong per-run evidence: hashed artifacts under
`.lemma/evidence/<run_id>/`, atomic manifests, signed reports, a deterministic
plan, and `lemma replay` for provenance verification. ADR 0007 added a
core-owned checkpoint orchestrator with a bounded model port.

What is still missing is durable testing knowledge across runs. Today each
assessment rediscovers routes, source features, selectors, gaps, and prior
outcomes. In the observed `/lemma-browser https://the-internet.herokuapp.com`
run, the desktop viewport finalized 879 hashed evidence entries while tablet
was interrupted with 731 unfinalized files and mobile had none. The operator had
no single record saying what had completed, what was interrupted, or where to
resume.

An LLM can help propose tests and explain results, but it is the wrong owner for
this state. If the model implicitly “remembers” that a test passed, it may reuse
a stale pass, leak a secret into a prompt, promote a guessed selector, or raise
confidence without evidence. That would violate the core invariants: no evidence
no finding, redact before persistence, blocked/skipped work is never a pass, and
the orchestrator owns ordering, budget, scoring, and the kill switch.

## Decisions

### (a) Core owns the store

- Add a `memory` module to `@lemma/core`, exposed through the public API and a
  `@lemma/core/memory` subpath.
- State lives under `.lemma/memory/` as an append-only NDJSON entry log with
  content-addressed blobs where needed. All writes use the shared atomic-write
  primitive and file lock from LEM-010.
- No vector database, embedding dependency, host SDK, LLM client, or cloud
  dependency is added to `@lemma/core`. Runtime dependencies remain limited to
  schema/parsing primitives per ADR 0001 and DL4.
- The package graph and dependency direction in `docs/architecture.md` are
  unchanged. `core` imports no `agent`, `cli`, `browser`, `cloud`, or adapter.

### (b) Versioned entry contract

- Define `lemma.test-memory/v1` as a zod-first schema with a generated JSON
  Schema. Entries are discriminated by `kind`:
  `plan`, `test_case`, `fact`, `gap`, `suppression`, `signature`, `recipe`.
- Entry `status` is one of `candidate`, `validated`, `stale`, `retired`.
- Every entry carries:
  - stable `id`,
  - `kind` and `status`,
  - `scope` (`root_hash`, `target`, `build_sha`, `viewport`, `persona`),
  - `source_refs` with paths and hashes,
  - `evidence_refs` with paths under `.lemma/evidence/<run_id>/` and SHA-256
    hashes,
  - `provenance` recording whether the entry came from core, an agent proposal,
    or a human,
  - `created_at` from the injected clock.
- Removing or retyping a field requires a version bump and migration note.
  Additive optional fields are allowed.

### (c) The LLM proposes; core decides

- The LLM receives a compiled, redacted memory context package from core. It
  never reads arbitrary `.lemma/` state directly.
- Agent output enters memory only as a `candidate` through a typed proposal
  port. Core validates the proposal against schema, scope, source refs, and
  evidence rules before it can become `validated`.
- No model may set `status: validated`, raise a confidence score, close a gap,
  suppress a finding, or write directly to the append-only log.
- Unparseable or rejected proposals are recorded as limitations or candidate
  rejections, never as passes.

### (d) Evidence-backed promotion and staleness

- A `validated` entry must reference at least one hashed evidence artifact in
  the manifest for a recorded run. No evidence, no validated memory.
- A `candidate` is inspectable but never used as evidence and never raises
  confidence.
- An entry becomes `stale` when its scope no longer matches the run context:
  source hash, target, build SHA, viewport, persona, or the LEM-021 registry
  fingerprint drift. A stale pass is never silently reused.
- `retired` is an explicit human/core decision with a reason; it does not delete
  history.

### (e) Redaction and scope are enforced before persistence

- Every free-text field passes through the LEM-008 redaction engine before an
  entry is written. Credentials, cookies, authorization headers, private keys,
  provider tokens, and raw prompts/responses never reach `.lemma/memory/`, logs,
  stdout, evidence, or reports.
- Scope validation rejects an entry whose `root_hash`, `target`, `build_sha`,
  `viewport`, or `persona` disagrees with the active run.
- Failures are typed and machine-readable. CLI failures never print a stack
  trace to stdout.

### (f) Coverage, gap, and suppression ledgers are first-class

- The memory includes a coverage ledger linking feature → test case → evidence →
  finding → decision. It is an explanation aid, not a second scoring engine.
- Gaps record `blocked`, `skipped`, `errored`, and `refused` work with an owner,
  reason, and unblock action. They never become passes.
- Suppressions record owner, reason, evidence reference, and expiry or
  invalidation trigger. They annotate and downgrade only; they never lower a
  severity to force a gate to pass.
- Failure signatures dedupe triage but do not erase the underlying finding or
  evidence.

### (g) Replay proves memory integrity

- Reports gain an additive `determinism.proof.memory_digest`: a canonical hash
  of the memory snapshot used by the run.
- `lemma replay` verifies report, evidence, and memory together. Equal state
  exits `0`; drift, tamper, or verification failure exits `1`.
- Replay normalization never removes a finding, gate, decision, blocker, gap, or
  coverage count.

### (h) Browser runs checkpoint and explain partial state

- Browser execution records route/viewport checkpoints in memory. A timeout or
  interruption writes a partial report naming completed, interrupted, and not
  started phases, with manifest paths for each completed viewport.
- Progress and warnings stream to stderr; stdout remains one JSON report.
- A resumed run continues from the recorded checkpoint with the same scope and
  seed. A halted run is never auto-resumed.
- Launched Chrome/CDP profiles and processes are cleaned up in `finally` blocks,
  and stale `lemma-cdp-profile-*` sessions are detected before a new run.

### (i) Contract compatibility

- All report and schema additions are additive: `memory_digest`, coverage
  ledger references, gap/suppression records, and new limitation codes.
- Existing `lemma.report/v1` consumers remain valid. Any removal or retyping
  requires a version bump with a migration note.
- Parity with `assay` is unchanged: memory is a lemma-only extension that
  explains and resumes deterministic work; it is not a new oracle.

## Non-goals

- No vector database or embedding dependency in `@lemma/core`.
- No dashboard in the OSS core.
- No pricing or plan names in core.
- No LLM-owned ordering, budget, severity, score, gap closure, or kill switch.
- No silent selector fallback, suppression, or reuse of a stale pass.
- No change to the fixed phase order: Risk Analysis → Test Planning → Execution
  → Evidence Collection → Confidence Scoring.
- No change to ADR 0007 gate priority or the `lemma run` mandatory first step.

## Consequences

- Repeated assessments stop rediscovering the same source facts, routes, and
  interaction recipes.
- Partial browser runs become legible and resumable instead of leaving orphaned
  evidence directories.
- Score explanations gain a deterministic evidence trail through the coverage
  ledger and gap ledger.
- More state is persisted under `.lemma/`; retention, redaction, locking, and
  tamper verification coverage must extend to `.lemma/memory/`.
- New entries are proposals until core validation promotes them. This adds a
  small amount of ceremony but prevents model memory from becoming an
  unproven authority.

## Verification

| Task | Acceptance test |
| --- | --- |
| LEM-230 | `pnpm exec vitest run packages/core/test/memory/store.test.ts packages/core/test/memory/schema.test.ts` |
| LEM-231 | `pnpm exec vitest run packages/core/test/memory/redaction.test.ts packages/core/test/memory/scope.test.ts` |
| LEM-232 | `pnpm exec vitest run packages/core/test/replay/memory-digest.test.ts` |
| LEM-233 | `pnpm exec vitest run packages/core/test/memory/promotion.test.ts` |
| LEM-234 | `pnpm exec vitest run packages/cli/test/memory-commands.test.ts` |
| LEM-235 | `pnpm exec vitest run packages/core/test/memory/coverage-ledger.test.ts` |
| LEM-236 | `pnpm exec vitest run packages/core/test/memory/gaps-suppressions.test.ts` |
| LEM-237 | `pnpm exec vitest run packages/core/test/memory/staleness.test.ts` |
| LEM-238 | `pnpm exec vitest run packages/core/test/memory/signatures.test.ts` |
| LEM-239 | `pnpm exec vitest run packages/core/test/memory/plan-versions.test.ts packages/cli/test/memory-plan-diff.test.ts` |
| LEM-240 | `pnpm exec vitest run packages/core/test/memory/delta-planning.test.ts` |
| LEM-241 | `pnpm exec vitest run packages/core/test/memory/selector-registry.test.ts` |
| LEM-242 | `pnpm exec vitest run packages/core/test/memory/interaction-recipes.test.ts` |
| LEM-243 | `pnpm exec vitest run packages/browser/test/checkpoint-resume.test.ts` |
| LEM-244 | `pnpm exec vitest run packages/cli/test/run-timeout.test.ts packages/core/test/partial-report.test.ts packages/browser/test/checkpoint-resume.test.ts` |
| LEM-245 | `pnpm exec vitest run packages/browser/test/cdp-cleanup.test.ts packages/browser/test/checkpoint-resume.test.ts packages/core/test/memory/schema.test.ts` |
| LEM-246 | `pnpm exec vitest run packages/browser/test/trace-replay.test.ts packages/core/test/replay/replay.test.ts packages/browser/test/cdp-cleanup.test.ts` |
| LEM-247 | `pnpm exec vitest run packages/core/test/memory/memory-context.test.ts packages/core/test/memory/redaction.test.ts packages/core/test/memory/scope.test.ts packages/core/test/memory/diff.test.ts packages/agent/test/checkpoint-orchestrator/model-bounds.test.ts` |
| LEM-248 | `pnpm exec vitest run packages/agent/test/memory-proposal.test.ts` |
| LEM-250 | `pnpm exec vitest run packages/core/test/memory/score-explanation.test.ts` |
| LEM-251 | `pnpm exec vitest run packages/agent/test/memory-command-templates.test.ts packages/adapters/sdk/test/packaging-manifest.test.ts packages/cli/test/cli-install.test.ts packages/adapters/claude-code/test/claude-code-plugin.test.ts` |
| LEM-252 | `pnpm --filter @lemma/cli build && pnpm exec vitest run packages/cli/test/ci-confidence-bundle.test.ts` |
| LEM-253 | Manual plan: [`docs/manual-testing-test-memory.md`](../manual-testing-test-memory.md); acceptance: `test -f docs/manual-testing-test-memory.md && rg -q '^# Manual Testing Plan' docs/manual-testing-test-memory.md && rg -q 'lemma memory (status|show|verify|diff|plan diff)' docs/manual-testing-test-memory.md && rg -q 'memory_digest|verify-confidence-bundle.mjs|/lemma-memory' docs/manual-testing-test-memory.md && for f in README.md docs/adr/0008-test-memory.md docs/parity/assay-feature-inventory.md BOARD.md; do rg -q -F 'docs/manual-testing-test-memory.md' "$f" || exit 1; done && pnpm parity:check` |
| LEM-254 | `pnpm exec vitest run packages/core/test/dependency-direction.test.ts packages/core/test/eval-design/eval-design.test.ts packages/pro/test/steered-plan/steered-plan.test.ts` |

Full gate for the epic: `pnpm install && pnpm lint && pnpm typecheck && pnpm build && pnpm test && pnpm test:parity && pnpm parity:check`.

## Alternatives considered

- **Let the LLM keep conversation memory of test cases.** Rejected: it cannot be
  replayed, redacted deterministically, invalidated on source drift, or audited
  against evidence.
- **Store everything in a vector database.** Rejected: adds a heavy dependency to
  core, makes similarity look like verification, and hides staleness.
- **Reuse only the final JSON report as memory.** Rejected: reports are run-scoped
  and lack stable test identity, gap ownership, and proposal lifecycle.
- **Add a separate `memory` package.** Rejected: it would duplicate state,
  evidence, schema, redaction, and replay contracts from core.
- **Trust previously passed checks across commits.** Rejected: a stale pass is
  a coverage gap, not evidence for the current build.
