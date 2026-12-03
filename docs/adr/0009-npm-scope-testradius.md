# ADR 0009: npm Distribution Scope `@testradius`

- **Status:** Accepted 2026-12-03 — supersedes the *scope naming* in ADR 0002 (`@lemma/*`); ADR 0002's versioning/release/contract decisions remain in force
- **Date:** 2026-12-03
- **Owners:** LEM-270 (rename + publish), LEM-269 (published-CLI runtime dependencies)
- **Related:** ADR 0002, `BOARD.md` (DL67, the npm-credentials blocker row), `docs/claude-code-plugin.md` (launcher resolution order), `AGENTS.md` (package invariants)

## Context

LEM-134 delivered a provenance-ready publish pipeline (`release.yml`,
`release-dry-run.yml`, `publishConfig { access: public, provenance: true }`),
blocked only on an npm organization and publish token. The operator owns the
npm organization **`testradius`**; npm scopes are locked to organization
names, so `@lemma/*` package names can never be published by that
organization. The operator directed publication under `testradius`.

## Decision

1. All workspace package identifiers are renamed `@lemma/*` →
   `@testradius/*` (names, dependency/peer fields, import specifiers,
   dynamic-import specifiers, resolution fallbacks, CI scripts, example
   plugin, standalone pro-services). The first registry publish ships
   `@testradius/core`, `@testradius/browser`, `@testradius/cli`,
   `@testradius/agent`, `@testradius/personas`, `@testradius/adapters-sdk`,
   `@testradius/adapters-{opencode,claude-code,codex,antigravity,cursor}`,
   `@testradius/cloud`, and `@testradius/pro`.
2. **The product surface is unchanged.** The CLI binary stays `lemma`, the
   commands stay `/lemma-*`, state stays under `.lemma/`, the Claude Code
   plugin/marketplace name stays `lemma` (`claude plugin install lemma@lemma`),
   and evidence/manifest schemas are untouched. Only npm package identities
   changed, so installed users see no behavioral difference.
3. **Historical records are not rewritten.** Board cards, the Decision Log,
   earlier ADRs, parity evidence, and manual test plans keep their original
   `@lemma/*` names as records of what was true when written; this ADR and
   DL67 carry the mapping. Current-contract surfaces (AGENTS.md invariants,
   architecture docs, adapter/plugin docs, the launcher's `npx` fallback) now
   use `@testradius/*`.
4. Provenance posture is unchanged: `release.yml` publishes with
   `--provenance` from GitHub Actions with `id-token: write` on the public
   repository.

## Consequences

- `npx -y @testradius/cli` becomes the launcher's final fallback, enabling
  checkout-free plugin installs (`claude plugin marketplace add
  hbahuguna/lemma` fetches the repo; the launcher resolves the engine via
  npx). LEM-269's runtime dependencies (`@testradius/browser`,
  `@testradius/personas`) guarantee that path actually works.
- Anyone who already installed `@lemma/*` packages would need to reinstall
  under the new names; no such versions were ever published (the 404 baseline
  run is preserved in the release history), so there is no migration.
- Guarding tests that assert dependency direction now use `@testradius/*`
  patterns, including regex-form specifiers (an escaped-slash form the first
  rename pass missed; fixed with regression coverage via the suites).

## Verification

`pnpm install` + `pnpm build` green under the new names; workspace typecheck
error counts identical to the pre-rename baselines (71/6/11, all pre-existing
LEM-210-era test-file debt); broad deterministic suites show only the
baseline-verified pre-existing failures (LEM-215 browser family, claude-code
stale-parity pair, seven stale-baseline core tests), each reproduced on
clean HEAD before the rename; the one rename-caused failure (regex-form
package specifiers in dependency-direction guards) is fixed and passing.
