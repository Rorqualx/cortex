import path from "node:path";
import type { SkillLifecycle } from "./types.js";

/** SKILL.md frontmatter field carrying the promoted-skill lifecycle state. */
export const SKILL_LIFECYCLE_FIELD = "forge-lifecycle";

/** SKILL.md frontmatter field constraining a forged skill to its source repo (QW-4 2026-12-19). */
export const SKILL_SCOPE_FIELD = "scope";

/** Ordered lifecycle states for a promoted skill. */
export const SKILL_LIFECYCLES = [
  "trial",
  "active",
  "stable",
  "retired",
] as const satisfies readonly SkillLifecycle[];

/**
 * Backfill-safe lifecycle resolution: skills promoted before this field existed
 * carry no marker and MUST default to "active" — otherwise every existing
 * promoted recovery skill would silently stop auto-invoking.
 */
export function parseSkillLifecycle(raw: string | undefined): SkillLifecycle {
  const value = (raw ?? "").trim().toLowerCase();
  return (SKILL_LIFECYCLES as readonly string[]).includes(value)
    ? (value as SkillLifecycle)
    : "active";
}

/** Linear-time single-field extraction from a `---` frontmatter block (no regex). */
export function extractFrontmatterField(content: string, field: string): string | undefined {
  if (!content.startsWith("---\n")) {
    return undefined;
  }
  const blockEnd = content.indexOf("\n---", 4);
  const block = content.slice(4, blockEnd === -1 ? undefined : blockEnd);
  for (const line of block.split("\n")) {
    const separator = line.indexOf(":");
    if (separator <= 0) {
      continue;
    }
    if (line.slice(0, separator).trim() === field) {
      return line.slice(separator + 1).trim();
    }
  }
  return undefined;
}

/** Lifecycle recorded in a SKILL.md body; absent field resolves to "active". */
export function readSkillLifecycleFromContent(content: string): SkillLifecycle {
  return parseSkillLifecycle(extractFrontmatterField(content, SKILL_LIFECYCLE_FIELD));
}

/**
 * Repo scope recorded in a SKILL.md body; absent or blank field resolves to
 * undefined (the skill is unscoped and applies everywhere).
 */
export function readSkillScopeFromContent(content: string): string | undefined {
  const value = (extractFrontmatterField(content, SKILL_SCOPE_FIELD) ?? "").trim();
  return value.length > 0 ? value : undefined;
}

/**
 * Auto-invoke scope gate (QW-4, 2026-12-19): a skill distilled inside one repo
 * must not auto-fire in another. Fail-open by absence — an unscoped skill
 * (every pre-scope promotion) matches every workspace, so the gate can never
 * silence the existing recovery pool. A scoped skill with no known workspace
 * does NOT match (cannot verify → never fires cross-repo). The workspace
 * matches when the scope token equals any of its path segments (basename
 * included), covering nested checkouts that share the repo directory name.
 */
export function matchesSkillScope(
  scope: string | undefined,
  workspaceDir: string | undefined,
): boolean {
  if (scope === undefined) {
    return true;
  }
  if (workspaceDir === undefined || workspaceDir.length === 0) {
    return false;
  }
  return workspaceDir.split(path.sep).some((segment) => segment === scope);
}

/**
 * Auto-invoke eligibility gate for forge skills: only proven lifecycles may
 * fire automatically. "trial" skills landed but have not yet shown fitness;
 * "retired" skills must never fire (belt-and-braces alongside directory moves).
 */
export function isAutoInvocableLifecycle(lifecycle: SkillLifecycle): boolean {
  return lifecycle === "active" || lifecycle === "stable";
}

/**
 * Insert or replace the lifecycle field in the frontmatter block of a SKILL.md
 * body, idempotently. Adds a minimal frontmatter block when none exists.
 * Linear-time string ops only.
 */
export function stampSkillLifecycleInFrontmatter(
  content: string,
  lifecycle: SkillLifecycle,
): string {
  const line = `${SKILL_LIFECYCLE_FIELD}: ${lifecycle}`;
  if (!content.startsWith("---\n")) {
    return `---\n${line}\n---\n\n${content}`;
  }
  const blockEnd = content.indexOf("\n---", 4);
  if (blockEnd === -1) {
    return `---\n${line}\n---\n${content.slice(4)}`;
  }
  const lines = content.slice(4, blockEnd).split("\n");
  const stamped: string[] = [];
  let replaced = false;
  for (const blockLine of lines) {
    const separator = blockLine.indexOf(":");
    if (
      !replaced &&
      separator > 0 &&
      blockLine.slice(0, separator).trim() === SKILL_LIFECYCLE_FIELD
    ) {
      stamped.push(line);
      replaced = true;
    } else {
      stamped.push(blockLine);
    }
  }
  if (!replaced) {
    stamped.push(line);
  }
  return `---\n${stamped.join("\n")}${content.slice(blockEnd)}`;
}
