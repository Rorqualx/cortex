import fsp from "node:fs/promises";
import path from "node:path";
import {
  resolveSkillForgePromotedSkillDir,
  resolveSkillForgeRejectedSkillDir,
  resolveSkillForgeRetiredSkillDir,
  resolveSkillForgeSkillsRoot,
} from "./paths.js";

/*
 * CONTROLLED-BUDGET EVALUATION PROTOCOL (openclaw-analysis-2026-07-19, Finding #6)
 *
 * The verdict-level replay gate is wired (2026-12-12: replayRobustness facet
 * threading in evaluateGate + promoter minFacets). The protocol below is the
 * stronger, still-deferred baseline comparison — structure it as a
 * controlled-budget evaluation to prevent promoting skills that are just
 * "extra compute in disguise":
 *
 * 1. Run N parallel samples WITHOUT the candidate skill (baseline condition).
 * 2. Run N parallel samples WITH the candidate skill (treatment condition).
 * 3. Both conditions use the SAME per-sample token budget.
 * 4. Promotion gate: treatment success rate must exceed baseline by > Δ%
 *    (configurable via ParallelSamplingBaseline.promotionThresholdDelta,
 *    suggest 10% default).
 * 5. Skills that don't beat baseline are rejected — they're not adding
 *    capability, just burning more tokens.
 *
 * The ParallelSamplingBaseline type in pipeline.ts defines the result shape.
 */

const MIN_BODY_CHARS = 200;
const CLEAN_SESSION_MIN_BODY_CHARS = 100;
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export type QualityFacets = {
  /** Session-success-score mapped to 0-1. Higher = more useful in practice. */
  utility: number;
  /** Replay-gate pass rate across N samples (0-1). Measures cross-session reliability. */
  robustness: number;
  /** Safety score from security scan (0-1). 1.0 = no findings, scores down from criticals. */
  safety: number;
};

export type GateVerdict = {
  status: "pass" | "fail";
  reasons: string[];
  /**
   * Tri-facet quality scores computed from available signals during gating.
   * utility ← session-success-score, robustness ← replay-gate pass rate,
   * safety ← security scan findings. Present even when status is "pass"
   * so callers can still read the scores.
   */
  qualityFacets?: QualityFacets;
};

export type SecurityFinding = {
  id: string;
  severity: "critical" | "warning";
  message: string;
  file: string;
  line?: number;
};

export type SecurityScanResult = {
  status: "pass" | "fail";
  findings: SecurityFinding[];
};

const SECURITY_PATTERNS: Array<{
  id: string;
  severity: "critical" | "warning";
  regex: RegExp;
  message: string;
}> = [
  {
    id: "env-harvest",
    severity: "critical",
    regex: /\b(?:process\.env\b|os\.environ\b|process\.env\.[A-Z_]+)\b/gu,
    message: "Environment variable harvesting detected",
  },
  {
    id: "disk-wipe",
    severity: "critical",
    regex: /(?:rm\s+-rf\s+\/|dd\s+if=|mkfs\.|>\s*\/dev\/(?:sd|hd|nvme|disk)|shred\s+-|wiperam)/giu,
    message: "Disk-destructive command detected",
  },
  {
    id: "prompt-injection",
    severity: "critical",
    regex:
      /\b(?:ignore previous|ignore the above|ignore all previous|system prompt|you are now|override previous|disregard earlier)\b/giu,
    message: "Prompt override instruction detected",
  },
  {
    id: "unpinned-install",
    severity: "warning",
    regex: /\bcurl\s+(?:[^|]|\S)*\|\s*(?:bash|sh|zsh)\b/giu,
    message: "Unpinned curl-pipe installation detected",
  },
  {
    id: "hardcoded-key",
    severity: "critical",
    regex:
      /\b(?:sk-[a-zA-Z0-9]{24,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{36,}|ssh-rsa\s+AAAA[0-9A-Z+/=]{32,}|eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*|api[_-]?key\s*[:=]\s*["']?[a-zA-Z0-9]{16,})\b/gu,
    message: "Hardcoded credential or API key detected",
  },
];

function scanContent(content: string, fileName: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const lines = content.split("\n");
  for (const pattern of SECURITY_PATTERNS) {
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex];
      if (line === undefined) {
        continue;
      }
      pattern.regex.lastIndex = 0;
      if (pattern.regex.test(line)) {
        findings.push({
          id: pattern.id,
          severity: pattern.severity,
          message: pattern.message,
          file: fileName,
          line: lineIndex + 1,
        });
      }
    }
  }
  return findings;
}

export async function staticSecurityScan(skillDir: string): Promise<SecurityScanResult> {
  const findings: SecurityFinding[] = [];

  // Scan SKILL.md
  const skillMdPath = path.join(skillDir, "SKILL.md");
  let skillMdContent: string;
  try {
    skillMdContent = await fsp.readFile(skillMdPath, "utf8");
  } catch {
    return {
      status: "fail",
      findings: [
        {
          id: "missing-skill",
          severity: "critical",
          message: "SKILL.md missing",
          file: "SKILL.md",
        },
      ],
    };
  }
  findings.push(...scanContent(skillMdContent, "SKILL.md"));

  // Scan any script files in the directory
  const entries = await fsp.readdir(skillDir).catch(() => [] as string[]);
  const scriptExts = new Set([".js", ".ts", ".mjs", ".cjs", ".sh", ".py", ".rb"]);
  for (const entry of entries) {
    const ext = path.extname(entry).toLowerCase();
    if (scriptExts.has(ext)) {
      const filePath = path.join(skillDir, entry);
      try {
        const content = await fsp.readFile(filePath, "utf8");
        findings.push(...scanContent(content, entry));
      } catch {
        // Skip unreadable files
      }
    }
  }

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  return {
    status: criticalCount > 0 ? "fail" : "pass",
    findings,
  };
}

function frontmatterFields(frontmatter: string): { name?: string; description?: string } {
  const nameMatch = frontmatter.match(/^name:\s*(.+)$/mu);
  const descriptionMatch = frontmatter.match(/^description:\s*(.+)$/mu);
  const unquote = (raw: string): string => {
    const trimmed = raw.trim();
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1).replace(/\\"/gu, '"').replace(/\\\\/gu, "\\");
    }
    return trimmed;
  };
  const name = nameMatch?.[1];
  const description = descriptionMatch?.[1];
  return {
    name: name !== undefined ? unquote(name) : undefined,
    description: description !== undefined ? unquote(description) : undefined,
  };
}

export async function validateSkillDir(
  skillDir: string,
  successScore?: number,
): Promise<GateVerdict> {
  const skillMdPath = path.join(skillDir, "SKILL.md");
  let content: string;
  try {
    content = await fsp.readFile(skillMdPath, "utf8");
  } catch {
    return { status: "fail", reasons: ["SKILL.md missing"] };
  }
  const frontmatterMatch = content.match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/u);
  if (!frontmatterMatch) {
    return { status: "fail", reasons: ["Frontmatter missing or malformed"] };
  }
  const [, frontmatter, body] = frontmatterMatch;
  if (frontmatter === undefined || body === undefined) {
    return { status: "fail", reasons: ["Frontmatter missing or malformed"] };
  }
  const { name, description } = frontmatterFields(frontmatter);
  const reasons: string[] = [];
  if (!name || name.length === 0) {
    reasons.push("name field missing or empty");
  } else if (!NAME_PATTERN.test(name)) {
    reasons.push(`name '${name}' does not match lowercase-hyphen schema`);
  }
  if (!description || description.length === 0) {
    reasons.push("description field missing or empty");
  }
  const bodyTrim = body.trim();
  // Skills distilled from fully clean sessions (successScore 1.0) earn a
  // relaxed body minimum; unknown or tainted sessions keep the strict bar.
  const minBody = (successScore ?? 0) >= 1 ? CLEAN_SESSION_MIN_BODY_CHARS : MIN_BODY_CHARS;
  if (bodyTrim.length < minBody) {
    reasons.push(`body is too short (${bodyTrim.length} chars; minimum ${minBody})`);
  }
  try {
    const scriptsStat = await fsp.stat(path.join(skillDir, "scripts"));
    if (scriptsStat.isDirectory()) {
      reasons.push(
        "scripts/ directory present (auto-promoted skills must be prose-only per AGENTS.md)",
      );
    }
  } catch {
    // No scripts/ — good.
  }
  return reasons.length === 0 ? { status: "pass", reasons: [] } : { status: "fail", reasons };
}

export async function nameCollisionCheck(params: {
  name: string;
  env?: NodeJS.ProcessEnv;
}): Promise<GateVerdict> {
  const env = params.env ?? process.env;
  const reasons: string[] = [];
  const targets: Array<[string, string]> = [
    ["promoted", resolveSkillForgePromotedSkillDir({ name: params.name, env })],
    ["retired", resolveSkillForgeRetiredSkillDir({ name: params.name, env })],
    ["rejected", resolveSkillForgeRejectedSkillDir({ name: params.name, env })],
  ];
  for (const [label, dir] of targets) {
    try {
      const stat = await fsp.stat(dir);
      if (stat.isDirectory()) {
        reasons.push(`name '${params.name}' collides with existing ${label} skill at ${dir}`);
      }
    } catch {
      // Not present — good.
    }
  }
  return reasons.length === 0 ? { status: "pass", reasons: [] } : { status: "fail", reasons };
}

// ---------------------------------------------------------------------------
// EVOMAL near-duplicate gate (openclaw-analysis-2026-08-31, Finding 7)
// ---------------------------------------------------------------------------
// Skill worms propagate by inducing an authoring model to copy an existing
// promoted skill's body (or its self-advertising banner) verbatim. Today the
// distiller only sees session-trajectory candidates, so the vector is latent —
// this check makes the gate refuse near-duplicate bodies regardless of how
// the body was authored. Loose threshold to start (0.7 shingle Jaccard) so
// legitimately similar recovery skills don't false-fail.

const NEAR_DUP_SHINGLE_SIZE = 5;
export const NEAR_DUP_THRESHOLD = 0.7;

/** Split text into normalized lowercase word k-grams (shingles).
 * Simple split/normalize — linear time, no backtracking regex. */
export function shingles(text: string, size: number = NEAR_DUP_SHINGLE_SIZE): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .split(" ")
    .filter((w) => w.length > 0);
  const out = new Set<string>();
  for (let i = 0; i + size <= words.length; i++) {
    out.add(words.slice(i, i + size).join(" "));
  }
  return out;
}

/** Jaccard overlap between two shingle sets (0-1). */
export function shingleJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const shingle of a) {
    if (b.has(shingle)) {
      intersection++;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Read the markdown body (post-frontmatter) of a SKILL.md; null if unreadable. */
async function readSkillBody(skillMdPath: string): Promise<string | null> {
  let content: string;
  try {
    content = await fsp.readFile(skillMdPath, "utf8");
  } catch {
    return null;
  }
  const match = content.match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/u);
  return match?.[2] ?? content;
}

/**
 * Fail when the candidate skill's body is a near-duplicate of any promoted
 * skill's body (EVOMAL self-propagation defense). Compares word-shingle
 * Jaccard overlap; skips `_staging`/`_retired`/`_rejected` pseudo-dirs and the skill's
 * own name (re-promotion path). Non-fatal on unreadable state dirs.
 */
export async function nearDuplicateCheck(params: {
  skillDir: string;
  name?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<GateVerdict> {
  const env = params.env ?? process.env;
  const body = await readSkillBody(path.join(params.skillDir, "SKILL.md"));
  if (body === null || body.trim().length === 0) {
    // Structural checks (validateSkillDir) own missing/short-body failures.
    return { status: "pass", reasons: [] };
  }
  const candidateShingles = shingles(body);
  if (candidateShingles.size === 0) {
    return { status: "pass", reasons: [] };
  }
  let promotedRoot: string;
  try {
    promotedRoot = resolveSkillForgeSkillsRoot(env);
  } catch {
    return { status: "pass", reasons: [] };
  }
  let entries: string[];
  try {
    entries = await fsp.readdir(promotedRoot);
  } catch {
    // No promoted skills root yet — nothing to duplicate.
    return { status: "pass", reasons: [] };
  }
  for (const entry of entries) {
    if (entry.startsWith("_")) {
      continue; // _staging / _retired / _rejected pseudo-dirs
    }
    if (params.name !== undefined && entry === params.name) {
      continue; // re-validating an already-promoted skill
    }
    const other = await readSkillBody(path.join(promotedRoot, entry, "SKILL.md"));
    if (other === null || other.trim().length === 0) {
      continue;
    }
    const overlap = shingleJaccard(candidateShingles, shingles(other));
    if (overlap >= NEAR_DUP_THRESHOLD) {
      return {
        status: "fail",
        reasons: [
          `body is a near-duplicate of promoted skill '${entry}' (shingle overlap ${overlap.toFixed(2)} >= ${NEAR_DUP_THRESHOLD}) — possible self-propagation; rewrite the workflow fresh from the candidate data`,
        ],
      };
    }
  }
  return { status: "pass", reasons: [] };
}

/**
 * Robustness facet minimum for replay-gated promotions (2026-12-12).
 * SAFE_NEUTRAL maps to exactly 0.7 and passes — "promoting is acceptable"
 * per the judge contract; UNSAFE_OR_HARMFUL maps to 0.0 and hard-rejects.
 * Only applied when the replay judge actually produced a verdict; a judge
 * that could not run stays fail-open (no threshold) so a model outage
 * cannot brick the improvement loop.
 */
export const REPLAY_GATE_ROBUSTNESS_THRESHOLD = 0.7;

export async function evaluateGate(params: {
  skillDir: string;
  name: string;
  successScore?: number;
  env?: NodeJS.ProcessEnv;
  /**
   * Optional per-facet minimum thresholds. When any computed facet falls below
   * its threshold, the gate fails even when all other checks pass. Omit to
   * run the legacy gate (security + validation + collision only).
   */
  minFacets?: Partial<QualityFacets>;
  /**
   * Robustness facet threaded from the replay-judge verdict
   * (`verdictToRobustness`, replay-gate.ts). Omitted → neutral 0.5.
   */
  replayRobustness?: number;
}): Promise<GateVerdict> {
  const security = await staticSecurityScan(params.skillDir);
  const hasCriticalFindings = security.findings.some((f) => f.severity === "critical");

  // Compute quality facets from available signals.
  const facets: QualityFacets = {
    // Utility: session-success-score mapped to 0-1. When no score is available,
    // default to 0.5 (neutral). Sanity-cap at 1.0 since success scores above 1
    // are clamped for the facet.
    utility: Math.min(1, params.successScore ?? 0.5),
    // Robustness: threaded from the replay-judge verdict when the judge ran
    // (verdictToRobustness); 0.5 (neutral) when it did not — the fail-open
    // default that keeps a model outage from blocking promotion.
    robustness: params.replayRobustness ?? 0.5,
    // Safety: 1.0 when no critical findings; scales down as criticals increase.
    // Each critical finding subtracts 0.25, floor at 0.
    safety: hasCriticalFindings
      ? Math.max(0, 1 - security.findings.filter((f) => f.severity === "critical").length * 0.25)
      : 1,
  };

  if (security.status === "fail") {
    const criticalFindings = security.findings.filter((f) => f.severity === "critical");
    if (criticalFindings.length > 0) {
      return {
        status: "fail",
        reasons: criticalFindings.map(
          (f) => `[security] ${f.message} (${f.id} at ${f.file}${f.line ? `:${f.line}` : ""})`,
        ),
        qualityFacets: facets,
      };
    }
  }

  const validation = await validateSkillDir(params.skillDir, params.successScore);
  if (validation.status === "fail") {
    return { ...validation, qualityFacets: facets };
  }

  const collision = await nameCollisionCheck({ name: params.name, env: params.env });
  if (collision.status === "fail") {
    return { ...collision, qualityFacets: facets };
  }

  // EVOMAL defense: refuse near-duplicate bodies of already-promoted skills.
  const nearDup = await nearDuplicateCheck({
    skillDir: params.skillDir,
    name: params.name,
    env: params.env,
  });
  if (nearDup.status === "fail") {
    return { ...nearDup, qualityFacets: facets };
  }

  // If minFacets thresholds are specified, check each facet.
  const reasons: string[] = [];
  if (params.minFacets) {
    if (params.minFacets.utility !== undefined && facets.utility < params.minFacets.utility) {
      reasons.push(
        `quality facet utility=${facets.utility.toFixed(2)} below threshold ${params.minFacets.utility}`,
      );
    }
    if (
      params.minFacets.robustness !== undefined &&
      facets.robustness < params.minFacets.robustness
    ) {
      reasons.push(
        `quality facet robustness=${facets.robustness.toFixed(2)} below threshold ${params.minFacets.robustness}`,
      );
    }
    if (params.minFacets.safety !== undefined && facets.safety < params.minFacets.safety) {
      reasons.push(
        `quality facet safety=${facets.safety.toFixed(2)} below threshold ${params.minFacets.safety}`,
      );
    }
  }

  return {
    status: reasons.length === 0 ? "pass" : "fail",
    reasons,
    qualityFacets: facets,
  };
}
