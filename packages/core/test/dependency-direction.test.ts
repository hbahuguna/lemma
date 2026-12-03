import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const coreSrc = join(repoRoot, "packages/core/src");

const forbiddenPackages = [
  "@testradius/agent",
  "@testradius/cli",
  "@testradius/browser",
  "@testradius/cloud",
  "@testradius/pro",
];
const forbiddenPrefixes = [
  "@testradius/adapters-",
  "@opencode-ai/",
  "@anthropic-ai/",
  "@openai/codex",
  "@cursor/",
];
const forbiddenExact = new Set(["playwright", "@playwright/test", "playwright-core"]);

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...listTsFiles(full));
    else if (/\.(ts|tsx|mts|cts)$/.test(name)) out.push(full);
  }
  return out.sort();
}

function basePackageName(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0] ?? spec;
}

function forbiddenLabel(spec: string): string | null {
  if (forbiddenExact.has(spec)) return "playwright";
  for (const prefix of forbiddenPrefixes) {
    if (spec === prefix || spec.startsWith(prefix)) {
      return prefix === "@testradius/adapters-" ? "@testradius/adapters-*" : "host-sdk";
    }
  }
  for (const pkg of forbiddenPackages) {
    if (spec === pkg || spec.startsWith(`${pkg}/`)) return pkg;
  }
  return null;
}

function readOptionalPeers(): Set<string> {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "packages/core/package.json"), "utf8")) as {
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  };
  return new Set(
    Object.entries(pkg.peerDependenciesMeta ?? {})
      .filter(([, meta]) => meta?.optional === true)
      .map(([name]) => name),
  );
}

function collectViolations(dir: string, optionalPeers: Set<string>, labelRoot = repoRoot): string[] {
  const violations: string[] = [];
  for (const file of listTsFiles(dir)) {
    const text = readFileSync(file, "utf8");
    const rel = relative(labelRoot, file);

    // Static imports are always forbidden for the listed packages.
    const staticImportRe = /from\s+["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = staticImportRe.exec(text)) !== null) {
      const spec = match[1] ?? "";
      const label = forbiddenLabel(spec);
      if (label) violations.push(`${rel} static import of forbidden dependency: ${label}`);
    }

    // Dynamic imports are allowed only for declared optional peers (ADR 0001,
    // AGENTS.md). @testradius/pro is not an optional peer: core↛pro stays absolute.
    const dynamicImportRe = /import\s*\(\s*["']([^"']+)["']\s*\)/g;
    while ((match = dynamicImportRe.exec(text)) !== null) {
      const spec = match[1] ?? "";
      const label = forbiddenLabel(spec);
      if (!label || optionalPeers.has(basePackageName(spec))) continue;
      violations.push(`${rel} dynamic import of forbidden dependency: ${label}`);
    }
  }
  return violations;
}

describe("architecture dependency direction", () => {
  it("keeps core free of forbidden static imports and non-optional dynamic imports", () => {
    const files = listTsFiles(coreSrc);
    expect(files.length).toBeGreaterThan(0);

    expect(collectViolations(coreSrc, readOptionalPeers())).toEqual([]);
  });

  it("allows dynamic optional peers but rejects static optional peers and dynamic core↛pro imports", () => {
    const dir = mkdtempSync(join(tmpdir(), "lemma-dependency-direction-"));
    try {
      writeFileSync(join(dir, "allowed.ts"), 'const m = await import("@testradius/browser");\n');
      writeFileSync(join(dir, "blocked-dynamic.ts"), 'const m = await import("@testradius/pro");\n');
      writeFileSync(join(dir, "blocked-static.ts"), 'import { x } from "@testradius/browser";\n');

      expect(collectViolations(dir, new Set(["@testradius/browser"]), dir)).toEqual([
        "blocked-dynamic.ts dynamic import of forbidden dependency: @testradius/pro",
        "blocked-static.ts static import of forbidden dependency: @testradius/browser",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps @testradius/pro source limited to @testradius/core and documented peers (no core/adapters/host leakage)", () => {
    const proSrc = join(repoRoot, "packages/pro/src");
    const files = listTsFiles(proSrc);
    expect(files.length).toBeGreaterThan(0);

    const allowed = [
      /^node:/,
      /^@testradius\/core(?:\/[^"']*)?$/,
      // documented optional peer for LEM-114/LEM-117 entitlement/auth contract reuse (no parallel auth)
      /^@testradius\/cloud(?:\/entitlements|\/signup|\/auth)?$/,
    ];
    const importRe = /(?:from\s+["']([^"']+)["'])|(?:import\s*\(\s*["']([^"']+)["']\s*\))/g;
    const violations: string[] = [];

    for (const file of files) {
      const text = readFileSync(file, "utf8");
      let match: RegExpExecArray | null;
      while ((match = importRe.exec(text)) !== null) {
        const spec = match[1] ?? match[2] ?? "";
        if (!spec) continue;
        if (spec.startsWith(".") || spec.startsWith("/")) continue; // relative/internal
        if (allowed.some((re) => re.test(spec))) continue;
        violations.push(`${relative(repoRoot, file)} imports non-allowed dependency: ${spec}`);
      }
    }

    expect(violations).toEqual([]);
  });
});
