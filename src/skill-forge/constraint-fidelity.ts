/**
 * Constraint-fidelity checks for Skill Forge (QW-3, 2026-12-13 — RGSP
 * principle-forgetting, finding #6): a regenerated, compressed, or merged
 * skill can silently drop its protocol constraints ("Never…", "Always…",
 * "trash > rm") while every observable score goes UP. This module makes
 * constraint loss a hard, visible failure at every lossy seam:
 *
 *  - skill-compressor coverage validation (missingConstraints[])
 *  - crossover candidate eligibility (parents' excerpt union must survive)
 *  - promoter diff gate (constraint deletion blocks promotion even when
 *    gate scores improve — verdict recorded as a sidecar like the other
 *    judges)
 *
 * v1 semantics, deliberately conservative against false positives:
 *  - Lines are matched VERBATIM after trimming and stripping list markers.
 *    "Constraint removed AND not re-added anywhere" is the blocking
 *    condition — a reworded constraint counts as missing only when the
 *    original line also fails to appear anywhere in the candidate.
 *  - New skills (no prior promoted version) skip the promoter check.
 *  - All patterns are anchored and linear (no nested/overlapping
 *    quantifiers) — catastrophic backtracking killed a previous run
 *    (rework queue RW-3); every new regex must stay scan-safe.
 */

import fsp from "node:fs/promises";
import path from "node:path";

/**
 * Constraint-opener keywords at line start. Anchored alternation of literals
 * followed by a word boundary — linear time on any input.
 */
const CONSTRAINT_LINE_START_RE = /^(?:never|always|do not|don't|must)\b/iu;

/**
 * Section capture for Constraints/Rules blocks — lazy body terminated by the
 * next `\n##` header or the true end of string. NOTE: the terminator cannot
 * use `$` — under the `m` flag `$` matches at EVERY line end, which would
 * truncate the lazy capture at the section's first line (`(?![\s\S])` is
 * the m-immune end-of-string anchor). No nested quantifiers — scan-safe.
 */
const CONSTRAINT_SECTION_RE = /^##\s+(?:Constraints|Rules)\s*\n([\s\S]*?)(?=\n##\s|(?![\s\S]))/gmu;

/** Strip list markers so "- Never X" and "Never X" compare equal. */
function normalizeConstraintLine(line: string): string {
  return line
    .trim()
    .replace(/^[-*+]\s+/u, "")
    .replace(/^\d+[.)]\s+/u, "")
    .trim();
}

/** Whether a single line is a constraint-shaped line (after normalization). */
export function isConstraintLine(line: string): boolean {
  const normalized = normalizeConstraintLine(line);
  return normalized.length > 0 && CONSTRAINT_LINE_START_RE.test(normalized);
}

/**
 * Extract the constraint lines from a skill markdown body, in order,
 * deduped. Two sources:
 *  1. any line starting with a constraint opener (Never/Always/Do not/
 *     Don't/Must — case-insensitive);
 *  2. every non-blank line inside a `## Constraints` or `## Rules` section
 *     (the whole section is constraint content by construction).
 */
export function extractConstraintLines(text: string): string[] {
  const lines = new Set<string>();
  for (const line of text.split(/\r?\n/u)) {
    if (isConstraintLine(line)) {
      lines.add(normalizeConstraintLine(line));
    }
  }
  CONSTRAINT_SECTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CONSTRAINT_SECTION_RE.exec(text)) !== null) {
    const sectionContent = match[1];
    if (sectionContent === undefined) continue;
    for (const line of sectionContent.split(/\r?\n/u)) {
      const normalized = normalizeConstraintLine(line);
      if (normalized.length > 0) {
        lines.add(normalized);
      }
    }
  }
  return [...lines];
}

/**
 * Constraint lines from `previous` that are absent from `next` — the RGSP
 * blocking condition: removed AND not re-added anywhere. "Re-added anywhere"
 * is verbatim CONTAINMENT: the exact constraint text may survive as its own
 * line, a differently-marked bullet, or embedded in a longer prose line —
 * only rewording (different text) counts as removed. Case-sensitive by
 * design (v1 verbatim semantics).
 */
export function findMissingConstraintLines(previous: string, next: string): string[] {
  return extractConstraintLines(previous).filter((line) => !next.includes(line));
}

export type ConstraintFidelityOutcome =
  | { status: "pass"; at: string; missing: string[] }
  | { status: "blocked"; at: string; missing: string[] }
  | { status: "skipped"; at: string; reason: string };

/**
 * Diff the staged candidate against the currently promoted skill. Blocks
 * when the candidate deleted a constraint line the promoted version carried
 * and did not re-add it anywhere — even when gate scores improved. New
 * skills (no prior promoted SKILL.md) skip the check. Fail-open when the
 * staged SKILL.md itself cannot be read (nothing to diff; the regular gate
 * already guards a missing body).
 */
export async function judgeConstraintFidelity(params: {
  stagedDir: string;
  promotedDir: string;
  now?: Date;
}): Promise<ConstraintFidelityOutcome> {
  const at = (params.now ?? new Date()).toISOString();
  let staged: string;
  try {
    staged = await fsp.readFile(path.join(params.stagedDir, "SKILL.md"), "utf8");
  } catch {
    return { status: "skipped", at, reason: "no staged SKILL.md to diff" };
  }
  let promoted: string | undefined;
  try {
    promoted = await fsp.readFile(path.join(params.promotedDir, "SKILL.md"), "utf8");
  } catch {
    promoted = undefined;
  }
  if (promoted === undefined) {
    return { status: "skipped", at, reason: "no prior promoted version — new skill" };
  }
  const missing = findMissingConstraintLines(promoted, staged);
  return missing.length > 0
    ? { status: "blocked", at, missing }
    : { status: "pass", at, missing: [] };
}

/** Sidecar filename for the recorded verdict (inside the promoted skill dir). */
export const CONSTRAINT_FIDELITY_SIDECAR = "_constraint-fidelity.json";

export type ConstraintFidelitySidecar = {
  at: string;
  gate: "constraint-fidelity";
  verdict: "pass" | "skipped" | "blocked";
  /** Dropped constraint lines (blocked only). */
  missing?: string[];
  /** Skip reason (skipped only). */
  reason?: string;
};

/**
 * Persist the outcome as a sidecar (best-effort). Pass/skipped verdicts land
 * next to the promoted SKILL.md like the other judge sidecars; blocked
 * verdicts land in the staged dir the promoter rejected, colocated with the
 * candidate for audit.
 */
export async function writeConstraintFidelitySidecar(
  dir: string,
  outcome: ConstraintFidelityOutcome,
): Promise<void> {
  const sidecar: ConstraintFidelitySidecar = {
    at: outcome.at,
    gate: "constraint-fidelity",
    verdict: outcome.status,
    ...(outcome.status === "blocked" ? { missing: outcome.missing } : {}),
    ...(outcome.status === "skipped" ? { reason: outcome.reason } : {}),
  };
  await fsp
    .writeFile(path.join(dir, CONSTRAINT_FIDELITY_SIDECAR), JSON.stringify(sidecar, null, 2))
    .catch(() => {
      // Advisory record only — a failed write must never break promotion.
    });
}
