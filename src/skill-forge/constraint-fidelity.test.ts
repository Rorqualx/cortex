import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  extractConstraintLines,
  findDroppedConstraintLines,
  judgeConstraintFidelity,
  writeConstraintFidelitySidecar,
} from "./constraint-fidelity.js";

describe("extractConstraintLines", () => {
  it("captures leading imperative-keyword lines, case-insensitively", () => {
    const body = [
      "Never run destructive commands without asking.",
      "always prefer trash over rm.",
      "MUST verify before pushing.",
      "Ordinary prose stays out of the constraint set.",
      "You must also mention constraints mid-sentence — not captured.",
    ].join("\n");
    expect(extractConstraintLines(body)).toEqual([
      "Never run destructive commands without asking.",
      "always prefer trash over rm.",
      "MUST verify before pushing.",
    ]);
  });

  it("captures every content line of Constraints/Rules sections", () => {
    const body = [
      "## Overview",
      "Ordinary prose.",
      "",
      "## Constraints",
      "- trash > rm",
      "Ask before external actions.",
      "",
      "## Rules",
      "1. Read before editing.",
      "",
      "## Workflow",
      "Steps go here.",
    ].join("\n");
    expect(extractConstraintLines(body)).toEqual([
      "- trash > rm",
      "Ask before external actions.",
      "1. Read before editing.",
    ]);
  });

  it("line identity is verbatim and case-sensitive (v1 policy)", () => {
    expect(extractConstraintLines("Never X\nnever X")).toEqual(["Never X", "never X"]);
  });

  it("returns an empty list for constraint-free text", () => {
    expect(extractConstraintLines("# Title\n\nJust prose and workflow steps.")).toEqual([]);
  });
});

describe("findDroppedConstraintLines", () => {
  it("flags constraint lines absent from the target", () => {
    const source = "## Constraints\n\n- trash > rm\n- always verify first\n";
    const target = "## Constraints\n\n- trash > rm\n";
    expect(findDroppedConstraintLines(source, target)).toEqual(["- always verify first"]);
  });

  it("passes when the line was re-added anywhere (not just its old section)", () => {
    const source = "## Constraints\n\n- trash > rm\n";
    const target = "## Notes\n\n- trash > rm\n";
    expect(findDroppedConstraintLines(source, target)).toEqual([]);
  });

  it("flags reworded constraints (verbatim-only v1 matching)", () => {
    const source = "Never open PRs on Mugiwara-Kaizoku.";
    const target = "Don't open PRs on Mugiwara-Kaizoku — push to main instead.";
    expect(findDroppedConstraintLines(source, target)).toEqual([
      "Never open PRs on Mugiwara-Kaizoku.",
    ]);
  });

  it("returns empty when the source carries no constraints", () => {
    expect(findDroppedConstraintLines("Just prose.", "Different prose.")).toEqual([]);
  });
});

describe("judgeConstraintFidelity", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-cf-"));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  async function writeSkillMd(sub: string, body: string): Promise<string> {
    const skillDir = path.join(dir, sub);
    await fsp.mkdir(skillDir, { recursive: true });
    await fsp.writeFile(path.join(skillDir, "SKILL.md"), body, "utf8");
    return skillDir;
  }

  it("skips when the staged SKILL.md is unreadable", async () => {
    const stagedDir = path.join(dir, "staged-missing");
    const promotedDir = await writeSkillMd("promoted", "Never X\n");
    const outcome = await judgeConstraintFidelity({ stagedDir, promotedDir });
    expect(outcome).toEqual({ status: "skipped", reason: "staged SKILL.md unreadable" });
  });

  it("skips for new skills (no currently promoted version)", async () => {
    const stagedDir = await writeSkillMd("staged", "Never X\n");
    const outcome = await judgeConstraintFidelity({
      stagedDir,
      promotedDir: path.join(dir, "no-such-promoted"),
    });
    expect(outcome).toEqual({
      status: "skipped",
      reason: "no currently promoted version to diff against",
    });
  });

  it("runs and reports dropped constraints against the promoted version", async () => {
    const promotedDir = await writeSkillMd("promoted", "## Rules\n\n- trash > rm\n");
    const stagedDir = await writeSkillMd("staged", "## Rules\n\n");
    const now = new Date("2026-12-13T06:45:00.000Z");
    const outcome = await judgeConstraintFidelity({ stagedDir, promotedDir, now });
    expect(outcome).toEqual({
      status: "ran",
      droppedConstraints: ["- trash > rm"],
      checkedAt: "2026-12-13T06:45:00.000Z",
    });
  });

  it("runs clean when every promoted constraint survives", async () => {
    const promotedDir = await writeSkillMd("promoted", "Never X\nAlways Y\n");
    const stagedDir = await writeSkillMd("staged", "Always Y\n\nNew body text.\n\nNever X\n");
    const outcome = await judgeConstraintFidelity({ stagedDir, promotedDir });
    expect(outcome).toEqual({
      status: "ran",
      droppedConstraints: [],
      checkedAt: expect.any(String),
    });
  });
});

describe("writeConstraintFidelitySidecar", () => {
  it("writes constraint-fidelity.json with the outcome and mode", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-cf-sidecar-"));
    try {
      const outcome = {
        status: "ran" as const,
        droppedConstraints: ["- trash > rm"],
        checkedAt: "2026-12-13T06:45:00.000Z",
      };
      await writeConstraintFidelitySidecar(dir, outcome, "blocking");
      const raw = await fsp.readFile(path.join(dir, "constraint-fidelity.json"), "utf8");
      expect(JSON.parse(raw)).toEqual({ ...outcome, mode: "blocking" });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
