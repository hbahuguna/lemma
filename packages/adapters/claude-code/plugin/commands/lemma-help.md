---
description: List available Lemma commands and usage
---

Show the available Lemma commands for: $ARGUMENTS

## Behavior
- This is an **information-only** command. Do **not** create a test plan, run `lemma plan`, `lemma run`, `lemma browser`, or any other assessment command.
- Do **not** inspect source, open a browser, read a target URL, or run shell commands. `$ARGUMENTS` is an optional command selector or topic, never a target.
- With no arguments, print the catalog and usage examples below.
- With a selector that matches a command, print only that command's name, description, and one usage example; do not execute it.
- For an unknown selector, say the command was not found and print the full catalog. Never turn an unknown selector into an assessment goal.
- If CLI flags are requested, point to `lemma --help` as the canonical reference; do not run it.

## Usage
```text
/lemma:lemma-browser <URL>                 # full headed browser regression
/lemma:lemma-security <URL|path>           # security assessment with bounded runtime evidence
/lemma:lemma-demo [URL]                    # static demo, or live demo when a URL is given
/lemma:lemma-status                        # inspect persisted run state
```

## Assessment commands (60)
- `/lemma:lemma-manager` — manager
- `/lemma:lemma-full` — full
- `/lemma:lemma-test` — test
- `/lemma:lemma-functionality` — functionality
- `/lemma:lemma-browser` — browser
- `/lemma:lemma-issues` — issues
- `/lemma:lemma-demo` — demo
- `/lemma:lemma-more` — more
- `/lemma:lemma-help` — help
- `/lemma:lemma-accessibility` — accessibility
- `/lemma:lemma-ui` — ui
- `/lemma:lemma-ux` — ux
- `/lemma:lemma-usability` — usability
- `/lemma:lemma-personas` — personas
- `/lemma:lemma-compatibility` — compatibility
- `/lemma:lemma-intl` — intl
- `/lemma:lemma-localization` — localization
- `/lemma:lemma-content` — content
- `/lemma:lemma-geo` — geo
- `/lemma:lemma-security` — security
- `/lemma:lemma-security-review` — security-review
- `/lemma:lemma-privacy` — privacy
- `/lemma:lemma-state` — state
- `/lemma:lemma-reliability` — reliability
- `/lemma:lemma-performance` — performance
- `/lemma:lemma-load` — load
- `/lemma:lemma-stress` — stress
- `/lemma:lemma-networking` — networking
- `/lemma:lemma-api` — api
- `/lemma:lemma-data` — data
- `/lemma:lemma-failure` — failure
- `/lemma:lemma-proof` — proof
- `/lemma:lemma-confidence` — confidence
- `/lemma:lemma-confidence-init` — confidence-init
- `/lemma:lemma-confidence-plan` — confidence-plan
- `/lemma:lemma-review` — review
- `/lemma:lemma-skeptical-review` — skeptical-review
- `/lemma:lemma-release` — release
- `/lemma:lemma-release-review` — release-review
- `/lemma:lemma-incident` — incident
- `/lemma:lemma-eval` — eval
- `/lemma:lemma-eval-design-review` — eval-design-review
- `/lemma:lemma-statistical-review` — statistical-review
- `/lemma:lemma-agentic` — agentic
- `/lemma:lemma-chatbot` — chatbot
- `/lemma:lemma-bias` — bias
- `/lemma:lemma-tests` — tests
- `/lemma:lemma-generate` — generate
- `/lemma:lemma-map` — map
- `/lemma:lemma-full-report` — full-report
- `/lemma:lemma-stats` — stats
- `/lemma:lemma-integrations` — integrations
- `/lemma:lemma-ai-upgrade` — ai-upgrade
- `/lemma:lemma-auto` — auto
- `/lemma:lemma-background` — background
- `/lemma:lemma-forever` — forever
- `/lemma:lemma-settings` — settings
- `/lemma:lemma-human` — human
- `/lemma:lemma-pro` — pro
- `/lemma:lemma-hunt` — hunt

## Operational commands (8)
- `/lemma:lemma` — Run the host-neutral Lemma agent flow
- `/lemma:lemma-status` — Show persisted Lemma status
- `/lemma:lemma-report` — Print the latest Lemma report
- `/lemma:lemma-abort` — Request abort for the active run
- `/lemma:lemma-verify-evidence` — Verify evidence manifests and hashes
- `/lemma:lemma-memory` — Inspect Test Memory with read-only status/show/verify/diff commands
- `/lemma:lemma-orchestrate` — Run checkpoint-orchestrated assessment with hard gates
- `/lemma:lemma-replay` — Replay and diff report determinism/evidence provenance

## Notes
- Claude Code namespaces plugin components with `lemma:`, so the full command name is `/lemma:lemma-help`.
- This command never reports findings, confidence, or evidence because it executes no assessment.
