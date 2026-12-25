import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  extractApplicabilityField,
  parseSkillApplicability,
  processApplicabilityContext,
  readSkillApplicabilityFromContent,
  skillApplicabilityHolds,
  stampSkillApplicabilityInFrontmatter,
  versionGte,
  type ApplicabilityTerm,
} from "./applicability.js";

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = mkdtempSync(path.join(os.tmpdir(), "skill-forge-applicability-"));
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

const ctx = (overrides: Partial<Parameters<typeof skillApplicabilityHolds>[1]> = {}) => ({
  env: { NODE_ENV: "production", DEPLOY: "huey" },
  toolVersions: { node: "26.4.0", bun: "1.4.5" },
  repoRoot: tmpRoot,
  ...overrides,
});

describe("parseSkillApplicability", () => {
  it("parses each term family", () => {
    const terms = parseSkillApplicability(
      "env.NODE_ENV=production & tool.node>=22 & repo.file=package.json",
    );
    expect(terms).toEqual([
      { family: "env", key: "NODE_ENV", op: "=", value: "production" },
      { family: "tool", key: "node", op: ">=", value: "22" },
      { family: "repo", key: "file", op: "=", value: "package.json" },
    ] satisfies ApplicabilityTerm[]);
  });

  it("treats empty/whitespace input as absent (allow)", () => {
    expect(parseSkillApplicability(undefined)).toBeUndefined();
    expect(parseSkillApplicability("   ")).toBeUndefined();
  });

  it("rejects malformed terms wholesale (fail-open on the field)", () => {
    expect(parseSkillApplicability("env.NODE_ENV")).toBeUndefined();
    expect(parseSkillApplicability("env.=production")).toBeUndefined();
    expect(parseSkillApplicability("tool.node>=twenty")).toBeUndefined();
    expect(parseSkillApplicability("node>=22")).toBeUndefined();
    expect(parseSkillApplicability("skill.name=anything")).toBeUndefined();
    expect(parseSkillApplicability("env.NODE_ENV=pro duction")).toBeUndefined();
    expect(parseSkillApplicability("env.NODE_ENV=production & ")).toBeUndefined();
  });

  it("rejects repo traversal and absolute paths", () => {
    expect(parseSkillApplicability("repo.file=../../etc/passwd")).toBeUndefined();
    expect(parseSkillApplicability("repo.file=/etc/passwd")).toBeUndefined();
    expect(parseSkillApplicability("repo.dir=package.json")).toBeUndefined();
  });

  it("allows gte version floors with minor/patch segments", () => {
    expect(parseSkillApplicability("tool.node>=22.1.3")).toEqual([
      { family: "tool", key: "node", op: ">=", value: "22.1.3" },
    ]);
  });
});

describe("versionGte", () => {
  it("compares numeric segments left to right", () => {
    expect(versionGte("26.4.0", "22")).toBe(true);
    expect(versionGte("22.9.9", "23")).toBe(false);
    expect(versionGte("22.1.3", "22.1.3")).toBe(true);
    expect(versionGte("22.1", "22.1.0")).toBe(true);
  });

  it("fails closed when the running version is unknown", () => {
    expect(versionGte(undefined, "22")).toBe(false);
  });
});

describe("skillApplicabilityHolds", () => {
  it("allows when the predicate is absent", () => {
    expect(skillApplicabilityHolds(undefined, ctx())).toBe(true);
  });

  it("holds when every term matches", () => {
    const terms = parseSkillApplicability("env.NODE_ENV=production & tool.node>=22");
    expect(skillApplicabilityHolds(terms, ctx())).toBe(true);
  });

  it("fails on an env mismatch (case-sensitive equals)", () => {
    const terms = parseSkillApplicability("env.NODE_ENV=Production");
    expect(skillApplicabilityHolds(terms, ctx())).toBe(false);
  });

  it("fails on a missing env var", () => {
    const terms = parseSkillApplicability("env.MISSING=x");
    expect(skillApplicabilityHolds(terms, ctx())).toBe(false);
  });

  it("fails on a tool version below the floor", () => {
    const terms = parseSkillApplicability("tool.bun>=99");
    expect(skillApplicabilityHolds(terms, ctx())).toBe(false);
  });

  it("fails on a missing tool version", () => {
    const terms = parseSkillApplicability("tool.deno>=1");
    expect(skillApplicabilityHolds(terms, ctx())).toBe(false);
  });

  it("holds for an existing repo file, fails for a missing one", () => {
    writeFileSync(path.join(tmpRoot, "package.json"), "{}\n");
    const holds = parseSkillApplicability("repo.file=package.json");
    const misses = parseSkillApplicability("repo.file=pnpm-lock.yaml");
    expect(skillApplicabilityHolds(holds, ctx())).toBe(true);
    expect(skillApplicabilityHolds(misses, ctx())).toBe(false);
  });

  it("fails repo terms when no root is available", () => {
    const terms = parseSkillApplicability("repo.file=package.json");
    expect(skillApplicabilityHolds(terms, ctx({ repoRoot: undefined }))).toBe(false);
  });
});

describe("frontmatter extract/stamp", () => {
  it("round-trips through a SKILL.md body", () => {
    const original = "---\nname: forge-recover-x\ndescription: test\n---\n\nDo things.";
    const stamped = stampSkillApplicabilityInFrontmatter(
      original,
      "env.NODE_ENV=production & tool.node>=22",
    );
    expect(extractApplicabilityField(stamped)).toBe("env.NODE_ENV=production & tool.node>=22");
    expect(readSkillApplicabilityFromContent(stamped)).toHaveLength(2);
    // Idempotent replace, not append.
    const restamped = stampSkillApplicabilityInFrontmatter(stamped, "env.DEPLOY=huey");
    expect(extractApplicabilityField(restamped)).toBe("env.DEPLOY=huey");
    expect(restamped).toBe(stamped.replace(/applicability: .*/, "applicability: env.DEPLOY=huey"));
  });

  it("adds a frontmatter block when none exists", () => {
    const stamped = stampSkillApplicabilityInFrontmatter("Just prose.", "env.NODE_ENV=production");
    expect(stamped.startsWith("---\n")).toBe(true);
    expect(readSkillApplicabilityFromContent(stamped)).toHaveLength(1);
  });

  it("refuses to stamp an unparseable predicate", () => {
    const original = "---\nname: x\n---\nbody";
    expect(stampSkillApplicabilityInFrontmatter(original, "nonsense =>")).toBe(original);
  });

  it("treats a body without the field as absent", () => {
    expect(readSkillApplicabilityFromContent("---\nname: x\n---\nbody")).toBeUndefined();
    expect(readSkillApplicabilityFromContent("no frontmatter at all")).toBeUndefined();
  });
});

describe("processApplicabilityContext", () => {
  it("exposes env, node/bun versions, and the cwd root", () => {
    const context = processApplicabilityContext(
      { NODE_ENV: "test" },
      { node: "26.4.0", bun: "1.4.5" } as NodeJS.ProcessVersions,
      "/tmp",
    );
    expect(context.env.NODE_ENV).toBe("test");
    expect(context.toolVersions.node).toBe("26.4.0");
    expect(context.toolVersions.bun).toBe("1.4.5");
    expect(context.repoRoot).toBe("/tmp");
  });

  it("omits bun when the runtime has none", () => {
    const context = processApplicabilityContext(
      {},
      { node: "26.4.0" } as unknown as NodeJS.ProcessVersions,
      "/tmp",
    );
    expect(context.toolVersions.bun).toBeUndefined();
  });
});
