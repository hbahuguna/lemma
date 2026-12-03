import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { PACKAGE_NAME } from "../src/index.js";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

interface WorkspacePackage {
  readonly dir: string;
  readonly name: string;
}

const workspacePackages: readonly WorkspacePackage[] = [
  { dir: "packages/core", name: "@testradius/core" },
  { dir: "packages/agent", name: "@testradius/agent" },
  { dir: "packages/browser", name: "@testradius/browser" },
  { dir: "packages/cli", name: "@testradius/cli" },
  { dir: "packages/cloud", name: "@testradius/cloud" },
  { dir: "packages/personas", name: "@testradius/personas" },
  { dir: "packages/adapters/opencode", name: "@testradius/adapters-opencode" },
  { dir: "packages/adapters/claude-code", name: "@testradius/adapters-claude-code" },
  { dir: "packages/adapters/codex", name: "@testradius/adapters-codex" },
  { dir: "packages/adapters/antigravity", name: "@testradius/adapters-antigravity" },
  { dir: "packages/adapters/cursor", name: "@testradius/adapters-cursor" },
  { dir: "packages/pro", name: "@testradius/pro" },
];

interface PackageManifest {
  readonly name: string;
  readonly type: string;
  readonly exports: Record<string, unknown>;
  readonly dependencies?: Record<string, string>;
}

const readRepoFile = (relativePath: string): string =>
  readFileSync(join(repoRoot, relativePath), "utf8");

const readManifest = (dir: string): PackageManifest =>
  JSON.parse(readRepoFile(`${dir}/package.json`)) as PackageManifest;

describe("workspace skeleton", () => {
  it("exposes the core package name", () => {
    expect(PACKAGE_NAME).toBe("@testradius/core");
  });

  it.each(workspacePackages)("ships a buildable shell for $name", ({ dir, name }) => {
    const manifest = readManifest(dir);

    expect(manifest.name).toBe(name);
    expect(manifest.type).toBe("module");
    expect(manifest.exports["."]).toMatchObject({
      types: "./dist/index.d.ts",
      import: "./dist/index.js",
    });
    expect(readRepoFile(`${dir}/tsconfig.json`)).toContain("tsconfig.base.json");
    expect(readRepoFile(`${dir}/src/index.ts`)).toContain(name);
  });

  it("keeps @testradius/core free of workspace dependencies", () => {
    const core = readManifest("packages/core");
    const workspaceDeps = Object.entries(core.dependencies ?? {}).filter(([, version]) =>
      version.startsWith("workspace:"),
    );

    expect(workspaceDeps).toEqual([]);
  });

  it("keeps the dependency direction one-way", () => {
    const allowedDependencies: Record<string, readonly string[]> = {
      "@testradius/core": [],
      "@testradius/agent": ["@testradius/core"],
      "@testradius/browser": ["@testradius/core"],
      "@testradius/cloud": ["@testradius/core"],
      "@testradius/personas": ["@testradius/core"],
      "@testradius/cli": ["@testradius/adapters-sdk", "@testradius/agent", "@testradius/core"],
      "@testradius/adapters-sdk": ["@testradius/agent", "@testradius/core"],
      "@testradius/adapters-opencode": ["@testradius/adapters-sdk", "@testradius/agent"],
      "@testradius/adapters-claude-code": ["@testradius/adapters-sdk", "@testradius/agent"],
      "@testradius/adapters-codex": ["@testradius/adapters-sdk", "@testradius/agent"],
      "@testradius/adapters-antigravity": ["@testradius/adapters-sdk", "@testradius/agent"],
      "@testradius/adapters-cursor": ["@testradius/adapters-sdk", "@testradius/agent"],
      "@testradius/pro": ["@testradius/core"],
    };

    for (const { dir, name } of workspacePackages) {
      const manifest = readManifest(dir);
      const workspaceDeps = Object.entries(manifest.dependencies ?? {})
        .filter(([, version]) => version.startsWith("workspace:"))
        .map(([dependency]) => dependency)
        .sort();

      expect(workspaceDeps, `${name} workspace dependencies`).toEqual(
        [...(allowedDependencies[name] ?? [])].sort(),
      );
    }
  });
});
