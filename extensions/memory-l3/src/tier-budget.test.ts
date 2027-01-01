// ---------------------------------------------------------------------------
// ARCH-2 (0f708fae) probe tests: tier-budget pure-function laws (T1–T6)
// Probe scope: File A + Seam-1 legacy branch. Full T7–T21 land at the
// test stage per the plan in memory/reports/lab/.
// ---------------------------------------------------------------------------
import { describe, expect, it } from "vitest";
import type { RetrievedFact, RetrievalTier } from "./retrieval.js";
import type { Signals } from "./scoring.js";
import {
  DEFAULT_INTENT_TIER_BUDGETS,
  selectWithTierBudgets,
  splitCounts,
  splitTokens,
  summarizeTierMix,
  tierGroupOf,
  type TierBudgetSplit,
} from "./tier-budget.js";

let seq = 0;
function signals(): Signals {
  return {
    lexical: 0,
    bm25: 0,
    importance: 0,
    recency: 0,
    l3Boost: 0,
    semantic: 0,
    informationGain: 0,
    goalRelevance: 0,
    reliability: 1,
    semanticEntropy: 1,
    validity: 1,
    entityScore: 0,
    polarityMultiplier: 1,
  };
}

function fact(tier: RetrievalTier, score: number, text = "fact text"): RetrievedFact {
  seq += 1;
  return {
    fact: {
      id: `f${seq}`,
      text,
      importance: 0.5,
      createdAt: 0,
      dedupKey: `d${seq}`,
    },
    score,
    signals: signals(),
    chunkId: `c${seq}`,
    tier,
  };
}

const ALL_TIERS: RetrievalTier[] = [
  "l2",
  "longterm",
  "longterm-typed",
  "memory-core",
  "typed",
  "shared",
  "procedural",
  "insight",
];

describe("tier-budget laws (probe T1–T6)", () => {
  it("T1: tierGroupOf maps all eight RetrievalTier values", () => {
    expect(tierGroupOf("l2")).toBe("episodic");
    expect(tierGroupOf("typed")).toBe("episodic");
    expect(tierGroupOf("longterm-typed")).toBe("longterm");
    expect(tierGroupOf("longterm")).toBe("longterm");
    expect(tierGroupOf("insight")).toBe("longterm");
    expect(tierGroupOf("memory-core")).toBeNull();
    expect(tierGroupOf("procedural")).toBeNull();
    expect(tierGroupOf("shared")).toBeNull();
    // exhaustiveness guard: every tier in the union is handled
    for (const tier of ALL_TIERS) {
      expect(() => tierGroupOf(tier)).not.toThrow();
    }
  });

  it("T2: splitCounts honors floors and preserves total", () => {
    for (const topK of [1, 3, 5, 20, 50]) {
      for (const split of Object.values(DEFAULT_INTENT_TIER_BUDGETS)) {
        const { episodic, longterm } = splitCounts(topK, split);
        expect(episodic + longterm).toBe(topK);
        expect(episodic).toBeGreaterThanOrEqual(0);
        expect(longterm).toBeGreaterThanOrEqual(0);
        // floors are best-effort, clamped to total; on conflict (fE + fL > topK)
        // the episodic floor wins (documented recency-safe priority), so the
        // longterm floor is only guaranteed when both fit.
        const fE = Math.min(split.episodicFloor, topK);
        const fL = Math.min(split.longtermFloor, topK);
        expect(episodic).toBeGreaterThanOrEqual(fE);
        if (fE + fL <= topK) {
          expect(longterm).toBeGreaterThanOrEqual(fL);
        }
      }
    }
    // floor conflict at tiny topK: episodic priority, sum preserved
    const tiny = splitCounts(1, DEFAULT_INTENT_TIER_BUDGETS.factual);
    expect(tiny.episodic + tiny.longterm).toBe(1);
  });

  it("T3: splitCounts is deterministic under share rounding", () => {
    for (const total of [2, 3, 7, 10, 11, 13, 17]) {
      for (const split of Object.values(DEFAULT_INTENT_TIER_BUDGETS)) {
        const a = splitCounts(total, split);
        const b = splitCounts(total, split);
        expect(a).toEqual(b);
      }
    }
  });

  it("T4: selectWithTierBudgets respects per-group counts and spills unused budget", () => {
    // Rich both pools: synthesis 10 → e=4, l=6, exact mix, total preserved
    const pool: RetrievedFact[] = [];
    for (let i = 0; i < 30; i++) {
      pool.push(fact(i % 2 === 0 ? "l2" : "longterm", 0.9 - i * 0.01));
    }
    const rich = selectWithTierBudgets(
      pool,
      (p, k) => p.slice(0, k),
      10,
      DEFAULT_INTENT_TIER_BUDGETS.synthesis,
    );
    expect(rich).toHaveLength(10);
    expect(rich.filter((r) => r.tier === "l2")).toHaveLength(4);
    expect(rich.filter((r) => r.tier === "longterm")).toHaveLength(6);

    // Longterm-starved pool: 3 longterm only → spill fills the rest from episodic
    const starved: RetrievedFact[] = [];
    for (let i = 0; i < 30; i++) {
      starved.push(fact(i < 3 ? "longterm" : "l2", 0.9 - i * 0.01));
    }
    const spilled = selectWithTierBudgets(
      starved,
      (p, k) => p.slice(0, k),
      10,
      DEFAULT_INTENT_TIER_BUDGETS.synthesis,
    );
    expect(spilled).toHaveLength(10);
    expect(spilled.filter((r) => r.tier === "longterm")).toHaveLength(3);
    expect(spilled.filter((r) => r.tier === "l2")).toHaveLength(7);
  });

  it("T5: selectWithTierBudgets merged output is score-desc and tie-stable", () => {
    const pool: RetrievedFact[] = [
      fact("l2", 0.9),
      fact("longterm", 0.9), // tie with the l2 item
      fact("longterm", 0.8),
      fact("l2", 0.7),
      fact("longterm", 0.6),
      fact("l2", 0.5),
    ];
    const out = selectWithTierBudgets(
      pool,
      (p, k) => p.slice(0, k),
      6,
      DEFAULT_INTENT_TIER_BUDGETS.multihop,
    );
    // non-increasing scores
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1].score).toBeGreaterThanOrEqual(out[i].score);
    }
    // stability: for equal scores, the episodic selection (merged first) precedes
    const tieIdx = out.findIndex((r, i) => i > 0 && r.score === out[i - 1].score);
    expect(tieIdx).toBeGreaterThan(0);
    expect(out[tieIdx - 1].tier).toBe("l2");
    expect(out[tieIdx].tier).toBe("longterm");
  });

  it("T6: selectWithTierBudgets is selector-agnostic", () => {
    const pool: RetrievedFact[] = [];
    for (let i = 0; i < 24; i++) {
      pool.push(fact(i % 3 === 0 ? "typed" : "longterm-typed", 0.95 - i * 0.02));
    }
    const viaSlice = selectWithTierBudgets(
      pool,
      (p, k) => p.slice(0, k),
      9,
      DEFAULT_INTENT_TIER_BUDGETS.factual,
    );
    const viaCopy = selectWithTierBudgets(
      pool,
      (p, k) => [...p.slice(0, k)],
      9,
      DEFAULT_INTENT_TIER_BUDGETS.factual,
    );
    const viaReversed = selectWithTierBudgets(
      pool,
      (p, k) => p.slice(0, k).reverse(),
      9,
      DEFAULT_INTENT_TIER_BUDGETS.factual,
    );
    const ids = (rs: RetrievedFact[]) =>
      rs
        .map((r) => r.fact.id)
        .sort()
        .join(",");
    expect(ids(viaSlice)).toBe(ids(viaCopy));
    expect(ids(viaSlice)).toBe(ids(viaReversed)); // same selection set despite stub order
    expect(viaSlice.map((r) => r.score)).toEqual(viaReversed.map((r) => r.score)); // score-desc re-merge normalizes order
  });

  it("probe micro-latency: 200-item pool partition+select+merge stays sub-millisecond", () => {
    const pool: RetrievedFact[] = [];
    for (let i = 0; i < 200; i++) {
      pool.push(fact(i % 2 === 0 ? "l2" : "longterm", ((i * 37) % 100) / 100));
    }
    const t0 = performance.now();
    const iterations = 1000;
    for (let i = 0; i < iterations; i++) {
      selectWithTierBudgets(
        pool,
        (p, k) => p.slice(0, k),
        20,
        DEFAULT_INTENT_TIER_BUDGETS.synthesis,
      );
    }
    const perCallMs = (performance.now() - t0) / iterations;
    // eslint-disable-next-line no-console
    console.log(`[probe] selectWithTierBudgets 200-item pool: ${perCallMs.toFixed(4)} ms/call`);
    expect(perCallMs).toBeLessThan(1);
  });

  it("probe sanity: summarizeTierMix counts both item shapes", () => {
    const mix = summarizeTierMix([
      fact("l2", 1, "hello world"),
      { tier: "longterm" }, // cache-lane shape: no text
      { tier: "memory-core" },
    ]);
    expect(mix).toEqual({
      episodic: 1,
      longterm: 1,
      bypass: 1,
      episodicTokens: Math.ceil(("hello world".length + 20) / 4),
      longtermTokens: 0,
    });
  });
});
