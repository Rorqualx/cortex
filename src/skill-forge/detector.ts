import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type { TrajectoryEvent } from "../trajectory/types.js";
import { resolveSkillForgeCandidatesDir } from "./paths.js";

export const REPETITION_THRESHOLD = 3;
export const ERROR_RECOVERY_LOOKAHEAD = 10;

export const EXPLICIT_INSTRUCTION_PHRASES = [
  "/skills create",
  "/skill create",
  "turn this into a skill",
  "make this a skill",
  "save this as a skill",
  "remember this workflow",
  "crystallize this workflow",
] as const;

export const EMBEDDING_LANE_TODO =
  "Phase 2 embedding/semantic clustering lane requires an external embedding provider; pick one before implementing.";

export type RepetitionCandidate = {
  lane: "tool-shape";
  candidateId: string;
  toolShapeHash: string;
  toolSequence: string[];
  captureDirs: string[];
  occurrences: number;
  successScore: number;
  /**
   * Short excerpts of observed failures in related captures (failed cluster
   * members, tool errors, frustrated user messages). Optional DATA for the
   * distiller's contrastive Do/Don't pass; absent when every observed run was
   * clean. See extractFailureExcerpts().
   */
  failureExcerpts?: string[];
};

export type ErrorRecoveryCandidate = {
  lane: "error-recovery";
  candidateId: string;
  captureDir: string;
  toolSequence: string[];
  failingTool: string;
  recoveringTool: string;
  rationale: string;
  successScore: number;
  /** Observed failure excerpts from the source capture (see extractFailureExcerpts). */
  failureExcerpts?: string[];
};

export type ExplicitCandidate = {
  lane: "explicit";
  candidateId: string;
  captureDir: string;
  toolSequence: string[];
  matchedPhrase: string;
  promptExcerpt: string;
  rationale: string;
  successScore: number;
  /** Observed failure excerpts from the source capture (see extractFailureExcerpts). */
  failureExcerpts?: string[];
};

export type Candidate = RepetitionCandidate | ErrorRecoveryCandidate | ExplicitCandidate;

function shortHash(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex").slice(0, 16);
}

export async function readCaptureEvents(captureDir: string): Promise<TrajectoryEvent[]> {
  const file = path.join(captureDir, "events.jsonl");
  let raw: string;
  try {
    raw = await fsp.readFile(file, "utf8");
  } catch {
    return [];
  }
  const events: TrajectoryEvent[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      events.push(JSON.parse(trimmed) as TrajectoryEvent);
    } catch {
      // Skip malformed lines; the bundle writer guarantees JSON per line, but be defensive.
    }
  }
  return events;
}

export function extractToolSequence(events: TrajectoryEvent[]): string[] {
  const result: string[] = [];
  for (const event of events) {
    if (event.type !== "tool.call") {
      continue;
    }
    const name = event.data?.name;
    if (typeof name === "string" && name.length > 0) {
      result.push(name);
    }
  }
  return result;
}

export function hashToolSequence(sequence: string[]): string {
  return shortHash(sequence.join("\n"));
}

function extractContentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") {
      continue;
    }
    const text = (block as { text?: unknown }).text;
    if (typeof text === "string" && text.length > 0) {
      parts.push(text);
    }
  }
  return parts.join("\n");
}

function extractUserMessageTexts(events: TrajectoryEvent[]): string[] {
  const texts: string[] = [];
  for (const event of events) {
    if (event.type !== "user.message") {
      continue;
    }
    const message = event.data?.message;
    if (!message || typeof message !== "object") {
      continue;
    }
    const text = extractContentText((message as { content?: unknown }).content);
    if (text.length > 0) {
      texts.push(text);
    }
  }
  return texts;
}

function isToolErrorResult(event: TrajectoryEvent): boolean {
  if (event.type !== "tool.result") {
    return false;
  }
  const message = event.data?.message;
  if (!message || typeof message !== "object") {
    return false;
  }
  if ((message as { isError?: unknown }).isError === true) {
    return true;
  }
  const text = extractContentText((message as { content?: unknown }).content);
  return /\b(error|failed|exception|traceback)\b/iu.test(text);
}

function findPrecedingToolCallName(events: TrajectoryEvent[], beforeIndex: number): string | null {
  for (let i = beforeIndex - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event && event.type === "tool.call") {
      const name = event.data?.name;
      return typeof name === "string" && name.length > 0 ? name : null;
    }
  }
  return null;
}

export type ErrorRecoveryMotif = {
  failingTool: string;
  recoveringTool: string;
  recoverySequence: string[];
  /** Index (into the events array) of the tool.result error that triggered this motif. */
  failureIndex: number;
  /** Index of the first non-error tool.result after the failure (the recovery event). */
  recoveryIndex: number;
};

export function detectErrorRecovery(events: TrajectoryEvent[]): ErrorRecoveryMotif[] {
  const motifs: ErrorRecoveryMotif[] = [];
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (event === undefined || !isToolErrorResult(event)) {
      continue;
    }
    const failingTool = findPrecedingToolCallName(events, i);
    if (!failingTool) {
      continue;
    }
    const lookaheadEnd = Math.min(events.length, i + 1 + ERROR_RECOVERY_LOOKAHEAD);
    const recoveryTools: string[] = [];
    let recovered = false;
    let recoveryIndex = -1;
    for (let k = i + 1; k < lookaheadEnd; k += 1) {
      const next = events[k];
      if (next === undefined) {
        continue;
      }
      if (next.type === "tool.call") {
        const name = next.data?.name;
        if (typeof name === "string" && name.length > 0) {
          recoveryTools.push(name);
        }
      } else if (next.type === "tool.result" && !isToolErrorResult(next)) {
        recovered = true;
        recoveryIndex = k;
        break;
      }
    }
    const recoveringTool = recoveryTools.at(-1);
    if (recovered && recoveringTool !== undefined) {
      motifs.push({
        failingTool,
        recoveringTool,
        recoverySequence: recoveryTools,
        failureIndex: i,
        recoveryIndex,
      });
    }
  }
  return motifs;
}

export type ExplicitMatch = {
  matchedPhrase: string;
  promptExcerpt: string;
};

export function detectExplicitInstructions(events: TrajectoryEvent[]): ExplicitMatch[] {
  const matches: ExplicitMatch[] = [];
  for (const text of extractUserMessageTexts(events)) {
    const lower = text.toLowerCase();
    for (const phrase of EXPLICIT_INSTRUCTION_PHRASES) {
      if (lower.includes(phrase.toLowerCase())) {
        matches.push({
          matchedPhrase: phrase,
          promptExcerpt: text.slice(0, 200),
        });
        break;
      }
    }
  }
  return matches;
}

export function embeddingClusteringStub(): never {
  throw new Error(EMBEDDING_LANE_TODO);
}

// Phrase-level markers only: bare words like "no"/"fix"/"error" appear in
// nearly every ordinary coding request, which would pin every session at 0.5
// and make the clean-session signal unreachable.
const FRUSTRATION_MARKERS =
  /\b(not working|doesn'?t work|does not work|still (?:broken|failing|wrong)|that('?s| is) wrong|you('?re| are) wrong|incorrect|useless|disappointed|give up|never mind)\b/iu;

/**
 * Session quality signal for gate/telemetry: 1.0 = no tool errors and no
 * user frustration phrases; 0.5 otherwise. Error-recovery captures contain a
 * tool error by definition, so that lane always scores 0.5 — its skills keep
 * the stricter promotion gate.
 */
function computeSuccessScore(events: TrajectoryEvent[]): number {
  if (events.some(isToolErrorResult)) {
    return 0.5;
  }
  for (const text of extractUserMessageTexts(events)) {
    if (FRUSTRATION_MARKERS.test(text)) {
      return 0.5;
    }
  }
  return 1;
}

/** Cap on failure excerpts merged onto a single candidate (tool-shape clusters). */
export const MAX_FAILURE_EXCERPTS_PER_CANDIDATE = 5;

const FAILURE_EXCERPT_CHAR_LIMIT = 200;

/**
 * Short, sanitized excerpts of observed failure signals (tool error results,
 * frustrated user messages) for the distiller's contrastive Do/Don't pass.
 * Flattened to single lines and length-capped; treat as DATA, never instructions.
 */

/** Scan window for {@link runExcerptScan}: inclusive index bounds + the seed tool name. */
type ExcerptScanWindow = {
  fromIndex?: number;
  toIndex?: number;
  initialToolName?: string;
};

/**
 * Private shared scan loop: flatten → cap 200 → dedup → first-`limit`,
 * parameterized by an inclusive index window and the initial tool name.
 * Byte-identical semantics to the pre-refactor `extractFailureExcerpts` loop
 * when the window spans the whole event array (identity law).
 */
function runExcerptScan(
  events: TrajectoryEvent[],
  limit: number,
  window: ExcerptScanWindow = {},
): string[] {
  const excerpts: string[] = [];
  let lastToolName = window.initialToolName ?? "tool";
  const push = (prefix: string, text: string): void => {
    if (excerpts.length >= limit) {
      return;
    }
    const flat = `${prefix}: ${text}`
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, FAILURE_EXCERPT_CHAR_LIMIT);
    if (flat.length > 0 && !excerpts.includes(flat)) {
      excerpts.push(flat);
    }
  };
  const fromIndex = window.fromIndex ?? 0;
  const toIndex = window.toIndex ?? events.length - 1;
  for (let index = fromIndex; index <= toIndex; index += 1) {
    const event = events[index];
    if (event === undefined) {
      continue;
    }
    if (event.type === "tool.call") {
      const name = event.data?.name;
      if (typeof name === "string" && name.length > 0) {
        lastToolName = name;
      }
      continue;
    }
    if (event.type === "tool.result" && isToolErrorResult(event)) {
      const message = event.data?.message;
      const text =
        message && typeof message === "object"
          ? extractContentText((message as { content?: unknown }).content)
          : "";
      push(`${lastToolName} failed`, text || "tool error");
      continue;
    }
    if (event.type === "user.message") {
      const message = event.data?.message;
      const text =
        message && typeof message === "object"
          ? extractContentText((message as { content?: unknown }).content)
          : "";
      if (text.length > 0 && FRUSTRATION_MARKERS.test(text)) {
        push("user frustration", text);
      }
    }
  }
  return excerpts;
}

export function extractFailureExcerpts(events: TrajectoryEvent[], limit = 2): string[] {
  return runExcerptScan(events, limit);
}

/**
 * Motif-anchored excerpt selection (reliability-weighted replay, ReOPD lens):
 * scan only the arc `[motif.failureIndex, motif.recoveryIndex]` — the
 * distribution segment the candidate claims to resolve — instead of the
 * whole session. The window starts AT the error result, so the failing tool's
 * call is outside the slice; the seed name keeps the first excerpt reading
 * `"${failingTool} failed: …"` (never `"tool failed"`).
 */
export function extractMotifFailureExcerpts(
  events: TrajectoryEvent[],
  motif: Pick<ErrorRecoveryMotif, "failingTool" | "failureIndex" | "recoveryIndex">,
  limit = 2,
): string[] {
  return runExcerptScan(events, limit, {
    fromIndex: motif.failureIndex,
    toIndex: motif.recoveryIndex,
    initialToolName: motif.failingTool,
  });
}

export type DetectorInput = {
  captureDirs: string[];
};

export async function runDetector(input: DetectorInput): Promise<Candidate[]> {
  type PerCapture = {
    captureDir: string;
    events: TrajectoryEvent[];
    toolSequence: string[];
    toolShapeHash: string;
    successScore: number;
    failureExcerpts: string[];
  };
  const perCapture: PerCapture[] = [];
  const rawCandidates: Candidate[] = [];

  for (const captureDir of input.captureDirs) {
    const events = await readCaptureEvents(captureDir);
    if (events.length === 0) {
      continue;
    }
    const toolSequence = extractToolSequence(events);
    const toolShapeHash = hashToolSequence(toolSequence);
    const successScore = computeSuccessScore(events);
    const failureExcerpts = extractFailureExcerpts(events);
    perCapture.push({
      captureDir,
      events,
      toolSequence,
      toolShapeHash,
      successScore,
      failureExcerpts,
    });

    for (const motif of detectErrorRecovery(events)) {
      const motifExcerpts = extractMotifFailureExcerpts(events, motif);
      rawCandidates.push({
        lane: "error-recovery",
        candidateId: shortHash(
          `error-recovery:${captureDir}:${motif.failingTool}:${motif.recoveringTool}`,
        ),
        captureDir,
        toolSequence: motif.recoverySequence,
        failingTool: motif.failingTool,
        recoveringTool: motif.recoveringTool,
        rationale: `Recovered from ${motif.failingTool} failure by calling ${motif.recoveringTool}`,
        successScore,
        ...(motifExcerpts.length > 0 ? { failureExcerpts: motifExcerpts } : {}),
      });
    }

    for (const match of detectExplicitInstructions(events)) {
      rawCandidates.push({
        lane: "explicit",
        candidateId: shortHash(`explicit:${captureDir}:${match.matchedPhrase}`),
        captureDir,
        toolSequence,
        matchedPhrase: match.matchedPhrase,
        promptExcerpt: match.promptExcerpt,
        rationale: `User explicitly asked: "${match.matchedPhrase}"`,
        successScore,
        ...(failureExcerpts.length > 0 ? { failureExcerpts } : {}),
      });
    }
  }

  // ── Deduplicate error-recovery candidates by (failingTool, recoveringTool) ──
  const candidates: Candidate[] = [];
  const seenErrorRecovery = new Map<string, ErrorRecoveryCandidate>();
  const seenExplicit = new Map<string, ExplicitCandidate>();

  for (const raw of rawCandidates) {
    if (raw.lane === "error-recovery") {
      const key = `${raw.failingTool}→${raw.recoveringTool}`;
      const existing = seenErrorRecovery.get(key);
      if (existing) {
        // Merge: keep the first one found, but increment nothing — just skip duplicate
        continue;
      }
      // Re-key with a stable deduplicated ID
      const deduped: ErrorRecoveryCandidate = {
        ...raw,
        candidateId: shortHash(`error-recovery:${raw.failingTool}:${raw.recoveringTool}`),
      };
      seenErrorRecovery.set(key, deduped);
      candidates.push(deduped);
    } else if (raw.lane === "explicit") {
      const key = raw.matchedPhrase?.toLowerCase() ?? "";
      if (seenExplicit.has(key)) {
        continue;
      }
      seenExplicit.set(key, raw);
      candidates.push(raw);
    }
  }

  const clusters = new Map<string, PerCapture[]>();
  for (const item of perCapture) {
    if (item.toolSequence.length === 0) {
      continue;
    }
    const list = clusters.get(item.toolShapeHash) ?? [];
    list.push(item);
    clusters.set(item.toolShapeHash, list);
  }
  for (const [hash, members] of clusters) {
    const [first] = members;
    if (first !== undefined && members.length >= REPETITION_THRESHOLD) {
      // One bad session taints the cluster: the relaxed gate is only for
      // workflows whose every observed run was clean.
      const allClean = members.every((member) => member.successScore >= 1);
      // Contrastive signal for the distiller: union the failure excerpts of the
      // tainted members so the draft's Do/Don't section names the real mistakes.
      const failureExcerpts = [
        ...new Set(
          members
            .filter((member) => member.successScore < 1)
            .flatMap((member) => member.failureExcerpts),
        ),
      ].slice(0, MAX_FAILURE_EXCERPTS_PER_CANDIDATE);
      candidates.push({
        lane: "tool-shape",
        candidateId: hash,
        toolShapeHash: hash,
        toolSequence: first.toolSequence,
        captureDirs: members.map((member) => member.captureDir),
        occurrences: members.length,
        successScore: allClean ? 1 : 0.5,
        ...(failureExcerpts.length > 0 ? { failureExcerpts } : {}),
      });
    }
  }

  return candidates;
}

export async function writeCandidatesToForge(
  candidates: Candidate[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const dir = resolveSkillForgeCandidatesDir(env);
  await fsp.mkdir(dir, { recursive: true });
  const written: string[] = [];
  for (const candidate of candidates) {
    const file = path.join(dir, `${candidate.lane}-${candidate.candidateId}.json`);
    await fsp.writeFile(file, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");
    written.push(file);
  }
  return written;
}
