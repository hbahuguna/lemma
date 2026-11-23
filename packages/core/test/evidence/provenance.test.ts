import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  EvidenceStore,
  sha256Bytes,
} from "../../src/index.js";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lemma-provenance-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("LEM-224 evidence provenance", () => {
  it("uses a harness-held key, not a key derived solely from run ID", async () => {
    await withTempDir(async (root) => {
      const a = new EvidenceStore(root, "run-a");
      await a.init();
      await a.saveText("a.txt", "hello", "text", "", "c1");
      await a.finalize({ run_id: "run-a" });
      const ma = JSON.parse(await readFile(a.manifestPath, "utf8")) as Record<string, unknown>;

      const b = new EvidenceStore(root, "run-b");
      await b.init();
      await b.saveText("b.txt", "hello", "text", "", "c1");
      await b.finalize({ run_id: "run-b" });
      const mb = JSON.parse(await readFile(b.manifestPath, "utf8")) as Record<string, unknown>;

      // Same root harness-held key signs different run manifests; signatures differ because payload differs,
      // but verification must use the harness-held key (not runId-derived key).
      expect(ma.signature_algorithm).toBe("HMAC-SHA256");
      expect(mb.signature_algorithm).toBe("HMAC-SHA256");

      const keyPath = path.join(root, ".lemma", "evidence.key");
      const key = await readFile(keyPath);
      expect(key.length).toBeGreaterThan(0);

      // A store that only knows runId but uses wrong key must fail closed.
      const wrong = new EvidenceStore(root, "run-a", { signingKey: "wrong-key" });
      await wrong.init();
      const vWrong = await wrong.verify();
      expect(vWrong.tampered).toBe(true);
      expect(vWrong.signature_valid).toBe(false);

      // Harness-held key verifies.
      const ok = new EvidenceStore(root, "run-a");
      await ok.init();
      const vOk = await ok.verify();
      expect(vOk.tampered).toBe(false);
      expect(vOk.signature_valid).toBe(true);
    });
  });

  it("verification is fail-closed when manifest or evidence is tampered/missing", async () => {
    await withTempDir(async (root) => {
      const store = new EvidenceStore(root, "run-tamper");
      await store.init();
      const rel = await store.saveText("artifact.txt", "hello", "text", "", "c1");
      await store.finalize({ run_id: "run-tamper" });

      await writeFile(path.join(root, rel), "tampered", "utf8");
      const v = await store.verify();
      expect(v.tampered).toBe(true);
      expect(v.mismatches.length).toBeGreaterThan(0);
      expect(v.alert.level).toBe("error");

      // Missing manifest is fail-closed.
      await rm(store.manifestPath);
      const v2 = await store.verify();
      expect(v2.tampered).toBe(true);
      expect(v2.signature_valid).toBe(false);
    });
  });

  it("manifest contains sha256 for each evidence path and verifySync matches async", async () => {
    await withTempDir(async (root) => {
      const store = new EvidenceStore(root, "run-sync");
      await store.init();
      const rel = await store.saveText("artifact.txt", "hello", "text", "", "c1");
      const manifest = await store.finalize({ run_id: "run-sync" });
      const entry = (manifest.evidence as any[]).find((e) => e.path === rel);
      expect(entry).toBeTruthy();
      expect(entry.sha256).toBe(sha256Bytes(await readFile(path.join(root, rel))));

      const sync = store.verifySync();
      const asyncV = await store.verify();
      expect(sync.tampered).toBe(asyncV.tampered);
      expect(sync.signature_valid).toBe(asyncV.signature_valid);
      expect(sync.checked).toBe(asyncV.checked);
    });
  });
});
