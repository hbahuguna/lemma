---
name: lemma
description: Deterministic, evidence-backed release confidence assessments via Lemma CLI/agent workflows.
---

# Lemma skill

Use Lemma to run deterministic, evidence-backed quality/release assessments. The harness owns phase ordering, execution, evidence, and scoring; agents/adapters must not invent findings, scores, or decisions.

## Commands and modes
- Primary CLI: `lemma` (JSON report to stdout for `run`; progress/warnings to stderr).
- Personas dir (configurable): `<personas-dir>`.
- All assessment commands are plan-first and gate-checked: create/show a deterministic plan, then execute through checkpoint-gated orchestration so hard gates run on every assessment command. The final report must contain the plan plus per-scenario results from `test_plan`.
- Catalog assessments: 60 Lemma commands.
  - `lemma-browser`: live browser assessment, requires `http(s)` URL; defaults to desktop, tablet, and mobile viewports via `--mobile-pack`.
  - `lemma-help`: informational command catalog; never runs an assessment.
  - `lemma-demo`: static when no URL, live browser when URL provided.
  - `lemma-security` with a URL adds bounded landing-page runtime evidence (`--no-crawl --check browser.security --check browser.links`), not a full browser regression.
  - Other catalog commands: static intent-driven runs (`Lemma <label> assessment`).
- Operational commands include status/report/abort/verify-evidence/memory/orchestrate/replay and other management surfaces as available.
- Read-only Test Memory: use `lemma memory status --root <state-root>`, `lemma memory show --root <state-root> [--id <entry-id>]`, `lemma memory verify --root <state-root>`, and `lemma memory diff --root <state-root> --baseline <dir-or-log>`; never write, promote, or mutate memory from a host prompt.

## Gate checks (required on assessment commands)
- For every assessment command, after planning run: `lemma orchestrate --target <TARGET_OR_URL> --root <state-root> --intent "<Lemma label assessment>" --plan-only`, then execute with explicit approval: `lemma orchestrate --target <TARGET_OR_URL> --root <state-root> --intent "<Lemma label assessment>" --approve --approved-by <operator>`.
- Hard gates run in fixed order: behavior, evidence_integrity (including static.test_integrity), adversarial_review, human_signoff. Review/signoff are blocking only when enabled/configured; when not enabled they are recorded as non-blocking defaults.
- Gate failure/blocked state forces hold and prevents later checkpoints; halted runs never auto-resume.
- To let model-required checkpoints complete, configure the CLI model port before executing: `LEMMA_LLM_API_KEY` (env-only, optional base URL/model) or `--driver <executable> [--driver-arg ...]`; without it those checkpoints stay blocked with `model_invocation_unavailable`.
- Use `lemma replay --report <report.json> --evidence <evidence-dir> --root <state-root>` to verify determinism/provenance drift when needed.

## Safety and invariants
- Deterministic harness owns execution, evidence, and scoring (fixed phases: Risk Analysis → Test Planning → Execution → Evidence Collection → Confidence Scoring).
- Blocked/skipped/errored/refused checks are coverage gaps (never pass, never raise confidence).
- Evidence must be hashed and attributable; do not claim unobserved behavior.
- Never ask for, echo, or persist raw secrets/tokens/credentials; use secure env/secret references and redaction.
- Bounded agent behavior: no repeated commands, respect allowlists/caps, report run IDs, executed work, gate results, gaps/limitations, and concrete fixes.
