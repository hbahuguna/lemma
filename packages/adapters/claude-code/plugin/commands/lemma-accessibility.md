---
description: Run Lemma accessibility assessment
---

Run a Lemma **accessibility** assessment for: $ARGUMENTS

## Goal
- Produce a useful, evidence-backed assessment for this intent. If a lemma command produces 0 checks/evidence or an unscored result, do **not** substitute your own analysis for the assessment: re-run with a corrected lemma command (for example a scoped `lemma browser <URL> --no-crawl --max-pages 1 --check <check-id>`), then record whatever lemma still cannot execute as an explicit lemma coverage gap with the exact unblock evidence.
- Include `--mobile-pack` in scoped re-runs of viewport-relevant checks (`browser.accessibility`, `browser.overflow`, `browser.focus_order`) so tablet and mobile viewports are measured, not just the default desktop viewport.
- Attribute every executed result to lemma: report check ids, statuses, and `.lemma/` evidence paths from the report JSON. Never present host-computed analysis (manual calculations, your own browsing, or your own DOM reading) as assessment coverage, and never describe work as "done by me instead of lemma" — such analysis may only be clearly-labeled supplementary context that never changes scenario results, findings, coverage, or confidence.
- The investigate/model gate stays blocked without model access (`LEMMA_LLM_API_KEY` env var or `--driver` bridge); report it as a limitation with that unblock action and never substitute your own model calls for the gate.
- No secrets/tokens/credentials. Coverage gaps (blocked/skipped/errored/unavailable/refused) never pass and never inflate confidence.

## Steps
1. **Identify target/context**: parse `$ARGUMENTS` for URL(s), paths, scope, and goals. If a reachable `http(s)` URL is provided and relevant, treat it as a live target and also inspect local source in the current workspace.
2. **Create and show the accessibility test plan first**: run
   ```bash
   lemma plan --target <TARGET_OR_URL> --intent "Lemma accessibility assessment" --command accessibility
   ```
   Present the comprehensive accessibility plan (objective, preconditions, steps, expected results, automation status, and coverage gaps) before executing checks.
3. **Run checkpoint gate checks (required on every assessment command)**: run
   ```bash
   lemma orchestrate --target <TARGET_OR_URL> --root .lemma --intent "Lemma accessibility assessment" --plan-only
   lemma orchestrate --target <TARGET_OR_URL> --root .lemma --intent "Lemma accessibility assessment" --approve --approved-by operator
   ```
   Record gate results (behavior, evidence_integrity/static.test_integrity, adversarial_review, human_signoff). Review/signoff gates block only when enabled/configured; non-enabled defaults are recorded, not fabricated passes. Gate failure/blocked forces hold.
4. **Execute the plan**: run the selected command(s) and reconcile each plan scenario with observed results.
5. **Collect live/browser evidence when applicable** (for web/UI or runtime-observable concerns): run
   ```bash
   lemma browser <URL> --mobile-pack
   ```
   from the target workspace in a **headed/visible browser** (never `--headless`, never `--no-browser`; requires Chrome/Chromium). `--mobile-pack` measures desktop (1440x900), tablet (768x1024), and mobile (390x844) so viewport-relevant results (`browser.accessibility`, `browser.overflow`, `browser.focus_order`) are not desktop-only. Record command, run ID, status, and evidence paths. If blocked/unavailable, report as a coverage gap.
   - For a non-root URL path (for example `/forgot_password`), keep the run page-scoped with `--no-crawl --max-pages 1` unless the user explicitly asks to crawl. Do not turn a path request into a root-surface crawl.
   - If a route captured badly — a `page_dom_not_ready` blocked outcome, or a report with empty title/body text while the page visibly renders — re-run that route with a longer `--timeout-ms` (for example `--timeout-ms 120000`) and a scoped `--check` before drawing conclusions. Never compute the page's properties yourself to fill in for a bad capture; report the bad capture as a gap if re-runs keep failing.
6. **Inspect project source/config/artifacts** relevant to **accessibility**: use available tools to read and search code, configs, tests, CI, docs, and existing `.lemma/` reports/evidence. Ground observations in cited files/paths (and lines/snippets where useful).
7. **Assess and report**: show the plan first, then a per-scenario result table from the final JSON `test_plan`, followed by findings/issues (severity, impact, location/evidence, recommendation, verification), positive signals, and explicit coverage gaps/limitations. Tailor analysis to the **accessibility** intent based on what can be observed.
8. **Optional CLI status** (if prior runs exist):
   ```bash
   lemma status --root .
   lemma report --root .
   ```
   Use these to reference existing evidence; do not claim execution that did not occur.

## Notes
- Personas dir (if needed): `<personas-dir>`
- Do not invent findings, scores, decisions, or evidence. Prefer concrete, reproducible observations and clearly mark anything not executed/observable as a coverage gap.
