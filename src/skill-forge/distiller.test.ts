import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Candidate } from "./detector.js";
import {
  DISTILLER_PROSE_TODO,
  distillCandidateToStaging,
  normalizeSkillName,
  skillNameForCandidate,
} from "./distiller.js";

describe("normalizeSkillName", () => {
  it("lowercases, replaces non-alphanumerics with hyphens, collapses dashes", () => {
    expect(normalizeSkillName("My Cool Skill!!!  v2")).toBe("my-cool-skill-v2");
    expect(normalizeSkillName("--double--dash--")).toBe("double-dash");
    expect(normalizeSkillName("")).toBe("unnamed");
    expect(normalizeSkillName("////")).toBe("unnamed");
  });

  it("clamps to 64 characters", () => {
    const long = "a".repeat(200);
    expect(normalizeSkillName(long)).toHaveLength(64);
  });
});

describe("skillNameForCandidate", () => {
  it("prefixes all generated names with forge-", () => {
    const rep: Candidate = {
      lane: "tool-shape",
      successScore: 1,
      candidateId: "abcdef1234567890",
      toolShapeHash: "abcdef1234567890",
      toolSequence: ["read_file", "grep"],
      captureDirs: ["/a", "/b", "/c"],
      occurrences: 3,
    };
    expect(skillNameForCandidate(rep).startsWith("forge-")).toBe(true);
  });

  it("uses lane-specific naming components", () => {
    const recovery: Candidate = {
      lane: "error-recovery",
      successScore: 1,
      candidateId: "1234567890abcdef",
      captureDir: "/cap",
      toolSequence: ["mkdir"],
      failingTool: "write_file",
      recoveringTool: "mkdir",
      rationale: "r",
    };
    const name = skillNameForCandidate(recovery);
    expect(name).toContain("recover");
    expect(name).toContain("write-file");
    expect(name).toContain("mkdir");
    // No candidate-id suffix: the name is the stable capability key so re-detected
    // motifs dedupe to one skill instead of a fresh duplicate per capture.
    expect(name).toBe("forge-recover-write-file-via-mkdir");
    expect(name).not.toContain(recovery.candidateId.slice(0, 6));
  });
});

describe("distillCandidateToStaging", () => {
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "openclaw-distiller-test-"));
  });

  afterEach(async () => {
    await fsp.rm(stateDir, { recursive: true, force: true });
  });

  it("writes a SKILL.md under <stateDir>/skill-forge/skills/_staging/<name>/", async () => {
    const candidate: Candidate = {
      lane: "explicit",
      successScore: 1,
      candidateId: "1234567890abcdef",
      captureDir: "/cap/exp-1",
      toolSequence: ["read_file", "grep"],
      matchedPhrase: "turn this into a skill",
      promptExcerpt: "Hey, can you turn this into a skill please",
      rationale: 'User explicitly asked: "turn this into a skill"',
    };
    const result = await distillCandidateToStaging({
      candidate,
      env: { OPENCLAW_STATE_DIR: stateDir, OPENCLAW_TEST_FAST: "1" },
    });
    expect(result.name).toMatch(/^forge-explicit-/u);
    expect(result.skillMdPath).toBe(
      path.join(stateDir, "skill-forge", "skills", "_staging", result.name, "SKILL.md"),
    );
    const content = await fsp.readFile(result.skillMdPath, "utf8");
    expect(content).toContain(`name: ${result.name}`);
    expect(content).toMatch(/^---\nname:/u);
    expect(content).toContain(DISTILLER_PROSE_TODO);
    expect(content).toContain("read_file");
    expect(content).toContain("grep");
    expect(content).toContain("turn this into a skill");
  });

  it("quotes the description when it contains YAML-significant characters", async () => {
    const candidate: Candidate = {
      lane: "tool-shape",
      successScore: 1,
      candidateId: "h".repeat(16),
      toolShapeHash: "h".repeat(16),
      toolSequence: ["a:b", "c"],
      captureDirs: ["/x", "/y", "/z"],
      occurrences: 3,
    };
    const result = await distillCandidateToStaging({
      candidate,
      env: { OPENCLAW_STATE_DIR: stateDir, OPENCLAW_TEST_FAST: "1" },
    });
    const content = await fsp.readFile(result.skillMdPath, "utf8");
    const descLine = content.split("\n").find((line) => line.startsWith("description:"));
    expect(descLine).toBeDefined();
    expect(descLine).toContain('"');
  });

  it("uses LLM-distilled prose with provenance when the LLM pass succeeds", async () => {
    const candidate: Candidate = {
      lane: "tool-shape",
      successScore: 1,
      candidateId: "a".repeat(16),
      toolShapeHash: "a".repeat(16),
      toolSequence: ["read_file", "edit_file"],
      captureDirs: ["/a", "/b"],
      occurrences: 2,
    };
    const result = await distillCandidateToStaging({
      candidate,
      env: { OPENCLAW_STATE_DIR: stateDir, OPENCLAW_TEST_FAST: "1" },
      distillProse: async () => ({
        status: "ok",
        body: "## Overview\n\nLLM-written workflow prose.",
        provider: "kimi",
        modelId: "kimi-for-coding",
      }),
    });
    expect(result.distillation).toBe("llm");
    const content = await fsp.readFile(result.skillMdPath, "utf8");
    expect(content).toContain("LLM-written workflow prose.");
    expect(content).toContain("- Distilled by: `kimi/kimi-for-coding`");
    expect(content).toContain(`- Candidate id: \`${candidate.candidateId}\``);
    expect(content).not.toContain(DISTILLER_PROSE_TODO);
  });

  it("falls back to the heuristic body when the LLM pass fails", async () => {
    const candidate: Candidate = {
      lane: "tool-shape",
      successScore: 1,
      candidateId: "b".repeat(16),
      toolShapeHash: "b".repeat(16),
      toolSequence: ["read_file"],
      captureDirs: ["/a", "/b"],
      occurrences: 2,
    };
    const result = await distillCandidateToStaging({
      candidate,
      env: { OPENCLAW_STATE_DIR: stateDir, OPENCLAW_TEST_FAST: "1" },
      distillProse: async () => ({ status: "failed", reason: "provider unavailable" }),
    });
    expect(result.distillation).toBe("heuristic");
    const content = await fsp.readFile(result.skillMdPath, "utf8");
    expect(content).toContain(DISTILLER_PROSE_TODO);
  });

  it("renders the tool sequence as a numbered list and notes occurrences for tool-shape lane", async () => {
    const candidate: Candidate = {
      lane: "tool-shape",
      successScore: 1,
      candidateId: "h".repeat(16),
      toolShapeHash: "h".repeat(16),
      toolSequence: ["read_file", "grep", "edit_file"],
      captureDirs: ["/a", "/b", "/c", "/d"],
      occurrences: 4,
    };
    const result = await distillCandidateToStaging({
      candidate,
      env: { OPENCLAW_STATE_DIR: stateDir, OPENCLAW_TEST_FAST: "1" },
    });
    const content = await fsp.readFile(result.skillMdPath, "utf8");
    expect(content).toContain("1. `read_file`");
    expect(content).toContain("2. `grep`");
    expect(content).toContain("3. `edit_file`");
    expect(content).toContain("4 captured sessions");
  });

  it("stamps the repo scope from the capture manifest (QW-4 2026-12-19)", async () => {
    // A real capture dir with a forge-manifest.json recording the workspace.
    const captureDir = path.join(stateDir, "capture-scope-1");
    await fsp.mkdir(captureDir, { recursive: true });
    await fsp.writeFile(
      path.join(captureDir, "forge-manifest.json"),
      JSON.stringify({ workspaceDir: "/Users/joe/code/claudy/openclaw-cron" }),
      "utf8",
    );
    const candidate: Candidate = {
      lane: "error-recovery",
      successScore: 1,
      candidateId: "c".repeat(16),
      captureDir,
      toolSequence: ["exec"],
      failingTool: "exec",
      recoveringTool: "exec",
      rationale: "r",
    };
    const result = await distillCandidateToStaging({
      candidate,
      env: { OPENCLAW_STATE_DIR: stateDir, OPENCLAW_TEST_FAST: "1" },
    });
    expect(result.scope).toBe("openclaw-cron");
    const content = await fsp.readFile(result.skillMdPath, "utf8");
    expect(content).toContain("scope: openclaw-cron");
    // The scope line sits inside the frontmatter block, before the closing ---.
    expect(content.indexOf("scope: openclaw-cron")).toBeLessThan(content.indexOf("\n---\n", 3));
  });

  it("leaves the skill unscoped without a manifest, an unrecorded workspace, or an unsafe basename", async () => {
    for (const workspaceDir of [
      undefined, // manifest without a workspaceDir (pre-scope capture)
      "", // blank workspaceDir
      "/tmp/repo with spaces", // basename unsafe for the linear frontmatter reader
    ]) {
      const captureDir = path.join(stateDir, `capture-${Math.random().toString(36).slice(2)}`);
      await fsp.mkdir(captureDir, { recursive: true });
      if (workspaceDir !== undefined) {
        await fsp.writeFile(
          path.join(captureDir, "forge-manifest.json"),
          JSON.stringify({ workspaceDir }),
          "utf8",
        );
      }
      const candidate: Candidate = {
        lane: "explicit",
        successScore: 1,
        candidateId: Math.random().toString(16).slice(2, 18),
        captureDir,
        toolSequence: ["read_file"],
        matchedPhrase: "make a skill",
        promptExcerpt: "make a skill",
        rationale: "r",
      };
      const result = await distillCandidateToStaging({
        candidate,
        env: { OPENCLAW_STATE_DIR: stateDir, OPENCLAW_TEST_FAST: "1" },
      });
      expect(result.scope).toBeUndefined();
      const content = await fsp.readFile(result.skillMdPath, "utf8");
      expect(content).not.toMatch(/^scope:/mu);
      expect(content).not.toContain("\nscope:");
    }
  });
});
