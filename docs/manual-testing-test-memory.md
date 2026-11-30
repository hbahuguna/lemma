# Manual Testing Plan — Test Memory (LEM-229–LEM-253)

This plan covers manual verification of the shipped core-owned Test Memory surface on a built local checkout. It is read-only: it verifies what core, the CLI, the host templates, and CI already do. It does not grant memory mutation, scoring, gating, finding, decision, or evidence authority to a model or a host adapter.

Use a throwaway root for every state-changing setup step. Never point `--root` at a `.lemma` directory whose evidence you care about.

## Prerequisites

```bash
cd "$(git rev-parse --show-toplevel)"
export REPO="$PWD"

pnpm install --frozen-lockfile
pnpm --filter @lemma/cli... build

export LEMMA="node $REPO/packages/cli/dist/cli.js"
export TMPROOT="$(mktemp -d "${TMPDIR:-/tmp}/lemma-memory-manual.XXXXXX")"
export TARGET="$REPO/examples/sample-repo"
export BUNDLE="$TMPROOT/bundle"
mkdir -p "$BUNDLE"
```

All commands below write only under `$TMPROOT`. Use synthetic values such as
`FAKE_LEMMA_MEMORY_SECRET_123` only; never paste a real credential, cookie,
authorization header, private key, or provider token into a command, note,
fixture, or transcript.

Status vocabulary for every recorded check: `Pass`, `Fail`, `Blocked`, or
`Degraded-as-expected`. Record the command, exit code, stdout/stderr destination,
and the `.lemma/` path inspected. Never paste raw evidence content into notes.

## Automated acceptance tests (fast confidence)

Run the Test Memory suites before manual scenarios:

```bash
cd "$REPO"

pnpm exec vitest run \
  packages/core/test/memory/store.test.ts \
  packages/core/test/memory/schema.test.ts \
  packages/core/test/memory/redaction.test.ts \
  packages/core/test/memory/scope.test.ts \
  packages/core/test/replay/memory-digest.test.ts \
  packages/core/test/memory/promotion.test.ts \
  packages/cli/test/memory-commands.test.ts \
  packages/core/test/memory/coverage-ledger.test.ts \
  packages/core/test/memory/gaps-suppressions.test.ts \
  packages/core/test/memory/staleness.test.ts \
  packages/core/test/memory/signatures.test.ts \
  packages/core/test/memory/plan-versions.test.ts \
  packages/cli/test/memory-plan-diff.test.ts \
  packages/core/test/memory/delta-planning.test.ts \
  packages/core/test/memory/selector-registry.test.ts \
  packages/core/test/memory/interaction-recipes.test.ts \
  packages/browser/test/checkpoint-resume.test.ts \
  packages/cli/test/run-timeout.test.ts \
  packages/core/test/partial-report.test.ts \
  packages/browser/test/cdp-cleanup.test.ts \
  packages/browser/test/trace-replay.test.ts \
  packages/core/test/memory/memory-context.test.ts \
  packages/agent/test/memory-proposal.test.ts \
  packages/agent/test/summary-citations.test.ts \
  packages/core/test/memory/score-explanation.test.ts \
  packages/agent/test/memory-command-templates.test.ts \
  packages/cli/test/cli-install.test.ts \
  packages/adapters/claude-code/test/claude-code-plugin.test.ts \
  packages/cli/test/ci-confidence-bundle.test.ts
```

Expected: every selected test passes. Known full-repository baseline failures are
outside this plan; use the selected suites above for feature-specific confidence.

LEM-253 documentation acceptance:

```bash
test -f docs/manual-testing-test-memory.md &&
rg -q '^# Manual Testing Plan' docs/manual-testing-test-memory.md &&
rg -q 'lemma memory (status|show|verify|diff|plan diff)' docs/manual-testing-test-memory.md &&
rg -q 'memory_digest|verify-confidence-bundle.mjs|/lemma-memory' docs/manual-testing-test-memory.md &&
for f in README.md docs/adr/0008-test-memory.md docs/parity/assay-feature-inventory.md BOARD.md; do
  rg -q -F 'docs/manual-testing-test-memory.md' "$f" || exit 1
done &&
pnpm parity:check
```

Expected: exit `0`; `parity:check` reports `PASS`.

## Test Memory CLI

### 1. Help surface is machine-first

```bash
$LEMMA --help; echo "exit=$?"
```

Expected:

- Exactly one JSON object on stdout; progress and warnings, if any, are on stderr.
- The command registry includes `memory`.
- No mutation subcommand is advertised.

### 2. Empty root reads are stable and non-mutating

```bash
export EMPTY="$TMPROOT/empty"
mkdir -p "$EMPTY"

$LEMMA memory status --root "$EMPTY"; echo "exit=$?"
$LEMMA memory show --root "$EMPTY"; echo "exit=$?"
$LEMMA memory verify --root "$EMPTY"; echo "exit=$?"
```

Expected:

- `status`, `show`, and `verify` each exit `0` and emit one JSON object.
- `status` reports `entry_count: 0` and a 64-hex `digest`.
- `show` returns `entries: []`.
- `verify` returns `ok: true`; no findings, score, gate, or decision is produced.
- Re-running the commands produces the same digest and no new state.

### 3. Usage errors fail closed

```bash
$LEMMA memory diff --root "$EMPTY"; echo "exit=$?"
$LEMMA memory show --root "$EMPTY" --id missing-entry; echo "exit=$?"
```

Expected:

- Both commands exit `2` with a typed usage/state error.
- Neither command fabricates an empty diff or a successful entry.
- No stack trace appears on stdout.

### 4. Build a deterministic bundle with a memory digest

```bash
$LEMMA run \
  --target "$TARGET" \
  --root "$BUNDLE" \
  --intent "Manual Test Memory check" \
  --deterministic \
  --no-browser \
  --output "$BUNDLE/report.json" \
  --quiet; echo "exit=$?"

export RUN_ID="$(node -p "JSON.parse(require('fs').readFileSync('$BUNDLE/report.json','utf8')).run_id")"
export EVID="$BUNDLE/.lemma/evidence/$RUN_ID"

node -p "JSON.parse(require('fs').readFileSync('$BUNDLE/report.json','utf8')).determinism.proof.memory_digest"
```

Expected:

- `lemma run` exits `0` and writes exactly one JSON report to stdout (the file copy is at `$BUNDLE/report.json`).
- `run_id` is present and `determinism.proof.memory_digest` is a 64-hex SHA-256 string.
- Evidence is under `$EVID/` with a `manifest.json`.
- No memory entry was fabricated just to make the digest non-empty.

### 5. Read commands agree with the report digest

```bash
$LEMMA memory status --root "$BUNDLE"; echo "exit=$?"
$LEMMA memory show --root "$BUNDLE"; echo "exit=$?"
$LEMMA memory verify --root "$BUNDLE"; echo "exit=$?"
$LEMMA memory diff --root "$BUNDLE" --report "$BUNDLE/report.json"; echo "exit=$?"
```

Expected:

- Each command exits `0` and emits one JSON object with a `lemma.memory.*/v1` schema version.
- `status.digest`, `verify.digest`, and the report `memory_digest` are identical.
- `memory diff` returns an empty diff array against the report digest.
- Repeated reads do not change any file under `$BUNDLE/.lemma`. Inspect with:

```bash
find "$BUNDLE/.lemma" -type f | sort
```

### 6. Plan version diff requires real versions

```bash
$LEMMA memory plan diff --root "$BUNDLE" --plan-id missing-plan; echo "exit=$?"
```

Expected:

- Exit `2` with a typed state/usage error, because no two active versions exist for an unknown plan.
- No fallback selector, guessed version, or empty success payload is emitted.

To exercise a populated diff, use the synthetic fixtures in
`packages/cli/test/memory-plan-diff.test.ts` and run:

```bash
pnpm exec vitest run packages/cli/test/memory-plan-diff.test.ts
```

## Host `/lemma-memory`

### 1. Dry-run install for every host

```bash
for host in opencode claude-code codex antigravity cursor; do
  $LEMMA install "$host" --dir "$TMPROOT/host-$host" --cli lemma --dry-run
  echo "exit=$? host=$host"
done
```

Expected:

- Each install exits `0` and reports a dry-run JSON payload.
- No files are created under `$TMPROOT/host-*`.

### 2. Real install contains only read commands

```bash
$LEMMA install opencode --dir "$TMPROOT/host-opencode" --cli lemma; echo "exit=$?"
find "$TMPROOT/host-opencode" -name 'lemma-memory.md' -type f
rg -n 'lemma memory (status|show|verify|diff)' "$TMPROOT/host-opencode/.opencode/commands/lemma-memory.md"
rg -n 'lemma memory (append|promote|propose|retire|sweep|mark-stale)' "$TMPROOT/host-opencode/.opencode/commands/lemma-memory.md" || true
```

Expected:

- Install exits `0`; exactly one `lemma-memory.md` asset is present for the host.
- The command text exposes only `status`, `show`, `verify`, and `diff`.
- The second `rg` produces no matches: no mutation command is installed.
- The command states one-JSON-object output and exit codes `0`/`1`/`2`.

Record live `/lemma-memory` invocation inside OpenCode or Claude Code as
manual-only in the table below; the installed asset check is deterministic and
does not require a host runtime.

## Lifecycle, ledgers, and API-only flows

There is no CLI mutation surface. The following capabilities are core library
APIs under `@lemma/core/memory`; use the linked deterministic tests as the
executable fixture reference when inspecting them manually.

| Flow | Core symbol | Fixture reference | Manual expectation |
| --- | --- | --- | --- |
| Append-only store and proposal | `TestMemoryStore.propose`, `TestMemoryStore.append` | `packages/core/test/memory/store.test.ts`, `packages/core/test/memory/promotion.test.ts` | Hashed NDJSON only; duplicate ids and tampering fail closed. |
| Evidence-backed promotion | `promoteMemoryEntry`, `validatePromotionEvidence` | `packages/core/test/memory/promotion.test.ts` | Only validated, manifest-backed evidence can promote; candidates never raise confidence. |
| Staleness and sweep | `detectStaleMemory`, `sweepStaleMemory` | `packages/core/test/memory/staleness.test.ts` | Scope drift creates stale transitions; sweep never deletes history or invents passes. |
| Coverage ledger | `buildCoverageLedger` | `packages/core/test/memory/coverage-ledger.test.ts` | Only fully linked validated entries become coverage; candidate links stay visible but unvalidated. |
| Gap/suppression ledger | `buildGapsSuppressionsLedger` | `packages/core/test/memory/gaps-suppressions.test.ts` | Every gap reason remains visible; expired/invalidated suppressions never hide a gap. |
| Failure-signature catalog | `buildFailureSignatureCatalog` | `packages/core/test/memory/signatures.test.ts` | Dedupe preserves findings and evidence; free text is redacted before hashing. |
| Plan versions and diff | `recordPlanVersion`, `listPlanVersions`, `diffPlanVersions` | `packages/core/test/memory/plan-versions.test.ts`, `packages/cli/test/memory-plan-diff.test.ts` | Stable versions and hashed field paths; no guessed selector. |
| Delta planning | `buildDeltaTestPlan` | `packages/core/test/memory/delta-planning.test.ts` | Impacted/added scenarios and retained gaps are explicit; stale baselines force full replan. |
| Selector registry | `buildSelectorRegistry` | `packages/core/test/memory/selector-registry.test.ts` | Fallback selectors require human approval, hashed evidence, and an unexpired grant. |
| Interaction recipes | `proposeInteractionRecipes` | `packages/core/test/memory/interaction-recipes.test.ts` | Recipes are candidates only; hashes replace labels/option text. |
| Browser checkpoint ledger | `recordBrowserCheckpoint`, `buildBrowserCheckpointLedger`, `buildBrowserResumePlan` | `packages/browser/test/checkpoint-resume.test.ts` | Per route/viewport ledgers; halted or drifted runs never resume. |
| Memory context | `compileMemoryContext` | `packages/core/test/memory/memory-context.test.ts` | Only current validated entries are authoritative; all strings are re-redacted. |
| Summary citations | `verifySummaryCitations` | `packages/agent/test/summary-citations.test.ts` | Only opaque tokens backed by verified coverage evidence are admitted. |
| Score explanation | `buildScoreExplanation` | `packages/core/test/memory/score-explanation.test.ts` | Copies authoritative score facts; never recomputes or emits new score/gate/decision. |

Use the synthetic corpus at
`packages/core/test/redaction/fixtures/redaction-corpus.json` when fabricating
proposal text. Treat the corpus as fake; it explicitly contains no real credentials.

## Replay and CI confidence bundle

### 1. Replay agrees with the deterministic report

```bash
$LEMMA replay \
  --report "$BUNDLE/report.json" \
  --evidence "$EVID" \
  --root "$BUNDLE"; echo "exit=$?"
```

Expected:

- `schema_version: "lemma.replay/v1"`, `ok: true`, `equal: true`, empty `diffs`.
- The `memory` block reports `digest_present: true`, `equal: true`, and no error.
- Exit `0`. A changed report digest, memory log, or evidence artifact must produce field-level diffs and exit `1`.

### 2. Evidence verification agrees

```bash
$LEMMA verify-evidence --run-id "$RUN_ID" --root "$BUNDLE"; echo "exit=$?"
```

Expected:

- Exit `0`; `tampered: false`; manifest entries match SHA-256 hashes and signature.
- No confidence cap, hold decision, or finding is synthesized by this read command.

### 3. Local CI verifier agrees

```bash
node "$REPO/scripts/ci/verify-confidence-bundle.mjs" \
  --bundle "$BUNDLE" \
  --cli "$REPO/packages/cli/dist/cli.js"; echo "exit=$?"
```

Expected:

- Exit `0`; one JSON object on stdout with `schema_version: "lemma.ci.confidence-bundle/v1"` and `ok: true`.
- Checks are exactly `bundle-shape`, `replay`, `verify-evidence`, `memory verify`, and `memory diff`.
- Summary contains hashes, typed reason codes, and logical field paths only; no raw absolute path, artifact content, model prose, or secret.

### 4. Tamper and drift fail closed

Work only on a disposable copy:

```bash
export TAMPER="$TMPROOT/tamper"
cp -R "$BUNDLE" "$TAMPER"
export TAMPER_EVID="$TAMPER/.lemma/evidence/$RUN_ID"

node --input-type=module - "$TAMPER_EVID" <<'NODE'
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const dir = process.argv[2];
const manifestPath = path.join(dir, "manifest.json");
const raw = await readFile(manifestPath, "utf8");
await writeFile(manifestPath, raw.replace('"run_id"', '"run_idX"'));
NODE

$LEMMA verify-evidence --run-id "$RUN_ID" --root "$TAMPER"; echo "exit=$?"
$LEMMA replay \
  --report "$TAMPER/report.json" \
  --evidence "$TAMPER_EVID" \
  --root "$TAMPER"; echo "exit=$?"
node "$REPO/scripts/ci/verify-confidence-bundle.mjs" --bundle "$TAMPER"; echo "exit=$?"
```

Expected:

- Each verification exits nonzero and reports typed tamper/drift metadata.
- `verify-evidence` returns `tampered: true` and `signature_valid: false` for the altered manifest.
- No command restores, rewrites, or ignores the tampered artifact.
- The verifier summary does not print the altered manifest key or raw artifact content.

For memory drift, append an invalid line to a copied
`$TAMPER/.lemma/memory/entries.ndjson` and rerun `memory verify` / `memory diff`;
both must fail closed rather than treating the change as a new pass.

## Redaction and scope

- Use only the synthetic corpus values. If a suspected live credential appears anywhere, stop, mark the check `Blocked`, and escalate; do not copy it into notes or a finding.
- `lemma memory show`, `status`, `verify`, and `diff` output must not contain secret values from proposal text.
- Scope fields are validated before persistence: `root_hash`, `target`, `build_sha`, `viewport`, and `persona` must match the active scope before an entry can be authoritative.
- Raw evidence paths, raw artifact bytes, cookie/header values, and model prose never appear in the CI verifier summary or ledger outputs.

## Manual-only and adversarial checks

These require a browser, model provider, host runtime, or GitHub Actions and are not part of the local repeatable path. Record `Blocked` when the capability is unavailable; do not record `Pass` from the installed asset check alone.

| ID | Test | Steps | Expected result | Evidence |
| --- | --- | --- | --- | --- |
| M1 | Live `/lemma-memory` in OpenCode | Install into a scratch project, open the host, run `/lemma-memory status/show/verify/diff` | One JSON object per command; no mutation command is offered; exit codes match the template | Transcript or screenshot plus command outputs |
| M2 | Live `/lemma-memory` in Claude Code | Run the generated `/lemma:lemma-memory` asset | Same contract as M1; no raw paths or secret-bearing examples | Transcript |
| M3 | Browser checkpoint/resume | Run a bounded local browser inspection, interrupt, inspect ledger, resume | Per route/viewport ledger; halted or drifted runs never resume | Redacted ledger ids and run id only |
| M4 | Agent proposal port | Feed synthetic model JSON through the proposal port with and without authority fields | Authority fields rejected; only `candidate` written; core owns validation | Typed result JSON, no raw model prose |
| M5 | Summary citation gating | Supply prose with missing/uncovered citations before `sendFinal` | Uncited prose withheld; only opaque verified tokens accepted | Typed result JSON |
| M6 | GitHub-hosted CI bundle job | Observe the `confidence-bundle` job on a PR | Artifact uploaded; verifier step gate failed on tamper in a controlled branch | Workflow run URL and job log redaction check |
| M7 | Stale browser profile cleanup | Create a stale owned profile marker with a synthetic run id | Only confirmed stale, inactive owned profiles removed; no pass/score effect | Cleanup JSON with digests only |

## Recording template and exit criteria

Use one row per check:

| ID | Test | Status | Exit code | Command | Artifact inspected | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | Empty store reads | Pass | 0 | `lemma memory status --root …` | `$EMPTY` digest | No state written |
| C2 | Tamper fixture | Pass | 1 | `verify-evidence --run-id …` | `$TAMPER_EVID` | Typed tamper metadata only |

Exit criteria:

- All local deterministic checks are `Pass`.
- No `Fail` remains unexplained; do not lower a severity or suppress a finding to make a check pass.
- `Blocked` rows name the missing capability and the exact unblock action.
- No evidence contains a real credential, raw cookie/header, private key, or provider token.
- No summary or note contains raw artifact content or an absolute host path.

## Cleanup

```bash
rm -rf "$TMPROOT"
```

Confirm that no command in this plan wrote outside `$TMPROOT` or changed
`lemma run` stdout, `report.v1`, or the installed host command set.
