---
description: Run long-running comprehensive Lemma browser regression (requires a URL; optional feature/flow focus)
---

Run a **long-running, comprehensive, agent-driven full browser regression** for: $ARGUMENTS

## Step 1 — create and show the browser test plan first (do not skip)
- **Create the deterministic browser test plan before any execution** and show it to the user. Run:
  ```bash
  lemma plan --target <URL> --intent "Lemma browser assessment" --command browser
  ```
- If the URL has a non-root path (for example `/forgot_password`), scope the displayed checklist to that page unless the user explicitly adds `--crawl`.
- If feature/flow focus follows the URL, include it in the plan intent (for example `--intent "Lemma browser assessment: <feature/flow>"`) and scope the displayed checklist to that feature/flow. Do not present a full-surface plan for a focused request.
- The plan must cover route discovery, navigation, page content, source-backed clicks/form fills/selects/toggles/sliders/scrolls, console/network classification, links/new-tab safety, responsive/overflow/focus behavior across desktop, tablet, and mobile viewports, auth/destructive gaps, and hashed evidence integrity.
- Present the plan as a prioritized checklist with objective, preconditions, steps, expected result, automation status, and explicit coverage gaps. Do not execute the browser regression until the plan has been shown.

## Step 2 — execute the planned browser regression once
- **Start the planned execution** by running the Lemma browser CLI against the provided URL to open/capture the browser and collect evidence.
- Run in a **headed/visible browser at all times** (never use `--headless`, never use `--no-browser`).
- Choose **exactly one** command below. A URL with a non-root path is scoped to that page by default. If free text follows the URL, it is the feature/flow focus: run the focused command. Only run the full-surface command for a root URL with no focus text and no `--crawl`. Replace `<URL>` and `<feature/flow>` with values from `$ARGUMENTS`; do not pass the angle-bracket placeholders literally.
- **Do not substitute** `lemma run`, `lemma hunt`, or any other subcommand. `/lemma-browser` must call the `browser` subcommand; only `lemma browser` executes the headed browser regression with clicks, form fills, toggles, scrolls, and navigation.
- **Page path:** if the URL path is not `/` (for example `/forgot_password`), run only that page (`--no-crawl`, `--max-pages 1`) unless the user explicitly adds `--crawl`.
- **Feature/flow focus:** if `$ARGUMENTS` contains free text after the URL (for example `/lemma-browser http://localhost:3000/checkout empty cart flow`), pass it as `--feature "<text>"`. Focused runs default to the target page (`--no-crawl`, `--max-pages 1`) and exercise only source features/live controls that match the focus text; add `--crawl` explicitly to search further routes. An unmatched focus is a skipped coverage gap, never a pass.
- `--mobile-pack` runs the same interaction pass in three viewports: desktop (1440x900), tablet (768x1024), and mobile (390x844). Do not drop it unless the user explicitly supplies `--viewport`, `--mobile`, or `--no-mobile`.
  ```bash
  # Focused request: free text follows the URL
  lemma browser <URL> --no-crawl --max-pages 1 --feature "<feature/flow>" --timeout-ms 120000 --mobile-pack --summary
  # Single-page request: URL has a non-root path and no focus text
  lemma browser <URL> --no-crawl --max-pages 1 --timeout-ms 120000 --mobile-pack --summary
  # Full-surface request: root URL with no focus text
  lemma browser <URL> --crawl --max-pages 80 --timeout-ms 120000 --mobile-pack --summary
  ```
- `--summary` keeps stdout small so the final report can be produced quickly; `report_path` points to the full `inspection.json` on disk.
- Record and report the command, run ID, status, and `.lemma/evidence/<run_id>/` path(s). If it fails or is blocked/unavailable, report the exact error/output as a coverage gap and continue with the best safe alternative.
- **Verify the interaction regression actually ran:** confirm the summary's `interaction_steps` is non-empty and `checks` includes `browser.steps`; inspect `report_path` only when you need per-step detail. Also confirm `.lemma/evidence/<run_id>/` contains `feature-inventory.json` (source-derived features), `auto-interactions-*-interaction-plan.json`, `auto-interactions-*-interaction-results.json`, and per-step screenshots. If those artifacts are missing, no source-backed clicks/scrolls/form fills/toggles/navigation ran — report a coverage gap and rerun with the exact `browser` command above.
- The browser harness scans the current repo source by default (use `--source <dir>` to point at a different checkout). It generates one unique interaction per discovered feature/route and deduplicates steps across crawled pages — do not rerun the same URL repeatedly to fake coverage.

## Step 3 — run checkpoint gate checks (required on every assessment command)
Run checkpoint orchestration gates before finalizing the assessment:
```bash
 lemma orchestrate --target <URL> --root .lemma --intent "Lemma browser assessment" --plan-only
 lemma orchestrate --target <URL> --root .lemma --intent "Lemma browser assessment" --approve --approved-by operator
```
- Record gate results (behavior, evidence_integrity/static.test_integrity, adversarial_review, human_signoff). Review/signoff gates block only when enabled/configured; non-enabled defaults are recorded, not fabricated passes. Gate failure/blocked forces hold.

## Default mission (apply unless user explicitly narrows scope)
- Target the provided reachable `http(s)` URL (e.g. https://testradius.dev) and **test all user-facing features** only for a root URL with no feature/flow focus.
- **If the URL has a non-root path, that page is the scope.** Do not crawl, do not run the full-surface mission, and do not claim full-surface coverage unless the user explicitly adds `--crawl`.
- **If text follows the URL, that text is the scope.** Do not crawl, do not run the full-surface mission, and do not claim full-surface coverage unless the user explicitly adds `--crawl`. Run the focused command above.
- If a page path or feature/flow focus scopes the run, treat it as **scoped**: do not claim full-surface coverage, and report the target path, focus text, matched features/controls, and unmatched focus gaps explicitly.
- For full-surface requests, crawl all reachable same-origin pages/routes (nav, footer, docs/help, forms, modals, and key user journeys). **Do not stop at the homepage**.
- If the target source repo/workspace is available locally, inspect it first (routes, components, configs, feature flags, forms, auth/API flows, docs/tests) to build a complete feature inventory and map features to browser scenarios.

## Test planning contract
- The CLI creates the plan deterministically in the fixed Test Planning phase before Execution; never hand-write results or let a model set status, evidence, or confidence.
- Enrich the plan from local source and live discovery, but preserve its scenarios: landing/content, navigation, auth/signup/login/logout/reset if present, core workflows, forms/validation, search/filter/sort/pagination, CRUD actions, uploads/downloads, settings/profile, dashboards/reports, notifications/toasts, modals/dialogs, tabs/accordions/dropdowns/toggles, responsive/mobile behavior, error/empty states, and discoverable integrations.
- Each scenario includes objective, preconditions/test data, steps, expected result, automation status, linked check IDs, and explicit coverage gaps. Auth-gated/destructive/environment-dependent/not-automatable cases are gaps (never guesses, never passes).

## Execution (maximize automated coverage and runtime)
- Run thorough, long browser passes in a **headed/visible browser at all times** (never `--headless`, never `--no-browser`). Use crawl/multi-page coverage and report results separately for desktop, tablet, and mobile viewports from `--mobile-pack`.
- Collect evidence for every reachable page/route: navigation/load status and final URL, console/page errors, failed/4xx/5xx network requests, title/headings/content sanity, link integrity, and screenshots/DOM snapshots/manifests produced by Lemma.
- Execute all automatable interaction flows supported by available Lemma browser/scenario tooling (clicks, navigation, form fills/submits, toggles/selects where supported). For flows not fully automatable, perform deepest safe verification possible and record exact gaps/blockers.
- Prefer **one** `lemma browser` pass. Use crawl only for root URLs with no focus text; path URLs and focused runs stay on the target page (`--no-crawl`, `--max-pages 1`). The harness deduplicates source-backed steps across crawled pages; do not rerun the same URL/flags merely to extend runtime. A second pass is only justified for a distinct target, viewport, or explicitly missing coverage — record its command, run ID, status, and evidence paths.
- Do not use real credentials or secrets. If auth/protected data is required, report blocked coverage gaps and test public/unauthenticated behavior. Use secure env/secret references only if explicitly configured.
- Continue until all discovered public features/routes are tested or explicitly recorded as gaps.

## Requirements
- Require a reachable `http(s)` URL in $ARGUMENTS. If missing, explain that `/lemma-browser` needs a URL and stop.
- Use the shared browser agent prompt/invariants. Continue iteratively in the same session; do not ask the user to rerun or restate the goal.
- Never run with `--headless` or `--no-browser` for `/lemma-browser`; always use a headed/visible browser.
- Never ask for raw tokens in prose; use secure env/secret references if credentials are explicitly required.

## Invariants
- Deterministic harness owns execution, evidence, and scoring (fixed phases). Blocked/skipped/errored/refused/unavailable are coverage gaps (never pass, never inflate confidence).
- No repeated commands; do not invent findings, scores, decisions, or evidence.
- Never persist or echo secrets/credentials/tokens.

## Reporting
- Return an evidence-backed regression report that starts with the comprehensive browser test plan, then a result table for every scenario (status, linked checks, evidence paths, findings, and gap reason), followed by the feature inventory, findings, console/network summary, coverage totals, pages/routes checked, run IDs, and `.lemma/evidence/<run_id>/` locations.
- Read `test_plan` from the final browser JSON; use `checks` for console/network/link summaries. Do not invent or omit scenarios. Show blocked/skipped/errored/coverage-gap scenarios as gaps, never passes.
- For focused runs, report the `feature_focus`, matched source features/live controls, and `focus_unmatched` coverage status from `interaction_steps`; never present an unmatched focus as full feature coverage.
- Include a viewport matrix from `viewports[]` (desktop/tablet/mobile) with each viewport's run ID, evidence path, observation count, and scenario results; a blocked viewport is a coverage gap, never a pass.
- Personas dir (if needed): `<personas-dir>`. Intent: `Lemma browser assessment`.
