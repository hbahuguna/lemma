# Manual Testing Plan — E25 Checkpoint Orchestration (LEM-221–LEM-227)

This plan covers manual verification for LEM-221 through LEM-227 on a built local checkout.

## Prerequisites

```bash
# From the lemma repo
cd /Users/skaparwan/github/lemma
pnpm install
pnpm --filter @lemma/cli... build

# CLI entry (use this in all commands below)
export LEMMA="node /Users/skaparwan/github/lemma/packages/cli/dist/cli.js"

# Throwaway workspace for test targets/state
export TMPROOT="$(mktemp -d /tmp/lemma-manual.XXXXXX)"
export TARGET="$TMPROOT/target"
mkdir -p "$TARGET"
git -C "$TARGET" init -q
printf 'console.log("ok")\n' > "$TARGET/index.js"
```

> Use throwaway `--root`/`--target` paths. Do not tamper with real `.lemma` evidence you care about.

## Automated acceptance tests (fast confidence)

```bash
cd /Users/skaparwan/github/lemma

# LEM-221
pnpm exec vitest run packages/core/test/checkpoints/orchestrator.test.ts

# LEM-222
pnpm exec vitest run packages/core/test/checkpoints/checkpoint-plan.test.ts packages/core/test/checkpoints/orchestrator.test.ts

# LEM-223
pnpm exec vitest run packages/core/test/checkpoints/behavior-gate.test.ts

# LEM-224
pnpm exec vitest run packages/core/test/evidence/provenance.test.ts packages/core/test/findings/quarantine-default-path.test.ts packages/core/test/report/score-recomputation.test.ts

# LEM-225
pnpm exec vitest run packages/agent/test/checkpoint-orchestrator/model-bounds.test.ts packages/adapters/sdk/test/adapter-conformance-kit.test.ts

# LEM-226
pnpm exec vitest run packages/core/test/replay/replay.test.ts packages/core/test/determinism/full-preset.test.ts

# LEM-227
pnpm exec vitest run packages/core/test/release-decision/signoff-gates.test.ts packages/core/test/review/reviewer-distinctness.test.ts
```

Expected: all selected tests pass.

## LEM-221 — Core-owned checkpoint orchestrator + `orchestrate`

### 1. Plan-only derivation

```bash
$LEMMA orchestrate \
  --target "$TARGET" \
  --intent "Assess release readiness" \
  --plan-only
```

Expected:
- JSON output with `ok: true`.
- `schema_version: "lemma.checkpoint-plan/v1"`.
- `mode: "plan"`.
- `checkpoints` array present with deterministic checkpoint IDs/order.

### 2. Full orchestrate run

```bash
export RUNROOT="$TMPROOT/run-221"
mkdir -p "$RUNROOT"
$LEMMA orchestrate \
  --target "$TARGET" \
  --root "$RUNROOT" \
  --intent "Assess release readiness" \
  --approve --approved-by manual-tester
```

Expected:
- JSON output with `schema_version: "lemma.checkpoint-run/v1"`, `mode: "run"`.
- Deterministic baseline runs before model/checkpoint progression.
- `checkpoints` results include gate records; no fabricated pass.
- Artifacts written under `$RUNROOT/.lemma/checkpoints/<run_id>/`.

Inspect:

```bash
find "$RUNROOT/.lemma/checkpoints" -maxdepth 3 -type f | sort
```

## LEM-222 — Checkpoint plan approval + resume

### 1. Approval required

```bash
export RUNROOT="$TMPROOT/run-222"
mkdir -p "$RUNROOT"
$LEMMA orchestrate \
  --target "$TARGET" \
  --root "$RUNROOT" \
  --intent "Assess release readiness"
```

Expected:
- Execution is blocked/not silently run without explicit approval.
- Limitation includes `approval_ui_unavailable` (or equivalent typed approval limitation in result).

### 2. Approved run writes checkpoint artifacts

```bash
export RUNID="manual-run-222"
$LEMMA orchestrate \
  --target "$TARGET" \
  --root "$RUNROOT" \
  --intent "Assess release readiness" \
  --run-id "$RUNID" \
  --approve --approved-by manual-tester
```

Inspect:

```bash
ls "$RUNROOT/.lemma/checkpoints/$RUNID"
cat "$RUNROOT/.lemma/checkpoints/$RUNID/plan.json"
cat "$RUNROOT/.lemma/checkpoints/$RUNID/approval.json"
cat "$RUNROOT/.lemma/checkpoints/$RUNID/results.json"
```

Expected:
- `plan.json`, `approval.json`, `results.json` exist.
- Approval record is explicit and attributable (`approved_by`).

### 3. Resume same run/context

```bash
$LEMMA orchestrate \
  --target "$TARGET" \
  --root "$RUNROOT" \
  --intent "Assess release readiness" \
  --run-id "$RUNID" \
  --resume \
  --approve --approved-by manual-tester
```

Expected:
- Resumes at checkpoint granularity for same plan/seed/clock_mode/run_size/execution_mode/registry_fingerprint.
- Mismatch in resume context is rejected with typed `StateError`.
- Halted runs never auto-resume.

## LEM-223 — Hard gates + `static.test_integrity`

LEM-223 is primarily enforced by checkpoint gate runner; verify with tests and artifact inspection.

```bash
pnpm exec vitest run packages/core/test/checkpoints/behavior-gate.test.ts
```

Manual inspection after an orchestrate run:

```bash
cat "$RUNROOT/.lemma/checkpoints/$RUNID/results.json" | jq '.checkpoints[].gates[] | {checkpoint_id, gate_id, status, reasons, evaluator}'
```

Expected:
- Gate records have `schema_version: "lemma.gate-result/v1"` (in gate objects).
- Fixed gate order per checkpoint: `behavior`, `evidence_integrity`, `adversarial_review`, `human_signoff`.
- Behavior gate failure blocks checkpoint, skips later checkpoints, forces `hold`.
- `static.test_integrity` missing/unreadable baseline blocks with `test_integrity_baseline_unavailable`.
- Deletion/modification/new skip in protected tests fails test integrity; kill-switch precedence preserved.

## LEM-224 — Evidence provenance, quarantine, score recomputation

### 1. Create a deterministic run and locate report

```bash
export RUNROOT="$TMPROOT/run-224"
mkdir -p "$RUNROOT"
$LEMMA run \
  --target "$TARGET" \
  --root "$RUNROOT" \
  --intent "Assess release readiness" \
  --deterministic

export EVID="$RUNROOT/.lemma/evidence/$(ls "$RUNROOT/.lemma/evidence" | tail -n1)"
export REPORT="$EVID/report.json"
echo "$REPORT"
```

### 2. Verify replay is equal before tamper

```bash
$LEMMA replay --report "$REPORT" --evidence "$EVID" --root "$RUNROOT"
echo "exit=$?"
```

Expected:
- `ok: true`, `equal: true`, `tampered: false` (or equivalent).
- Exit code `0`.

### 3. Tamper and confirm fail-closed/provenance drift

```bash
cp "$REPORT" "$TMPROOT/report.backup.json"
printf '\n' >> "$EVID/manifest.json"
$LEMMA replay --report "$REPORT" --evidence "$EVID" --root "$RUNROOT"
echo "exit=$?"
```

Expected:
- Replay reports drift/tamper (`ok: false` or `equal: false` depending field; tamper indicated).
- Exit code `1`.
- Provenance verification mismatch/manifest issues are not treated as pass.

Restore before continuing:

```bash
cp "$TMPROOT/report.backup.json" "$REPORT"
```

### 4. Automated provenance/quarantine checks

```bash
pnpm exec vitest run \
  packages/core/test/evidence/provenance.test.ts \
  packages/core/test/findings/quarantine-default-path.test.ts \
  packages/core/test/report/score-recomputation.test.ts
```

Expected:
- Harness-held/injected signing key behavior verified; no run-ID-derived default key.
- Invalid/missing/out-of-run/SHA-mismatch/empty-evidence findings quarantined.
- `PASSED` with findings rejected.
- `buildReport()` verifies provenance, recomputes `scoreConfidence()` on verified evidence, and forces `hold` with typed `provenance_error` + additive `determinism.proof` on mismatch.

## LEM-225 — Agent-loop model bounds

LEM-225 is primarily an agent-loop contract; manual CLI coverage is limited. Verify with tests:

```bash
pnpm exec vitest run \
  packages/agent/test/checkpoint-orchestrator/model-bounds.test.ts \
  packages/agent/test/command-catalog-parity.test.ts \
  packages/adapters/sdk/test/adapter-conformance-kit.test.ts
```

Expected:
- Forbidden model-proposed flags are rejected (`--root`, `--output`, `--policy`, persona-path flags).
- `modelInvoke=false` / `stopAgentLoopAfterDeterministicRun` records `model_invocation_unavailable`.
- LLM failure/unparsable decision/empty command record explicit limitations.
- Decision bounds reject invented findings/score/evidence/gate/confidence/report fields and phase-order mutation; repeated commands rejected.
- Unavailable isolated worktree records `isolated_worktree_unavailable` (behavior-gate integrity baseline is mandatory).

## LEM-226 — Deterministic preset + replay

### 1. Deterministic preset

```bash
export RUNROOT="$TMPROOT/run-226"
mkdir -p "$RUNROOT"
$LEMMA run \
  --target "$TARGET" \
  --root "$RUNROOT" \
  --intent "Assess release readiness" \
  --deterministic

export EVID="$RUNROOT/.lemma/evidence/$(ls "$RUNROOT/.lemma/evidence" | tail -n1)"
export REPORT="$EVID/report.json"
jq '{determinism, replay}' "$REPORT"
```

Expected:
- `determinism.seed` defaults to `0` (unless overridden).
- `determinism.clock_mode` is `frozen`.
- Frozen clock defaults to `1970-01-01T00:00:00Z` unless overridden.
- Report includes additive replay metadata/fields as applicable.

### 2. Replay equality / drift

```bash
$LEMMA replay --report "$REPORT" --evidence "$EVID" --root "$RUNROOT"; echo "exit=$?"
cp "$REPORT" "$TMPROOT/report-226.backup.json"
# Tamper with a non-volatile field to simulate drift
jq '.decision.rationale = "tampered"' "$REPORT" > "$TMPROOT/report-tampered.json" && mv "$TMPROOT/report-tampered.json" "$REPORT"
$LEMMA replay --report "$REPORT" --evidence "$EVID" --root "$RUNROOT"; echo "exit=$?"
cp "$TMPROOT/report-226.backup.json" "$REPORT"
```

Expected:
- First replay: exit `0`, equal.
- Tampered replay: exit `1`, field-level diffs; does not hide findings/checks/weights/score/gate/decision/blockers/coverage counts.
- Normalization removes only documented volatile fields.

### 3. Automated replay/preset tests

```bash
pnpm exec vitest run packages/core/test/replay/replay.test.ts packages/core/test/determinism/full-preset.test.ts
```

## LEM-227 — Review and human sign-off gates

LEM-227 wires gate behavior into checkpoint/core contracts; there is no dedicated CLI flag to enable these gates on normal `lemma run`. Verify via acceptance tests and API smoke checks.

### 1. Acceptance tests

```bash
pnpm exec vitest run \
  packages/core/test/release-decision/signoff-gates.test.ts \
  packages/core/test/review/reviewer-distinctness.test.ts
```

Expected:
- Adversarial review gate requires two distinct named reviewer identities; missing identity/self-review/owner match is blocked.
- Material unanswered human questions or missing required sign-off blocks human sign-off gate and forces hold/MORE EVIDENCE semantics at decision layer.
- Host question-UI degradation records limitation, not implicit approval.
- `reviews`, `review_notes`, `reviewer_signoff` are additive report fields; they never override `decisionForState`, lower severity, or raise score.
- `lemma run` remains valid without review/sign-off enabled; enabling gate cannot fabricate pass or change score formula.
- Review/sign-off artifacts are redacted, hashed, attributable; missing/contested/approved cases covered.

### 2. Optional API smoke check (Node/tsx)

```bash
cd /Users/skaparwan/github/lemma
node --input-type=module --eval "import { evaluateAdversarialReviewGate, evaluateHumanSignoffGate } from './packages/core/dist/index.js';
const base={plan:{checkpoints:[{id:'c1',gate_id:'g',requires_model:false}]},checkpoint:{id:'c1',gate_id:'g',requires_model:false},baseline:{status:'completed',blockers:0,evidence_refs:[]},driverResponse:null};
console.log(evaluateAdversarialReviewGate({...base,review:{enabled:true,reviewerIdentities:['alice'],ownerIdentities:[]}}).status);
console.log(evaluateAdversarialReviewGate({...base,review:{enabled:true,reviewerIdentities:['alice','bob'],ownerIdentities:['owner']}}).status);
console.log(evaluateHumanSignoffGate({...base,humanSignoff:{enabled:true,signedOff:false,unansweredMaterialQuestionIds:['HUM-1'],questionUiUnavailable:true}}).status);"
```

Expected output:

```text
blocked
pass
blocked
```

## LEM-228 — Agent-backed checkpoint driver in `lemma orchestrate`

The CLI now injects `@lemma/agent`'s bounded `CheckpointDriver` into the core
orchestrator. Without an explicit model port the old fail-closed behavior is
unchanged; with one, `investigate`/`verify` can complete instead of blocking.

### 1. Acceptance tests

```bash
pnpm exec vitest run \
  packages/cli/test/orchestrate-driver.test.ts \
  packages/agent/test/checkpoint-orchestrator/orchestrator.test.ts
```

Expected: configured bridge and opt-in API both produce a driver response; no
driver produces `model_invocation_unavailable` with `hold`; bridge/API failures
are typed and redacted; the core still owns gates/score/decision.

### 2. Real CLI run with a local bridge

Create a bridge that reads the prompt on stdin and writes one JSON decision on
stdout:

```bash
printf '%s\n' '#!/bin/sh' 'cat >/dev/null' \
  "printf '%s\\n' '{\"done\":true,\"summary\":\"bridge reviewed checkpoint\"}'" \
  > "$TMPROOT/driver.sh"
chmod 755 "$TMPROOT/driver.sh"

node "$LEMMA" orchestrate \
  --target "$TMPROOT" --root "$TMPROOT" \
  --intent "Assess release readiness" \
  --approve --approved-by operator \
  --driver "$TMPROOT/driver.sh" > "$TMPROOT/orchestrate.json"
```

Expected: one JSON line on stdout with `status: "completed"`,
`driver.configured: true`, `driver.kind: "command"`, `limitations: []`, and
`baseline`, `investigate`, `verify` all `completed` with the four fixed gates.
The model never sets a gate, score, severity, or decision.

### 3. Opt-in API port (no flag needed)

```bash
export LEMMA_LLM_API_KEY='fake-key-from-your-secret-store'
export LEMMA_LLM_BASE_URL='https://llm.example.test/v1'
export LEMMA_LLM_MODEL='your-model'
node "$LEMMA" orchestrate --target "$TMPROOT" --root "$TMPROOT" \
  --intent "Assess release readiness" --approve --approved-by operator
```

Expected: the same three completed checkpoints; the key stays in the env and is
never echoed in stdout, stderr, state, or evidence. Unset the key to return to
the fail-closed limitation.

## Cleanup

```bash
rm -rf "$TMPROOT"
```

## Known baseline caveats

- Full-repo `pnpm lint`, full `pnpm test`, and some `pnpm --filter @lemma/core typecheck` test-file checks have known pre-existing baseline failures unrelated to these E25 cards.
- Use the targeted E25 commands above for feature-specific manual confidence.
