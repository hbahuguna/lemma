# lemma architecture

Status: **ratified** by `LEM-003` (2026-11-14). Changes require an ADR and a Decision Log entry. See [ADR 0001](./adr/0001-typescript-monorepo-and-contracts.md).

## Goals

1. One deterministic engine, five host integrations, zero duplicated product
   logic.
2. The core is usable as a library and a CLI with no agent installed.
3. Every host integration is installable from a package registry, not a clone.
4. Optional browser and cloud capability never becomes a required install.
5. Behavior that affects a release decision is explainable from data, not from a
   model's prose.

## Package graph

```text
@testradius/adapters-opencode ─┐
@testradius/adapters-claude   ─┤
@testradius/adapters-codex    ─┼──> @testradius/agent ──> @testradius/core <── @testradius/pro
@testradius/adapters-antigrav ─┤          │              │              │
@testradius/adapters-cursor   ─┘          │              ├──> schemas (types + zod)
@testradius/cli ──────────────────────────┘              │              │
@testradius/browser ──(peer: playwright)─────────────────┤              └─(peer, optional)──> @testradius/cloud
@testradius/cloud ───────────────────────────────────────┘                    (LEM-114/117 entitlement/auth reuse)
```

`@testradius/pro` is the commercial, entitlement-gated tier (separate package, per ADR 0006). It depends on `@testradius/core` public APIs only and may use `@testradius/cloud` public entitlement/auth/signup contracts as a documented optional peer to reuse LEM-114/117 (no parallel auth). `@testradius/pro` ships `ProUnavailableError` (stable code `pro_unavailable`, actionable message naming the Lemma Pro tier and learn-more link, no implementation details) and refuses unlicensed invocations before any Pro work (no crash, no silent pass, no partial execution).

Rules:

- `@testradius/core` imports no host SDK, no CLI framework, no Playwright, and no
  network client beyond the explicitly validated browser/SSRF boundary.
- `@testradius/agent` imports `@testradius/core` and host-neutral interfaces only.
- `@testradius/adapters-*` import `@testradius/agent` and one host SDK.
- `@testradius/browser` is optional. `@testradius/core` exposes a `BrowserRunner` port; the
  browser package supplies the Playwright implementation. LEM-243 checkpoint ledgers
  in `@testradius/browser` write only core-owned Test Memory links and derive read-only
  resume plans; they carry no score, gate, decision, or finding authority.
- `@testradius/cloud` is optional. The OSS CLI never requires it.
- `@testradius/pro` is optional and commercial. `@testradius/pro` depends on `@testradius/core`
  public APIs only (and documented peers such as `@testradius/cloud` for LEM-114/117
  entitlement/auth reuse). `@testradius/core` must never import `@testradius/pro`. The
  dependency direction is enforced in CI/tests via
  `packages/core/test/dependency-direction.test.ts` (core↛pro and pro→core+documented
  peers assertions) and `packages/core/test/workspace.test.ts`.
- Schemas are the contract. Packages exchange inferred TypeScript types, not
  hand-maintained interfaces.
- Test Memory is a core module under `.lemma/memory/` (ADR 0008). The LLM may
  read a compiled, redacted context package and propose candidates through a
  typed port; only core may validate, promote, score, or write durable entries.
  No vector database, embedding dependency, host SDK, or LLM client is added to
  `@testradius/core`.

### Adapter ownership and ship order

| Host | Adapter package | Owner | First-ship status |
| --- | --- | --- | --- |
| OpenCode | `@testradius/adapters-opencode` | LEM-101 | **Ship first** (immediate target, with Claude Code) |
| Claude Code | `@testradius/adapters-claude-code` | LEM-102 | **Ship first** (immediate target, with OpenCode) |
| Codex | `@testradius/adapters-codex` | LEM-103 | Follow-on (shared conformance kit) |
| Antigravity | `@testradius/adapters-antigravity` | LEM-104 | Follow-on (shared conformance kit) |
| Cursor | `@testradius/adapters-cursor` | LEM-105 | Follow-on (shared conformance kit) |

All adapters implement the shared `AgentHost` contract and capability manifest, and must pass the shared conformance kit before being documented as supported.

Shared host command/skill templates include one additive `/lemma-memory` operational command that exposes only `lemma memory status|show|verify|diff` and is propagated through every packaging manifest, installer, and generated plugin asset (LEM-251, DL57). It has no mutation, score, gate, finding, decision, evidence, or memory-write authority.

CI builds a confidence bundle from a frozen, seeded `lemma run` in an isolated root and verifies it with `scripts/ci/verify-confidence-bundle.mjs` (LEM-252, DL58). The verifier is a read-only CLI consumer: it runs `replay`, `verify-evidence`, `memory verify`, and `memory diff`, then emits one `lemma.ci.confidence-bundle/v1` summary containing hashes, typed reason codes, and logical field paths only. It never writes state, sets score/gate/finding/severity/decision/evidence authority, or exposes raw paths, artifact content, or secrets.

The repeatable operator plan for this surface is [`docs/manual-testing-test-memory.md`](./manual-testing-test-memory.md) (LEM-253, DL59). It keeps local deterministic checks separate from manual-only browser, model, and host-runtime flows and records authority-boundary expectations explicitly.

## Core modules

| Module | Responsibility |
| --- | --- |
| `orchestrator` | Five-phase state machine, budget, kill switch, resume, finalization |
| `determinism` | Injectable clock, entropy, seeded id sequences |
| `workflows` | Versioned workflow loader, phase-order validation, built-in fallback |
| `checks` | Stable check catalog, registry, intent-linked planning |
| `findings` | Persona output-contract validation, invalid-finding quarantine, contract-failure streaks, finding fingerprints |
| `outcomes` | Check outcome application, structured blocker/refusal records, non-blocked finding/quarantine integration |
| `personas` | Frontmatter parsing, contract loading, schema validation, ownership derivation/disjointness enforcement |
| `static` | Source inventory, git-aware scanning, secret/unsafe/a11y rules |
| `evidence` | Hashed artifact store, checkpoint manifest, signing, verification |
| `memory` | Versioned `lemma.test-memory/v1` zod contract and append-only `.lemma/memory/entries.ndjson` store with hashed records and typed verification (LEM-230); plans, test cases, coverage ledger, gaps/suppressions, failure signatures, interaction recipes; LEM-008 redaction and active-run scope validation before persistence (LEM-231); canonical snapshot digest in `determinism.proof` replayed by `lemma replay` (LEM-232); core-owned candidate/validated/stale/retired lifecycle with manifest-backed promotion and append-only transitions (LEM-233, DL39); read-only `lemma memory status|show|verify|diff` with hashed field-level diffs (LEM-234, DL40); additive `lemma.test-coverage/v1` links and deterministic `lemma.coverage-ledger/v1` snapshot built from verified entries, never a second scoring engine (LEM-235, DL41); additive gap/suppression links with `lemma.gaps-suppressions-ledger/v1`, owner/reason/expiry, read-only LEM-069 legacy source, and no score or severity authority (LEM-236, DL42); core-owned source/target/build/viewport/persona/LEM-021 registry-fingerprint drift detection with `lemma.memory-staleness/v1`, append-only stale sweep, and no stale reuse (LEM-237, DL43); additive `lemma.failure-signature/v1` links and `lemma.failure-signature-catalog/v1` triage dedupe that preserves every finding id and evidence ref without severity or score authority (LEM-238, DL44); core-owned `lemma.test-plan/v1` version links with redacted canonical snapshots and read-only `lemma memory plan diff` emitting hashed field paths only (LEM-239, DL45); read-only `lemma.delta-test-plan/v1` builder that selects changed-file/route impacted scenarios from verified plan history, marks retained scenarios as not-re-executed coverage gaps, and forces full replan on stale or missing baselines (LEM-240, DL46); core-owned stable semantic ids and `lemma.selector-registry/v1` that classify source selectors and require human approval with hashed evidence before any fallback is usable (LEM-241, DL47); core-owned `lemma.interaction-recipe/v1` candidate generation from usable registry records with typed skips for blocked fallbacks, duplicates, unsupported kinds, and missing selectors, never promoting recipes or fabricating evidence (LEM-242, DL48); additive `lemma.browser-checkpoint/v1` links with derived `lemma.browser-checkpoint-ledger/v1` and `lemma.browser-resume-plan/v1` snapshots that group canonical route/viewport state, verify manifest-backed evidence before a completed checkpoint passes, and refuse resume on halted or drifted contexts (LEM-243, DL49); additive `lemma.run-progress/v1` and `lemma.partial-report/v1` contracts stream fixed progress lines to stderr and describe completed, interrupted, and not-started phases plus ledger-backed viewport evidence on timeout, with caller abort reasons never persisted and halted runs never auto-resumed (LEM-244, DL50); additive `lemma.browser-session/v1`, `lemma.browser-profile-staleness/v1`, and `lemma.browser-profile-cleanup/v1` contracts keep redacted CDP session markers in browser-owned profile dirs, confirm process exit before removal, and derive stale profiles from verified ledger run ids and process liveness without score or finding authority (LEM-245, DL51); additive `lemma.browser-trace-facts/v1` and `lemma.browser-trace-replay/v1` contracts compare redacted, hash-only trace facts read from verified evidence, emit typed drift/tamper/coverage gaps, respect LEM-245 profile markers without resurrection, and carry no score/gate/finding/decision/evidence/resume authority (LEM-246, DL52); additive `lemma.memory-context/v1` compiler projects only current, verified, scope-matched validated entries as re-redacted canonical facts with hashed links and non-authoritative status counts, fails closed on drift or verification issues, keeps a missing log as a stable empty package, and explicitly carries no score/gate/severity/finding/decision/suppression/promotion/evidence/memory-write authority (LEM-247, DL53); additive `lemma.memory-proposal/v1` and `lemma.memory-proposal-result/v1` contracts with an `@testradius/agent` port that translates untrusted model JSON, rejects authority fields, delegates redaction/scope/hash/append-only persistence to the core `TestMemoryStore.propose()` gate, writes only `candidate` entries, and never promotes or creates evidence (LEM-248, DL54); additive `lemma.summary-citation-result/v1` with core verification of opaque tokens against manifest-verified, validated coverage evidence and an `@testradius/agent` gate that withholds uncited or secret-bearing model summaries before `sendFinal`, manager persistence, or checkpoint responses, with no score/gate/finding/decision/evidence authority (LEM-249, DL55); additive `lemma.score-explanation/v1` core projection copies already-computed confidence from the authoritative report, admits only evidence-verified gap claims with opaque citation tokens, and offers non-scored counterfactual unblock metadata without score/gate/finding/decision/evidence authority (LEM-250, DL56) |
| `scoring` | `weighted-coverage-v1` math, caps, gate policy |
| `report` | `lemma.report/v1` builder and JSON Schema validation |
| `state` | Atomic progress, events, history, retention, kill file |
| `risk` | Risk ranking from the inventory |
| `plugins` | Signed registry, plugin context, blocked-failure handling |
| `redact` | Redaction before persistence |
| `ssrf` | URL validation, DNS resolution, allowlists, redirect revalidation |
| `steps` | Scenario-file planner and runner primitives |
| `policy` | Versioned gate and weight policy |

## Host adapter contract

Every adapter implements a narrow, capability-negotiated surface. The core and
agent loop never call a host API directly.

```ts
export interface AgentHost {
  readonly id: "opencode" | "claude-code" | "codex" | "antigravity" | "cursor"
  readonly capabilities: HostCapabilities

  registerCommands(commands: CommandDescriptor[]): Promise<void>
  registerTools(tools: ToolDescriptor[]): Promise<void>

  sendProgress(message: string): Promise<void>
  sendFinal(message: string): Promise<void>

  askQuestion(request: QuestionRequest): Promise<QuestionAnswer>
  collectForm?(request: FormRequest): Promise<FormAnswer | null>
  listMcpResources?(): Promise<McpResource[]>

  getSession(): SessionContext
  resolveSecret?(ref: SecretRef): Promise<string>
}

export interface HostCapabilities {
  commands: boolean
  tools: boolean
  questionUi: boolean
  nativeForms: boolean
  mcpResources: boolean
  sessionEvents: boolean
  progressStream: boolean
  modelInvoke: boolean
  backgroundTasks: boolean
  worktrees: boolean
}

export interface CommandDescriptor {
  name: string                 // e.g. "assay-browser" -> adapter decides spelling
  description: string
  arguments?: ArgumentSpec
  intent: string
  allowedSubcommands: string[] // run | report | status | abort | ...
  mode: "static" | "browser" | "demo" | "agent"
}
```

### Capability matrix and compatibility status

Published, maintained compatibility matrix and per-host docs: **[`docs/adapters.md`](./adapters.md)**.

The table below summarizes **declared adapter default capabilities** (current in-repo
adapter manifests) and provisional host-surface notes. Unverified/TBD host APIs remain
declared limitations with honest degradation (never silently emulated).

| Capability | OpenCode | Claude Code | Codex | Antigravity | Cursor |
| --- | --- | --- | --- | --- | --- |
| Slash commands | Yes | Yes | Yes (provisional command-pack helper) | Yes | Yes |
| Registered tools | Yes | Yes (injected primitives) | No (limited/unverified) | Yes | Yes (injected primitives) |
| Question UI | Yes | Yes | Yes | Yes | No (partial/unverified; default unavailable) |
| Native forms | No (paste/env-ref default) | No (TBD/unverified) | No | No (TBD/unverified) | No |
| MCP resource discovery | Yes | Yes | Yes | Yes | Yes |
| Session event stream | Yes | Yes | No (limited/unverified) | No (TBD/unverified) | No (limited/unverified) |
| Progress stream | Yes | Yes | Yes | Yes | Yes |
| Model invocation | Yes | Yes | Yes | Yes | Yes |
| Background tasks | Yes | No (limited/unverified) | No | No (TBD/unverified) | No |
| Worktrees | Yes | No | No | No | No |

**LEM-099 spike/negotiation note (2026-11-16, provisional):** host API details for
Codex command-pack/MCP/model/session behavior, Antigravity extension and
tool/form/session surfaces, and Cursor command/MCP/question/form/background behavior
are **not yet verified** against live host APIs in this environment. Until live
host validation confirms them, these capabilities remain provisional and must be
declared as limitations when unavailable (never silently emulated).

**LEM-102 Claude Code adapter note (2026-11-16, provisional/honest):** The
`@testradius/adapters-claude-code` surface treats native forms as unavailable by
default (TBD/unverified host form API in this environment; paste/secure
env-reference fallback), models MCP resource discovery via injected primitives
when provided, treats limited background jobs and worktrees as unavailable by
default unless explicitly provided/verified, and keeps all unverified
capabilities declared honestly through manifest/negotiation (no silent emulation).

**LEM-103 Codex adapter note (2026-11-16, provisional/honest):** The
`@testradius/adapters-codex` surface declares capability-honest defaults for the
current unverified Codex host surface (tools/session events/background jobs/
worktrees/native forms unavailable by default; MCP/commands/question/progress/
model invocation supported via injected primitives when provided) and exports a
provisional serializable command-pack helper shape derived from shared command
descriptors. This does not claim a verified Codex command-pack/host API format;
unknown/limited capabilities remain declared limitations until host-specific
validation (`LEM-103` follow-on packaging/E2E tasks).

**LEM-104 Antigravity adapter note (2026-11-16, provisional/honest):** The
`@testradius/adapters-antigravity` surface declares capability-honest defaults for
the current unverified Antigravity host extension surface (native forms/session
events/background jobs unavailable by default where TBD/unverified; worktrees
unavailable; commands/tools/question/MCP/progress/model invocation supported via
injected primitives when provided). TBD/unverified capabilities remain declared
limitations through manifest/negotiation until host-specific validation.

**LEM-105 Cursor adapter note (2026-11-16, provisional/honest):** The
`@testradius/adapters-cursor` surface declares capability-honest defaults for the
current unverified Cursor host surface (partial question UI and limited session
events treated as unavailable by default for honest degradation; native forms/
background jobs/worktrees unavailable; commands/tools/MCP/progress/model
invocation supported via injected primitives when provided). Partial/limited/
unverified capabilities remain declared limitations through manifest/negotiation
until host-specific validation.

### Degradation rules

| Missing capability | Required behavior |
| --- | --- |
| Question UI | Ask in plain chat, record `question_ui_unavailable`, never block the run |
| Native form | Fall back to paste or secure env reference; never ask for a raw token in prose |
| MCP | Record `mcp_unavailable`; continue with paste or skip |
| Session events | Disable interactive resume, keep persisted-state resume |
| Model invocation | Stop the agent loop after the deterministic run; report the limitation |
| Progress stream | Buffer progress and emit it at phase boundaries |

## Agent loop

The host-neutral loop lives in `@testradius/agent`. It is a bounded judge over the
deterministic engine, not a replacement for it.

- Initial deterministic run is mandatory.
- Hard cap of 7 iterations; each proposed command must be unique.
- Allowed commands are an explicit allowlist mapped to `run`, `report`, `status`,
  `abort`, and browser/demo variants.
- The model may propose one next command or a test plan; it may not write
  findings, set a score, or claim evidence.
- A context checkpoint precedes each next step. Skipping context is recorded.
- Final output must include all run ids, what executed, what was a gap, and
  concrete fixes.
- State persists under `.lemma/agent/<hash>.json` so a session can resume.

## Data flow

```text
host command
  -> adapter parses arguments and capabilities
  -> agent loop (optional)
  -> CLI invocation or library call
  -> orchestrator: risk -> plan -> execute -> evidence -> score
  -> report JSON (stdout) + progress (stderr/UI)
  -> adapter renders a summary and links evidence
```

The adapter never parses evidence itself. It renders the report contract.

## Compatibility and parity

- `lemma.report/v1` must accept every report produced by `assay` v0.1.0 after
  volatile fields are normalized.
- `lemma` runs the `assay` Python implementation as a parity oracle until
  `LEM-139`.
- `LEM-005` builds the comparison harness: same fixture, same options, normalized
  JSON diff, nonzero exit on drift.
- Intentional divergence requires an ADR in `docs/adr/` and a Decision Log entry.

## Security boundaries

1. **Target boundary** — all URLs pass SSRF validation before DNS use or
   navigation; redirects are revalidated.
2. **Host boundary** — adapters receive only the report contract and the minimum
   session context. Secrets are resolved by reference, consumed in memory, and
   never returned to the model.
3. **Persistence boundary** — redaction happens before state, evidence, or log
   writes.
4. **Plugin boundary** — signed registry, single-persona ownership, bounded
   context, no filesystem escape.
5. **Cloud boundary** — tenant identity resolves from a scoped token before any
   quota, evidence, or job lookup.

## Open decisions

| Decision | Owner task |
| --- | --- |
| Package scope (`@testradius/*` vs `lemma-*`) and CLI name | LEM-009 |
| YAML parser choice for workflows | LEM-012 |
| JSON Schema generation from zod | LEM-004 |
| Playwright distribution (peer dep vs bundled) | LEM-050 |
| Claude Code form/MCP surface | LEM-102 (provisional adapter defaults recorded 2026-11-16; host API verification remains follow-on) |
| Codex command-pack format | LEM-103 (provisional helper/shape recorded 2026-11-16; host format verification remains follow-on) |
| Antigravity extension surface | LEM-104 (provisional adapter defaults recorded 2026-11-16; host API verification remains follow-on) |
| Cursor MCP/command surface | LEM-105 (provisional adapter defaults recorded 2026-11-16; host API verification remains follow-on) |
