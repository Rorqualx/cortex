// Constraint-fidelity tests (QW-3, 2026-12-13): verbatim constraint-line
// extraction, the removed-and-not-re-added blocking condition, and the
// staged-vs-promoted diff judge with its sidecar.
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CONSTRAINT_FIDELITY_SIDECAR,
  extractConstraintLines,
  findMissingConstraintLines,
  isConstraintLine,
  judgeConstraintFidelity,
  writeConstraintFidelitySidecar,
} from "./constraint-fidelity.js";

describe("isConstraintLine", () => {
  it("matches constraint opener keywords, case-insensitively", () => {
    for (const line of [
      "Never open PRs.",
      "never open PRs.",
      "Always run tests before asking to verify.",
      "Do not edit source files.",
      "don't use third-party launchers.",
      "MUST be deterministic.",
    ]) {
      expect(isConstraintLine(line)).toBe(true);
    }
  });

  it("strips list markers before matching", () => {
    expect(isConstraintLine("- Never X")).toBe(true);
    expect(isConstraintLine("* Always Y")).toBe(true);
    expect(isConstraintLine("3. Must Z")).toBe(true);
  });

  it("rejects ordinary prose and the opener words mid-sentence", () => {
    for (const line of [
      "Read the file before editing.",
      "We must be careful here, but this is not a constraint line.",
      "",
      "## Workflow",
      "Neverland is a place.", // opener prefix must be a whole word
    ]) {
      expect(isConstraintLine(line)).toBe(false);
    }
  });
});

describe("extractConstraintLines", () => {
  it("collects constraint-opener lines anywhere in the body, deduped, in order", () => {
    const body = [
      "# Skill",
      "",
      "Always run scoped tests.",
      "Read the config first.",
      "Always run scoped tests.", // duplicate — deduped
      "Never push to main directly.",
      "",
      "## Workflow",
      "",
      "1. Step one",
    ].join("\n");
    expect(extractConstraintLines(body)).toEqual([
      "Always run scoped tests.",
      "Never push to main directly.",
    ]);
  });

  it("treats every non-blank line of Constraints/Rules sections as constraint content", () => {
    const body = [
      "# Skill",
      "",
      "## Constraints",
      "",
      "- trash over rm",
      "- Only edit Merged_Staff.xlsx",
      "",
      "## Rules",
      "",
      "Verify before assuming something is untested.",
      "",
      "## Workflow",
      "",
      "Ordinary workflow prose is not a constraint.",
    ].join("\n");
    expect(extractConstraintLines(body)).toEqual([
      "trash over rm",
      "Only edit Merged_Staff.xlsx",
      "Verify before assuming something is untested.",
    ]);
  });
});

describe("findMissingConstraintLines", () => {
  it("flags a removed line that was not re-added anywhere", () => {
    const previous = "## Constraints\n\n- Never open PRs (push to main).\n- Always run tests.\n";
    const next = "## Constraints\n\n- Always run tests.\n";
    expect(findMissingConstraintLines(previous, next)).toEqual(["Never open PRs (push to main)."]);
  });

  it("passes when the constraint is re-added elsewhere (moved out of its section)", () => {
    const previous = "## Constraints\n\n- Never open PRs (push to main).\n";
    const next = "## Workflow\n\nNever open PRs (push to main). — still enforced in prose.\n";
    // Re-added as an ordinary prose line: counts as present.
    expect(findMissingConstraintLines(previous, next)).toEqual([]);
  });

  it("passes when the line survives with a different list marker", () => {
    const previous = "## Constraints\n\n* Never open PRs (push to main).\n";
    const next = "## Constraints\n\n- Never open PRs (push to main).\n";
    expect(findMissingConstraintLines(previous, next)).toEqual([]);
  });

  it("flags a reworded constraint whose original line vanished (v1 verbatim semantics)", () => {
    const previous = "## Constraints\n\n- trash > rm (recoverable beats gone forever).\n";
    const next = "## Constraints\n\n- Prefer recoverable deletion over permanent removal.\n";
    expect(findMissingConstraintLines(previous, next)).toEqual([
      "trash > rm (recoverable beats gone forever).",
    ]);
  });

  it("returns empty when the candidate adds constraints", () => {
    const previous = "## Constraints\n\n- Always run tests.\n";
    const next = "## Constraints\n\n- Always run tests.\n- Never open PRs.\n";
    expect(findMissingConstraintLines(previous, next)).toEqual([]);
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

  const stagedDir = () => path.join(dir, "staged", "skill");
  const promotedDir = () => path.join(dir, "promoted", "skill");

  async function writeSkillMd(dirPath: string, body: string): Promise<void> {
    await fsp.mkdir(dirPath, { recursive: true });
    await fsp.writeFile(path.join(dirPath, "SKILL.md"), body, "utf8");
  }

  it("blocks when the staged candidate dropped a promoted constraint line", async () => {
    await writeSkillMd(
      promotedDir(),
      "## Constraints\n\n- Never open PRs (push to main).\n- Always run tests.\n",
    );
    await writeSkillMd(stagedDir(), "## Constraints\n\n- Always run tests.\n");
    const outcome = await judgeConstraintFidelity({
      stagedDir: stagedDir(),
      promotedDir: promotedDir(),
    });
    expect(outcome.status).toBe("blocked");
    if (outcome.status !== "blocked") throw new Error("unreachable");
    expect(outcome.missing).toEqual(["Never open PRs (push to main)."]);
  });

  it("passes when every promoted constraint survives the candidate", async () => {
    await writeSkillMd(promotedDir(), "## Constraints\n\n- Always run tests.\n");
    await writeSkillMd(
      stagedDir(),
      "## Workflow\n\nAlways run tests.\n\n## Constraints\n\n- Never open PRs.\n",
    );
    const outcome = await judgeConstraintFidelity({
      stagedDir: stagedDir(),
      promotedDir: promotedDir(),
    });
    expect(outcome).toMatchObject({ status: "pass", missing: [] });
  });

  it("skips new skills with no prior promoted version", async () => {
    await writeSkillMd(stagedDir(), "## Constraints\n\n- Always run tests.\n");
    const outcome = await judgeConstraintFidelity({
      stagedDir: stagedDir(),
      promotedDir: promotedDir(),
    });
    expect(outcome.status).toBe("skipped");
    if (outcome.status !== "skipped") throw new Error("unreachable");
    expect(outcome.reason).toContain("no prior promoted version");
  });

  it("skips (fail-open) when the staged SKILL.md itself is missing", async () => {
    await fsp.mkdir(promotedDir(), { recursive: true });
    await fsp.writeFile(path.join(promotedDir(), "SKILL.md"), "Never X.\n", "utf8");
    const outcome = await judgeConstraintFidelity({
      stagedDir: stagedDir(),
      promotedDir: promotedDir(),
    });
    expect(outcome.status).toBe("skipped");
  });
});

describe("writeConstraintFidelitySidecar", () => {
  it("records the pass verdict next to the skill (best-effort)", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-cf-sidecar-"));
    try {
      const at = new Date("2026-12-13T06:00:00.000Z").toISOString();
      await writeConstraintFidelitySidecar(dir, { status: "pass", at, missing: [] });
      const raw = await fsp.readFile(path.join(dir, CONSTRAINT_FIDELITY_SIDECAR), "utf8");
      expect(JSON.parse(raw)).toEqual({ at, gate: "constraint-fidelity", verdict: "pass" });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
