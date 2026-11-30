import { describe, expect, it } from "vitest";

import {
  renderCatalogCommandTemplate,
  renderLemmaSkillTemplate,
  renderOperationalCommandTemplate,
} from "../src/templates.js";

describe("LEM-251 memory read command templates", () => {
  it("renders a read-only lemma-memory operational command", () => {
    const memory = renderOperationalCommandTemplate("assay-memory", {
      cli: "lemma",
      stateRoot: ".lemma",
    });

    expect(memory.kind).toBe("operational");
    expect(memory.name).toBe("lemma-memory");
    expect(memory.description).toBe(
      "Inspect Test Memory with read-only status/show/verify/diff commands",
    );
    expect(memory.markdown).toContain("description: Inspect Test Memory with read-only status/show/verify/diff commands");
    expect(memory.markdown).toContain("lemma memory status --root .lemma");
    expect(memory.markdown).toContain("lemma memory show --root .lemma [--id <entry-id>]");
    expect(memory.markdown).toContain("lemma memory verify --root .lemma [--scope-json <scope-json>]");
    expect(memory.markdown).toContain("lemma memory diff --root .lemma --baseline <dir-or-log>");
    expect(memory.markdown).toContain("lemma memory diff --root .lemma --report <report.json>");
    expect(memory.markdown).toContain("emits one JSON object");
    expect(memory.markdown).toContain("they never append, promote, propose, retire, or create evidence");
    expect(memory.markdown).toContain("Do not turn a memory result into a finding, score, gate, severity, or ship decision");
  });

  it("does not expose memory mutation commands or secret-bearing guidance", () => {
    const memory = renderOperationalCommandTemplate("lemma-memory", {
      cli: "lemma",
      stateRoot: ".lemma",
    });

    for (const forbidden of [
      "lemma memory append",
      "lemma memory promote",
      "lemma memory propose",
      "lemma memory retire",
      "lemma memory sweep",
      "api_key",
      "authorization:",
      "cookie:",
      "Bearer ",
      "sk-",
    ]) {
      expect(memory.markdown, forbidden).not.toContain(forbidden);
    }
  });

  it("lists the memory read surface in help and skill templates", () => {
    const help = renderCatalogCommandTemplate("assay-help", {
      cli: "lemma",
      personasDir: "./personas",
    });
    expect(help?.markdown).toContain("`/lemma:lemma-memory` — Inspect Test Memory with read-only status/show/verify/diff commands");
    expect(help?.markdown.match(/^- `\/lemma/gm) ?? []).toHaveLength(68);

    const skill = renderLemmaSkillTemplate({ cli: "lemma", personasDir: "./personas" });
    expect(skill).toContain("verify-evidence/memory/orchestrate/replay");
    expect(skill).toContain("lemma memory status --root <state-root>");
    expect(skill).toContain("lemma memory verify --root <state-root>");
    expect(skill).toContain("never write, promote, or mutate memory from a host prompt");
  });
});
