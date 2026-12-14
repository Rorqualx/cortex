import { parseSkillsPromptCatalog } from "../skills/loading/skill-prompt-catalog.js";
import { decodeSkillXml } from "../skills/loading/skill-contract.js";

// `skills_read(name)` resolves by name, so path-based loading prose and `<location>` only cost context.
// With `skills_search` usable, descriptions stay out too: search matches them on demand, and they
// were 4.2 KB of every fresh-install request. Without search they are the only selection signal.
// Matches the one-tag-per-line shape `formatSkillCatalog` renders.
const CATALOG_INTRO =
  /^The following skills provide[^\n]*\n[^\n]*\nWhen a skill file references[^\n]*\n\n/mu;
const CATALOG_ENTRY =
  /^ {2}<skill>\n {4}<name>(.*)<\/name>\n(?: {4}<description>([\s\S]*?)<\/description>\n)? {4}<location>.*<\/location>\n(?: {4}<location_note>(.*)<\/location_note>\n)? {2}<\/skill>$/gmu;
// Names are JSON-quoted and byte-exact: `skills_read` matches them with === and any character
// (including `: ` or ` (`) may appear in one. Only prose is whitespace-folded.
const prose = (value: string) => decodeSkillXml(value).replace(/\s+/gu, " ").trim();

/** Idempotent: an already-compact catalog has no XML entries to rewrite. */
export function compactCatalogForSkillRead(skillsPrompt: string, withDescriptions = true): string {
  return skillsPrompt
    .replace(CATALOG_INTRO, "")
    .replace(
      CATALOG_ENTRY,
      (_match, name: string, desc?: string, note?: string) =>
        `- ${JSON.stringify(decodeSkillXml(name))}${withDescriptions && desc ? `: ${prose(desc)}` : ""}${note ? ` (${prose(note)})` : ""}`,
    );
}


export function buildSkillsSection(params: {
  skillsPrompt?: string;
  readToolName: string;
  codeModeActive?: boolean;
  installedSkillSearch?: boolean;
  installedSkillRead?: boolean;
}) {
  const trimmed = params.skillsPrompt?.trim();
  const hasListedSkills = parseSkillsPromptCatalog(trimmed ?? "").length > 0;
  if (!hasListedSkills && !params.installedSkillSearch) {
    return trimmed ? ["## Skills", trimmed, ""] : [];
  }
  return [
    "## Skills",
    ...(hasListedSkills
      ? ["Scan <available_skills> for a matching workflow."]
      : ["No skill entries are listed in this prompt."]),
    params.codeModeActive && params.installedSkillRead
      ? 'Known name or clear match: use `skills.read("<name>")` inside `exec`; read the complete instructions before task actions and follow them.'
      : params.installedSkillRead
        ? "Known name or clear match: use `skills_read` with its exact name; read the complete instructions before task actions and follow them."
        : `Clear match: read exact <location> with \`${params.readToolName}\`; obey.`,
    ...(params.installedSkillSearch
      ? [
          `Before work involving files, specialized tools, or a reusable workflow, ${hasListedSkills ? "use a listed match or search" : "search"} with ${params.codeModeActive ? "`skills.search(query)` inside `exec`" : "`skills_search`"} for an applicable skill. Read the best match before implementing the workflow yourself.`,
          "Search by the task goal and distinctive terms. Simple conversation or a self-contained answer does not need a search. Search covers installed skills; it does not install skills.",
        ]
      : []),
    "Several: most specific. No relevant skill: read none.",
    "Up-front max one. Never invent paths.",
    "External writes: batch safely; no tight loops; honor 429/Retry-After.",
    ...(trimmed ? [trimmed] : []),
    "",
  ];
}
