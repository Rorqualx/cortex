/**
 * Skill Forge induction controller (v0 — deterministic trigger lane).
 *
 * Reads outcome-stamped telemetry (the invocationOutcome signal written by the
 * capture pipeline but never consumed) and, when a skill shows repeated
 * failing invocations, emits a data-only "induction proposal" JSON into the
 * candidates dir for the distiller/promoter pipeline to pick up. Pure
 * aggregation + file emission — no LLM calls, no clock reads, no detector.ts
 * edits (byte-clone helpers live here locally).
 */

import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { resolveSkillForgeCandidatesDir } from "./paths.js";
import {
  listTelemetryEntries,
  type SkillTelemetryEntry,
  type SkillUsageRecord,
} from "./telemetry.js";

export const INDUCTION_PROPOSAL_SCHEMA = "openclaw.skill-forge.induction-proposal.v1";

/** Trailing window of outcome-stamped usage records evaluated per skill. */
export const INDUCTION_WINDOW_SIZE = 20;
/** Minimum total stamped records before any trigger may fire (no-noise law). */
export const INDUCTION_MIN_STAMPED = 5;
/** Trailing wrong/missed run length that fires the streak trigger. */
export const INDUCTION_CONSECUTIVE_FAILURES = 2;
/** Window (wrong+missed)/windowSize share that fires the wrong-rate trigger. */
export const INDUCTION_WRONG_RATE = 0.5;
/** Max induction proposal files per skill in the candidates dir (cap law). */
export const INDUCTION_MAX_PROPOSALS_PER_SKILL = 3;

export type InductionTriggerReason = "consecutive-streak" | "wrong-rate";

export type InductionEvidence = {
  /** Stamped records actually evaluated (trailing window, ≤ INDUCTION_WINDOW_SIZE). */
  windowSize: number;
  /** Total outcome-stamped records observed (pre-window). */
  stampedCount: number;
  wrongCount: number;
  missedCount: number;
  correctCount: number;
  /** Length of the trailing wrong/missed run at the end of the window. */
  consecutiveStreak: number;
  /** (wrong + missed) / windowSize — 0 when the window is empty. */
  wrongRate: number;
};

export type InductionProposal = {
  schema: string;
  lane: "induction";
  candidateId: string;
  skillName: string;
  status: string;
  triggers: InductionTriggerReason[];
  evidence: InductionEvidence;
  suggestedAction: "induce-refinement";
  rationale: string;
};

export type InductionSweepReport = {
  scanned: number;
  proposalsEmitted: number;
  proposals: Array<{ skillName: string; triggers: InductionTriggerReason[]; file: string }>;
};

/** Sanitize a skill name for a filename (safeTrajectorySessionFileName precedent,
 * scoped to 80 chars — skill names, not 120-char session ids). */
function safeSkillName(name: string): string {
  const sanitized = name.replaceAll(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
  return /[A-Za-z0-9]/.test(sanitized) ? sanitized : "skill";
}

/** 8-hex digest for proposal ids (detector's shortHash is module-private — own copy). */
function inductionHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 8);
}

/** Aggregate a skill's usage log into induction evidence. Pure: no clock, no
 *  randomness; window = trailing INDUCTION_WINDOW_SIZE stamped records. */
export function aggregateEvidence(usageLog: ReadonlyArray<SkillUsageRecord>): InductionEvidence {
  const stamped = usageLog.filter((r) => r.invocationOutcome !== undefined);
  const window = stamped.slice(-INDUCTION_WINDOW_SIZE);
  let wrongCount = 0;
  let missedCount = 0;
  let correctCount = 0;
  for (const record of window) {
    if (record.invocationOutcome === "wrong") wrongCount++;
    else if (record.invocationOutcome === "missed") missedCount++;
    else if (record.invocationOutcome === "correct") correctCount++;
  }
  let consecutiveStreak = 0;
  for (let i = window.length - 1; i >= 0; i--) {
    const outcome = window[i]!.invocationOutcome;
    if (outcome === "wrong" || outcome === "missed") consecutiveStreak++;
    else break;
  }
  const wrongRate = window.length === 0 ? 0 : (wrongCount + missedCount) / window.length;
  return {
    windowSize: window.length,
    stampedCount: stamped.length,
    wrongCount,
    missedCount,
    correctCount,
    consecutiveStreak,
    wrongRate,
  };
}

/** Which induction triggers fire for this evidence. Empty when the evidence is
 *  too thin (no-noise law: fewer than INDUCTION_MIN_STAMPED total stamped). */
export function evaluateTriggers(evidence: InductionEvidence): InductionTriggerReason[] {
  if (evidence.stampedCount < INDUCTION_MIN_STAMPED) {
    return [];
  }
  const triggers: InductionTriggerReason[] = [];
  if (evidence.consecutiveStreak >= INDUCTION_CONSECUTIVE_FAILURES) {
    triggers.push("consecutive-streak");
  }
  if (evidence.wrongRate >= INDUCTION_WRONG_RATE) {
    triggers.push("wrong-rate");
  }
  return triggers;
}

/** Build the data-only proposal artifact. Pure: fixed rationale template, no
 *  timestamps anywhere; candidateId hashes the evidence (stable re-runs). */
export function buildProposal(
  entry: SkillTelemetryEntry,
  evidence: InductionEvidence,
  triggers: InductionTriggerReason[],
): InductionProposal {
  return {
    schema: INDUCTION_PROPOSAL_SCHEMA,
    lane: "induction",
    candidateId: `${safeSkillName(entry.name)}-${inductionHash(JSON.stringify(evidence))}`,
    skillName: entry.name,
    status: entry.status,
    triggers,
    evidence,
    suggestedAction: "induce-refinement",
    rationale:
      `Skill "${entry.name}" shows repeated failing invocations: trailing wrong/missed ` +
      `streak ${evidence.consecutiveStreak}, wrong-rate ${evidence.wrongRate.toFixed(2)} ` +
      `over the last ${evidence.windowSize} stamped invocations ` +
      `(${evidence.stampedCount} stamped total). Propose distilling a refinement of ` +
      `this skill from its recent failure window.`,
  };
}

/** Run one induction sweep over telemetry. Deterministic order (entries sorted
 *  by name, code-unit order), idempotent (hash-stamped file names), capped
 *  per skill. Creates the candidates dir only when a proposal is emitted. */
export async function runInductionSweep(
  params: {
    env?: NodeJS.ProcessEnv;
    readTelemetry?: typeof listTelemetryEntries;
  } = {},
): Promise<InductionSweepReport> {
  const env = params.env ?? process.env;
  const entries = await (params.readTelemetry ?? listTelemetryEntries)(env);
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const dir = resolveSkillForgeCandidatesDir(env);
  let existing: string[];
  try {
    existing = await fsp.readdir(dir);
  } catch {
    existing = [];
  }
  const proposals: InductionSweepReport["proposals"] = [];
  for (const entry of sorted) {
    const evidence = aggregateEvidence(entry.usageLog ?? []);
    if (evidence.windowSize === 0) {
      continue;
    }
    const triggers = evaluateTriggers(evidence);
    if (triggers.length === 0) {
      continue;
    }
    const proposal = buildProposal(entry, evidence, triggers);
    const fileName = `${proposal.lane}-${proposal.candidateId}.json`;
    // Idempotency law: exact evidence hash already emitted.
    if (existing.includes(fileName)) {
      continue;
    }
    // Cap law: at most INDUCTION_MAX_PROPOSALS_PER_SKILL files per safe name.
    const safeName = safeSkillName(entry.name);
    const ownFiles = existing.filter((f) => f.startsWith(`induction-${safeName}-`));
    if (ownFiles.length >= INDUCTION_MAX_PROPOSALS_PER_SKILL) {
      continue;
    }
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, fileName), `${JSON.stringify(proposal, null, 2)}\n`, "utf8");
    existing.push(fileName);
    proposals.push({ skillName: entry.name, triggers, file: fileName });
  }
  return {
    scanned: entries.length,
    proposalsEmitted: proposals.length,
    proposals,
  };
}
