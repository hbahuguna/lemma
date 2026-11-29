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

## Reporting
- Report checkpoint plan, gate results, decision, limitations, run ID, and `.lemma/checkpoints/<run_id>/` artifacts.
- Do not invent findings, scores, decisions, or evidence. Halted runs remain hold and never auto-resume.
