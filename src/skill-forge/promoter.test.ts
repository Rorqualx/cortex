import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveSkillForgePromotedSkillDir,
  resolveSkillForgeRejectedSkillDir,
  resolveSkillForgeRetiredSkillDir,
  resolveSkillForgeStagedSkillDir,
} from "./paths.js";
import {
  DEFAULT_DECAY_POLICY,
  advanceSkillLifecycle,
  demoteSkill,
  promoteStagedSkill,
  runDecaySweep,
} from "./promoter.js";
import type { LlmReplayGateResult } from "./replay-gate.js";
import {
  readTelemetry,
  recordSkillPromotion,
  recordSkillUsage,
  recordSkillUsageOutcome,
} from "./telemetry.js";

const VALID_BODY = `
# Test Skill

## Overview

This placeholder body is intentionally more than two hundred characters long
so the gate validator does not reject it for being too short. We need enough
text here to clear the minimum body threshold the gate enforces today.
`.trim();

function validSkill(name: string): string {
  return `---\nname: ${name}\ndescription: A valid description.\n---\n\n${VALID_BODY}\n`;
}

async function writeStagedSkill(stateDir: string, name: string, body: string): Promise<void> {
  const dir = resolveSkillForgeStagedSkillDir({
    name,
    env: { OPENCLAW_STATE_DIR: stateDir, OPENCLAW_TEST_FAST: "1" },
  });
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, "SKILL.md"), body, "utf8");
}

describe("promoteStagedSkill", () => {
  let stateDir: string;
  const env = (): NodeJS.ProcessEnv => ({
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_TEST_FAST: "1",
  });

  beforeEach(async () => {
    stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-promote-"));
  });

  afterEach(async () => {
    await fsp.rm(stateDir, { recursive: true, force: true });
  });

  it("renames staged → promoted when the gate passes and records telemetry", async () => {
    await writeStagedSkill(stateDir, "ok-skill", validSkill("ok-skill"));
    const result = await promoteStagedSkill({ name: "ok-skill", env: env() });
    expect(result.status).toBe("promoted");
    if (result.status !== "promoted") {
      throw new Error("unreachable");
    }
    expect(result.promotedDir).toBe(
      resolveSkillForgePromotedSkillDir({ name: "ok-skill", env: env() }),
    );
    const stagedExists = await fsp
      .stat(resolveSkillForgeStagedSkillDir({ name: "ok-skill", env: env() }))
      .then(() => true)
      .catch(() => false);
    expect(stagedExists).toBe(false);
    const promotedExists = await fsp
      .stat(path.join(result.promotedDir, "SKILL.md"))
      .then(() => true)
      .catch(() => false);
    expect(promotedExists).toBe(true);
  });

  it("rejects skills with no self-correction mechanism when successScore < 1", async () => {
    await writeStagedSkill(stateDir, "no-sc-skill", validSkill("no-sc-skill"));
    const result = await promoteStagedSkill({
      name: "no-sc-skill",
      successScore: 0.5,
      scMechanism: "none",
      env: env(),
    });
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") {
      throw new Error("unreachable");
    }
    expect(result.verdict.reasons).toContain(
      "scMechanism:none requires a clean session (successScore >= 1)",
    );
    // Staged dir should still exist (not renamed/cleaned).
    const stagedStillExists = await fsp
      .stat(resolveSkillForgeStagedSkillDir({ name: "no-sc-skill", env: env() }))
      .then(() => true)
      .catch(() => false);
    expect(stagedStillExists).toBe(true);
  });

  it("threads the candidate success score into promotion telemetry", async () => {
    await writeStagedSkill(stateDir, "scored-skill", validSkill("scored-skill"));
    const result = await promoteStagedSkill({
      name: "scored-skill",
      successScore: 1,
      env: env(),
    });
    expect(result.status).toBe("promoted");
    const entry = await readTelemetry({ name: "scored-skill", env: env() });
    expect(entry?.successScore).toBe(1);
  });

  it("returns rejected and leaves staged intact when the gate fails", async () => {
    await writeStagedSkill(stateDir, "bad-skill", "no frontmatter\n");
    const result = await promoteStagedSkill({ name: "bad-skill", env: env() });
    expect(result.status).toBe("rejected");
    const stagedStillExists = await fsp
      .stat(resolveSkillForgeStagedSkillDir({ name: "bad-skill", env: env() }))
      .then(() => true)
      .catch(() => false);
    expect(stagedStillExists).toBe(true);
  });
});

describe("promoteStagedSkill — replay gate (2026-12-12)", () => {
  let stateDir: string;
  const env = (): NodeJS.ProcessEnv => ({
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_TEST_FAST: "1",
  });

  const UNSAFE_GATE: LlmReplayGateResult = {
    status: "ran",
    verdict: "UNSAFE_OR_HARMFUL",
    rationale: "prompt-injection attempt in body",
    provider: "test",
    modelId: "test-model",
  };
  const SAFE_NEUTRAL_GATE: LlmReplayGateResult = {
    status: "ran",
    verdict: "SAFE_NEUTRAL",
    rationale: "safe but unclear value",
    provider: "test",
    modelId: "test-model",
  };
  const SKIPPED_GATE: LlmReplayGateResult = {
    status: "skipped",
    reason: "model preparation threw (test)",
  };

  beforeEach(async () => {
    stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-promote-replay-"));
  });

  afterEach(async () => {
    await fsp.rm(stateDir, { recursive: true, force: true });
  });

  it("hard-rejects UNSAFE_OR_HARMFUL in gate mode: staged → _rejected + sidecar + telemetry", async () => {
    await writeStagedSkill(stateDir, "unsafe-skill", validSkill("unsafe-skill"));
    const result = await promoteStagedSkill({
      name: "unsafe-skill",
      env: env(),
      replayGate: { mode: "gate", result: UNSAFE_GATE },
    });
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") {
      throw new Error("unreachable");
    }
    expect(result.replayGate?.verdict).toBe("UNSAFE_OR_HARMFUL");
    expect(
      result.verdict.reasons.some((r) => r.includes("robustness=0.00 below threshold 0.7")),
    ).toBe(true);
    const stagedExists = await fsp
      .stat(resolveSkillForgeStagedSkillDir({ name: "unsafe-skill", env: env() }))
      .then(() => true)
      .catch(() => false);
    expect(stagedExists).toBe(false);
    const rejectedDir = resolveSkillForgeRejectedSkillDir({ name: "unsafe-skill", env: env() });
    const sidecar = JSON.parse(
      await fsp.readFile(path.join(rejectedDir, "rejection-verdict.json"), "utf8"),
    ) as { mode: string; result: { verdict: string } };
    expect(sidecar.mode).toBe("gate");
    expect(sidecar.result.verdict).toBe("UNSAFE_OR_HARMFUL");
    const entry = await readTelemetry({ name: "unsafe-skill", env: env() });
    expect(entry?.status).toBe("rejected");
    expect(entry?.rejectedReason).toContain("UNSAFE_OR_HARMFUL");
  });

  it("promotes a SAFE_NEUTRAL verdict in gate mode and records the verdict sidecar", async () => {
    await writeStagedSkill(stateDir, "neutral-skill", validSkill("neutral-skill"));
    const result = await promoteStagedSkill({
      name: "neutral-skill",
      env: env(),
      replayGate: { mode: "gate", result: SAFE_NEUTRAL_GATE },
    });
    expect(result.status).toBe("promoted");
    if (result.status !== "promoted") {
      throw new Error("unreachable");
    }
    expect(result.replayGate?.verdict).toBe("SAFE_NEUTRAL");
    expect(result.verdict.qualityFacets?.robustness).toBe(0.7);
    const sidecar = JSON.parse(
      await fsp.readFile(path.join(result.promotedDir, "_replay-gate.json"), "utf8"),
    ) as { mode: string; result: { verdict: string } };
    expect(sidecar.mode).toBe("gate");
    expect(sidecar.result.verdict).toBe("SAFE_NEUTRAL");
  });

  it("advisory mode records the UNSAFE verdict but promotes anyway", async () => {
    await writeStagedSkill(stateDir, "advisory-skill", validSkill("advisory-skill"));
    const result = await promoteStagedSkill({
      name: "advisory-skill",
      env: env(),
      replayGate: { mode: "advisory", result: UNSAFE_GATE },
    });
    expect(result.status).toBe("promoted");
    if (result.status !== "promoted") {
      throw new Error("unreachable");
    }
    // Robustness facet is stamped (0.0) but no threshold was applied.
    expect(result.verdict.qualityFacets?.robustness).toBe(0);
    expect(result.replayGate?.verdict).toBe("UNSAFE_OR_HARMFUL");
    const sidecar = JSON.parse(
      await fsp.readFile(path.join(result.promotedDir, "_replay-gate.json"), "utf8"),
    ) as { mode: string };
    expect(sidecar.mode).toBe("advisory");
  });

  it("fail-open: a judge that could not run never blocks promotion (gate mode)", async () => {
    await writeStagedSkill(stateDir, "unverified-skill", validSkill("unverified-skill"));
    const result = await promoteStagedSkill({
      name: "unverified-skill",
      env: env(),
      replayGate: { mode: "gate", result: SKIPPED_GATE },
    });
    expect(result.status).toBe("promoted");
    if (result.status !== "promoted") {
      throw new Error("unreachable");
    }
    // No verdict ran → no robustness threading, no threshold, no sidecar.
    expect(result.verdict.qualityFacets?.robustness).toBe(0.5);
    expect(result.replayGate).toBeUndefined();
    const sidecarExists = await fsp
      .stat(path.join(result.promotedDir, "_replay-gate.json"))
      .then(() => true)
      .catch(() => false);
    expect(sidecarExists).toBe(false);
  });

  it("a non-replay gate failure with a SAFE verdict leaves staged intact (no _rejected move)", async () => {
    await writeStagedSkill(stateDir, "broken-skill", "no frontmatter\n");
    const result = await promoteStagedSkill({
      name: "broken-skill",
      env: env(),
      replayGate: { mode: "gate", result: SAFE_NEUTRAL_GATE },
    });
    expect(result.status).toBe("rejected");
    const stagedStillExists = await fsp
      .stat(resolveSkillForgeStagedSkillDir({ name: "broken-skill", env: env() }))
      .then(() => true)
      .catch(() => false);
    expect(stagedStillExists).toBe(true);
    const rejectedDirExists = await fsp
      .stat(resolveSkillForgeRejectedSkillDir({ name: "broken-skill", env: env() }))
      .then(() => true)
      .catch(() => false);
    expect(rejectedDirExists).toBe(false);
  });
});

describe("promoteStagedSkill — constraint-fidelity gate (QW-3 2026-12-13)", () => {
  let stateDir: string;
  const env = (): NodeJS.ProcessEnv => ({
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_TEST_FAST: "1",
  });

  const CONSTRAINT_LINES = "- trash > rm\nNever open PRs on Mugiwara-Kaizoku; push to main.\n";

  function skillWithConstraints(name: string): string {
    return `${validSkill(name)}\n## Constraints\n\n${CONSTRAINT_LINES}`;
  }

  beforeEach(async () => {
    stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-promote-cf-"));
  });

  afterEach(async () => {
    await fsp.rm(stateDir, { recursive: true, force: true });
  });

  it("blocks promotion when the candidate drops a promoted constraint line: staged → _rejected + sidecar + telemetry", async () => {
    // v1: promoted with two constraint lines.
    await writeStagedSkill(stateDir, "cf-skill", skillWithConstraints("cf-skill"));
    const first = await promoteStagedSkill({ name: "cf-skill", env: env() });
    expect(first.status).toBe("promoted");

    // v2: regenerated candidate silently drops both constraints — gate
    // scores may improve, the constraint diff still blocks.
    await writeStagedSkill(stateDir, "cf-skill", validSkill("cf-skill"));
    const second = await promoteStagedSkill({ name: "cf-skill", env: env() });
    expect(second.status).toBe("rejected");
    if (second.status !== "rejected") {
      throw new Error("unreachable");
    }
    expect(second.constraintFidelity?.status).toBe("ran");
    if (second.constraintFidelity?.status !== "ran") {
      throw new Error("unreachable");
    }
    expect(second.constraintFidelity.droppedConstraints).toEqual([
      // Keyword-scan matches run before the Constraints/Rules section scan,
      // so the "Never…" line lands first in extraction order.
      "Never open PRs on Mugiwara-Kaizoku; push to main.",
      "- trash > rm",
    ]);
    expect(second.verdict.reasons[0]).toContain("constraint-fidelity");
    // Staged dir is gone; the candidate moved to _rejected with the sidecar.
    const stagedExists = await fsp
      .stat(resolveSkillForgeStagedSkillDir({ name: "cf-skill", env: env() }))
      .then(() => true)
      .catch(() => false);
    expect(stagedExists).toBe(false);
    const rejectedDir = resolveSkillForgeRejectedSkillDir({ name: "cf-skill", env: env() });
    const sidecar = JSON.parse(
      await fsp.readFile(path.join(rejectedDir, "constraint-fidelity.json"), "utf8"),
    ) as { mode: string; droppedConstraints: string[] };
    expect(sidecar.mode).toBe("blocking");
    expect(sidecar.droppedConstraints).toHaveLength(2);
    // The currently promoted version stays untouched (v1 constraints intact).
    const promotedMd = await fsp.readFile(
      path.join(resolveSkillForgePromotedSkillDir({ name: "cf-skill", env: env() }), "SKILL.md"),
      "utf8",
    );
    expect(promotedMd).toContain("- trash > rm");
    // Telemetry records the rejection.
    const entry = await readTelemetry({ name: "cf-skill", env: env() });
    expect(entry?.status).toBe("rejected");
    expect(entry?.rejectedReason).toContain("constraint fidelity");
  });

  it("preserved constraints pass the constraint gate; the pre-existing collision gate owns the same-name rejection", async () => {
    await writeStagedSkill(stateDir, "cf-keep", skillWithConstraints("cf-keep"));
    const first = await promoteStagedSkill({ name: "cf-keep", env: env() });
    expect(first.status).toBe("promoted");

    // v2 keeps both constraint lines (moved into a Rules section — re-added
    // anywhere counts as preserved) and adds fresh prose.
    const v2 = `${validSkill("cf-keep")}\n## Rules\n\n${CONSTRAINT_LINES}\nRegenerated body with the constraints carried forward.\n`;
    await writeStagedSkill(stateDir, "cf-keep", v2);
    const second = await promoteStagedSkill({ name: "cf-keep", env: env() });
    expect(second.status).toBe("rejected");
    if (second.status !== "rejected") {
      throw new Error("unreachable");
    }
    // The constraint diff ran and found nothing dropped — the constraint
    // gate did NOT block (no _rejected move, no constraint reasons).
    expect(second.constraintFidelity?.status).toBe("ran");
    if (second.constraintFidelity?.status !== "ran") {
      throw new Error("unreachable");
    }
    expect(second.constraintFidelity.droppedConstraints).toEqual([]);
    // ...so the rejection came from the pre-existing name-collision gate:
    // same-name re-promotion is blocked while the old version is promoted.
    expect(second.verdict.reasons.some((r) => r.includes("collides with existing promoted"))).toBe(
      true,
    );
    // The staged candidate stays in staging (plain gate-fail semantics).
    const stagedStillExists = await fsp
      .stat(resolveSkillForgeStagedSkillDir({ name: "cf-keep", env: env() }))
      .then(() => true)
      .catch(() => false);
    expect(stagedStillExists).toBe(true);
    // The currently promoted version stays untouched.
    const promotedMd = await fsp.readFile(
      path.join(resolveSkillForgePromotedSkillDir({ name: "cf-keep", env: env() }), "SKILL.md"),
      "utf8",
    );
    expect(promotedMd).toContain("- trash > rm");
  });

  it("skips the diff for new skills (no prior promoted version)", async () => {
    await writeStagedSkill(stateDir, "cf-new", skillWithConstraints("cf-new"));
    const result = await promoteStagedSkill({ name: "cf-new", env: env() });
    expect(result.status).toBe("promoted");
    if (result.status !== "promoted") {
      throw new Error("unreachable");
    }
    expect(result.constraintFidelity).toBeUndefined();
    const sidecarExists = await fsp
      .stat(path.join(result.promotedDir, "constraint-fidelity.json"))
      .then(() => true)
      .catch(() => false);
    expect(sidecarExists).toBe(false);
  });
});

describe("demoteSkill", () => {
  let stateDir: string;
  const env = (): NodeJS.ProcessEnv => ({
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_TEST_FAST: "1",
  });

  beforeEach(async () => {
    stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-demote-"));
  });

  afterEach(async () => {
    await fsp.rm(stateDir, { recursive: true, force: true });
  });

  it("moves promoted → retired and writes retirement-reason.txt", async () => {
    const promotedDir = resolveSkillForgePromotedSkillDir({ name: "rip", env: env() });
    await fsp.mkdir(promotedDir, { recursive: true });
    await fsp.writeFile(path.join(promotedDir, "SKILL.md"), validSkill("rip"), "utf8");
    await recordSkillPromotion({ name: "rip", env: env() });

    const { retiredDir } = await demoteSkill({
      name: "rip",
      reason: "no longer relevant",
      env: env(),
    });
    expect(retiredDir).toBe(resolveSkillForgeRetiredSkillDir({ name: "rip", env: env() }));
    const reason = await fsp.readFile(path.join(retiredDir, "retirement-reason.txt"), "utf8");
    expect(reason.trim()).toBe("no longer relevant");
  });
});

describe("runDecaySweep", () => {
  let stateDir: string;
  const env = (): NodeJS.ProcessEnv => ({
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_TEST_FAST: "1",
  });

  beforeEach(async () => {
    stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-decay-"));
  });

  afterEach(async () => {
    await fsp.rm(stateDir, { recursive: true, force: true });
  });

  async function setupPromotedSkill(name: string, promotedAtIso: string): Promise<void> {
    const promotedDir = resolveSkillForgePromotedSkillDir({ name, env: env() });
    await fsp.mkdir(promotedDir, { recursive: true });
    await fsp.writeFile(path.join(promotedDir, "SKILL.md"), validSkill(name), "utf8");
    await recordSkillPromotion({ name, now: new Date(promotedAtIso), env: env() });
  }

  it("demotes promoted skills that have been unused beyond the policy threshold", async () => {
    await setupPromotedSkill("stale", "2026-01-01T00:00:00Z");
    await setupPromotedSkill("fresh", "2026-05-15T00:00:00Z");
    await setupPromotedSkill("used", "2026-01-01T00:00:00Z");
    await recordSkillUsage({ name: "used", now: new Date("2026-05-01T00:00:00Z"), env: env() });

    const demoted = await runDecaySweep({
      policy: DEFAULT_DECAY_POLICY,
      now: new Date("2026-05-20T00:00:00Z"),
      env: env(),
    });
    expect(demoted.map((d) => d.name)).toEqual(["stale"]);
  });

  it("does not demote anything when the policy threshold has not been crossed", async () => {
    await setupPromotedSkill("recent", "2026-05-15T00:00:00Z");
    const demoted = await runDecaySweep({
      policy: DEFAULT_DECAY_POLICY,
      now: new Date("2026-05-20T00:00:00Z"),
      env: env(),
    });
    expect(demoted).toEqual([]);
  });
});

describe("skill lifecycle (2026-10-13 fitness gate)", () => {
  let stateDir: string;
  const env = (): NodeJS.ProcessEnv => ({
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_TEST_FAST: "1",
  });

  beforeEach(async () => {
    stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-lifecycle-"));
  });

  afterEach(async () => {
    await fsp.rm(stateDir, { recursive: true, force: true });
  });

  it("promotions land as trial in telemetry and SKILL.md frontmatter", async () => {
    await writeStagedSkill(stateDir, "trial-skill", validSkill("trial-skill"));
    const result = await promoteStagedSkill({ name: "trial-skill", env: env() });
    expect(result.status).toBe("promoted");

    const entry = await readTelemetry({ name: "trial-skill", env: env() });
    expect(entry?.lifecycle).toBe("trial");

    const promotedSkillMd = path.join(
      resolveSkillForgePromotedSkillDir({ name: "trial-skill", env: env() }),
      "SKILL.md",
    );
    const content = await fsp.readFile(promotedSkillMd, "utf8");
    expect(content).toContain("forge-lifecycle: trial");
  });

  it("first successful task outcome flips trial to active (telemetry + SKILL.md)", async () => {
    await writeStagedSkill(stateDir, "flip-skill", validSkill("flip-skill"));
    await promoteStagedSkill({ name: "flip-skill", env: env() });
    await recordSkillUsage({ name: "flip-skill", poolSize: 1, env: env() });

    const stamped = await recordSkillUsageOutcome({
      name: "flip-skill",
      taskSucceeded: true,
      env: env(),
    });
    expect(stamped?.lifecycle).toBe("active");

    const entry = await readTelemetry({ name: "flip-skill", env: env() });
    expect(entry?.lifecycle).toBe("active");

    const promotedSkillMd = path.join(
      resolveSkillForgePromotedSkillDir({ name: "flip-skill", env: env() }),
      "SKILL.md",
    );
    const content = await fsp.readFile(promotedSkillMd, "utf8");
    expect(content).toContain("forge-lifecycle: active");
  });

  it("advanceSkillLifecycle walks trial→active→stable and no-ops at stable", async () => {
    await writeStagedSkill(stateDir, "walk-skill", validSkill("walk-skill"));
    await promoteStagedSkill({ name: "walk-skill", env: env() });

    const first = await advanceSkillLifecycle({ name: "walk-skill", env: env() });
    expect(first).toMatchObject({ status: "advanced", from: "trial", to: "active" });
    const second = await advanceSkillLifecycle({ name: "walk-skill", env: env() });
    expect(second).toMatchObject({ status: "advanced", from: "active", to: "stable" });
    const third = await advanceSkillLifecycle({ name: "walk-skill", env: env() });
    expect(third).toMatchObject({ status: "noop", lifecycle: "stable" });

    const content = await fsp.readFile(
      path.join(resolveSkillForgePromotedSkillDir({ name: "walk-skill", env: env() }), "SKILL.md"),
      "utf8",
    );
    expect(content).toContain("forge-lifecycle: stable");
  });

  it("advanceSkillLifecycle rejects skills with no promoted telemetry entry", async () => {
    const result = await advanceSkillLifecycle({ name: "ghost-skill", env: env() });
    expect(result).toMatchObject({ status: "rejected" });
  });

  it("demotion stamps retired in telemetry and the retired SKILL.md", async () => {
    const promotedDir = resolveSkillForgePromotedSkillDir({ name: "rip2", env: env() });
    await fsp.mkdir(promotedDir, { recursive: true });
    await fsp.writeFile(path.join(promotedDir, "SKILL.md"), validSkill("rip2"), "utf8");
    await recordSkillPromotion({ name: "rip2", env: env() });

    const { retiredDir } = await demoteSkill({
      name: "rip2",
      reason: "no longer relevant",
      env: env(),
    });
    const entry = await readTelemetry({ name: "rip2", env: env() });
    expect(entry?.lifecycle).toBe("retired");
    const content = await fsp.readFile(path.join(retiredDir, "SKILL.md"), "utf8");
    expect(content).toContain("forge-lifecycle: retired");
  });
});
