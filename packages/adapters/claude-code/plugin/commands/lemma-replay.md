---
description: Replay Lemma report and diff determinism/provenance drift
---

Replay a Lemma report and check determinism/provenance for: $ARGUMENTS

## Commands
```bash
lemma replay --report <path-to-report.json> --evidence <path-to-evidence-dir> --root .lemma
```

## Behavior
- Recomputes checks/score/gate/decision from recorded artifacts.
- Exit `0` means equal/no drift; exit `1` means drift/tamper/verification failure.
- Report field-level diffs; never hide findings/checks/weights/score/gate/decision/blockers/coverage counts.
