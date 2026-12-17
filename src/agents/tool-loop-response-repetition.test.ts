import { describe, expect, it } from "vitest";

import {
  RESPONSE_REPETITION_ABORT_AROUSAL,
  RESPONSE_REPETITION_WARN_AROUSAL,
  buildShingles,
  extractAssistantText,
  jaccard,
  observeResponseRepetition,
  type ResponseRepetitionState,
} from "./tool-loop-response-repetition.js";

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
