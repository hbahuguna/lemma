# Lemma Test Memory Board

**Type:** planning addendum to `BOARD.md`.  
**Source of record:** `BOARD.md` remains the delivery queue. Before claiming a
card from this board, mirror it into `BOARD.md`, then follow `AGENTS.md`.
**Scope:** add a core-owned, evidence-backed Test Memory beside the LLM. The LLM
may propose and explain; it may not own, promote, or score memory.

## How to Use

- Work **one task per change**, lowest-numbered `Ready` task first.
- A task may depend only on a **lower-numbered** task. No cycles.
- `Points` use `1, 2, 3, 5, 8`. Split anything larger than `8`.
- `Priority`: `P0` release/invariant blocker, `P1` required for first usable
  slice, `P2` valuable follow-up, `P3` deferred.
- Only the first unblocked cards are written in full. Backlog cards are scoped
  by outcome and dependency; their detailed acceptance cards are written when
  promoted to `Ready`.
- Nothing is `Done` until the acceptance command passes, tests cover the new
  behavior, evidence is hashed and redacted, parity rows are updated, and the
  card/Decision Log are updated in a story-scoped commit pushed to `origin`.

## Mission for This Epic

Lemma should remember verified testing facts, not LLM recollections.

The store is `.lemma/memory/`, append-only, atomic, locked, schema-checked, and
redacted. Every durable entry is either:

- `validated` — linked to hashed evidence under `.lemma/evidence/<run_id>/`, or
- `candidate` — proposed by an agent/human, inspectable, but never a pass and
  never a confidence input until core validation promotes it.

## Current Focus

**Next: no Test Memory cards remain Ready; LEM-253 is Done.**

```text
LEM-229 -> LEM-230 -> LEM-231 -> LEM-233 -> LEM-234 -> LEM-235 -> LEM-236 -> LEM-237 -> LEM-238 -> LEM-239 -> LEM-240 -> LEM-250 -> LEM-253
                  \-> LEM-234 -------------> LEM-251 --------------------------------------------^
                  \-> LEM-232 -------------> LEM-243 -> LEM-244 -> LEM-246
                  \-> LEM-247 -> LEM-248 -> LEM-249
```

## Kanban Snapshot

| Ready | In Progress | Done | Blockers |
| --- | --- | --- | --- |
| — | — | LEM-229, LEM-230, LEM-231, LEM-232, LEM-233, LEM-234, LEM-235, LEM-236, LEM-237, LEM-238, LEM-239, LEM-240, LEM-241, LEM-242, LEM-243, LEM-244, LEM-245, LEM-246, LEM-247, LEM-248, LEM-249, LEM-250, LEM-251, LEM-252, LEM-253 | — |

Backlog: none — LEM-230–LEM-253 are Done.

---

## Epics and Backlog

### E26: Test Memory Foundation

**Outcome:** a versioned, redacted, replayable memory store owned by `core`.

| ID | Task | Pri | Pts | Depends on | Status |
| --- | --- | --- | --- | --- | --- |
| LEM-229 | Ratify Test Memory architecture and invariants in ADR 0008 | P0 | 3 | LEM-003, LEM-228 | Done |
| LEM-230 | Add versioned Test Memory schema and atomic append-only store | P0 | 8 | LEM-229, LEM-010 | Done |
| LEM-231 | Enforce redaction and scope validation on every memory entry | P0 | 5 | LEM-230, LEM-008 | Done |
| LEM-232 | Include memory digest in determinism proof and `lemma replay` | P1 | 5 | LEM-231, LEM-226 | Done |
| LEM-233 | Define candidate/validated/stale lifecycle with evidence-backed promotion | P0 | 5 | LEM-231, LEM-224 | Done |
| LEM-234 | Add `lemma memory status\|show\|verify\|diff` read commands | P1 | 5 | LEM-232, LEM-233 | Done |

### E27: Coverage Ledger and Gap Accounting

**Outcome:** traceability and gap/suppression state are first-class and auditable.

| ID | Task | Pri | Pts | Depends on | Status |
| --- | --- | --- | --- | --- | --- |
| LEM-235 | Build coverage ledger linking feature → test → evidence → finding → decision | P1 | 8 | LEM-233, LEM-234 | Done |
| LEM-236 | Add gap and suppression ledgers with owner, reason, expiry | P1 | 5 | LEM-235, LEM-069 | Done |
| LEM-237 | Detect stale memory on source/target/build drift | P1 | 5 | LEM-235, LEM-021 | Done |
| LEM-238 | Add failure-signature catalog and dedupe | P2 | 5 | LEM-235, LEM-045 | Done |

### E28: Planning Intelligence

**Outcome:** plans are diffable, adaptive, and based on stable semantic identity.

| ID | Task | Pri | Pts | Depends on | Status |
| --- | --- | --- | --- | --- | --- |
| LEM-239 | Version test plans and add `lemma memory plan diff` | P1 | 5 | LEM-234, LEM-216 | Done |
| LEM-240 | Delta test planning from changed files and routes | P1 | 8 | LEM-237, LEM-239 | Done |
| LEM-241 | Stable semantic test IDs and selector registry with approval-gated fallbacks | P1 | 8 | LEM-235, LEM-208 | Done |
| LEM-242 | Generate source-backed interaction recipes as candidates | P2 | 5 | LEM-241, LEM-233 | Done |

### E29: Browser Resume and Robustness

**Outcome:** long browser runs checkpoint, stream progress, resume, and clean up.

| ID | Task | Pri | Pts | Depends on | Status |
| --- | --- | --- | --- | --- | --- |
| LEM-243 | Browser checkpoint/resume ledger per route and viewport | P1 | 8 | LEM-232, LEM-219 | Done |
| LEM-244 | Stream progress to stderr and write partial report on timeout | P1 | 5 | LEM-243 | Done |
| LEM-245 | Clean up CDP sessions and detect stale profiles | P1 | 5 | LEM-243, LEM-050 | Done |
| LEM-246 | Browser trace replay with drift/tamper detection | P2 | 8 | LEM-244, LEM-226 | Done |

### E30: LLM Boundary

**Outcome:** the LLM sees redacted, scoped context and can only propose; core decides.

| ID | Task | Pri | Pts | Depends on | Status |
| --- | --- | --- | --- | --- | --- |
| LEM-247 | Compile redacted memory context package for LLM proposals | P1 | 5 | LEM-231, LEM-225, LEM-234 | Done |
| LEM-248 | Add candidate-proposal port with core validation gate | P1 | 8 | LEM-233, LEM-247 | Done |
| LEM-249 | Require evidence citations in LLM-written summaries | P2 | 5 | LEM-248, LEM-235 | Done |
| LEM-250 | Explain score with memory-backed gaps and counterfactuals | P2 | 5 | LEM-236, LEM-249 | Done |

### E31: Host and CI Surface

**Outcome:** memory is usable from every host and verifiable in CI.

| ID | Task | Pri | Pts | Depends on | Status |
| --- | --- | --- | --- | --- | --- |
| LEM-251 | Install memory read commands in host command templates | P2 | 3 | LEM-234 | Done |
| LEM-252 | Add CI confidence-bundle verification | P1 | 3 | LEM-232, LEM-234 | Done |
| LEM-253 | Manual test plan and docs for Test Memory | P2 | 3 | LEM-250, LEM-251, LEM-252 | Done |
| LEM-256 | Correct host memory command root examples | P2 | 2 | LEM-251 | Backlog |

---

## First Slice Cards

Detailed now because they form the first executable path. Only LEM-229 is
`Ready`; the rest are `Backlog` until their dependencies are `Done`.

### LEM-229 — Ratify Test Memory architecture and invariants in ADR 0008

- **Status:** Done — ADR accepted, DL34 signed, acceptance suite green after LEM-254
- **Depends on:** LEM-003, LEM-228
- **Acceptance test I will run:**

  ```bash
  pnpm exec vitest run packages/core/test/dependency-direction.test.ts
  pnpm parity:check
  ```

- **Acceptance criteria:**
  - [x] `docs/adr/0008-test-memory.md` exists with complete decisions and is
        `Proposed` pending operator sign-off.
  - [x] ADR status is `Accepted 2026-11-29` with explicit operator sign-off recorded in DL34.
  - [x] ADR states that `core` owns `.lemma/memory/`; no host SDK, LLM client,
        and no vector database dependency is added.
  - [x] ADR states that the LLM may read a compiled, redacted context package and
        propose candidates, but may not promote, score, suppress, or write
        directly to validated memory.
  - [x] ADR states that every `validated` entry has hashed evidence under
        `.lemma/evidence/<run_id>/`; `candidate` entries never raise confidence.
  - [x] ADR states redaction-before-persistence, scope binding
        (`root_hash`/`target`/`build_sha`/`viewport`/`persona`), staleness on
        drift, and an additive `determinism.proof.memory_digest` replay field.
  - [x] `docs/architecture.md` module map gains `core/memory` without changing
        dependency direction (`core` imports no `agent`, `cli`, `browser`,
        `cloud`, or adapter).
  - [x] `docs/parity/assay-feature-inventory.md` gains a row for this ADR and the
        architecture update.
  - [x] Decision Log row `DL34` records the operator sign-off (2026-11-29).

- **Evidence to produce:**
  `docs/adr/0008-test-memory.md`, `docs/architecture.md`,
  `docs/parity/assay-feature-inventory.md`, `BOARD.md` Decision Log `DL34`.

### LEM-230 — Add versioned Test Memory schema and atomic append-only store

- **Status:** Done — 2 files / 9 tests passing; ESLint clean; evidence `docs/parity/evidence/LEM-230-test-memory-store-test-output.txt`.
- **Depends on:** LEM-229, LEM-010
- **Acceptance test I will run:**

  ```bash
  pnpm exec vitest run packages/core/test/memory/store.test.ts \
    packages/core/test/memory/schema.test.ts
  pnpm exec eslint packages/core/src/memory packages/core/test/memory
  ```

- **Acceptance criteria:**
  - [x] `lemma.test-memory/v1` zod schema and JSON Schema define a discriminated
        `kind` (`plan`, `test_case`, `fact`, `gap`, `suppression`, `signature`,
        `recipe`) and `status` (`candidate`, `validated`, `stale`, `retired`).
  - [x] Every entry carries `id`, `kind`, `status`, `scope`, `source_refs`,
        `evidence_refs`, `provenance`, and an injected-clock `created_at`.
  - [x] Store is append-only NDJSON at `.lemma/memory/entries.ndjson`; all writes
        use the shared atomic-write primitive and shared file lock.
  - [x] A crash-injection test proves no half-written entry is visible.
  - [x] A concurrent-append test proves entries are serialized and ordered.
  - [x] Core `verifyMemory` validates schema and entry hashes; tampered entries
        produce a typed `MemoryValidationError`. The `lemma memory verify` CLI is LEM-234.
  - [x] Public API has no `any` without written justification.

- **Evidence to produce:**
  `packages/core/src/memory/`, `packages/core/test/memory/`,
  `schemas/memory/test-memory.v1.schema.json`.

### LEM-231 — Enforce redaction and scope validation on every memory entry

- **Status:** Backlog
- **Depends on:** LEM-230, LEM-008
- **Acceptance test I will run:**

  ```bash
  pnpm exec vitest run packages/core/test/memory/redaction.test.ts \
    packages/core/test/memory/scope.test.ts
  ```

- **Acceptance criteria:**
  - [ ] Every free-text field passes through the shared redaction engine before
        persistence.
  - [ ] A synthetic fixture containing a fake credential, cookie, authorization
        header, private key, and provider token proves none of those values reach
        entries, logs, stdout, evidence, or reports.
  - [ ] Scope validation rejects an entry whose `root_hash`, `target`,
        `build_sha`, `viewport`, or `persona` disagrees with the run context.
  - [ ] Failures are typed and machine-readable; no stack trace on stdout.
  - [ ] Existing LEM-008 redaction corpus is extended, not duplicated.

- **Evidence to produce:**
  `packages/core/test/memory/redaction.test.ts`,
  `packages/core/test/memory/scope.test.ts`, redaction corpus fixture.

---

### LEM-232 — Include memory digest in determinism proof and `lemma replay`

- **Status:** Done — acceptance suite 2 files / 9 tests passing; combined replay/memory/redaction regression 7 files / 29 tests passing; evidence `docs/parity/evidence/LEM-232-memory-digest-replay-test-output.txt`.
- **Depends on:** LEM-231, LEM-226
- **Acceptance criteria:**
  - [x] `determinism.proof.memory_digest` is additive and schema-valid; empty memory has a stable digest.
  - [x] `lemma replay` verifies report, evidence, and memory together and exits `0` only when all agree.
  - [x] Drift, tamper, verification failure, or a missing digest against populated memory returns a field-level diff and nonzero result.
  - [x] A legacy report without the digest replays clean only against an empty store.
  - [x] Replay normalization preserves findings, gates, decisions, blockers, gaps, and coverage counts.
  - [x] Existing report and replay contracts remain backward compatible.
- **Evidence to produce:** `packages/core/src/memory/store.ts`, `packages/core/src/report.ts`, `packages/core/src/replay.ts`, `packages/core/src/schemas/report.ts`, `packages/cli/src/commands.ts`, `packages/core/test/replay/memory-digest.test.ts`, Decision Log `DL38`.

### LEM-233 — Define candidate/validated/stale lifecycle with evidence-backed promotion

- **Status:** Done — 2026-11-29. Acceptance 3 files / 16 tests PASS; combined memory/replay regression 6 files / 28 tests PASS; targeted ESLint, dependency direction, core build, and parity check PASS.
- **Depends on:** LEM-231, LEM-224
- **Acceptance criteria:**
  - [x] Typed proposals can only create `candidate` entries.
  - [x] Promotion verifies manifest signature, path containment under `.lemma/evidence/<run_id>/`, and SHA-256 match before `candidate → validated`.
  - [x] Missing, out-of-scope, unmanifested, hash-mismatched, or tampered evidence rejects promotion with typed errors.
  - [x] Scope drift records `candidate → stale` or `validated → stale`; stale entries are never reused as passes.
  - [x] `retire()` requires a reason and preserves history.
  - [x] Duplicate ids are valid only for append-only, schema-checked transitions; verification fails closed otherwise.
  - [x] Existing `lemma.test-memory/v1` records and replay digests remain valid.
- **Evidence:** `packages/core/src/memory/lifecycle.ts`, `packages/core/src/memory/store.ts`, `packages/core/src/schemas/memory.ts`, `packages/core/test/memory/promotion.test.ts`, `docs/parity/evidence/LEM-233-memory-lifecycle-promotion-test-output.txt`, Decision Log `DL39`.

### LEM-234 — Add `lemma memory status|show|verify|diff` read commands

- **Status:** Done — 2026-11-29. Acceptance 1 file / 9 tests PASS; core diff 1 file / 2 tests PASS; combined regression 10 files / 53 tests PASS; core + CLI build and parity check PASS.
- **Depends on:** LEM-232, LEM-233
- **Acceptance criteria:**
  - [x] `status` emits versioned JSON summary with digest, counts, and verification state.
  - [x] `show` returns redacted current entries, or one entry by `--id`, without writes.
  - [x] `verify` checks schema/hashes/optional `--scope-json` and evidence manifests for validated entries.
  - [x] `diff` compares against `--baseline` or `--report` and emits hashed field-level diffs.
  - [x] Missing log is a stable empty snapshot; commands never mutate `.lemma/`.
  - [x] Registered in CLI usage output and covered by `packages/cli/test/memory-commands.test.ts`.
- **Evidence:** `packages/cli/src/commands.ts`, `packages/core/src/memory/diff.ts`, `packages/core/test/memory/diff.test.ts`, `packages/cli/test/memory-commands.test.ts`, `docs/parity/evidence/LEM-234-memory-read-commands-test-output.txt`, Decision Log `DL40`.

### LEM-235 — Build coverage ledger linking feature → test → evidence → finding → decision

- **Status:** Done — 2026-11-29. Acceptance 1 file / 6 tests PASS; memory/replay + CLI regression 11 files / 59 tests PASS; generated schema check, core build, and parity check PASS.
- **Depends on:** LEM-233, LEM-234
- **Acceptance criteria:**
  - [x] `lemma.test-coverage/v1` link and `lemma.coverage-ledger/v1` snapshot schemas are versioned and generated.
  - [x] Core builder emits deterministic feature-grouped records with test, evidence, finding, and decision links.
  - [x] Broken links are typed issues and never count as validated coverage.
  - [x] Candidate/stale/retired links are visible but not validated; no score or gate changes.
  - [x] Existing v1 records stay valid and coverage entries participate in memory digest/replay.
  - [x] Free text is redacted before hashing or persistence.
- **Evidence:** `packages/core/src/schemas/coverage.ts`, `packages/core/src/memory/coverage.ts`, `packages/core/test/memory/coverage-ledger.test.ts`, `schemas/memory/test-coverage.v1.schema.json`, `schemas/memory/coverage-ledger.v1.schema.json`, `docs/parity/evidence/LEM-235-coverage-ledger-test-output.txt`, Decision Log `DL41`.

### LEM-236 — Add gap and suppression ledgers with owner, reason, expiry

- **Status:** Done
- **Depends on:** LEM-235, LEM-069
- **Acceptance criteria:**
  - [x] `lemma.test-gap/v1`, `lemma.test-suppression/v1`, and `lemma.gaps-suppressions-ledger/v1` schemas are versioned and generated.
  - [x] Gap records carry blocked/skipped/errored/refused reason, owner, unblock action, and `counts_as_pass: false`.
  - [x] Suppression records carry owner, reason, evidence, expiry or invalidation trigger, and `severity_override_allowed: false`.
  - [x] Builder emits deterministic active/expired/invalidated records with typed issues for broken links.
  - [x] Legacy LEM-069 suppressions are read only and never validated.
  - [x] Redaction before persistence, tamper fail-closed, and no score/gate/finding mutation.
- **Verification:** acceptance 1 file / 6 tests PASS; regression 13 files / 69 tests PASS; generated schema check PASS; targeted ESLint/typecheck clean; core build PASS; `pnpm parity:check` PASS (281 assets). Evidence: `docs/parity/evidence/LEM-236-gaps-suppressions-ledger-test-output.txt`.
- **Evidence produced:** `packages/core/src/schemas/gaps-suppressions.ts`, `packages/core/src/memory/gaps-suppressions.ts`, `packages/core/test/memory/gaps-suppressions.test.ts`, `schemas/memory/test-gap.v1.schema.json`, `schemas/memory/test-suppression.v1.schema.json`, `schemas/memory/gaps-suppressions-ledger.v1.schema.json`, Decision Log `DL42`.

### LEM-237 — Detect stale memory on source/target/build drift

- **Status:** Done
- **Depends on:** LEM-235, LEM-021
- **Acceptance test:** `pnpm exec vitest run packages/core/test/memory/staleness.test.ts`
- **Acceptance criteria:**
  - [x] Optional `registry_fingerprint` scope dimension is additive; legacy entries remain valid.
  - [x] `lemma.memory-staleness/v1` and `detectStaleMemory()` report field-level drift deterministically.
  - [x] `sweepStaleMemory()` appends `candidate|validated → stale` transitions via the shared lifecycle.
  - [x] `memoryScopeFromRunState()` derives scope from run state and LEM-021 registry fingerprint options.
  - [x] Stale entries cannot be promoted or reused; tampering fails closed; no secret values leak.
  - [x] No score/gate/decision/finding/evidence mutation.
- **Verification:** acceptance 1 file / 5 tests PASS; regression 16 files / 80 tests PASS; generated schema check PASS (36 schemas); targeted ESLint/typecheck clean; core build PASS; `pnpm parity:check` PASS (281 assets). Evidence: `docs/parity/evidence/LEM-237-staleness-detection-test-output.txt`.
- **Evidence produced:** `packages/core/src/schemas/staleness.ts`, `packages/core/src/memory/staleness.ts`, `packages/core/test/memory/staleness.test.ts`, `schemas/memory/memory-staleness.v1.schema.json`, `schemas/memory/test-memory.v1.schema.json`, Decision Log `DL43`.

### LEM-238 — Add failure-signature catalog and dedupe

- **Status:** Done
- **Depends on:** LEM-235, LEM-045
- **Acceptance test:** `pnpm exec vitest run packages/core/test/memory/signatures.test.ts`
- **Acceptance criteria:**
  - [x] `lemma.failure-signature/v1` and `lemma.failure-signature-catalog/v1` schemas are versioned and generated.
  - [x] Catalog groups findings by LEM-045 `findingFingerprint()` and annotates from verified memory.
  - [x] All finding ids and evidence refs are preserved; `severity_override_allowed: false`.
  - [x] Broken links, missing evidence, and unknown finding ids produce typed issues and never validate annotations.
  - [x] Redaction before persistence, tamper fail-closed, and no score/gate/decision/finding mutation.
- **Verification:** acceptance 1 file / 5 tests PASS; regression 17 files / 85 tests PASS plus LEM-045 1 file / 7 tests PASS; generated schema check PASS (38 schemas); targeted ESLint/typecheck clean; core build PASS; `pnpm parity:check` PASS (281 assets). Evidence: `docs/parity/evidence/LEM-238-failure-signature-catalog-test-output.txt`.
- **Evidence produced:** `packages/core/src/schemas/signatures.ts`, `packages/core/src/memory/signatures.ts`, `packages/core/test/memory/signatures.test.ts`, `schemas/memory/failure-signature.v1.schema.json`, `schemas/memory/failure-signature-catalog.v1.schema.json`, Decision Log `DL44`.

### LEM-239 — Version test plans and add `lemma memory plan diff`

- **Status:** Done
- **Depends on:** LEM-234, LEM-216
- **Acceptance test:** `pnpm exec vitest run packages/core/test/memory/plan-versions.test.ts packages/cli/test/memory-plan-diff.test.ts`
- **Acceptance criteria:**
  - [x] `lemma.test-plan/v1` and `lemma.memory.plan-diff/v1` schemas are versioned and generated.
  - [x] Core assigns stable plan ids and monotonically increasing versions from verified memory.
  - [x] Plan links are redacted, tamper fail-closed, and backward compatible.
  - [x] Plan-version diffs emit hashed field paths only.
  - [x] `lemma memory plan diff` is read-only, deterministic, and fails closed for missing/ambiguous versions.
  - [x] No score/gate/decision/finding mutation.
- **Verification:** acceptance 2 files / 5 tests PASS; regression 17 files / 79 tests PASS (pre-existing `report-contract` schema failure excluded, tracked as LEM-255); generated schema check PASS (40 schemas); targeted ESLint/typecheck clean; core build PASS; `pnpm parity:check` PASS (281 assets). Evidence: `docs/parity/evidence/LEM-239-plan-version-diff-test-output.txt`.
- **Evidence produced:** `packages/core/src/schemas/plan-versions.ts`, `packages/core/src/memory/plan-versions.ts`, `packages/core/test/memory/plan-versions.test.ts`, `packages/cli/src/commands.ts`, `packages/cli/test/memory-plan-diff.test.ts`, `schemas/memory/test-plan.v1.schema.json`, `schemas/memory/plan-diff.v1.schema.json`, Decision Log `DL45`.

### LEM-240 — Delta test planning from changed files and routes

- **Status:** Done
- **Depends on:** LEM-237, LEM-239
- **Acceptance test:** `pnpm exec vitest run packages/core/test/memory/delta-planning.test.ts`
- **Acceptance criteria:**
  - [x] `lemma.delta-test-plan/v1` schema and core-owned builder are added.
  - [x] Latest active plan version is selected from verified memory; stale/missing/ambiguous baselines force full replan.
  - [x] Changed files and routes map deterministically to source-backed scenario hints with redaction.
  - [x] Unaffected scenarios are explicit not-re-executed coverage gaps with cleared results.
  - [x] No finding, score, gate, decision, or persisted state mutation.
- **Verification:** acceptance 1 file / 4 tests PASS; regression 18 files / 83 tests PASS (pre-existing `report-contract` schema failure excluded, tracked as LEM-255); generated schema check PASS (41 schemas); targeted ESLint/typecheck clean; core build PASS; `pnpm parity:check` PASS (281 assets). Evidence: `docs/parity/evidence/LEM-240-delta-test-planning-test-output.txt`.
- **Evidence produced:** `packages/core/src/schemas/delta-planning.ts`, `packages/core/src/memory/delta-planning.ts`, `packages/core/src/memory/plan-versions.ts`, `packages/core/test/memory/delta-planning.test.ts`, `schemas/memory/delta-test-plan.v1.schema.json`, Decision Log `DL46`.

### LEM-241 — Stable semantic test IDs and selector registry with approval-gated fallbacks

- **Status:** Done
- **Depends on:** LEM-235, LEM-208
- **Acceptance test:** `pnpm exec vitest run packages/core/test/memory/selector-registry.test.ts`
- **Acceptance criteria:**
  - [x] `lemma.test-selector/v1` and `lemma.selector-registry/v1` schemas and a read-only registry builder are added.
  - [x] Semantic ids derive from kind/route/normalized label without line numbers and persist labels only as digests.
  - [x] Source selectors are classified as stable or heuristic; fallbacks require human approval, evidence, and expiry/invalidation.
  - [x] Broken, duplicate, tampered, or expired entries emit typed issues and are never validated.
  - [x] No mutation of score, gate, decision, findings, or persisted state.
- **Verification:** acceptance 1 file / 4 tests PASS; regression 20 files / 88 tests PASS (pre-existing `schemas.test.ts` and `report-contract` failures excluded, tracked as LEM-255); generated schema check PASS (43 schemas); targeted ESLint/typecheck clean; core build PASS; `pnpm parity:check` PASS (281 assets). Evidence: `docs/parity/evidence/LEM-241-selector-registry-test-output.txt`.
- **Evidence produced:** `packages/core/src/schemas/selector-registry.ts`, `packages/core/src/memory/selector-registry.ts`, `packages/core/src/memory/policy.ts`, `packages/core/src/memory/store.ts`, `packages/core/test/memory/selector-registry.test.ts`, `schemas/memory/test-selector.v1.schema.json`, `schemas/memory/selector-registry.v1.schema.json`, `schemas/memory/test-memory.v1.schema.json`, Decision Log `DL47`.

### LEM-242 — Generate source-backed interaction recipes as candidates

- **Status:** Done
- **Depends on:** LEM-241, LEM-233
- **Acceptance test:** `pnpm exec vitest run packages/core/test/memory/interaction-recipes.test.ts`
- **Acceptance criteria:**
  - [x] Add `lemma.interaction-recipe/v1` and `lemma.interaction-recipe-proposal/v1` schemas and a core-owned candidate generator.
  - [x] Only usable registry selectors with supported actions become `candidate` Test Memory entries.
  - [x] Heuristic/blocked fallbacks, duplicates, unsupported kinds, and missing selectors become typed skips.
  - [x] Recipe ids derive from semantic id plus registry fingerprint; labels are hashed and free text redacted.
  - [x] No promotion, evidence fabrication, score, gate, decision, finding, or existing memory mutation.
- **Verification:** acceptance 1 file / 4 tests PASS; regression 21 files / 92 tests PASS (pre-existing `schemas.test.ts` and `report-contract` failures excluded, tracked as LEM-255); generated schema check PASS (45 schemas); targeted ESLint/typecheck clean; core build PASS; `pnpm parity:check` PASS (281 assets). Evidence: `docs/parity/evidence/LEM-242-interaction-recipes-test-output.txt`.
- **Evidence produced:** `packages/core/src/schemas/interaction-recipes.ts`, `packages/core/src/memory/interaction-recipes.ts`, `packages/core/src/memory/policy.ts`, `packages/core/src/memory/store.ts`, `packages/core/test/memory/interaction-recipes.test.ts`, `schemas/memory/interaction-recipe.v1.schema.json`, `schemas/memory/interaction-recipe-proposal.v1.schema.json`, `schemas/memory/test-memory.v1.schema.json`, Decision Log `DL48`.

### LEM-243 — Browser checkpoint/resume ledger per route and viewport

- **Status:** Done — 2026-11-29
- **Depends on:** LEM-232, LEM-219
- **Acceptance test:** `pnpm exec vitest run packages/browser/test/checkpoint-resume.test.ts`
- **Acceptance criteria:**
  - [x] Add checkpoint link, ledger, and resume-plan schemas with generated JSON Schemas.
  - [x] `recordBrowserCheckpoint()` promotes completed checkpoints only with verified evidence; incomplete states never pass.
  - [x] `buildBrowserCheckpointLedger()` groups by canonical route/viewport and flags invalid or conflicting entries.
  - [x] `buildBrowserResumePlan()` refuses halted runs and seed/scope mismatch, and returns only pending targets for rerun.
  - [x] Checkpoints join `memory_digest` and replay; score/gate/decision/findings are untouched.
- **Verification:** acceptance 1 file / 5 tests PASS; regression 22 files / 97 tests PASS (LEM-255 failures excluded); generated schema check PASS (48 schemas); core and browser builds PASS; `pnpm parity:check` PASS (281 assets). Evidence: `docs/parity/evidence/LEM-243-browser-checkpoint-ledger-test-output.txt`.
- **Evidence:** `packages/core/src/schemas/browser-checkpoints.ts`, `packages/browser/src/checkpoint-ledger.ts`, `packages/browser/test/checkpoint-resume.test.ts`, `schemas/memory/browser-checkpoint.v1.schema.json`, `schemas/memory/browser-checkpoint-ledger.v1.schema.json`, `schemas/memory/browser-resume-plan.v1.schema.json`, Decision Log `DL49`.

### LEM-244 — Stream progress to stderr and write partial report on timeout

- **Status:** Done
- **Depends on:** LEM-243
- **Acceptance test:** `pnpm exec vitest run packages/cli/test/run-timeout.test.ts packages/core/test/partial-report.test.ts packages/browser/test/checkpoint-resume.test.ts`
- **Acceptance criteria:**
  - [x] Add run-progress and partial-report schemas with generated JSON Schemas.
  - [x] `lemma run --timeout-ms <n>` streams deterministic progress to stderr and respects `--quiet`.
  - [x] Timeout halts the run, skips remaining work, emits `run_timed_out`, and never auto-resumes.
  - [x] Partial report names completed/interrupted/not-started phases and uses LEM-243 ledger evidence without fabrication.
  - [x] stdout remains one JSON report; partial data is additive and cannot change score/gate/decision/findings.
  - [x] Tests use injected signals and frozen clocks with no secrets or wall-clock sleeps.
- **Evidence:** acceptance 3 files / 10 tests PASS; regression 15 files / 73 tests PASS; schema generation 50 files; targeted ESLint PASS for new files; browser, CLI dependency graph, and core builds PASS; `pnpm parity:check` PASS. See `docs/parity/evidence/LEM-244-partial-report-test-output.txt` and Decision Log `DL50`.

### LEM-245 — Clean up CDP sessions and detect stale profiles

- **Status:** Done
- **Depends on:** LEM-243, LEM-050
- **Acceptance test:** `pnpm exec vitest run packages/browser/test/cdp-cleanup.test.ts packages/browser/test/checkpoint-resume.test.ts packages/core/test/memory/schema.test.ts` (excludes pre-existing `browser-runtime.test.ts` loader staleness, LEM-210/LEM-215)
- **Acceptance criteria:**
  - [x] Add browser-session, profile-staleness, and profile-cleanup schemas with generated JSON Schemas.
  - [x] Session markers are redacted and contain no raw URL, cookie, header, token, or Chrome stderr.
  - [x] CDP close is idempotent, confirms process exit, and removes profile dirs only after confirmation.
  - [x] Stale detection uses allowlisted roots, LEM-243 ledger run ids/status, and liveness; active sessions are preserved.
  - [x] Cleanup removes only confirmed stale dirs and returns a deterministic machine-readable report.
  - [x] Inspection closes its shared session on success and error; tests launch no real Chrome and use injected seams.
- **Evidence:** acceptance 3 files / 13 tests PASS; regression 7 files / 29 tests PASS; schema generation 53 files; targeted ESLint PASS; browser, CLI, and core builds PASS; `pnpm parity:check` PASS. See `docs/parity/evidence/LEM-245-cdp-cleanup-test-output.txt` and Decision Log `DL51`.

### LEM-246 — Browser trace replay with drift/tamper detection

- **Status:** Done
- **Depends on:** LEM-244, LEM-226
- **Acceptance test:** `pnpm exec vitest run packages/browser/test/trace-replay.test.ts packages/core/test/replay/replay.test.ts packages/browser/test/cdp-cleanup.test.ts`
- **Acceptance criteria:**
  - [x] Add `lemma.browser-trace-facts/v1` and `lemma.browser-trace-replay/v1` schemas and generated JSON Schemas.
  - [x] Evidence verification runs before comparison; tamper/missing/hash/signature failures produce typed non-equal diffs.
  - [x] Only redacted canonical digests are compared; raw trace bodies, URLs, cookies, headers, tokens, and stderr never persist.
  - [x] Seed, scope, viewport, and step drift produce field-level diffs; volatile normalization never hides semantic drift.
  - [x] LEM-245 profile markers are read-only; missing, removed, tampered, or run-mismatched profiles become gaps with no resurrection.
  - [x] Halted or resume-not-allowed states stay ambiguous gaps; replay sets no score/gate/finding/decision/evidence values.
  - [x] Tests use frozen clock and synthetic secrets, launch no real Chrome, and assert no secret leaks.
- **Evidence:** acceptance 3 files / 12 tests PASS; regression 8 files / 34 tests PASS; schema generation 55 files; targeted ESLint and typecheck PASS; browser, CLI, and core builds PASS; `pnpm parity:check` PASS. See `docs/parity/evidence/LEM-246-trace-replay-test-output.txt` and Decision Log `DL52`.

### LEM-247 — Compile redacted memory context package for LLM proposals

- **Status:** Done
- **Depends on:** LEM-231, LEM-225, LEM-234
- **Acceptance test:** `pnpm exec vitest run packages/core/test/memory/memory-context.test.ts packages/core/test/memory/redaction.test.ts packages/core/test/memory/scope.test.ts packages/core/test/memory/diff.test.ts packages/agent/test/checkpoint-orchestrator/model-bounds.test.ts`
- **Acceptance criteria:**
  - [x] Add `lemma.memory-context/v1` schema with generated JSON Schema and explicit false authority flags.
  - [x] Compile only from verified, scope-matched memory; missing log yields a stable empty package.
  - [x] Only current validated entries are authoritative; other statuses are non-authoritative counts.
  - [x] All strings, ids, actors, notes, and evidence paths are re-redacted through LEM-008 before serialization.
  - [x] Output is deterministic with sorted entries/fields, canonical digest, and injected clock.
  - [x] Compiler is read-only with no host SDK, LLM client, or new core runtime dependency.
  - [x] Model-bound and redaction/scope/diff regressions still pass with synthetic secrets only.
- **Evidence:** acceptance 5 files / 18 tests PASS; regression 10 files / 49 tests PASS; schema generation 56 files; targeted ESLint and typecheck PASS; core build PASS; `pnpm parity:check` PASS. See `docs/parity/evidence/LEM-247-memory-context-test-output.txt` and Decision Log `DL53`.

### LEM-248 — Add candidate-proposal port with core validation gate

- **Status:** Done
- **Depends on:** LEM-233, LEM-247
- **Acceptance test:** `pnpm exec vitest run packages/agent/test/memory-proposal.test.ts`
- **Acceptance criteria:**
  - [x] Add versioned proposal/result schemas with generated JSON Schemas and false authority flags.
  - [x] Accept JSON text or object; reject authority fields and any explicit non-candidate status.
  - [x] Delegate schema, redaction, scope, hashing, duplicate-id, and append-only persistence to core; never promote or create evidence.
  - [x] Typed accepted/rejected results carry ids, digests, reason codes, and field paths only.
  - [x] Invalid schema, scope drift, duplicate id, and tampered memory fail closed without state writes on rejection.
  - [x] Port is agent-only, exports from `@lemma/agent`, and adds no core dependency or host SDK/LLM client import.
  - [x] Tests use injected clock, temp roots, and synthetic secrets with no leakage.
- **Evidence:** acceptance 1 file / 5 tests PASS; regression 6 files / 28 tests PASS; schema generation 58 files; targeted ESLint and typecheck PASS on new/owned files; core and agent builds PASS; `pnpm parity:check` PASS. See `docs/parity/evidence/LEM-248-memory-proposal-test-output.txt` and Decision Log `DL54`.

### LEM-249 — Require evidence citations in LLM-written summaries

- **Status:** Done
- **Depends on:** LEM-248, LEM-235
- **Acceptance test:** `pnpm exec vitest run packages/agent/test/summary-citations.test.ts`
- **Acceptance criteria:**
  - [x] Add `lemma.summary-citation-result/v1` with generated JSON Schema, typed reasons, and false authority flags.
  - [x] Core admits only opaque citation tokens backed by validated, manifest-verified coverage evidence.
  - [x] Every factual sentence in model prose carries a verified token; uncited/unknown/invalid sentences are reported by index only.
  - [x] Agent gate withholds rejected prose before `sendFinal`, manager summary recording, and checkpoint response construction.
  - [x] Results expose only reason codes, indices, opaque ids, and a redacted digest; no raw path, artifact content, or secret.
  - [x] Deterministic report/brief output remains unchanged; core owns verification with no agent import or new runtime dependency.
  - [x] Tests use frozen clock, temp roots, signed evidence, validated/non-validated coverage, synthetic secrets, and stdout/stderr spies.
- **Evidence:** acceptance 1 file / 6 tests PASS; regression 7 files / 39 tests PASS; schema generation 59 files; targeted ESLint and typecheck PASS on new/owned files; core and agent builds PASS; `pnpm parity:check` PASS. See `docs/parity/evidence/LEM-249-summary-citations-test-output.txt` and Decision Log `DL55`.

### LEM-250 — Explain score with memory-backed gaps and counterfactuals

- **Status:** Done
- **Depends on:** LEM-236, LEM-249
- **Acceptance test:** `pnpm exec vitest run packages/core/test/memory/score-explanation.test.ts`
- **Acceptance criteria:**
  - [x] Add `lemma.score-explanation/v1` with generated JSON Schema, typed reasons, and false authority flags.
  - [x] Copy score facts from the authoritative report without recomputing score or emitting projected scores, weights, gates, or decisions.
  - [x] Emit only validated gaps with manifest-verified evidence and opaque LEM-249-style citation tokens; no raw paths.
  - [x] Derive counterfactuals as evidence-need and unblock-action metadata only, with no score delta or severity change.
  - [x] Treat non-validated, legacy, expired, invalidated, and unverifiable records as typed issues; tampered memory fails closed.
  - [x] Re-redact projected strings; no secret, artifact content, model prose, or report/stdout change.
  - [x] Builder is read-only core with no agent import, host SDK, LLM client, or new runtime dependency.
  - [x] Tests use injected clock, temp roots, signed evidence, validated/unvalidated gaps, synthetic secrets, and snapshot assertions.
- **Evidence:** acceptance 1 file / 6 tests PASS; regression 5 files / 26 tests PASS; schema generation 60 files; targeted ESLint PASS; core build PASS; `pnpm parity:check` PASS. Pre-existing LEM-255 schema/typecheck failures remain out of scope. See `docs/parity/evidence/LEM-250-score-explanation-test-output.txt` and Decision Log `DL56`.

### LEM-251 — Install memory read commands in host command templates

- **Status:** Done
- **Depends on:** LEM-234
- **Acceptance test:** `pnpm exec vitest run packages/agent/test/memory-command-templates.test.ts packages/adapters/sdk/test/packaging-manifest.test.ts packages/cli/test/cli-install.test.ts packages/adapters/claude-code/test/claude-code-plugin.test.ts`
- **Acceptance criteria:**
  - [x] Shared `@lemma/agent` templates render `lemma-memory` with `status`, `show`, `verify`, and `diff` only.
  - [x] Help and skill templates list the read surface without append/promote/propose/retire/sweep commands.
  - [x] All host packaging manifests and installers include the same operational command.
  - [x] Generated Claude Code plugin assets match shared output byte-for-byte and include `commands/lemma-memory.md`.
  - [x] Tests prove read-only behavior for all five hosts with no score/gate/finding/decision/evidence authority.
- **Evidence:** acceptance 4 files / 16 tests PASS; regression 4 files / 28 tests PASS; targeted ESLint PASS; SDK typecheck PASS; agent, SDK, Claude Code adapter, and CLI builds PASS; `pnpm parity:check` PASS. Pre-existing typecheck failures in unrelated agent/CLI/Claude Code test files and LEM-213 stale host-e2e assertions remain out of scope. See `docs/parity/evidence/LEM-251-memory-command-templates-test-output.txt` and Decision Log `DL57`.

### LEM-252 — Add CI confidence-bundle verification

- **Status:** Done
- **Depends on:** LEM-232, LEM-234
- **Acceptance test:** `pnpm --filter @lemma/cli build && pnpm exec vitest run packages/cli/test/ci-confidence-bundle.test.ts && pnpm parity:check`
- **Acceptance criteria:**
  - [x] CI builds a deterministic report/evidence/memory bundle in an isolated root and uploads it.
  - [x] Read-only verifier reuses replay, evidence verification, memory verify, and memory diff.
  - [x] Missing, malformed, tampered, or drifted inputs fail closed.
  - [x] No mutation, score/gate/finding/decision/evidence authority, report schema change, raw path, artifact content, or secret in output.
  - [x] Deterministic tests cover workflow wiring, clean/tampered/drifted/missing bundles, and no mutation/leakage.
- **Evidence:** `docs/parity/evidence/LEM-252-ci-confidence-bundle-test-output.txt` (acceptance 1 file / 5 tests PASS; regression 38 files / 153 tests PASS with `--testTimeout 20000`; CLI build, targeted ESLint, and `pnpm parity:check` PASS). Decision Log `DL58`.

### LEM-253 — Manual test plan and docs for Test Memory

- **Status:** Done
- **Depends on:** LEM-250, LEM-251, LEM-252
- **Acceptance test:** `test -f docs/manual-testing-test-memory.md && rg -q '^# Manual Testing Plan' docs/manual-testing-test-memory.md && rg -q 'lemma memory (status|show|verify|diff|plan diff)' docs/manual-testing-test-memory.md && rg -q 'memory_digest|verify-confidence-bundle.mjs|/lemma-memory' docs/manual-testing-test-memory.md && for f in README.md docs/adr/0008-test-memory.md docs/parity/assay-feature-inventory.md BOARD.md; do rg -q -F 'docs/manual-testing-test-memory.md' "$f" || exit 1; done && pnpm parity:check`
- **Acceptance criteria:**
  - [x] Repeatable manual plan exists with prerequisites, ordered scenarios, expected results, evidence recording, and cleanup.
  - [x] Covers CLI reads, replay/CI verification, installed `/lemma-memory`, API-only ledgers/explanations, redaction/scope, and tamper/drift checks.
  - [x] Separates safe local exercises from manual-only browser/model/host flows with explicit status vocabulary.
  - [x] States no mutation, score/gate/finding/decision/evidence authority and synthetic-secrets-only rule.
  - [x] README, ADR 0008, parity inventory, and board link the plan; `pnpm parity:check` passes.
- **Evidence:** `docs/parity/evidence/LEM-253-test-memory-manual-plan-test-output.txt` (acceptance link/structure/content checks PASS; parity:check PASS; manual smoke and tamper/drift smoke PASS). Decision Log `DL59`.

### LEM-256 — Correct host memory command root examples

- **Status:** Backlog
- **Depends on:** LEM-251
- **Description:** Discovered during manual Claude Code testing. The shared `lemma-memory` template uses `--root .lemma`, but memory commands treat `--root` as the checkout root and append `.lemma/memory/` themselves. Correct shared/host/plugin/generated examples to `--root .` or `<checkout-root>` and add a regression assertion forbidding `memory ... --root .lemma` in installed memory assets. Documentation/text only; no memory authority or CLI behavior change.

## Definition of Done for Every Card

- Acceptance criteria pass in a command another agent can rerun.
- New behavior has a unit, contract, or end-to-end test; bug fixes have a
  regression test.
- Report/evidence/memory contracts are additive and backward compatible, or the
  version is bumped with a migration note.
- Evidence remains hashed and redacted; no fixture value can leak into a report.
- Parity inventory rows pointed at the task are updated.
- The card is updated, the Decision Log is updated when relevant, and any new
  work becomes a higher-numbered task.
- `pnpm install && pnpm lint && pnpm typecheck && pnpm test` passes from a clean
  checkout, with pre-existing baseline failures called out in evidence.
- The story is one story-scoped commit pushed to `origin`; the summary reports the
  commit SHA and remote branch.

## Decision Log (mirror into `BOARD.md`)

| ID | Date | Decision | Why | Revisit |
| --- | --- | --- | --- | --- |
| DL34 | 2026-11-29 | Accepted: ADR 0008 ratifies core-owned Test Memory; LLM proposes only; no vector DB dependency; candidate entries never raise confidence. | Keeps memory evidence-backed, replayable, and inside existing invariants. | Via new ADR/Decision Log if the memory boundary or scoring posture changes. |
| DL37 | 2026-11-29 | LEM-231 redacts every free-text memory field with LEM-008 before hashing/persistence and binds scope to the active run; mismatches raise typed `MemoryScopeError` with field names only. | Prevents secret leakage and stale/out-of-scope reuse; extends the shared corpus instead of duplicating it. | Add any new scope dimension to `MEMORY_SCOPE_FIELDS` and the v1 schema together. |
| DL38 | 2026-11-29 | LEM-232 adds an additive canonical memory digest to `determinism.proof` and verifies report + evidence + memory in `lemma replay`; legacy reports are equal only to an empty store. | Makes memory part of the deterministic proof without changing score, gate, findings, or coverage. | Revisit only with a versioned change if the snapshot or digest definition changes. |

## Non-Goals for This Board

- No dashboard in OSS core.
- No vector database or embedding dependency in `@lemma/core`.
- No pricing or plan names in core.
- No silent selector fallback, suppression, or reuse of a stale pass.
- No change to the fixed phase order: Risk Analysis → Test Planning → Execution →
  Evidence Collection → Confidence Scoring.
