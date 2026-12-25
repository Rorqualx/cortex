import type { PrefixRule, BannedPrefix, PolicyEvaluation, ExecPolicyDecision } from "./types.js";

/**
 * Normalize a token for matching (lowercase, trim).
 */
function normalizeToken(token: string): string {
  return token.trim().toLowerCase();
}

/**
 * Parse a pattern string like "git status" or ["git", "status"] into tokens.
 */
export function parsePatternTokens(pattern: string | string[]): string[] {
  if (Array.isArray(pattern)) {
    return pattern.map(normalizeToken);
  }
  return pattern.split(/\s+/).map(normalizeToken).filter(Boolean);
}

/**
 * Parse a pattern field from TOML into the alternatives format.
 * pattern: ["git", "status"] → [["git"], ["status"]]
 * pattern: [["git", "rg"], "status"] → [["git", "rg"], ["status"]]
 */
export function parseAlternatives(
  pattern: string | string[] | Array<string | string[]>,
): string[][] {
  if (!Array.isArray(pattern)) {
    return [parsePatternTokens(pattern)];
  }
  return pattern.map((item) => {
    if (Array.isArray(item)) {
      return item.map(normalizeToken).filter(Boolean);
    }
    return parsePatternTokens(item);
  });
}

/**
 * Check if command tokens match a prefix rule pattern.
 * Each pattern element is a set of alternatives that must match
 * the corresponding command token.
 */
export function matchesPrefix(commandTokens: string[], pattern: string[][]): boolean {
  if (pattern.length === 0) {
    return false;
  }
  if (commandTokens.length < pattern.length) {
    return false;
  }

  for (let i = 0; i < pattern.length; i++) {
    const alternatives = pattern[i];
    const commandToken = commandTokens[i];
    // `?.`: i < pattern.length keeps the index in bounds; an impossible hole
    // simply fails the match instead of throwing.
    if (!alternatives?.some((alt) => alt === commandToken)) {
      return false;
    }
  }
  return true;
}

/**
 * Tokenize a shell command string into tokens.
 * Simple shlex-like splitting: respects single and double quotes,
 * backslash escapes.
 */
export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (const ch of command) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === " " && !inSingle && !inDouble) {
      if (current) {
        tokens.push(normalizeToken(current));
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) {
    tokens.push(normalizeToken(current));
  }
  return tokens;
}

/**
 * Evaluate a command against a set of prefix rules.
 * Returns all matching rules.
 */
export function evaluateRules(commandTokens: string[], rules: PrefixRule[]): PrefixRule[] {
  const matched: PrefixRule[] = [];
  for (const rule of rules) {
    if (matchesPrefix(commandTokens, rule.pattern)) {
      matched.push(rule);
    }
  }
  return matched;
}

/**
 * Evaluate a command against banned prefixes.
 */
export function evaluateBanned(
  commandTokens: string[],
  banned: BannedPrefix[],
): BannedPrefix | undefined {
  for (const b of banned) {
    if (
      matchesPrefix(
        commandTokens,
        b.pattern.map((p) => [p]),
      )
    ) {
      return b;
    }
  }
  return undefined;
}

/**
 * Resolve the effective decision from matched rules.
 * When multiple rules match at the SAME specificity (same pattern length),
 * strictest wins: forbidden > prompt > allow.
 * When rules match at DIFFERENT specificity, the longest (most specific) match wins.
 */
export function effectiveDecision(matchedRules: PrefixRule[]): ExecPolicyDecision {
  if (matchedRules.length === 0) {
    return "prompt";
  }

  // Group by specificity (pattern length)
  const bySpec = new Map<number, ExecPolicyDecision[]>();
  for (const rule of matchedRules) {
    const len = rule.pattern.length;
    const existing = bySpec.get(len) ?? [];
    existing.push(rule.decision);
    bySpec.set(len, existing);
  }

  // Use the most specific group (longest pattern)
  const maxSpec = Math.max(...bySpec.keys());
  const decisions = bySpec.get(maxSpec) ?? [];

  // Within same specificity, strictest wins
  if (decisions.includes("forbidden")) {
    return "forbidden";
  }
  if (decisions.includes("prompt")) {
    return "prompt";
  }
  return "allow";
}

/**
 * Full evaluation of a command against a policy.
 */
export function evaluatePolicy(
  command: string,
  policy: { rules: Map<string, PrefixRule[]>; banned: BannedPrefix[] },
): PolicyEvaluation {
  const tokens = tokenizeCommand(command);
  if (tokens.length === 0) {
    return { decision: "prompt", matchedRules: [], matched: false };
  }

  // Check banned first
  const bannedMatch = evaluateBanned(tokens, policy.banned);
  if (bannedMatch) {
    const hint = buildEvaluationHint({
      commandTokens: tokens,
      policy,
      decision: "forbidden",
      bannedMatch,
      matchedRules: [],
    });
    return {
      decision: "forbidden",
      matchedRules: [],
      bannedMatch,
      matched: true,
      ...(hint ? { hint } : {}),
    };
  }

  // Lookup rules by first token
  const firstToken = tokens[0];
  if (firstToken === undefined) {
    return { decision: "prompt", matchedRules: [], matched: false };
  }
  const rules = policy.rules.get(firstToken) ?? [];

  // Also check wildcard rules ("*" matches everything)
  const wildcardRules = policy.rules.get("*") ?? [];
  const allCandidateRules = [...rules, ...wildcardRules];

  const matchedRules = evaluateRules(tokens, allCandidateRules);

  if (matchedRules.length === 0) {
    const hint = buildEvaluationHint({
      commandTokens: tokens,
      policy,
      decision: "prompt",
      matchedRules: [],
    });
    return { decision: "prompt", matchedRules: [], matched: false, ...(hint ? { hint } : {}) };
  }

  const decision = effectiveDecision(matchedRules);
  const hint = buildEvaluationHint({ commandTokens: tokens, policy, decision, matchedRules });
  return {
    decision,
    matchedRules,
    matched: true,
    ...(hint ? { hint } : {}),
  };
}

// ── QW-5 (2026-12-24): corrective deny payload ───────────────────────

const MAX_NEAREST_ALTERNATIVES = 3;

/** Render a rule's first-alternative path as a suggested command ("git status"). */
function formatRuleAsCommand(rule: PrefixRule): string {
  return rule.pattern
    .map((alternatives) => alternatives[0] ?? "")
    .filter(Boolean)
    .join(" ")
    .trim();
}

/**
 * Lexically nearest permitted alternatives: allow rules reachable from the
 * command's first token (including wildcard rules), rendered as commands.
 */
function nearestPermittedAlternatives(
  commandTokens: string[],
  policy: { rules: Map<string, PrefixRule[]> },
): string[] {
  const firstToken = commandTokens[0];
  if (firstToken === undefined) {
    return [];
  }
  const candidates = [...(policy.rules.get(firstToken) ?? []), ...(policy.rules.get("*") ?? [])];
  const out: string[] = [];
  for (const rule of candidates) {
    if (rule.decision !== "allow") {
      continue;
    }
    const text = formatRuleAsCommand(rule);
    if (text && !out.includes(text)) {
      out.push(text);
    }
    if (out.length >= MAX_NEAREST_ALTERNATIVES) {
      break;
    }
  }
  return out;
}

/**
 * Derives the corrective hint for a non-allow decision. An operator-authored
 * hint (on the matched banned prefix or strictest matched rule) wins verbatim;
 * otherwise the hint is composed from the matched justification plus the
 * nearest permitted alternatives.
 */
function buildEvaluationHint(params: {
  commandTokens: string[];
  policy: { rules: Map<string, PrefixRule[]> };
  decision: ExecPolicyDecision;
  bannedMatch?: BannedPrefix;
  matchedRules: PrefixRule[];
}): string | undefined {
  const { bannedMatch, matchedRules, commandTokens, policy, decision } = params;
  if (decision === "allow") {
    return undefined;
  }
  const alternatives = nearestPermittedAlternatives(commandTokens, policy);
  const alternativeText =
    alternatives.length > 0
      ? ` Nearest permitted: ${alternatives.map((alt) => `${alt}`).join(", ")}.`
      : "";
  if (bannedMatch) {
    if (bannedMatch.hint) {
      return bannedMatch.hint;
    }
    const why = bannedMatch.justification ?? "the command matches a banned prefix";
    return `${why}.${alternativeText}`;
  }
  const strictest =
    matchedRules.find((rule) => rule.decision === "forbidden") ??
    matchedRules.find((rule) => rule.decision === "prompt") ??
    matchedRules[0];
  if (strictest?.hint) {
    return strictest.hint;
  }
  if (strictest) {
    const why =
      strictest.justification ?? `the command matched a rule with decision ${strictest.decision}`;
    return `${why}.${alternativeText}`;
  }
  if (alternatives.length === 0) {
    return undefined;
  }
  return `no rule matched this command.${alternativeText}`;
}

/**
 * QW-5 (2026-12-24): model-facing denial message with the corrective payload —
 * why the command was not allowed plus the nearest permitted alternatives.
 * Use this in the exec tool forbidden error and approval prompts.
 */
export function formatPolicyDenialMessage(command: string, evaluation: PolicyEvaluation): string {
  const base = `Command not permitted by exec policy: ${command}`;
  return evaluation.hint ? `${base} — ${evaluation.hint}` : base;
}
