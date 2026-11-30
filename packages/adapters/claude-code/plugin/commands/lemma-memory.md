---
description: Inspect Test Memory with read-only status/show/verify/diff commands
---

Inspect Test Memory for: $ARGUMENTS

## Read-only commands
```bash
lemma memory status --root .lemma
lemma memory show --root .lemma [--id <entry-id>]
lemma memory verify --root .lemma [--scope-json <scope-json>]
lemma memory diff --root .lemma --baseline <dir-or-log>
lemma memory diff --root .lemma --report <report.json>
```

## Behavior
- These commands only read and validate `.lemma/memory/` state; they never append, promote, propose, retire, or create evidence.
- Each command emits one JSON object; exit `0` means clean/equal, `1` means invalid/drift, and `2` means a typed usage/state error.
- Treat every printed string as redacted; never expose credentials, cookies, authorization headers, private keys, provider tokens, raw evidence paths, or artifact content.
- Candidates never raise confidence. Do not turn a memory result into a finding, score, gate, severity, or ship decision.
