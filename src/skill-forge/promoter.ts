import fsp from "node:fs/promises";
import path from "node:path";
import {
  scanSkillBundle,
  writeCapabilityScanSidecar,
  type CapabilityScanResult,
} from "./capability-scan.js";
import {
  judgeConstraintFidelity,
  writeConstraintFidelitySidecar,
  type ConstraintFidelityOutcome,
} from "./constraint-fidelity.js";
import { evaluateGate, REPLAY_GATE_ROBUSTNESS_THRESHOLD, type GateVerdict } from "./gate.js";
import { stampSkillLifecycleInFrontmatter } from "./lifecycle.js";
import {
  resolveSkillForgePromotedSkillDir,
  resolveSkillForgeRejectedSkillDir,
  resolveSkillForgeRetiredSkillDir,
  resolveSkillForgeStagedSkillDir,
} from "./paths.js";
import {
  verdictToRobustness,
  writeReplayGateSidecar,
  type LlmReplayGateResult,
} from "./replay-gate.js";
import {
  judgeSkillSecurity,
  writeSecurityJudgeSidecar,
  type SecurityJudgeOutcome,
} from "./security-judge.js";
import {
  listTelemetryEntries,
  readTelemetry,
  recordSkillDemotion,
  recordSkillLifecycle,
  recordSkillPromotion,
  recordSkillRejection,
} from "./telemetry.js";
import type { SkillLifecycle } from "./types.js";

/** Replay-gate consequence decision passed to the promoter (2026-12-12). */
export type ReplayGateDecision = {
  /** "advisory" records the verdict and never blocks; "gate" applies the
   * robustness threshold — fail-closed on UNSAFE_OR_HARMFUL, fail-open when
   * the judge itself could not run. */
  mode: "advisory" | "gate";
  result: LlmReplayGateResult;
};

export type PromotionResult =
  | {
      status: "promoted";
      name: string;
      promotedDir: string;
      verdict: GateVerdict;
      /**
       * Prompted-judge malicious-skill screen (advisory-first, 2026-10-14
       * QW3). Present only when the judge actually ran; skipped/failed runs
       * are logged but omitted. Never blocks promotion in advisory mode.
       */
      securityJudge?: SecurityJudgeOutcome;
      /**
       * Deterministic capability vector (display-only, 2026-10-15 QW2).
       * Which capability classes (shell-exec / fs-read / fs-write /
       * network-egress / credential-access) the bundle references; recorded
       * as a sidecar. Informational only — never blocks promotion.
       */
      capabilityScan?: CapabilityScanResult;
      /**
       * Replay-judge verdict, when the lane ran (advisory or gate mode;
       * 2026-12-12). Recorded as a sidecar next to SKILL.md.
       */
      replayGate?: LlmReplayGateResult;
      /**
       * Constraint-fidelity diff verdict (QW-3 2026-12-13): pass/skipped on
       * a completed promotion, recorded as a sidecar next to SKILL.md.
       * Blocked candidates never reach here — they reject before the rename.
       */
      constraintFidelity?: ConstraintFidelityOutcome;
    }
  | {
      status: "rejected";
      name: string;
      verdict: GateVerdict;
      /** Replay verdict that failed the gate, when the rejection came from it. */
      replayGate?: LlmReplayGateResult;
      /** Constraint-fidelity verdict that failed the gate, when the rejection
       * came from it (QW-3 2026-12-13): the candidate deleted constraint
       * lines the promoted version carried. */
      constraintFidelity?: ConstraintFidelityOutcome;
    };

/** Stamp the lifecycle marker into a skill directory's SKILL.md (best-effort). */
async function stampLifecycleInSkillMd(dir: string, lifecycle: SkillLifecycle): Promise<void> {
  const skillMdPath = path.join(dir, "SKILL.md");
  try {
    const content = await fsp.readFile(skillMdPath, "utf8");
    await fsp.writeFile(skillMdPath, stampSkillLifecycleInFrontmatter(content, lifecycle), "utf8");
  } catch {
    // A dir without SKILL.md cannot carry the marker; telemetry still records
    // the lifecycle.
  }
}

export async function promoteStagedSkill(params: {
  name: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  successScore?: number;
  scMechanism?:
    | "constraint_verification"
    | "strategy_comparison"
    | "reasoning_revisitation"
    | "none";
  /** LLM replay-gate outcome + consequence mode. Advisory records the verdict
   * and never blocks; "gate" applies the robustness threshold (fail-closed on
   * UNSAFE_OR_HARMFUL, fail-open when the judge did not run). */
  replayGate?: ReplayGateDecision;
}): Promise<PromotionResult> {
  const env = params.env ?? process.env;
  // Skills with no intrinsic self-correction mechanism need a higher bar:
  // they must come from a fully clean session (successScore >= 1).
  if (params.scMechanism === "none" && (params.successScore ?? 0) < 1) {
    return {
      status: "rejected",
      name: params.name,
      verdict: {
        status: "fail",
        reasons: ["scMechanism:none requires a clean session (successScore >= 1)"],
      },
    };
  }
  const stagedDir = resolveSkillForgeStagedSkillDir({ name: params.name, env });
  const promotedDir = resolveSkillForgePromotedSkillDir({ name: params.name, env });
  // Constraint-fidelity gate (QW-3, 2026-12-13): diff the staged candidate
  // against the currently promoted version BEFORE the regular gate — a
  // deleted constraint line (removed and not re-added anywhere) blocks
  // promotion with the precise reason, ahead of the incidental
  // name-collision failure a re-staged candidate would otherwise hit. New
  // skills (no prior promoted version) skip; a missing staged SKILL.md
  // fails open (the regular gate owns that failure). Soft rejection: the
  // verdict carries the reason and a sidecar lands in the staged dir; the
  // currently promoted skill and its telemetry entry stay untouched — a
  // rejected candidate must not corrupt the live entry.
  const constraintFidelity = await judgeConstraintFidelity({
    stagedDir,
    promotedDir,
    ...(params.now !== undefined ? { now: params.now } : {}),
  });
  if (constraintFidelity.status === "blocked") {
    await writeConstraintFidelitySidecar(stagedDir, constraintFidelity);
    return {
      status: "rejected",
      name: params.name,
      verdict: {
        status: "fail",
        reasons: [
          `constraint fidelity: dropped ${constraintFidelity.missing.length} constraint line(s): ${constraintFidelity.missing.join("; ")}`.slice(
            0,
            400,
          ),
        ],
      },
      constraintFidelity,
    };
  }
  // Replay-gate wiring (2026-12-12): thread the judge verdict into the
  // robustness facet. The threshold applies ONLY when the judge actually
  // produced a verdict AND mode is "gate" — a skipped/failed judge stays
  // fail-open (robustness keeps its neutral 0.5, no threshold) so a model
  // outage cannot brick the improvement loop.
  const replayResult = params.replayGate?.result;
  const replayVerdict: Extract<LlmReplayGateResult, { status: "ran" }> | undefined =
    replayResult !== undefined && replayResult.status === "ran" ? replayResult : undefined;
  if (replayResult !== undefined && replayResult.status !== "ran") {
    console.warn(
      `[skill-forge] replay judge ${replayResult.status} for '${params.name}': ${replayResult.reason} — fail-open, promotion proceeds`,
    );
  }
  const replayRobustness = replayVerdict ? verdictToRobustness(replayVerdict.verdict) : undefined;
  const verdict = await evaluateGate({
    skillDir: stagedDir,
    name: params.name,
    successScore: params.successScore,
    env,
    ...(replayRobustness !== undefined ? { replayRobustness } : {}),
    ...(replayRobustness !== undefined && params.replayGate?.mode === "gate"
      ? { minFacets: { robustness: REPLAY_GATE_ROBUSTNESS_THRESHOLD } }
      : {}),
  });
  if (verdict.status === "fail") {
    if (
      replayVerdict !== undefined &&
      replayRobustness !== undefined &&
      replayRobustness < REPLAY_GATE_ROBUSTNESS_THRESHOLD
    ) {
      return rejectViaReplayGate({
        name: params.name,
        stagedDir,
        verdict,
        mode: params.replayGate?.mode ?? "gate",
        replayVerdict,
        now: params.now,
        env,
      });
    }
    return { status: "rejected", name: params.name, verdict, constraintFidelity };
  }
  await fsp.mkdir(path.dirname(promotedDir), { recursive: true });
  await fsp.rename(stagedDir, promotedDir);
  // 2026-10-13 fitness gate: promoted skills land in "trial" — resolved in the
  // library but not auto-invokable until fitness is proven (first successful
  // task flips trial→active via recordSkillUsageOutcome).
  await stampLifecycleInSkillMd(promotedDir, "trial");
  await recordSkillPromotion({
    name: params.name,
    now: params.now,
    successScore: params.successScore,
    env,
  });
  // Advisory security-judge screen (2026-10-14 QW3): run an LLM judge over
  // the promoted SKILL.md and record the verdict as a sidecar. Advisory for
  // one cycle — never blocks promotion. Trial lifecycle already keeps the
  // skill out of the auto-invoke set, so a suspicious verdict has a grace
  // period before activation could make it auto-invokable.
  let securityJudge: SecurityJudgeOutcome | undefined;
  try {
    const outcome = await judgeSkillSecurity({
      skillDir: promotedDir,
      name: params.name,
    });
    if (outcome.status === "ok") {
      await writeSecurityJudgeSidecar(promotedDir, outcome);
      if (outcome.verdict === "suspicious") {
        // Log-only enforcement for the advisory cycle.
        console.warn(
          `[skill-forge] security judge: suspicious verdict for '${params.name}' — ${outcome.rationale ?? "no rationale"} (${outcome.provider}/${outcome.modelId}); advisory mode, promotion proceeds`,
        );
      }
      securityJudge = outcome;
    } else {
      console.warn(
        `[skill-forge] security judge ${outcome.status} for '${params.name}': ${outcome.reason}`,
      );
    }
  } catch (error) {
    // Belt-and-braces: judgeSkillSecurity never throws, but a throw here
    // must not retro-fail a completed promotion.
    console.warn(
      `[skill-forge] security judge threw for '${params.name}': ${error instanceof Error ? error.message : "unknown"}`,
    );
  }
  // Deterministic capability vector (2026-10-15 QW2): static scan of the
  // promoted bundle recorded as a sidecar next to the judge verdict.
  // Display-only — the vector informs, it never gates. (UI surfacing of the
  // sidecar is the follow-up slice, mirroring the judge-verdict sidecar.)
  let capabilityScan: CapabilityScanResult | undefined;
  try {
    const scan = await scanSkillBundle(promotedDir);
    await writeCapabilityScanSidecar(promotedDir, scan);
    capabilityScan = scan;
  } catch (error) {
    // Belt-and-braces: a scan failure must not retro-fail a completed
    // promotion.
    console.warn(
      `[skill-forge] capability scan threw for '${params.name}': ${error instanceof Error ? error.message : "unknown"}`,
    );
  }
  // Replay-verdict sidecar (both modes — advisory record mirroring the
  // security-judge + capability-scan sidecars): best-effort, never
  // retro-fails a completed promotion.
  if (replayVerdict) {
    await writeReplayGateSidecar(promotedDir, {
      at: (params.now ?? new Date()).toISOString(),
      mode: params.replayGate?.mode ?? "advisory",
      result: replayVerdict,
    });
  }
  // Constraint-fidelity verdict sidecar (pass/skipped — blocked candidates
  // rejected above, mirroring the judge-sidecar stack): best-effort, never
  // retro-fails a completed promotion.
  await writeConstraintFidelitySidecar(promotedDir, constraintFidelity);
  return {
    status: "promoted",
    name: params.name,
    promotedDir,
    verdict,
    ...(securityJudge ? { securityJudge } : {}),
    ...(capabilityScan ? { capabilityScan } : {}),
    ...(replayVerdict ? { replayGate: replayVerdict } : {}),
    constraintFidelity,
  };
}

/**
 * Hard-reject a skill whose replay verdict failed the promotion gate
 * (2026-12-12): move staging → skills/_rejected/<name>/ with a
 * rejection-verdict.json sidecar (mirrors the _retired/ +
 * retirement-reason.txt flow) and record the rejection in telemetry. The
 * rejected dir is a name-collision target, so later batches skip
 * re-distilling/re-judging the same capability; escape hatch = delete the
 * _rejected/<name> dir to retry.
 */
async function rejectViaReplayGate(params: {
  name: string;
  stagedDir: string;
  verdict: GateVerdict;
  mode: "advisory" | "gate";
  replayVerdict: Extract<LlmReplayGateResult, { status: "ran" }>;
  now?: Date;
  env?: NodeJS.ProcessEnv;
}): Promise<PromotionResult> {
  const env = params.env ?? process.env;
  const rejectedDir = resolveSkillForgeRejectedSkillDir({ name: params.name, env });
  await fsp.mkdir(path.dirname(rejectedDir), { recursive: true });
  await fsp.rename(params.stagedDir, rejectedDir);
  const sidecar = {
    at: (params.now ?? new Date()).toISOString(),
    mode: params.mode,
    result: params.replayVerdict,
    reasons: params.verdict.reasons,
  };
  await fsp
    .writeFile(path.join(rejectedDir, "rejection-verdict.json"), JSON.stringify(sidecar, null, 2))
    .catch(() => {
      // Advisory record only — the telemetry entry carries the reason.
    });
  await recordSkillRejection({
    name: params.name,
    reason: `replay gate: ${params.replayVerdict.verdict} — ${params.replayVerdict.rationale}`,
    now: params.now,
    env,
  });
  return {
    status: "rejected",
    name: params.name,
    verdict: params.verdict,
    replayGate: params.replayVerdict,
  };
}

export async function demoteSkill(params: {
  name: string;
  reason: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<{ retiredDir: string }> {
  const env = params.env ?? process.env;
  const promotedDir = resolveSkillForgePromotedSkillDir({ name: params.name, env });
  const retiredDir = resolveSkillForgeRetiredSkillDir({ name: params.name, env });
  await fsp.mkdir(path.dirname(retiredDir), { recursive: true });
  await fsp.rename(promotedDir, retiredDir);
  await fsp.writeFile(path.join(retiredDir, "retirement-reason.txt"), `${params.reason}\n`, "utf8");
  await stampLifecycleInSkillMd(retiredDir, "retired");
  await recordSkillDemotion({ name: params.name, reason: params.reason, now: params.now, env });
  return { retiredDir };
}

/** Allowed forward lifecycle transitions for a promoted skill. */
const LIFECYCLE_ADVANCEMENTS: Partial<Record<SkillLifecycle, Exclude<SkillLifecycle, "retired">>> =
  {
    trial: "active",
    active: "stable",
  };

export type LifecycleAdvancementResult =
  | {
      status: "advanced";
      name: string;
      from: SkillLifecycle;
      to: SkillLifecycle;
      promotedDir: string;
    }
  | { status: "noop"; name: string; lifecycle: SkillLifecycle }
  | { status: "rejected"; name: string; reason: string };

/**
 * Advance a promoted skill one lifecycle step forward (trial→active,
 * active→stable). Updates the telemetry entry and mirrors the marker into the
 * promoted SKILL.md frontmatter, which the recovery auto-invoke gate reads.
 * Legacy entries without a lifecycle backfill to "active" (see
 * parseSkillLifecycle), so pre-existing promoted skills advance toward
 * "stable" rather than being re-gated as trial.
 */
export async function advanceSkillLifecycle(params: {
  name: string;
  env?: NodeJS.ProcessEnv;
}): Promise<LifecycleAdvancementResult> {
  const env = params.env ?? process.env;
  const entry = await readTelemetry({ name: params.name, env });
  if (!entry || entry.status !== "promoted") {
    return {
      status: "rejected",
      name: params.name,
      reason: "no promoted skill telemetry entry",
    };
  }
  const current: SkillLifecycle = entry.lifecycle ?? "active";
  const next = LIFECYCLE_ADVANCEMENTS[current];
  if (!next) {
    return { status: "noop", name: params.name, lifecycle: current };
  }
  await recordSkillLifecycle({ name: params.name, lifecycle: next, env });
  return {
    status: "advanced",
    name: params.name,
    from: current,
    to: next,
    promotedDir: resolveSkillForgePromotedSkillDir({ name: params.name, env }),
  };
}

export type DecayPolicy = {
  maxUnusedDays: number;
};

export const DEFAULT_DECAY_POLICY: DecayPolicy = { maxUnusedDays: 30 };

function daysSince(timestamp: string, now: Date): number {
  const ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) {
    return Number.POSITIVE_INFINITY;
  }
  return (now.getTime() - ms) / (1000 * 60 * 60 * 24);
}

export type DecayedSkill = { name: string; reason: string };

export async function runDecaySweep(params: {
  policy?: DecayPolicy;
  now?: Date;
  env?: NodeJS.ProcessEnv;
}): Promise<DecayedSkill[]> {
  const policy = params.policy ?? DEFAULT_DECAY_POLICY;
  const now = params.now ?? new Date();
  const env = params.env ?? process.env;
  const demoted: DecayedSkill[] = [];
  for (const entry of await listTelemetryEntries(env)) {
    if (entry.status !== "promoted") {
      continue;
    }
    if (entry.usageCount > 0) {
      continue;
    }
    const reference = entry.promotedAt ?? entry.createdAt;
    const days = daysSince(reference, now);
    if (days < policy.maxUnusedDays) {
      continue;
    }
    const reason = `unused for ${days.toFixed(1)} days since promotion (policy: ${policy.maxUnusedDays})`;
    try {
      await demoteSkill({ name: entry.name, reason, now, env });
      demoted.push({ name: entry.name, reason });
    } catch {
      // Skill directory may have been removed externally; skip.
    }
  }
  return demoted;
}
