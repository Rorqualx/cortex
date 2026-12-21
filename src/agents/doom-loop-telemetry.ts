/**
 * PROBE SPIKE (throwaway) — response-repetition observer for the tool-loop family.
 * Validates the pure-math half of the 12-13 plan (edits 1 + 6): shingle-Jaccard
 * repetition detection + arousal integrator with time-gated exponential decay.
 * The wiring half (admission threading) is NOT part of this spike.
 */

export type ResponseRepetitionState = {
  runId?: string;
  shingles?: string[];
  arousal: number;
  streak: number;
  lastObservedAt: number;
  /** Turn-keyed dedup: the before-tool-call lane can fire many tool calls per assistant response. */
  lastObservedTurnId?: string;
};

/** Structural slice of AssistantMessage — text blocks only. */
export type ResponseRepetitionAssistantMessage = {
  content?: unknown;
};

export type ResponseRepetitionDetectionResult = {
  stuck: true;
  level: "warning" | "critical";
  detector: "response_repetition";
  count: number;
  message: string;
  warningKey?: string;
};

export type ResponseRepetitionPosture =
  | { posture: "proceed"; streak: number }
  | { posture: "throttle"; streak: number; result: ResponseRepetitionDetectionResult }
  | { posture: "abort"; streak: number; result: ResponseRepetitionDetectionResult };

const SHINGLE_K = 3;
const MAX_WORDS = 2000;
const MIN_SHINGLES = 12;
const JACCARD_HIT = 0.7;
const DECAY_TAU_MS = 120_000;
export const RESPONSE_REPETITION_WARN_AROUSAL = 2.0;
export const RESPONSE_REPETITION_ABORT_AROUSAL = 4.0;

export function extractAssistantText(message: ResponseRepetitionAssistantMessage): string {
  const content = message.content;
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (
      block !== null &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.join("\n").trim();
}

export function buildShingles(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .slice(0, MAX_WORDS);
  const shingles = new Set<string>();
  for (let i = 0; i + SHINGLE_K <= words.length; i += 1) {
    shingles.add(words.slice(i, i + SHINGLE_K).join(" "));
  }
  return shingles;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function observeResponseRepetition(
  sessionState: { responseRepetition?: ResponseRepetitionState },
  text: string,
  opts?: { runId?: string; now?: number },
): ResponseRepetitionPosture {
  const now = opts?.now ?? Date.now();
  const runId = opts?.runId;

  let state = sessionState.responseRepetition;
  if (!state || (runId !== undefined && state.runId !== undefined && state.runId !== runId)) {
    state = { arousal: 0, streak: 0, lastObservedAt: now, runId };
    sessionState.responseRepetition = state;
  }

  const shingles = buildShingles(text);
  if (shingles.size < MIN_SHINGLES) {
    // Short acks carry no signal and must not tick the decay clock.
    state.runId = runId;
    return { posture: "proceed", streak: state.streak };
  }

  const deltaMs = Math.max(0, now - state.lastObservedAt);
  state.arousal *= Math.exp(-deltaMs / DECAY_TAU_MS);
  state.lastObservedAt = now;
  state.runId = runId;

  const previous =
    state.shingles !== undefined && state.shingles.length >= MIN_SHINGLES
      ? new Set(state.shingles)
      : undefined;
  const hit = previous !== undefined && jaccard(previous, shingles) >= JACCARD_HIT;
  state.shingles = [...shingles];

  if (hit) {
    state.arousal += 1;
    state.streak += 1;
  } else {
    state.streak = 0;
  }

  const warningKey = runId !== undefined ? `response-repetition:${runId}` : undefined;
  if (state.arousal >= RESPONSE_REPETITION_ABORT_AROUSAL) {
    return {
      posture: "abort",
      streak: state.streak,
      result: {
        stuck: true,
        level: "critical",
        detector: "response_repetition",
        count: state.streak,
        message: `Assistant response repetition detected (${state.streak} consecutive).`,
        warningKey,
      },
    };
  }
  if (state.arousal >= RESPONSE_REPETITION_WARN_AROUSAL) {
    return {
      posture: "throttle",
      streak: state.streak,
      result: {
        stuck: true,
        level: "warning",
        detector: "response_repetition",
        count: state.streak,
        message: `Assistant response repetition building (${state.streak} consecutive).`,
        warningKey,
      },
    };
  }
  return { posture: "proceed", streak: state.streak };
}

// ─────────────────────────────────────────────────────────────────────────────
// Session-scoped wiring surface — probe spike for the 12-20 plan (its edit 2).
// Pure: zero imports beyond this module; every clock and context is injectable,
// so the surface is testable without a live agent session. The live seams this
// surface targets (verified at tip 970535f75501):
//   - attempt-session-prepare.ts:158-161 toolRepeatPolicy install
//   - worker/embedded-agent.runtime.ts:331 install (no onVerdict today)
//   - agent-tools.before-tool-call.wrapper.ts:230 wrapToolWithBeforeToolCallHook
//   - packages/agent-core/src/tool-execution-context.ts ALS getters
//   - logging/diagnostic-tool-loop.ts logToolLoopAction (module-private)

/** Structural verdict shape from packages/agent-core/src/tool-repeat-guard.ts. */
export type ToolRepeatVerdictLike = {
  kind: "note" | "stop";
  toolCallId: string;
  toolName: string;
  count: number;
};

export type ResponseRepetitionSessionHolder = {
  responseRepetition?: ResponseRepetitionState;
};

export type CrossResponseObservationContext = {
  assistantTurnId?: string;
  assistantMessage?: ResponseRepetitionAssistantMessage;
};

const TRACKER_TTL_MS = 10 * 60_000;
const TRACKER_LRU_CAP = 256;
const VERDICT_NOTE_AROUSAL_COUNT = 3;
const VERDICT_STOP_AROUSAL_COUNT = 20;

/** Map preserves insertion order → the first key is the least-recently-used. */
const sessionTrackers = new Map<
  string,
  { holder: ResponseRepetitionSessionHolder; lastAccessAt: number }
>();

function decayArousal(state: ResponseRepetitionState, now: number): void {
  const deltaMs = Math.max(0, now - state.lastObservedAt);
  state.arousal *= Math.exp(-deltaMs / DECAY_TAU_MS);
  state.lastObservedAt = now;
}

function sweepStaleTrackers(now: number): void {
  for (const [sessionId, entry] of sessionTrackers) {
    if (now - entry.lastAccessAt > TRACKER_TTL_MS) {
      sessionTrackers.delete(sessionId);
    }
  }
}

function touchTracker(
  sessionId: string,
  now: number,
): { holder: ResponseRepetitionSessionHolder; lastAccessAt: number } | undefined {
  const existing = sessionTrackers.get(sessionId);
  if (!existing) {
    return undefined;
  }
  sessionTrackers.delete(sessionId);
  existing.lastAccessAt = now;
  sessionTrackers.set(sessionId, existing); // LRU bump to tail
  return existing;
}

export function createResponseRepetitionTracker(
  sessionId: string,
  opts: { enabled: boolean; now?: number },
): ResponseRepetitionSessionHolder | undefined {
  if (!opts.enabled) {
    return undefined;
  }
  const now = opts.now ?? Date.now();
  sweepStaleTrackers(now);
  const entry = touchTracker(sessionId, now) ?? { holder: {}, lastAccessAt: now };
  sessionTrackers.set(sessionId, entry);
  if (sessionTrackers.size > TRACKER_LRU_CAP) {
    const oldest = sessionTrackers.keys().next().value;
    if (typeof oldest === "string") {
      sessionTrackers.delete(oldest);
    }
  }
  return entry.holder;
}

export function getResponseRepetitionTracker(
  sessionId: string,
  opts: { now?: number } = {},
): ResponseRepetitionSessionHolder | undefined {
  const now = opts.now ?? Date.now();
  sweepStaleTrackers(now);
  return touchTracker(sessionId, now)?.holder;
}

/** Test seam: reset the module-level registry between laws. */
export function resetResponseRepetitionTrackerRegistry(): void {
  sessionTrackers.clear();
}

export function responseRepetitionTrackerRegistrySize(): number {
  return sessionTrackers.size;
}

/**
 * Wraps the toolRepeatPolicy onVerdict seam with numeric telemetry: note@3 and
 * stop@20 each credit +1 arousal (time-decayed first); every verdict passes
 * through to `base` unchanged. Verdict kind/count only — zero token content.
 */
export function composeToolRepeatVerdict(
  base: ((verdict: ToolRepeatVerdictLike) => void) | undefined,
  opts: { sessionId: string; now?: number },
): (verdict: ToolRepeatVerdictLike) => void {
  return (verdict) => {
    const state = getResponseRepetitionTracker(opts.sessionId, {
      now: opts.now,
    })?.responseRepetition;
    if (state && verdict?.kind) {
      // tool-repeat-guard.ts:94 emits "note" only at count === 3 but "stop" at
      // count >= 20 (re-firing across batches), so stop matches a range.
      const thresholdHit =
        (verdict.kind === "note" && verdict.count === VERDICT_NOTE_AROUSAL_COUNT) ||
        (verdict.kind === "stop" && verdict.count >= VERDICT_STOP_AROUSAL_COUNT);
      if (thresholdHit) {
        decayArousal(state, opts.now ?? Date.now());
        state.arousal += 1;
      }
    }
    base?.(verdict);
  };
}

/**
 * Cross-response repetition observation for the ALS before-tool-call lane.
 * The caller resolves the AsyncLocalStorage context and passes it in; this
 * stays pure. Returns the posture only on a fresh assistant turn; a repeated
 * observation of the same turn returns undefined (dedup) so a multi-tool
 * response cannot multi-tick arousal.
 */
export function observeCrossResponseRepetition(params: {
  sessionId: string;
  context?: CrossResponseObservationContext;
  now?: number;
}): ResponseRepetitionPosture | undefined {
  const context = params.context;
  if (!context?.assistantMessage) {
    return undefined;
  }
  const holder = getResponseRepetitionTracker(params.sessionId, { now: params.now });
  if (!holder) {
    return undefined;
  }
  const state = holder.responseRepetition;
  const turnId = context.assistantTurnId;
  if (state && turnId !== undefined && state.lastObservedTurnId === turnId) {
    return undefined;
  }
  const text = extractAssistantText(context.assistantMessage);
  const posture = observeResponseRepetition(holder, text, { now: params.now });
  if (turnId !== undefined && holder.responseRepetition) {
    holder.responseRepetition.lastObservedTurnId = turnId;
  }
  return posture;
}
