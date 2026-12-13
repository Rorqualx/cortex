import type { Model } from "@openclaw/llm-core";
/** Shared checkpoint structure; each summarizer supplies its exact section instructions.
 *
 * Section order is truncation-load-bearing (QW-2, 2026-12-08): summaries are capped
 * head-preserving (capCompactionSummary trims from the tail), so the plan/intent
 * sections — Goal, Constraints & Preferences, Next Steps — are emitted FIRST and the
 * bulky status/reference sections (Progress, Key Decisions, Critical Context) LAST.
 * Under a shrinking budget the trim order is therefore Critical Context → Key
 * Decisions → Progress → Next Steps → Constraints → Goal: the plan carrier is the
 * last thing to go, never the first. */
export function buildSummaryCheckpointPrompt(sections: {
  introduction: string;
  goal: string;
  constraints: string;
  done?: string;
  inProgress: string;
  blocked: string;
  decisions: string;
  nextSteps: string;
  criticalContext?: string;
}): string {
  return [
    sections.introduction,
    "Use this EXACT format:",
    `## Goal\n${sections.goal}`,
    `## Constraints & Preferences\n${sections.constraints}`,
    `## Next Steps\n${sections.nextSteps}`,
    `## Progress\n### Done\n${sections.done ?? "- [x] [Completed tasks/changes]"}`,
    `### In Progress\n${sections.inProgress}`,
    `### Blocked\n${sections.blocked}`,
    `## Key Decisions\n${sections.decisions}`,
    ...(sections.criticalContext === undefined
      ? []
      : [`## Critical Context\n${sections.criticalContext}`]),
    "Keep each section concise. Preserve exact file paths, function names, and error messages.",
  ].join("\n\n");
}


// --- symbol restored (sandbox auto-final2) ---
export function compactionSummaryMaxTokens(model: Model, reserveTokens: number): number {
  return Math.min(
    Math.floor(0.8 * reserveTokens),
    model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY,
  );
}
