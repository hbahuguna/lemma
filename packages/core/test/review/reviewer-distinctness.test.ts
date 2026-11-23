import { describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  CheckpointOrchestrator,
  StateStore,
  createDefaultPhaseHandlers,
  evaluateAdversarialReviewGate,
  runReview,
} from "../../src/index.js";

async function tempDir() {
  return mkdtemp(path.join(tmpdir(), "lemma-review-"));
}

describe("LEM-227 reviewer distinctness and adversarial review gate", () => {
  it("AC1: adversarial review gate requires two distinct named reviewer identities; missing identity is blocked", () => {
    const ctx = {
      plan: { checkpoints: [{ id: "c1", gate_id: "adversarial_review", requires_model: false }] },
      checkpoint: { id: "c1", gate_id: "adversarial_review", requires_model: false },
      baseline: { status: "completed", blockers: 0, evidence_refs: ["e1"] },
      driverResponse: null,
      review: { enabled: true, reviewerIdentities: ["alice"], ownerIdentities: [] },
    } as any;
    const r = evaluateAdversarialReviewGate(ctx);
    expect(r.status).toBe("blocked");
    expect(r.reasons.join(" ")).toMatch(/two distinct named reviewer identities/);
  });

  it("AC1: self-review or owner-matching reviewer is blocked, never a pass", () => {
    const ctx = {
      plan: { checkpoints: [{ id: "c1", gate_id: "adversarial_review", requires_model: false }] },
      checkpoint: { id: "c1", gate_id: "adversarial_review", requires_model: false },
      baseline: { status: "completed", blockers: 0, evidence_refs: ["e1"] },
      driverResponse: null,
      review: { enabled: true, reviewerIdentities: ["alice", "bob"], ownerIdentities: ["alice"] },
    } as any;
    const r = evaluateAdversarialReviewGate(ctx);
    expect(r.status).toBe("blocked");
    expect(r.reasons.join(" ")).toMatch(/self-review/);
  });

  it("AC1: two distinct named reviewers pass the adversarial review gate", () => {
    const ctx = {
      plan: { checkpoints: [{ id: "c1", gate_id: "adversarial_review", requires_model: false }] },
      checkpoint: { id: "c1", gate_id: "adversarial_review", requires_model: false },
      baseline: { status: "completed", blockers: 0, evidence_refs: ["e1"] },
      driverResponse: null,
      review: { enabled: true, reviewerIdentities: ["alice", "bob"], ownerIdentities: ["owner1"] },
    } as any;
    const r = evaluateAdversarialReviewGate(ctx);
    expect(r.status).toBe("pass");
  });

  it("AC4: adversarial review gate not enabled remains non-blocking", () => {
    const ctx = {
      plan: { checkpoints: [{ id: "c1", gate_id: "adversarial_review", requires_model: false }] },
      checkpoint: { id: "c1", gate_id: "adversarial_review", requires_model: false },
      baseline: { status: "completed", blockers: 0, evidence_refs: ["e1"] },
      driverResponse: null,
      review: { enabled: false, reviewerIdentities: [], ownerIdentities: [] },
    } as any;
    const r = evaluateAdversarialReviewGate(ctx);
    expect(r.status).toBe("pass");
  });

  it("AC5: review artifacts are redacted, hashed, and attributable; contested case covered", async () => {
    const root = await tempDir();
    try {
      const store = new StateStore(root);
      await mkdir(path.join(root, ".lemma", "evidence"), { recursive: true });
      await store.saveProgress({
        schema_version: "lemma.run_state/v1",
        run_id: "run-review-227",
        status: "completed",
        target: { raw: root, kind: "directory", resolved: root },
        intent: "test",
        checks: [{ id: "c1", persona: "security", status: "failed" }],
        findings: [{ id: "f1", check_id: "c1", severity: "high", title: "secret=sk-abc123", evidence: ["e1"], persona: "security" }],
        blockers: [],
        phases: [],
        options: {},
      } as any);

      const report = await runReview({
        runId: "run-review-227",
        reviewer: "independent-reviewer",
        root,
        disagreements: [{
          finding_id: "f1",
          reason: "Authorization: Bearer supersecrettoken1234567890 should be redacted",
          challenged_evidence: ["e1"],
          offered_evidence: ["Authorization: Bearer supersecrettoken1234567890", "sk-aaaaaaaaaaaaaaaaaaaaaaaa"],
        }],
      });

      expect(report.review_id).toMatch(/^review-[0-9a-f]{16}$/);
      expect(report.reviewer).toBe("independent-reviewer");
      expect(report.status).toBe("completed");
      expect(report.disagreements.length).toBeGreaterThan(0);
      expect(report.disagreements[0]?.status).toBe("contested");
      // attributable
      expect(report.disagreements[0]?.review_id).toBe(report.review_id);
      // redacted
      const text = JSON.stringify(report);
      expect(text).not.toContain("supersecrettoken1234567890");
      expect(text).not.toContain("sk-aaaaaaaaaaaaaaaaaaaaaaaa");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
