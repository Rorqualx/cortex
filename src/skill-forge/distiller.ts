import fsp from "node:fs/promises";
import path from "node:path";
import type { Candidate } from "./detector.js";
import { distillProseBodyWithLlm, type DistillerLlmResult } from "./distiller-llm.js";
import { evaluateProcessVsOutcome, formatProcessVsOutcome } from "./evaluator.js";
import { resolveSkillForgeStagedSkillDir } from "./paths.js";

const MAX_SKILL_NAME_LENGTH = 64;
const FORGE_NAME_PREFIX = "forge-";
const LLM_PROSE_TODO_MARKER =
  "<!-- TODO(skill-forge): replace heuristic body with LLM-distilled prose once distillation provider is wired. -->";

export const DISTILLER_PROSE_TODO = LLM_PROSE_TODO_MARKER;

export function normalizeSkillName(input: string): string {
  const lower = input.trim().toLowerCase();
  const dashed = lower.replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "");
  const collapsed = dashed.replace(/-{2,}/gu, "-");
  if (collapsed.length === 0) {
    return "unnamed";
  }
  return collapsed.length > MAX_SKILL_NAME_LENGTH
    ? collapsed.slice(0, MAX_SKILL_NAME_LENGTH)
    : collapsed;
}

function truncateForName(input: string, max: number): string {
  return input.length > max ? input.slice(0, max) : input;
}

export function skillNameForCandidate(candidate: Candidate): string {
  if (candidate.lane === "tool-shape") {
    const shapeHint = truncateForName(candidate.toolSequence.slice(0, 2).join("-"), 24);
    return normalizeSkillName(
      `${FORGE_NAME_PREFIX}rep-${shapeHint || candidate.toolShapeHash.slice(0, 8)}-${candidate.toolShapeHash.slice(0, 6)}`,
    );
  }
  if (candidate.lane === "error-recovery") {
    // Capability identity (failing→recovering tool) is the dedup key, so no hash
    // suffix: a recurring motif maps to one stable skill name across runs. The
    // old per-candidate suffix made every re-detection a fresh duplicate the
    // gate's name-collision check could not recognize. Pipeline skip + gate now
    // key off this stable name.
    return normalizeSkillName(
      `${FORGE_NAME_PREFIX}recover-${candidate.failingTool}-via-${candidate.recoveringTool}`,
    );
  }
  if (candidate.lane === "hindsight") {
    // Stable per capability text (slug of the hypothesis head), hash suffix
    // disambiguates near-identical hypotheses — mirrors the tool-shape pattern
    // and avoids error-recovery's no-suffix churn on analyst free text.
    const hypothesisSlug = normalizeSkillName(truncateForName(candidate.skillHypothesis, 40));
    return normalizeSkillName(
      `${FORGE_NAME_PREFIX}hindsight-${hypothesisSlug || candidate.candidateId.slice(0, 8)}-${candidate.candidateId.slice(0, 6)}`,
    );
  }
  return normalizeSkillName(`${FORGE_NAME_PREFIX}explicit-${candidate.candidateId.slice(0, 8)}`);
}

function descriptionForCandidate(candidate: Candidate, toolSequence: string[]): string {
  const tools = toolSequence.slice(0, 4).join(", ") || "(no tool calls)";
  if (candidate.lane === "tool-shape") {
    return `Workflow seen ${candidate.occurrences} times across captured sessions: ${tools}. Use when the same multi-step sequence keeps repeating across tasks.`;
  }
  if (candidate.lane === "error-recovery") {
    return `Recovery workflow: when ${candidate.failingTool} fails, recover with ${candidate.recoveringTool}. Use when ${candidate.failingTool} returns an error that ${candidate.recoveringTool} resolves.`;
  }
  if (candidate.lane === "hindsight") {
    return `Hindsight-extracted ${candidate.hypothesisKind}: ${truncateForName(candidate.skillHypothesis, 120)}. Observed tools: ${tools}.`;
  }
  return `User-tagged workflow (${candidate.matchedPhrase}): ${tools}. Use when the user explicitly asks for the workflow excerpted in the source capture.`;
}

function laneSpecificSection(candidate: Candidate): string {
  if (candidate.lane === "tool-shape") {
    return [
      "## When this triggers",
      "",
      `Detected from ${candidate.occurrences} captured sessions that all executed the same tool sequence.`,
      "",
      `Source captures:`,
      "",
      ...candidate.captureDirs.map((dir) => `- \`${dir}\``),
    ].join("\n");
  }
  if (candidate.lane === "error-recovery") {
    return [
      "## When this triggers",
      "",
      `\`${candidate.failingTool}\` failed in the source capture; recovery succeeded by calling \`${candidate.recoveringTool}\` (full recovery path: ${candidate.toolSequence.map((t) => `\`${t}\``).join(" → ")}).`,
      "",
      `Source capture: \`${candidate.captureDir}\``,
      "",
      `**Heuristic:** ${candidate.rationale}.`,
    ].join("\n");
  }
  if (candidate.lane === "hindsight") {
    return [
      "## When this triggers",
      "",
      `Hindsight hypothesis (kind: ${candidate.hypothesisKind}) extracted by the session analyst from a completed capture.`,
      "",
      "Hypothesis (DATA):",
      "",
      "```",
      candidate.skillHypothesis,
      "```",
      "",
      "Rationale (DATA):",
      "",
      "```",
      candidate.rationale,
      "```",
      "",
      `Source capture: \`${candidate.captureDir}\``,
    ].join("\n");
  }
  return [
    "## When this triggers",
    "",
    `User asked to crystallize this workflow via the phrase \`${candidate.matchedPhrase}\`.`,
    "",
    `Prompt excerpt:`,
    "",
    "```",
    candidate.promptExcerpt,
    "```",
    "",
    `Source capture: \`${candidate.captureDir}\``,
  ].join("\n");
}

function bodyForCandidate(candidate: Candidate, toolSequence: string[]): string {
  const sequenceBlock =
    toolSequence.length > 0
      ? toolSequence.map((tool, index) => `${index + 1}. \`${tool}\``).join("\n")
      : "_no tool calls captured_";
  const laneSpecific = laneSpecificSection(candidate);
  // Derived here rather than carried on Candidate: the detector would have to import
  // the evaluator to populate it, and evaluator already type-imports Candidate.
  const processVsOutcomeSection = formatProcessVsOutcome(evaluateProcessVsOutcome(candidate));
  return [
    `# ${candidate.lane === "tool-shape" ? "Repeated Workflow" : candidate.lane === "error-recovery" ? "Recovery Workflow" : candidate.lane === "hindsight" ? "Hindsight Workflow" : "User-Tagged Workflow"}`,
    "",
    LLM_PROSE_TODO_MARKER,
    "",
    "## Overview",
    "",
    "Heuristic draft generated by skill-forge from captured session trajectories.",
    "Replace this body with LLM-distilled prose once the distillation provider is wired.",
    "",
    "## Tool sequence",
    "",
    sequenceBlock,
    "",
    laneSpecific,
    "",
    processVsOutcomeSection,
    "",
    "## Provenance",
    "",
    `- Lane: \`${candidate.lane}\``,
    `- Candidate id: \`${candidate.candidateId}\``,
    "",
  ].join("\n");
}

function llmBodyWithProvenance(
  candidate: Candidate,
  result: { body: string; provider: string; modelId: string },
): string {
  return [
    result.body.trim(),
    "",
    formatProcessVsOutcome(evaluateProcessVsOutcome(candidate)),
    "",
    "## Provenance",
    "",
    `- Lane: \`${candidate.lane}\``,
    `- Candidate id: \`${candidate.candidateId}\``,
    `- Distilled by: \`${result.provider}/${result.modelId}\``,
    "",
  ].join("\n");
}

export type DraftedSkill = {
  name: string;
  skillDir: string;
  skillMdPath: string;
  description: string;
  /** How the prose body was produced; heuristic drafts keep the TODO marker for a later LLM pass. */
  distillation: "llm" | "heuristic";
  /**
   * When this skill should activate (from TencentDB Skill schema).
   * Absent on heuristic drafts; populated by LLM distillation.
   */
  triggerBoundary?: string;
  /**
   * Structured execution steps (from TencentDB Skill schema).
   * Absent on heuristic drafts; populated by LLM distillation.
   */
  executionSteps?: string[];
  /**
   * What confirms the skill worked (from TencentDB Skill schema).
   * Absent on heuristic drafts; populated by LLM distillation.
   */
  validationRules?: string[];
  /**
   * Repo scope (workspace basename) stamped into the frontmatter from the
   * capture manifest (QW-4, 2026-12-19). Absent = unscoped = the skill applies
   * to every workspace (fail-open).
   */
  scope?: string;
};

export async function distillCandidateToStaging(params: {
  candidate: Candidate;
  env?: NodeJS.ProcessEnv;
  /** Injectable LLM prose pass; defaults to the runtime-config-backed distiller. */
  distillProse?: (input: { candidate: Candidate }) => Promise<DistillerLlmResult>;
}): Promise<DraftedSkill> {
  const env = params.env ?? process.env;
  const candidate = params.candidate;
  const name = skillNameForCandidate(candidate);
  const toolSequence = candidate.toolSequence;
  const description = descriptionForCandidate(candidate, toolSequence);
  // LLM prose is best-effort: skipped/failed distillation falls back to the
  // heuristic draft (with its TODO marker) so the pipeline never blocks on
  // provider availability. OPENCLAW_TEST_FAST skips the live pass so tests
  // never touch runtime config or model auth.
  const distillProse =
    params.distillProse ??
    (env.OPENCLAW_TEST_FAST === "1"
      ? async (): Promise<DistillerLlmResult> => ({
          status: "skipped",
          reason: "OPENCLAW_TEST_FAST=1",
        })
      : distillProseBodyWithLlm);
  const llmResult = await distillProse({ candidate });
  const body =
    llmResult.status === "ok"
      ? llmBodyWithProvenance(candidate, llmResult)
      : bodyForCandidate(candidate, toolSequence);
  // Extract structured metadata from the LLM body (suggestions, not gating).
  // These fields are absent on heuristic drafts.
  const structured =
    llmResult.status === "ok" ? extractStructuredFields(llmResult.body) : undefined;
  const skillDir = resolveSkillForgeStagedSkillDir({ name, env });
  await fsp.mkdir(skillDir, { recursive: true });
  const skillMdPath = path.join(skillDir, "SKILL.md");
  // QW-4 (2026-12-19): stamp the repo scope from the candidate's capture
  // manifest so the auto-invoke gate can keep the skill inside its repo.
  // Cross-capture lanes (tool-shape) and pre-scope/manifest-less captures
  // stay unscoped — fail-open, they match every workspace.
  const scope =
    "captureDir" in candidate ? await resolveCaptureRepoScope(candidate.captureDir) : undefined;
  const frontmatter =
    `---\nname: ${name}\ndescription: ${escapeYamlScalar(description)}\n` +
    (scope ? `scope: ${scope}\n` : "") +
    `---\n\n`;
  await fsp.writeFile(skillMdPath, `${frontmatter}${body}`, "utf8");
  return {
    name,
    skillDir,
    skillMdPath,
    description,
    distillation: llmResult.status === "ok" ? "llm" : "heuristic",
    ...(scope ? { scope } : {}),
    ...(structured?.triggerBoundary ? { triggerBoundary: structured.triggerBoundary } : {}),
    ...(structured?.executionSteps ? { executionSteps: structured.executionSteps } : {}),
    ...(structured?.validationRules ? { validationRules: structured.validationRules } : {}),
  };
}

/**
 * Repo scope for a distilled skill (QW-4, 2026-12-19): the workspace basename
 * from the candidate's capture manifest, when recorded and a path-segment-safe
 * token (no YAML-significant characters — the field round-trips through the
 * linear frontmatter reader). Missing manifest, missing workspaceDir, or an
 * unsafe basename → undefined (unscoped, fail-open).
 */
async function resolveCaptureRepoScope(captureDir: string): Promise<string | undefined> {
  try {
    const raw = await fsp.readFile(path.join(captureDir, "forge-manifest.json"), "utf8");
    const manifest = JSON.parse(raw) as { workspaceDir?: unknown };
    const workspaceDir =
      typeof manifest.workspaceDir === "string" ? manifest.workspaceDir.trim() : "";
    if (!workspaceDir) {
      return undefined;
    }
    const basename = path.basename(workspaceDir);
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(basename) ? basename : undefined;
  } catch {
    return undefined;
  }
}

function escapeYamlScalar(value: string): string {
  if (value.includes("\n") || /^[?\-*&!|>%@`]/u.test(value) || /:\s/u.test(value)) {
    return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
  }
  return value;
}

/**
 * Extract structured metadata (triggerBoundary, executionSteps, validationRules)
 * from the LLM-distilled SKILL.md body. These are best-effort suggestions
 * parsed from standard markdown sections, not gating signals.
 */
function extractStructuredFields(body: string): {
  triggerBoundary?: string;
  executionSteps?: string[];
  validationRules?: string[];
} {
  const result: {
    triggerBoundary?: string;
    executionSteps?: string[];
    validationRules?: string[];
  } = {};

  // Extract trigger boundary from "## When to use this skill" section
  const triggerMatch = body.match(/^##\s+When to use this skill\s*\n([\s\S]*?)(?=\n##\s|$)/mu);
  if (triggerMatch?.[1]) {
    const text = triggerMatch[1].trim();
    if (text) {
      result.triggerBoundary = text;
    }
  }

  // Extract execution steps from "## Workflow" section (numbered list items)
  const workflowMatch = body.match(/^##\s+Workflow\s*\n([\s\S]*?)(?=\n##\s|$)/mu);
  if (workflowMatch?.[1]) {
    const steps = workflowMatch[1]
      .split("\n")
      .map((line) => line.replace(/^\s*\d+\.\s*/u, "").trim())
      .filter((line) => line.length > 0);
    if (steps.length > 0) {
      result.executionSteps = steps;
    }
  }

  // Extract validation rules from "## Validation" section (bullet list items)
  const validationMatch = body.match(/^##\s+Validation\s*\n([\s\S]*?)(?=\n##\s|$)/mu);
  if (validationMatch?.[1]) {
    const rules = validationMatch[1]
      .split("\n")
      .map((line) => line.replace(/^\s*[-*]\s*/u, "").trim())
      .filter((line) => line.length > 0);
    if (rules.length > 0) {
      result.validationRules = rules;
    }
  }

  return result;
}
