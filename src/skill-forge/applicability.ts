/**
 * QW-3 (2026-12-25, Lambda Meta Genesis-inspired, arXiv:2612.40671):
 * machine-readable SKILL.md applicability predicates for admission control on
 * skill auto-invoke (pairs with the filed drift finding 2612.38409).
 *
 * The frontmatter field is a flat string — a small AND of equals/gte terms,
 * deliberately NOT a DSL:
 *
 *   applicability: env.NODE_ENV=production & tool.node>=22 & repo.file=package.json
 *
 * Term families (strict — anything else fails the whole parse and the field is
 * treated as absent, i.e. allow, matching the lifecycle backfill convention):
 * - `env.NAME=VALUE`   — process.env[NAME] must equal VALUE exactly (equals).
 * - `tool.NAME>=MAJOR[.MINOR[.PATCH]]` — the running version of tool NAME
 *   (node, bun, …) must be >= VALUE (numeric dot-split compare).
 * - `repo.file=PATH`   — PATH relative to the evaluation root must exist
 *   (equals-as-presence; rejects absolute paths and ".." escapes).
 *
 * Absent field = allow: every pre-existing SKILL.md keeps its current
 * behavior. All parsing and matching is linear-time string work — no nested
 * quantifiers, no unbounded regexes (SkillSpector lesson).
 */
import { existsSync } from "node:fs";
import * as path from "node:path";

/** SKILL.md frontmatter field carrying the applicability predicate. */
export const SKILL_APPLICABILITY_FIELD = "applicability";

/** Separator between predicate terms. */
const TERM_SEPARATOR = " & ";

export type ApplicabilityTerm =
  | { family: "env"; key: string; op: "="; value: string }
  | { family: "tool"; key: string; op: ">="; value: string }
  | { family: "repo"; key: string; op: "="; value: string };

/** Everything the predicate needs from the evaluating process. */
export type SkillApplicabilityContext = {
  /** Environment variables (equals checks). */
  env: Record<string, string | undefined>;
  /** Running tool versions, e.g. { node: "26.4.0", bun: "1.4.5" }. */
  toolVersions: Record<string, string | undefined>;
  /** Root for repo.file presence checks; absent = those terms do not hold. */
  repoRoot?: string;
};

/** Strict single-key charset for family and tool/env names. */
const NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;

/**
 * Parse the flat applicability predicate. Returns undefined for empty/unparseable
 * input (absent = allow, never throws). A single malformed term invalidates the
 * whole field — predictable fail-open over silently dropping one constraint.
 */
export function parseSkillApplicability(raw: string | undefined): ApplicabilityTerm[] | undefined {
  const text = (raw ?? "").trim();
  if (!text) {
    return undefined;
  }
  const terms: ApplicabilityTerm[] = [];
  for (const chunk of text.split(TERM_SEPARATOR)) {
    const term = chunk.trim();
    if (!term) {
      return undefined;
    }
    const gte = term.indexOf(">=");
    const eq = term.indexOf("=");
    if (gte > 0) {
      // gte term: FAMILY.KEY >= VERSION — an "=" before ">=" is malformed.
      if (eq >= 0 && eq < gte) {
        return undefined;
      }
      const head = term.slice(0, gte);
      const value = term.slice(gte + 2).trim();
      const dot = head.indexOf(".");
      if (dot <= 0 || dot === head.length - 1) {
        return undefined;
      }
      const family = head.slice(0, dot);
      const key = head.slice(dot + 1);
      if (family !== "tool" || !NAME_PATTERN.test(key) || !/^[0-9]+(\.[0-9]+)*$/.test(value)) {
        return undefined;
      }
      terms.push({ family: "tool", key, op: ">=", value });
      continue;
    }
    if (eq <= 0) {
      return undefined;
    }
    const head = term.slice(0, eq);
    const value = term.slice(eq + 1).trim();
    const dot = head.indexOf(".");
    if (dot <= 0 || dot === head.length - 1) {
      return undefined;
    }
    const family = head.slice(0, dot);
    const key = head.slice(dot + 1);
    if (!NAME_PATTERN.test(key) || !value || /\s/.test(value)) {
      return undefined;
    }
    if (family === "env") {
      terms.push({ family: "env", key, op: "=", value });
    } else if (family === "repo" && key === "file") {
      // Reject absolute paths and traversal — presence checks stay inside the root.
      if (path.isAbsolute(value) || value.split("/").includes("..")) {
        return undefined;
      }
      terms.push({ family: "repo", key, op: "=", value });
    } else {
      return undefined;
    }
  }
  return terms.length > 0 ? terms : undefined;
}

/** Numeric dot-split gte: "26.4.0" >= "22" → true. Missing segments count as 0. */
export function versionGte(running: string | undefined, floor: string): boolean {
  if (!running) {
    return false;
  }
  const a = running.split(".");
  const b = floor.split(".");
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const na = Number.parseInt(a[i] ?? "0", 10);
    const nb = Number.parseInt(b[i] ?? "0", 10);
    if (Number.isNaN(na) || Number.isNaN(nb)) {
      // Non-numeric segment — fall back to lexicographic on that segment.
      const sa = a[i] ?? "";
      const sb = b[i] ?? "";
      if (sa !== sb) {
        return sa > sb;
      }
      continue;
    }
    if (na !== nb) {
      return na > nb;
    }
  }
  return true;
}

/** Does the predicate hold in the given context? Absent predicate = allow. */
export function skillApplicabilityHolds(
  terms: ApplicabilityTerm[] | undefined,
  ctx: SkillApplicabilityContext,
): boolean {
  if (!terms || terms.length === 0) {
    return true;
  }
  for (const term of terms) {
    if (term.family === "env") {
      if (ctx.env[term.key] !== term.value) {
        return false;
      }
    } else if (term.family === "tool") {
      if (!versionGte(ctx.toolVersions[term.key], term.value)) {
        return false;
      }
    } else if (term.family === "repo") {
      if (!ctx.repoRoot) {
        return false;
      }
      const target = path.join(ctx.repoRoot, term.value);
      if (!existsSync(target)) {
        return false;
      }
    }
  }
  return true;
}

/** Linear-time single-field extraction (same shape as lifecycle.ts). */
export function extractApplicabilityField(content: string): string | undefined {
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
    if (line.slice(0, separator).trim() === SKILL_APPLICABILITY_FIELD) {
      return line.slice(separator + 1).trim();
    }
  }
  return undefined;
}

/** Parsed terms recorded in a SKILL.md body; absent field = undefined (allow). */
export function readSkillApplicabilityFromContent(
  content: string,
): ApplicabilityTerm[] | undefined {
  return parseSkillApplicability(extractApplicabilityField(content));
}

/**
 * Insert or replace the applicability field in a SKILL.md frontmatter block,
 * idempotently. Adds a minimal block when none exists. Linear-time string ops.
 * A raw value that fails strict parsing is not stamped (never persist garbage).
 */
export function stampSkillApplicabilityInFrontmatter(
  content: string,
  rawApplicability: string,
): string {
  const validated = parseSkillApplicability(rawApplicability);
  if (!validated) {
    return content;
  }
  const line = `${SKILL_APPLICABILITY_FIELD}: ${rawApplicability.trim()}`;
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
      blockLine.slice(0, separator).trim() === SKILL_APPLICABILITY_FIELD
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

/** Build the default evaluation context from the running process. */
export function processApplicabilityContext(
  env: NodeJS.ProcessEnv = process.env,
  versions: NodeJS.ProcessVersions = process.versions,
  repoRoot: string = process.cwd(),
): SkillApplicabilityContext {
  return {
    env,
    toolVersions: {
      node: versions.node,
      ...(versions.bun ? { bun: versions.bun } : {}),
    },
    repoRoot,
  };
}
