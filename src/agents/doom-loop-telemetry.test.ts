import { describe, expect, it } from "vitest";

import {
  RESPONSE_REPETITION_ABORT_AROUSAL,
  RESPONSE_REPETITION_WARN_AROUSAL,
  buildShingles,
  composeToolRepeatVerdict,
  createResponseRepetitionTracker,
  extractAssistantText,
  getResponseRepetitionTracker,
  jaccard,
  observeCrossResponseRepetition,
  observeResponseRepetition,
  resetResponseRepetitionTrackerRegistry,
  responseRepetitionTrackerRegistrySize,
  type ResponseRepetitionState,
} from "./doom-loop-telemetry.js";

/** Sentence with ≥12 distinct 3-word shingles (guard passes). */
const LONG_A =
  "the quick brown fox jumps over the lazy dog while the cat watches from the fence quietly today";
const LONG_B =
  "the quick brown fox jumps over the lazy dog while the cat watches from the fence quietly tomorrow";
const LONG_C =
  "meanwhile a completely different story unfolds elsewhere with entirely new characters and vivid settings throughout the whole chapter";
const SHORT_ACK = "ok done";

function freshState(): { responseRepetition?: ResponseRepetitionState } {
  return {};
}

describe("extractAssistantText", () => {
  it("joins text blocks and trims", () => {
    expect(
      extractAssistantText({
        content: [
          { type: "text", text: " hello " },
          { type: "tool_call", id: "x" },
          { type: "text", text: "world\n" },
        ],
      }),
    ).toBe("hello \nworld");
  });

  it("tolerates missing or non-array content", () => {
    expect(extractAssistantText({})).toBe("");
    expect(extractAssistantText({ content: "plain" })).toBe("");
    expect(extractAssistantText({ content: [] })).toBe("");
  });
});

describe("buildShingles", () => {
  it("builds k=3 shingles, lowercased, whitespace-collapsed", () => {
    const shingles = buildShingles("Alpha  BETA alpha gamma");
    expect([...shingles]).toEqual(["alpha beta alpha", "beta alpha gamma"]);
  });

  it("caps input at the first 2000 words", () => {
    const words = Array.from({ length: 2500 }, (_, i) => `w${i}`);
    const capped = buildShingles(words.join(" "));
    const full = buildShingles(words.slice(0, 2000).join(" "));
    expect(capped.size).toBe(full.size);
    expect(capped.size).toBe(1998);
  });
});

describe("jaccard", () => {
  it("identity gives 1, empty gives 0", () => {
    const a = new Set(["x", "y"]);
    expect(jaccard(a, new Set(a))).toBe(1);
    expect(jaccard(new Set<string>(), new Set<string>())).toBe(0);
    expect(jaccard(a, new Set<string>())).toBe(0);
  });

  it("is symmetric and order-independent", () => {
    const a = new Set(["1", "2", "3", "4"]);
    const b = new Set(["3", "4", "5", "6"]);
    expect(jaccard(a, b)).toBeCloseTo(2 / 6, 12);
    expect(jaccard(b, a)).toBeCloseTo(2 / 6, 12);
  });
});

describe("observeResponseRepetition", () => {
  it("first observation establishes a baseline: no hit, arousal 0, streak 0", () => {
    const session = freshState();
    const out = observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 });
    expect(out).toEqual({ posture: "proceed", streak: 0 });
    expect(session.responseRepetition!.arousal).toBe(0);
  });

  it("short text below the 12-shingle guard is a no-op with no decay tick", () => {
    const session = freshState();
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // baseline
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // hit 1
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // hit 2 → arousal 2
    expect(session.responseRepetition!.arousal).toBe(2);
    const ack = observeResponseRepetition(session, SHORT_ACK, {
      runId: "r1",
      now: 1000 + 120_000,
    });
    expect(ack.posture).toBe("proceed");
    expect(session.responseRepetition!.arousal).toBe(2); // no decay applied
    expect(session.responseRepetition!.lastObservedAt).toBe(1000); // clock not ticked
  });

  it("repeated text: throttle at arousal 2 (3rd observation), abort at 4 (5th)", () => {
    const session = freshState();
    const out1 = observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 });
    const out2 = observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 });
    const out3 = observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 });
    const out4 = observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 });
    const out5 = observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 });
    expect(out1.posture).toBe("proceed");
    expect(out2.posture).toBe("proceed");
    expect(out2.streak).toBe(1);
    expect(out3.posture).toBe("throttle");
    expect(out3.streak).toBe(2);
    expect(out3.result.level).toBe("warning");
    expect(out4.posture).toBe("throttle");
    expect(out4.streak).toBe(3);
    expect(out5.posture).toBe("abort");
    expect(out5.streak).toBe(4);
    expect(out5.result.level).toBe("critical");
    expect(out5.result.detector).toBe("response_repetition");
    expect(out5.result.warningKey).toBe("response-repetition:r1");
  });

  it("near-identical text still hits at Jaccard >= 0.7", () => {
    const session = freshState();
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // baseline
    const near = observeResponseRepetition(session, LONG_B, { runId: "r1", now: 1010 });
    expect(near.posture).toBe("proceed"); // arousal 1
    expect(session.responseRepetition!.streak).toBe(1);
  });

  it("a miss resets streak to 0 and stores the new shingles", () => {
    const session = freshState();
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // baseline
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // hit
    expect(session.responseRepetition!.streak).toBe(1);
    const miss = observeResponseRepetition(session, LONG_C, { runId: "r1", now: 1000 });
    expect(miss.posture).toBe("proceed");
    expect(session.responseRepetition!.streak).toBe(0);
    // Next repeat compares against LONG_C, not LONG_A.
    observeResponseRepetition(session, LONG_C, { runId: "r1", now: 1000 });
    expect(session.responseRepetition!.streak).toBe(1);
  });

  it("decay: delta = tau multiplies arousal by e^-1", () => {
    const session = freshState();
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // baseline
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // hit 1
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // hit 2 → arousal 2
    expect(session.responseRepetition!.arousal).toBe(2);
    const after = observeResponseRepetition(session, LONG_C, { runId: "r1", now: 1000 + 120_000 });
    expect(after.posture).toBe("proceed");
    expect(session.responseRepetition!.arousal).toBeCloseTo(2 / Math.E, 9);
  });

  it("exact thresholds: 1.999 proceeds, 2.0 throttles, 4.0 aborts", () => {
    const mk = (arousal: number) => {
      const session = freshState();
      session.responseRepetition = {
        arousal,
        streak: 1,
        lastObservedAt: 1000,
        runId: "r1",
        shingles: [...buildShingles(LONG_A)],
      };
      return session;
    };
    expect(observeResponseRepetition(mk(0.999), LONG_A, { runId: "r1", now: 1000 }).posture).toBe(
      "proceed",
    );
    expect(observeResponseRepetition(mk(1.0), LONG_A, { runId: "r1", now: 1000 }).posture).toBe(
      "throttle",
    );
    expect(observeResponseRepetition(mk(3.0), LONG_A, { runId: "r1", now: 1000 }).posture).toBe(
      "abort",
    );
  });

  it("runId mismatch resets the integrator", () => {
    const session = freshState();
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // baseline
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // hit 1
    observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }); // hit 2
    expect(session.responseRepetition!.arousal).toBe(2);
    expect(session.responseRepetition!.runId).toBe("r1");
    observeResponseRepetition(session, LONG_A, { runId: "r2", now: 1000 }); // fresh baseline
    expect(session.responseRepetition!.arousal).toBe(0); // reset: no prior shingles to hit
    expect(session.responseRepetition!.streak).toBe(0);
    expect(session.responseRepetition!.runId).toBe("r2");
  });

  it("deterministic: same inputs produce identical postures twice", () => {
    const run = () => {
      const session = freshState();
      const out = [
        observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1000 }),
        observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1010 }),
        observeResponseRepetition(session, LONG_A, { runId: "r1", now: 1020 }),
      ];
      return JSON.stringify(out) + JSON.stringify(session.responseRepetition);
    };
    expect(run()).toBe(run());
  });

  it("threshold constants match the design contract", () => {
    expect(RESPONSE_REPETITION_WARN_AROUSAL).toBe(2);
    expect(RESPONSE_REPETITION_ABORT_AROUSAL).toBe(4);
  });
});

describe("session tracker registry", () => {
  it("createTracker disabled returns undefined and registers nothing", () => {
    resetResponseRepetitionTrackerRegistry();
    expect(createResponseRepetitionTracker("s1", { enabled: false, now: 1000 })).toBeUndefined();
    expect(responseRepetitionTrackerRegistrySize()).toBe(0);
    expect(getResponseRepetitionTracker("s1", { now: 1000 })).toBeUndefined();
  });

  it("createTracker enabled registers; get returns the same holder", () => {
    resetResponseRepetitionTrackerRegistry();
    const holder = createResponseRepetitionTracker("s1", { enabled: true, now: 1000 });
    expect(holder).toBeDefined();
    expect(getResponseRepetitionTracker("s1", { now: 1000 })).toBe(holder);
  });

  it("LRU cap: the 257th session evicts the least-recently-used", () => {
    resetResponseRepetitionTrackerRegistry();
    for (let i = 0; i < 256; i += 1) {
      createResponseRepetitionTracker(`s${i}`, { enabled: true, now: 1000 + i });
    }
    expect(responseRepetitionTrackerRegistrySize()).toBe(256);
    getResponseRepetitionTracker("s0", { now: 2000 }); // bump s0: s1 becomes LRU
    createResponseRepetitionTracker("s-new", { enabled: true, now: 3000 });
    expect(responseRepetitionTrackerRegistrySize()).toBe(256);
    expect(getResponseRepetitionTracker("s1", { now: 3000 })).toBeUndefined();
    expect(getResponseRepetitionTracker("s0", { now: 3000 })).toBeDefined();
    expect(getResponseRepetitionTracker("s-new", { now: 3000 })).toBeDefined();
  });

  it("TTL: a tracker idle beyond 10 minutes is swept on access", () => {
    resetResponseRepetitionTrackerRegistry();
    createResponseRepetitionTracker("s1", { enabled: true, now: 1000 });
    expect(getResponseRepetitionTracker("s1", { now: 601_000 })).toBeDefined();
    expect(getResponseRepetitionTracker("s1", { now: 601_000 + 600_001 })).toBeUndefined();
  });
});

describe("composeToolRepeatVerdict", () => {
  it("note@3 adds +1 arousal and passes the verdict to base unchanged", () => {
    resetResponseRepetitionTrackerRegistry();
    const holder = createResponseRepetitionTracker("s1", { enabled: true, now: 1000 })!;
    observeResponseRepetition(holder, LONG_A, { runId: "r1", now: 1000 }); // baseline
    const seen: unknown[] = [];
    const composed = composeToolRepeatVerdict((v) => seen.push(v), { sessionId: "s1", now: 1000 });
    composed({ kind: "note", toolCallId: "c1", toolName: "t", count: 3 });
    expect(holder.responseRepetition!.arousal).toBe(1);
    expect(seen).toEqual([{ kind: "note", toolCallId: "c1", toolName: "t", count: 3 }]);
  });

  it("stop@20 adds +1 arousal; base is optional", () => {
    resetResponseRepetitionTrackerRegistry();
    const holder = createResponseRepetitionTracker("s1", { enabled: true, now: 1000 })!;
    observeResponseRepetition(holder, LONG_A, { runId: "r1", now: 1000 });
    const composed = composeToolRepeatVerdict(undefined, { sessionId: "s1", now: 1000 });
    expect(() => composed({ kind: "stop", toolCallId: "c1", toolName: "t", count: 20 })).not.toThrow();
    expect(holder.responseRepetition!.arousal).toBe(1);
  });

  it("non-threshold verdicts leave arousal untouched", () => {
    resetResponseRepetitionTrackerRegistry();
    const holder = createResponseRepetitionTracker("s1", { enabled: true, now: 1000 })!;
    observeResponseRepetition(holder, LONG_A, { runId: "r1", now: 1000 });
    const composed = composeToolRepeatVerdict(undefined, { sessionId: "s1", now: 1000 });
    composed({ kind: "note", toolCallId: "c1", toolName: "t", count: 4 });
    composed({ kind: "stop", toolCallId: "c1", toolName: "t", count: 19 });
    expect(holder.responseRepetition!.arousal).toBe(0);
  });

  it("verdict arousal decays across the tau window like observations do", () => {
    resetResponseRepetitionTrackerRegistry();
    const holder = createResponseRepetitionTracker("s1", { enabled: true, now: 1000 })!;
    observeResponseRepetition(holder, LONG_A, { runId: "r1", now: 1000 }); // baseline
    observeResponseRepetition(holder, LONG_A, { runId: "r1", now: 1000 }); // hit 1
    expect(holder.responseRepetition!.arousal).toBe(1);
    const composed = composeToolRepeatVerdict(undefined, { sessionId: "s1", now: 1000 + 120_000 });
    composed({ kind: "note", toolCallId: "c1", toolName: "t", count: 3 });
    expect(holder.responseRepetition!.arousal).toBeCloseTo(1 / Math.E + 1, 9);
  });
});

describe("observeCrossResponseRepetition", () => {
  const ctx = (turn: string, text: string) => ({
    assistantTurnId: turn,
    assistantMessage: { content: [{ type: "text", text }] },
  });

  it("returns undefined without context or tracker (no-op)", () => {
    resetResponseRepetitionTrackerRegistry();
    expect(observeCrossResponseRepetition({ sessionId: "s1", now: 1000 })).toBeUndefined();
    expect(
      observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t1", LONG_A) }),
    ).toBeUndefined();
  });

  it("repeated distinct assistant turns escalate: proceed → throttle → abort", () => {
    resetResponseRepetitionTrackerRegistry();
    const holder = createResponseRepetitionTracker("s1", { enabled: true, now: 1000 })!;
    expect(observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t1", LONG_A) })!.posture).toBe("proceed");
    expect(observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t2", LONG_A) })!.posture).toBe("proceed");
    expect(observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t3", LONG_A) })!.posture).toBe("throttle");
    expect(observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t4", LONG_A) })!.posture).toBe("throttle");
    expect(observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t5", LONG_A) })!.posture).toBe("abort");
    expect(holder.responseRepetition!.arousal).toBe(4);
  });

  it("the same assistant turn observed twice ticks arousal once (turn dedup)", () => {
    resetResponseRepetitionTrackerRegistry();
    createResponseRepetitionTracker("s1", { enabled: true, now: 1000 });
    const sameTurn = ctx("t1", LONG_A);
    expect(observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: sameTurn })).toBeDefined();
    expect(observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: sameTurn })).toBeUndefined();
    const state = getResponseRepetitionTracker("s1", { now: 1000 })!.responseRepetition!;
    expect(state.arousal).toBe(0);
    expect(state.lastObservedTurnId).toBe("t1");
  });

  it("a distinct turn with different text is a miss that resets the streak", () => {
    resetResponseRepetitionTrackerRegistry();
    createResponseRepetitionTracker("s1", { enabled: true, now: 1000 });
    observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t1", LONG_A) });
    observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t2", LONG_A) });
    expect(getResponseRepetitionTracker("s1", { now: 1000 })!.responseRepetition!.streak).toBe(1);
    const miss = observeCrossResponseRepetition({ sessionId: "s1", now: 1000, context: ctx("t3", LONG_C) });
    expect(miss!.posture).toBe("proceed");
    expect(getResponseRepetitionTracker("s1", { now: 1000 })!.responseRepetition!.streak).toBe(0);
  });
});
