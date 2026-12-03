# Manual Test Plan — LEM-229–LEM-253 Lemma Commands in OpenCode / Claude Code

This plan covers manual verification of LEM-229–LEM-253 features that are exercisable through **Lemma commands inside OpenCode and Claude Code only**. It does not cover standalone core/API tests, browser-runtime internals, or CI workflow UI except where a Lemma CLI command is run inside a host terminal/session.

## Scope

### In scope

- Installing Lemma host assets into OpenCode and Claude Code.
- Running the installed `/lemma-memory` command in OpenCode and Claude Code.
- Running Lemma CLI commands from inside the host terminal/session that exercise Test Memory behavior delivered by LEM-229–LEM-253:
  - `lemma memory status|show|verify|diff|plan diff`
  - `lemma run` (deterministic report `memory_digest`)
  - `lemma replay --report ... --evidence ... --root ...`
  - `lemma verify-evidence --run-id ... --root ...`
  - `scripts/ci/verify-confidence-bundle.mjs` (read-only CI verifier command)

### Out of scope

- Direct `@lemma/core`/`@lemma/agent` API calls outside host commands.
- Browser checkpoint/resume live browser driving except as already covered by automated tests.
- Real credentials, real customer data, or real provider secrets.
- Modifying `lemma run` stdout/report schema behavior.

## LEM-229–LEM-253 host-command coverage

| LEM | Feature | Host command testable in OpenCode/Claude Code | How to test in this plan |
|---|---|---:|---|
| LEM-229 | ADR 0008 | N/A | Doc/decision record; no command. |
| LEM-230 | Test Memory schema/store | Partial | Exercise through `memory status/show/verify` after deterministic run; storage remains read-only. |
| LEM-231 | Redaction/scope | Partial | Use synthetic values only; verify no secret/raw content appears in command output. |
| LEM-232 | `memory_digest` in report/replay | Yes | `lemma run --deterministic ...`, then `lemma replay ... --root ...` and `memory diff --report ...`. |
| LEM-233 | Promotion/evidence gate | N/A | No host mutation command installed; covered by automated core tests. |
| LEM-234 | Memory read commands | Yes | `/lemma-memory status|show|verify|diff`. |
| LEM-235 | Coverage ledger | N/A | API-only read model; no host command. |
| LEM-236 | Gaps/suppressions ledger | N/A | API-only read model; no host command. |
| LEM-237 | Staleness/sweep | N/A | No host mutation command; covered by automated tests. |
| LEM-238 | Failure signatures | N/A | Internal catalog; covered by automated tests. |
| LEM-239 | Plan version links + diff | Yes | `lemma memory plan diff --root ... --plan-id ...` (fail-closed when missing; populated diff via fixture/test evidence). |
| LEM-240 | Delta test planning | N/A | API-only; no host command. |
| LEM-241 | Selector registry | N/A | API-only; no host command. |
| LEM-242 | Interaction recipes | N/A | API-only; no host command. |
| LEM-243 | Browser checkpoint ledger | N/A | Browser runtime internals; no host command. |
| LEM-244 | Progress/partial report | Partial | Observe `lemma run` behavior in host terminal; no mutation/decision authority. |
| LEM-245 | CDP cleanup/stale profile | N/A | Browser runtime internals; no host command. |
| LEM-246 | Trace replay/drift | N/A | Browser/runtime internals; no host command. |
| LEM-247 | Memory context package | N/A | API-only; no host command. |
| LEM-248 | Candidate proposal port | N/A | Agent API; no host mutation command. |
| LEM-249 | Summary citation gate | N/A | Agent API; no host command. |
| LEM-250 | Score explanation | N/A | Core read model; no host command. |
| LEM-251 | `/lemma-memory` host command | Yes | Install and invoke in OpenCode and Claude Code. |
| LEM-252 | CI confidence-bundle verifier | Yes | Run `verify-confidence-bundle.mjs` from host terminal. |
| LEM-253 | Manual test plan/docs | Yes | Use this plan and record evidence. |

## Safety rules

- Use a throwaway project/root under `${TMPDIR:-/tmp}` or an approved temp dir.
- Use synthetic values only, e.g. `FAKE_LEMMA_MEMORY_SECRET_123`. Never use real credentials, cookies, authorization headers, private keys, or provider tokens.
- Do not point commands at a real `.lemma` you care about.
- Do not run mutation commands. The expected host surface is read-only.
- Record `Pass`, `Fail`, `Blocked`, or `Degraded-as-expected`.
- Capture exit codes, command names, schema versions, and digests/hashes only. Do not paste raw evidence content, raw absolute host paths, or secrets.

## Prerequisites

```bash
cd "$(git rev-parse --show-toplevel)"
export REPO="$PWD"
pnpm install --frozen-lockfile
pnpm --filter @lemma/cli... build

export LEMMA="node $REPO/packages/cli/dist/cli.js"
export TMPROOT="$(mktemp -d "${TMPDIR:-/tmp}/lemma-host-manual.XXXXXX")"
export TARGET="$REPO/examples/sample-repo"
```

Required host binaries:

```bash
opencode --version
claude --version   # or the installed Claude Code CLI name in your environment
```

If a host is unavailable, mark its live checks `Blocked` and record the missing binary/version.

`--root` for `lemma memory ...` is the **checkout root**, not the `.lemma`
directory. The command appends `.lemma/memory/` to whatever root it receives.
Use `--root .`, `--root "$PWD"`, or an explicit checkout path; do **not** use
`--root .lemma`, which resolves to `.lemma/.lemma/memory/`.

## A. Install host assets

### A1. OpenCode install (dry-run)

```bash
$LEMMA install opencode --dir "$TMPROOT/oc-dry" --cli lemma --dry-run
```

Expected:

- Exit `0`.
- JSON output reports `host:"opencode"`, `dry_run:true`.
- No files written under `$TMPROOT/oc-dry`.

### A2. OpenCode install (real)

```bash
$LEMMA install opencode --dir "$TMPROOT/oc" --cli lemma
find "$TMPROOT/oc" -name 'lemma-memory.md' -type f
rg -n 'lemma memory (status|show|verify|diff)' "$TMPROOT/oc/.opencode/commands/lemma-memory.md"
rg -n 'lemma memory (append|promote|propose|retire|sweep|mark-stale)' "$TMPROOT/oc/.opencode/commands/lemma-memory.md" || true
```

Expected:

- Exit `0`.
- `lemma-memory.md` exists.
- Only read commands are present.
- No mutation subcommands are present.

### A3. Claude Code install (dry-run)

```bash
$LEMMA install claude-code --dir "$TMPROOT/cc-dry" --cli lemma --dry-run
```

Expected:

- Exit `0`.
- JSON output reports `host:"claude-code"`, `dry_run:true`.

### A4. Claude Code install (real)

```bash
$LEMMA install claude-code --dir "$TMPROOT/cc" --cli lemma
find "$TMPROOT/cc" -name 'lemma-memory.md' -type f
rg -n 'lemma memory (status|show|verify|diff)' "$TMPROOT/cc/.claude/commands/lemma-memory.md"
rg -n 'lemma memory (append|promote|propose|retire|sweep|mark-stale)' "$TMPROOT/cc/.claude/commands/lemma-memory.md" || true
```

Expected:

- Exit `0`.
- `lemma-memory.md` exists under `.claude/commands/`.
- Only read commands are present.
- No mutation subcommands are present.

## B. Prepare a deterministic bundle in the host project

Run inside the installed OpenCode project (repeat for Claude Code project if testing both):

```bash
export PROJ="$TMPROOT/oc"
$LEMMA run \
  --target "$TARGET" \
  --root "$PROJ" \
  --intent "Host manual memory test" \
  --deterministic \
  --no-browser \
  --output "$PROJ/report.json" \
  --quiet

export RUN_ID="$(node -p "JSON.parse(require('fs').readFileSync(process.env.PROJ+'/report.json','utf8')).run_id")"
export EVID="$PROJ/.lemma/evidence/$RUN_ID"
node -p "JSON.parse(require('fs').readFileSync(process.env.PROJ+'/report.json','utf8')).determinism.proof.memory_digest"
```

Expected:

- Exit `0`.
- Report contains `run_id`.
- `determinism.proof.memory_digest` is a 64-hex SHA-256.
- Evidence manifest exists at `$EVID/manifest.json`.

## C. OpenCode command tests

> Run these from inside the OpenCode-installed project. If live model invocation is unavailable, mark model-driven slash-command checks `Blocked` and still run the CLI commands in the OpenCode terminal/session.

### C1. `/lemma-memory status` in OpenCode

In the OpenCode UI/session for `$PROJ`, invoke:

```text
/lemma-memory status --root .
```

Or from the OpenCode terminal in `$PROJ`:

```bash
node $REPO/packages/cli/dist/cli.js memory status --root .
```

Expected:

- Exit `0`.
- One JSON object.
- `schema_version` is `lemma.memory.status/v1`.
- `digest` is 64-hex.
- No finding/score/gate/decision field is added.

### C2. `/lemma-memory show` in OpenCode

```text
/lemma-memory show --root .
```

Expected:

- Exit `0`.
- `schema_version` is `lemma.memory.show/v1`.
- `entries` is an array (empty for a fresh deterministic bundle unless entries exist).
- No raw evidence content or secret values.

### C3. `/lemma-memory verify` in OpenCode

```text
/lemma-memory verify --root .
```

Expected:

- Exit `0`.
- `schema_version` is `lemma.memory.verify/v1`.
- `ok:true` for an untampered bundle.
- No mutation/evidence creation.

### C4. `/lemma-memory diff` in OpenCode

```text
/lemma-memory diff --root . --report report.json
```

Expected:

- Exit `0`.
- `schema_version` is `lemma.memory.diff/v1`.
- `ok:true`, `verified:true`, empty `diffs` and `issues` for an unchanged bundle.

### C5. `/lemma-memory` usage/error handling in OpenCode

```text
/lemma-memory diff --root .
```

Expected:

- Exit `2`.
- Typed usage/state error.
- No stack trace on stdout.
- No fabricated diff.

### C6. OpenCode live model-driven invocation (optional but requested)

From `$PROJ`:

```bash
opencode run --auto --format json "/lemma-memory status --root ."
```

Expected:

- **Pass** if the host expands/runs the command and returns the memory status JSON.
- **Blocked** if provider/model credits/auth are unavailable. Record the exact provider error; do not treat as a Lemma failure.

## D. Claude Code command tests

> **Important:** the real Claude Code plugin namespaces every command with the
> plugin name. Use `/lemma:lemma-memory`, not `/lemma-memory`. If you installed
> loose assets with `lemma install claude-code --dir <project>` instead of the
> plugin, the loose command is `/lemma-memory`; restart Claude Code in that
> project so it reloads `.claude/commands/`.

To use the plugin:

```bash
claude --plugin-dir /path/to/lemma/packages/adapters/claude-code/plugin
```

Then in the session run `/reload-plugins` or restart, and verify `/plugin` → Installed shows `lemma`.

### D1. `/lemma:lemma-memory status` in Claude Code

Invoke in Claude Code:

```text
/lemma:lemma-memory status --root .
```

Or terminal equivalent:

```bash
node $REPO/packages/cli/dist/cli.js memory status --root .
```

Expected:

- Exit `0`.
- One JSON object, `schema_version:"lemma.memory.status/v1"`.
- 64-hex digest.

### D2. `/lemma:lemma-memory show` in Claude Code

```text
/lemma:lemma-memory show --root .
```

Expected: `lemma.memory.show/v1`, `ok:true`, entries array.

### D3. `/lemma:lemma-memory verify` in Claude Code

```text
/lemma:lemma-memory verify --root .
```

Expected: `lemma.memory.verify/v1`, `ok:true` for untampered state.

### D4. `/lemma:lemma-memory diff` in Claude Code

```text
/lemma:lemma-memory diff --root . --report report.json
```

Expected: `lemma.memory.diff/v1`, `ok:true`, `verified:true`, empty diffs/issues.

### D5. Claude Code live command invocation

Use the Claude Code UI/CLI command mechanism configured for the project to invoke `/lemma:lemma-memory status --root .`.

Expected:

- **Pass** with one JSON object and exit 0.
- **Blocked** if Claude Code CLI/UI is unavailable in the environment; record version/binary absence.
- If Claude Code reports `Unknown command: /lemma-memory`, you are using the plugin namespace incorrectly; rerun with `/lemma:lemma-memory`.

## E. LEM-232 replay and evidence commands inside host terminal

Run in the same host project terminal (OpenCode or Claude Code):

```bash
$LEMMA replay --report "$PROJ/report.json" --evidence "$EVID" --root "$PROJ"
$LEMMA verify-evidence --run-id "$RUN_ID" --root "$PROJ"
```

Expected:

- `replay`: `schema_version:"lemma.replay/v1"`, `ok:true`, `equal:true`, `memory.digest_present:true`, `memory.equal:true`.
- `verify-evidence`: `tampered:false`, exit 0.
- No score/gate/finding/decision authority added.

## F. LEM-252 CI confidence-bundle verifier inside host terminal

```bash
node "$REPO/scripts/ci/verify-confidence-bundle.mjs" \
  --bundle "$PROJ" \
  --cli "$REPO/packages/cli/dist/cli.js"
```

Expected:

- Exit `0`.
- `schema_version:"lemma.ci.confidence-bundle/v1"`, `ok:true`.
- Checks: `bundle-shape`, `replay`, `verify-evidence`, `memory verify`, `memory diff`.
- Summary contains hashes, typed reason codes, logical field paths only; no raw absolute paths, artifact content, model prose, or secrets.

## G. Tamper/drift checks inside host terminal

Work on a disposable copy:

```bash
export TAMPER="$TMPROOT/tamper"
cp -R "$PROJ" "$TAMPER"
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
$LEMMA replay --report "$TAMPER/report.json" --evidence "$TAMPER_EVID" --root "$TAMPER"; echo "exit=$?"
node "$REPO/scripts/ci/verify-confidence-bundle.mjs" --bundle "$TAMPER"; echo "exit=$?"
```

Memory drift:

```bash
export DRIFT="$TMPROOT/drift"
cp -R "$PROJ" "$DRIFT"
mkdir -p "$DRIFT/.lemma/memory"
printf 'not-json\n' >> "$DRIFT/.lemma/memory/entries.ndjson"
$LEMMA memory verify --root "$DRIFT"; echo "exit=$?"
$LEMMA memory diff --root "$DRIFT" --report "$DRIFT/report.json"; echo "exit=$?"
```

Expected:

- All tamper/drift commands exit nonzero.
- `verify-evidence` reports `tampered:true`, `signature_valid:false` for manifest tamper.
- No command restores/rewrites ignored artifacts.
- No raw secret or tampered artifact content is printed.

## H. Recording template

| ID | Host | Test | Status | Exit | Command | Observed schema/digest | Notes |
|---|---|---|---|---:|---|---|---|
| OC-A2 | OpenCode | Install real | Pass | 0 | `lemma install opencode ...` | install JSON | read-only memory command present |
| OC-C1 | OpenCode | `/lemma-memory status` | Pass/Blocked | 0 | `/lemma-memory status --root .` | `lemma.memory.status/v1` |  |
| CC-D1 | Claude Code plugin | `/lemma:lemma-memory status` | Pass/Blocked | 0 | `/lemma:lemma-memory status --root .` | `lemma.memory.status/v1` | Plugin commands are namespaced |

## Exit criteria

- All install/read-only command checks in available hosts are `Pass`.
- Any unavailable host/model runtime is `Blocked` with exact reason.
- No `Fail` without typed evidence.
- No mutation command was installed or run.
- No secrets, raw artifact content, or raw absolute host paths recorded.

## Cleanup

```bash
rm -rf "$TMPROOT"
```

Confirm no real project `.lemma` state was modified.
