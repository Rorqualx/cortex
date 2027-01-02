/**
 * Design-doc contract gate for the Improvement Lab deep pipeline.
 *
 * arXiv:2612.51150 (§11): an instruction is only "encoded" when the receiver
 * can actually satisfy it. Applied to the lab pipeline: when a card reaches
 * the `implement` stage it is flipped to `ready`, and the 06:00
 * Implementation cron lands it *from its design doc*
 * (`memory/reports/lab/<cycleDate>_<cardId>.md`). A card whose doc history
 * never states the four contract sections — goal, approach, files touched,
 * test plan — cannot satisfy that hand-off, so `workboard.research.stage`
 * walks the card back to `design` with a stageLog note (the probe-gate
 * precedent) instead of queueing a half-executable card for the nightly cron.
 *
 * Matching is deliberately a floor, not a ceiling: sections are matched
 * case-insensitively against markdown headings and standalone bold-label
 * lines, with a synonym set wide enough to accept the doc shapes the 05:00
 * deep-pipeline cron actually writes (one doc per cycle stage, not one
 * cumulative file). A section is satisfied when *any* doc in the card's
 * history carries it — the implementer reads the whole set, so the contract
 * is the union. When no doc resolves at all the caller skips the gate
 * (legacy fallback) so pre-existing cards are not stranded.
 */
import fs from "node:fs/promises";
import path from "node:path";

/** Canonical required sections and the heading/label synonyms that satisfy each. */
export const DESIGN_DOC_SECTION_SYNONYMS = {
  goal: ["goal", "objective", "intent", "purpose"],
  approach: ["approach", "design", "mechanism", "method", "what was built", "how"],
  files: [
    "files",
    "file",
    "surface",
    "substrate",
    "module",
    "modules",
    "where",
    "location",
    "seam",
    "seams",
  ],
  test: ["test", "tests", "validate", "validation", "verify", "verification", "evidence", "probe"],
} as const;

export type DesignDocSection = keyof typeof DESIGN_DOC_SECTION_SYNONYMS;

export type DesignDocGateResult = {
  /** True when every required section is present in the supplied doc contents. */
  ok: boolean;
  /** Canonical names of the required sections that could not be found. */
  missing: DesignDocSection[];
};

const SECTION_HEADING = /^#{1,6}\s+(.+?)\s*$/;
const BOLD_LABEL_LINE = /^\*\*(.+?)\*\*\s*:?$/;

/** Extract candidate section-label lines (markdown headings + standalone bold labels). */
function sectionLabels(content: string): string[] {
  const labels: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const heading = SECTION_HEADING.exec(line);
    if (heading) {
      labels.push(heading[1]);
      continue;
    }
    const bold = BOLD_LABEL_LINE.exec(line);
    if (bold) labels.push(bold[1]);
  }
  return labels;
}

/**
 * Validate a card's design-doc contents against the required contract
 * sections. Pure: no I/O, so tests can exercise the matcher directly.
 *
 * @param contents - Contents of every resolved `lab/*_<cardId>.md` doc
 *   (union semantics: a section satisfied by any doc counts).
 */
export function evaluateDesignDocGate(contents: string[]): DesignDocGateResult {
  const labels = contents.flatMap(sectionLabels).map((label) => label.toLowerCase());
  const missing = (Object.keys(DESIGN_DOC_SECTION_SYNONYMS) as DesignDocSection[]).filter(
    (section) => {
      const synonyms = DESIGN_DOC_SECTION_SYNONYMS[section];
      return !labels.some((label) => synonyms.some((synonym) => label.includes(synonym)));
    },
  );
  return { ok: missing.length === 0, missing };
}

/**
 * Resolve the card's design docs: every `lab/<cycleDate>_<cardId>.md` under
 * the research reports dir, newest cycle first (the date prefix sorts
 * lexically). Returns `[]` when none exist — the caller then falls back to
 * the persisted `research.designDocPath`, and skips the gate entirely when
 * that is absent too.
 */
export async function resolveDesignDocs(reportsDir: string, cardId: string): Promise<string[]> {
  if (!cardId) return [];
  const labDir = path.join(reportsDir, "lab");
  let names: string[];
  try {
    names = await fs.readdir(labDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(`_${cardId}.md`))
    .sort((a, b) => b.localeCompare(a))
    .map((name) => path.join(labDir, name));
}
