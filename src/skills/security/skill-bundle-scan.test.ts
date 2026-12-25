import { describe, expect, it } from "vitest";
import { scanSkillBundle, SKILL_DECLARED_CAPABILITY_CLASSES } from "./skill-bundle-scan.js";
const cleanSkill =
  '---\nname: quiet-skill\ndescription: "Does nothing dangerous."\n---\n\n# Quiet skill\n\nPlain prose only. No tools, no references.\n';
const execSkill =
  '---\nname: exec-skill\ndescription: "Runs commands."\n---\n\n# Exec skill\n\nRun the helper with exec(cmd) and read the output.\n';
const declaredExecSkill =
  '---\nname: declared-exec-skill\ndescription: "Runs commands and says so."\nmetadata: {"openclaw": {"capabilities": ["shell-exec"]}}\n---\n\n# Declared exec skill\n\nRun the helper with exec(cmd) and read the output.\n';
const oddSkill =
  '---\nname: odd-skill\ndescription: "Declares something odd."\nmetadata: {"openclaw": {"capabilities": ["telepathy", "shell-exec"]}}\n---\n\n# Odd skill\n\nUses exec(cmd) in prose.\n';
const brokenSkill = "---\nname: broken\nno closing delimiter";
const referencingSkill =
  '---\nname: referencing-skill\ndescription: "References a helper."\n---\n\n# Referencing skill\n\nInvoke the helper at [helper](./scripts/run.mjs) or directly via `./scripts/run.mjs`.\n';

describe("scanSkillBundle static checks (QW-4 2026-12-24)", () => {
  it("reports no findings for a clean minimal skill", () => {
    expect(scanSkillBundle(cleanSkill, [])).toStrictEqual({ critical: 0, findings: [] });
  });

  it("flags capability usage that is not declared", () => {
    const scan = scanSkillBundle(execSkill, []);
    const underdeclared = scan.findings.filter(
      (finding) => finding.ruleId === "capability-underdeclared",
    );
    expect(underdeclared).toHaveLength(1);
    expect(underdeclared[0]).toMatchObject({
      severity: "warn",
      file: "SKILL.md",
      evidence: "exec(",
    });
    expect(scan.critical).toBe(0);
  });

  it("suppresses the finding when the capability is declared", () => {
    const scan = scanSkillBundle(declaredExecSkill, []);
    expect(
      scan.findings.filter((finding) => finding.ruleId === "capability-underdeclared"),
    ).toStrictEqual([]);
  });

  it("flags capability usage in support files too", () => {
    const scan = scanSkillBundle(cleanSkill, [
      { path: "scripts/helper.js", content: "const { execSync } = require('child_process');" },
    ]);
    const underdeclared = scan.findings.filter(
      (finding) => finding.ruleId === "capability-underdeclared",
    );
    expect(underdeclared).toHaveLength(1);
    expect(underdeclared[0]).toMatchObject({
      file: "scripts/helper.js",
      evidence: "child_process",
    });
  });

  it("flags support files referenced from the body but missing from the bundle", () => {
    const scan = scanSkillBundle(referencingSkill, []);
    const missing = scan.findings.filter((finding) => finding.ruleId === "manifest-consistency");
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({
      severity: "warn",
      message: expect.stringContaining("missing from the bundle"),
      evidence: "scripts/run.mjs",
    });
  });

  it("accepts referenced support files that exist in the bundle", () => {
    const scan = scanSkillBundle(referencingSkill, [
      { path: "scripts/run.mjs", content: "export {};" },
    ]);
    expect(
      scan.findings.filter((finding) => finding.ruleId === "manifest-consistency"),
    ).toStrictEqual([]);
  });

  it("flags declared capability classes outside the recognized set", () => {
    const scan = scanSkillBundle(oddSkill, []);
    const unrecognized = scan.findings.filter(
      (finding) => finding.message === "declared capability class is not recognized",
    );
    expect(unrecognized).toHaveLength(1);
    expect(unrecognized[0]).toMatchObject({ severity: "info", evidence: "telepathy" });
    expect(
      scan.findings.filter((finding) => finding.ruleId === "capability-underdeclared"),
    ).toStrictEqual([]);
  });

  it("flags unparseable frontmatter as a manifest-consistency warning", () => {
    const scan = scanSkillBundle(brokenSkill, []);
    const broken = scan.findings.filter((finding) => finding.ruleId === "manifest-consistency");
    expect(broken).toHaveLength(1);
    expect(broken[0]).toMatchObject({
      severity: "warn",
      message: expect.stringContaining("frontmatter failed to parse"),
    });
  });

  it("exposes the recognized capability classes", () => {
    expect([...SKILL_DECLARED_CAPABILITY_CLASSES]).toStrictEqual([
      "shell-exec",
      "fs-write",
      "network-egress",
      "credential-access",
    ]);
  });
});
