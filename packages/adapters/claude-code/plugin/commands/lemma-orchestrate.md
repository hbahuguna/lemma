---
description: Run checkpoint-orchestrated Lemma assessment with hard gates
---

Run a checkpoint-orchestrated Lemma assessment with hard gates for: $ARGUMENTS

## Behavior
- Use the core-owned checkpoint orchestrator (LEM-221+). Deterministic `lemma run` executes before any model step.
- Hard gates are enforced: behavior, evidence_integrity (including static.test_integrity), adversarial_review, and human_signoff when configured/enabled. Coverage gaps/blocked checks never pass.
- Create/show the plan first with `--plan-only`, then run with explicit approval.

## Commands
```bash
# 1) Derive plan (no execution)
lemma orchestrate --target <TARGET_OR_URL> --root .lemma --intent "Assess release readiness" --plan-only

# 2) Run with explicit approval (required before checkpoint execution)
lemma orchestrate --target <TARGET_OR_URL> --root .lemma --intent "Assess release readiness" --approve --approved-by operator
```

## Model driver
- Without an explicit model port, `investigate`/`verify` stay blocked with `model_invocation_unavailable`; no pass is fabricated.
- To let them complete, set `LEMMA_LLM_API_KEY` in the environment (optional `LEMMA_LLM_BASE_URL`, `LEMMA_LLM_MODEL`, `LEMMA_LLM_DRIVER_TIMEOUT_MS`) for an opt-in OpenAI-compatible driver.
- Or pass `--driver <executable> [--driver-arg <arg> ...]` for a local bridge that reads a prompt on stdin and writes one JSON decision on stdout.
- Keep keys in env references only; never echo or persist them.

## Reporting
- Report checkpoint plan, gate results, decision, limitations, run ID, and `.lemma/checkpoints/<run_id>/` artifacts.
- Do not invent findings, scores, decisions, or evidence. Halted runs remain hold and never auto-resume.
