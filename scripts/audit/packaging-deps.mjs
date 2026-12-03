#!/usr/bin/env node
// Packaging dependency guard (LEM-271).
//
// A published package's built dist must be able to resolve every
// `@testradius/*` specifier it references at runtime. Workspace symlinks mask
// gaps that break plain npm/npx installs (observed: @testradius/pro@0.0.0
// imported @testradius/cloud, which was only an *optional peer* — npm never
// installs optional peers, so every `npx -y @testradius/cli` invocation died
// with ERR_MODULE_NOT_FOUND).
//
// Run from the repository root after `pnpm build`. Exits nonzero on any
// runtime gap outside the documented allowlist below.

import fs from "node:fs";
import path from "node:path";

const root = process.argv[2] ?? process.cwd();

/**
 * Documented exceptions:
 * - @testradius/core references browser/pro as *optional peers* (DL35): core
 *   must stay installable without them; every published runtime consumer that
 *   needs those paths declares them as dependencies (the CLI hard-depends on
 *   @testradius/browser and @testradius/pro).
 * - @testradius/adapters-claude-code embeds the plugin launcher shell script,
 *   which mentions @testradius/cli as the npx fallback target. It is a shell
 *   string, never a module import.
 */
const ALLOWED_GAPS = new Map([
  ["@testradius/core", ["@testradius/browser", "@testradius/pro"]],
  ["@testradius/adapters-claude-code", ["@testradius/cli"]],
]);

const specRe = /@testradius\/[a-z0-9-]+/g;

const dirs = fs
  .readdirSync(path.join(root, "packages"))
  .flatMap((d) => (fs.existsSync(path.join(root, "packages", d, "package.json")) ? [path.join("packages", d)] : []))
  .concat(
    fs
      .readdirSync(path.join(root, "packages/adapters"))
      .filter((d) => fs.existsSync(path.join(root, "packages/adapters", d, "package.json")))
      .map((d) => path.join("packages/adapters", d)),
  );

let issues = 0;
for (const dir of dirs) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const deps = new Set(Object.keys(pkg.dependencies ?? {}));
  const distDir = path.join(dir, "dist");
  if (!fs.existsSync(distDir)) continue;
  const specs = new Set();
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.js$/.test(entry.name)) continue;
      const text = fs.readFileSync(full, "utf8");
      for (const m of text.match(specRe) ?? []) specs.add(m);
    }
  };
  walk(distDir);
  const allowed = new Set(ALLOWED_GAPS.get(pkg.name) ?? []);
  const missing = [...specs].filter((s) => s !== pkg.name && !deps.has(s) && !allowed.has(s));
  if (missing.length > 0) {
    issues += 1;
    console.error(`RUNTIME GAP: ${pkg.name} -> ${missing.join(", ")} (declare it in dependencies or extend the documented allowlist)`);
  }
}

if (issues > 0) {
  console.error(`packaging-deps: ${issues} package(s) with undeclared runtime imports`);
  process.exit(1);
}
console.log("packaging-deps: dist audit clean");
