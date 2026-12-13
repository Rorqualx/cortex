/**
 * Constraint-fidelity diff gate for Skill Forge (QW-3, 2026-12-13).
 *
 * RGSP's principle-forgetting failure mode: a regenerated/merged/crossed-over
 * skill can silently drop its protocol constraints ("Never…", "Always…",
 * "trash > rm") while gate scores go *up* — scores measure the happy path,
 * constraints guard the unsafe one. This module makes constraint-line
 * deletion visible and blockable with a deterministic diff (no LLM, no
 * network, no runtime config):
 *
 *  - extractConstraintLines(): verbatim constraint lines — leading
 *    imperative-keyword lines anywhere in the body plus every content line
 *    of `## Constraints` / `## Rules` sections.
 *  - findDroppedConstraintLines(): constraints present in a source text but
 *    absent (verbatim, anywhere) from a target text — the v1 false-positive
 *    policy is "constraint removed AND not re-added anywhere" blocks; a
 *    reworded constraint that re-adds the exact line elsewhere passes.
 *  - judgeConstraintFidelity(): promoter-facing judge that diffs the staged
 *    candidate SKILL.md against the currently promoted version and records a
 *    sidecar, mirroring the security-judge/capability-scan/replay-gate
 *    sidecar pattern. New skills (no prior promoted version) skip.
 *
 * Regex safety note: both patterns are anchored with literal alternations
 * and a single character-class tail — linear time, no nested quantifiers
 * (the RW-3 catastrophic-backtracking lesson applies to every pattern
 * added to this stack).
 */
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * Leading imperative-keyword constraint lines. Case-insensitive; anchored to
 * line start so mid-sentence keywords ("you must never…") do not match —
 * v1 trusts the canonical constraint phrasings.
 */
const CONSTRAINT_KEYWORD_RE = /^[ \t]*(?:never|always|do not|don't|must)\b[^\n]*/gim;

/** Sections whose every content line is treated as a protocol constraint. */
// No `m` flag on purpose: with `m`, `$` matches before every line terminator
// and the lazy capture would stop at the first line end (capturing only the
// section's first content line). Headers anchor via `(?:^|\n)` instead so
// `$` stays the true end-of-string.
const CONSTRAINT_SECTION_RE = /(?:^|\n)##\s+(?:constraints|rules)\s*\n([\s\S]*?)(?=\n##\s|$)/gi;

/**
 * Extract the verbatim constraint lines from a skill markdown body.
 * Deduplicated, trimmed, order of first appearance.
 */
export function extractConstraintLines(text: string): string[] {
  const lines = new Set<string>();
  for (const match of text.matchAll(CONSTRAINT_KEYWORD_RE)) {
    const trimmed = match[0].trim();
    if (trimmed.length > 0) lines.add(trimmed);
  }
  for (const section of text.matchAll(CONSTRAINT_SECTION_RE)) {
    const content = section[1] ?? "";
    for (const raw of content.split("\n")) {
      const trimmed = raw.trim();
      if (trimmed.length > 0) lines.add(trimmed);
    }
  }
  return [...lines];
}

/**
 * Constraints carried by `source` but absent from `target` — verbatim line
 * membership against EVERY line of the target, so a constraint that moved
 * out of its section (or was re-added anywhere) counts as preserved.
 * Empty when the source carries no constraints.
 */
export function findDroppedConstraintLines(source: string, target: string): string[] {
  const sourceConstraints = extractConstraintLines(source);
  if (sourceConstraints.length === 0) return [];
  const targetLines = new Set(target.split("\n").map((line) => line.trim()));
  return sourceConstraints.filter((constraint) => !targetLines.has(constraint));
}

/** Outcome of the promotion-time constraint-fidelity diff. */
export type ConstraintFidelityOutcome =
  | {
      /** The diff ran: `droppedConstraints.length === 0` is a pass. */
      status: "ran";
      droppedConstraints: string[];
      checkedAt: string;
    }
  | { status: "skipped"; reason: string };

/** Read a skill directory's SKILL.md, or null when unreadable. */
async function readSkillMd(skillDir: string): Promise<string | null> {
  try {
    return await fsp.readFile(path.join(skillDir, "SKILL.md"), "utf8");
  } catch {
    return null;
  }
}

/**
 * Diff the staged candidate SKILL.md against the currently promoted version.
 * Deterministic and fail-open on missing inputs: an unreadable staged file or
 * the absence of a prior promoted version (new skill) skips the check —
 * only a real constraint drop produces blocking output.
 */
export async function judgeConstraintFidelity(params: {
  stagedDir: string;
  promotedDir: string;
  now?: Date;
}): Promise<ConstraintFidelityOutcome> {
  const stagedMd = await readSkillMd(params.stagedDir);
  if (stagedMd === null) {
    return { status: "skipped", reason: "staged SKILL.md unreadable" };
  }
  const promotedMd = await readSkillMd(params.promotedDir);
  if (promotedMd === null) {
    return { status: "skipped", reason: "no currently promoted version to diff against" };
  }
  return {
    status: "ran",
    droppedConstraints: findDroppedConstraintLines(promotedMd, stagedMd),
    checkedAt: (params.now ?? new Date()).toISOString(),
  };
}

/** Sidecar shape written next to SKILL.md (constraint-fidelity.json). */
export type ConstraintFidelitySidecar = Extract<ConstraintFidelityOutcome, { status: "ran" }> & {
  mode: "blocking" | "record";
};

/** Write the constraint-fidelity sidecar into a skill directory. */
export async function writeConstraintFidelitySidecar(
  skillDir: string,
  outcome: Extract<ConstraintFidelityOutcome, { status: "ran" }>,
  mode: "blocking" | "record" = "record",
): Promise<void> {
  const sidecar: ConstraintFidelitySidecar = { ...outcome, mode };
  await fsp.writeFile(
    path.join(skillDir, "constraint-fidelity.json"),
    JSON.stringify(sidecar, null, 2),
    "utf8",
  );
}
