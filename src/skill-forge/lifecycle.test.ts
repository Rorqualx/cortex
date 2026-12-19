import { describe, expect, it } from "vitest";
import {
  SKILL_SCOPE_FIELD,
  SKILL_LIFECYCLE_FIELD,
  extractFrontmatterField,
  isAutoInvocableLifecycle,
  matchesSkillScope,
  parseSkillLifecycle,
  readSkillScopeFromContent,
  readSkillLifecycleFromContent,
  stampSkillLifecycleInFrontmatter,
} from "./lifecycle.js";

const BASE = `---\nname: forge-recover-exec-via-read\ndescription: Recover from exec failures\n---\n\nBody prose.\n`;

describe("skill lifecycle helpers", () => {
  it("backfills absent/invalid lifecycle markers to active", () => {
    expect(parseSkillLifecycle(undefined)).toBe("active");
    expect(parseSkillLifecycle("")).toBe("active");
    expect(parseSkillLifecycle("bogus")).toBe("active");
    expect(parseSkillLifecycle("  Trial ")).toBe("trial");
    expect(parseSkillLifecycle("active")).toBe("active");
    expect(parseSkillLifecycle("stable")).toBe("stable");
    expect(parseSkillLifecycle("retired")).toBe("retired");
  });

  it("reads the lifecycle from frontmatter content, defaulting to active", () => {
    expect(readSkillLifecycleFromContent(BASE)).toBe("active");
    expect(readSkillLifecycleFromContent("no frontmatter at all")).toBe("active");
    const stamped = stampSkillLifecycleInFrontmatter(BASE, "trial");
    expect(readSkillLifecycleFromContent(stamped)).toBe("trial");
  });

  it("extracts arbitrary frontmatter fields linearly", () => {
    expect(extractFrontmatterField(BASE, "name")).toBe("forge-recover-exec-via-read");
    expect(extractFrontmatterField(BASE, "missing")).toBeUndefined();
  });

  it("stamps and replaces the lifecycle line idempotently", () => {
    const once = stampSkillLifecycleInFrontmatter(BASE, "trial");
    expect(once).toContain(`${SKILL_LIFECYCLE_FIELD}: trial`);
    const twice = stampSkillLifecycleInFrontmatter(once, "active");
    expect(twice).not.toContain(`${SKILL_LIFECYCLE_FIELD}: trial`);
    expect(twice).toContain(`${SKILL_LIFECYCLE_FIELD}: active`);
    // Round-tripping back to trial keeps exactly one lifecycle line.
    const thrice = stampSkillLifecycleInFrontmatter(twice, "trial");
    expect(thrice.match(new RegExp(SKILL_LIFECYCLE_FIELD, "gu"))?.length).toBe(1);
  });

  it("prepends a frontmatter block when missing", () => {
    const stamped = stampSkillLifecycleInFrontmatter("Just prose.\n", "stable");
    expect(stamped.startsWith("---\n")).toBe(true);
    expect(readSkillLifecycleFromContent(stamped)).toBe("stable");
    expect(stamped.endsWith("Just prose.\n")).toBe(true);
  });

  it("gates auto-invoke to active and stable only", () => {
    expect(isAutoInvocableLifecycle("active")).toBe(true);
    expect(isAutoInvocableLifecycle("stable")).toBe(true);
    expect(isAutoInvocableLifecycle("trial")).toBe(false);
    expect(isAutoInvocableLifecycle("retired")).toBe(false);
  });
});

describe("skill scope helpers (QW-4 2026-12-19)", () => {
  it("reads the scope from frontmatter content, defaulting to undefined", () => {
    expect(readSkillScopeFromContent(BASE)).toBeUndefined();
    expect(readSkillScopeFromContent("no frontmatter at all")).toBeUndefined();
    const scoped = BASE.replace(
      "description: Recover from exec failures\n",
      "description: Recover from exec failures\nscope: openclaw-cron\n",
    );
    expect(readSkillScopeFromContent(scoped)).toBe("openclaw-cron");
    expect(extractFrontmatterField(scoped, SKILL_SCOPE_FIELD)).toBe("openclaw-cron");
    // Blank value resolves to undefined (unscoped), not an empty token.
    expect(readSkillScopeFromContent("---\nname: x\nscope:   \n---\n\nBody\n")).toBeUndefined();
  });

  it("matchesSkillScope is fail-open only on absent scope", () => {
    // Absent scope matches everything (pre-scope skills keep firing).
    expect(matchesSkillScope(undefined, "/repos/other-repo")).toBe(true);
    expect(matchesSkillScope(undefined, undefined)).toBe(true);
    // Scoped skill matches its own repo — basename and nested segments.
    expect(matchesSkillScope("openclaw-cron", "/Users/joe/code/claudy/openclaw-cron")).toBe(true);
    expect(matchesSkillScope("claudy", "/Users/joe/code/claudy/openclaw-cron")).toBe(true);
    // Scoped skill does NOT match another repo.
    expect(matchesSkillScope("openclaw-cron", "/Users/joe/code/mugiwara-kaizoku")).toBe(false);
    // Scoped skill with no known workspace never fires (never cross-repo).
    expect(matchesSkillScope("openclaw-cron", undefined)).toBe(false);
    expect(matchesSkillScope("openclaw-cron", "")).toBe(false);
  });
});
