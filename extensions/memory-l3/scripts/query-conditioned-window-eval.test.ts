import { describe, expect, it } from "vitest";
import {
  buildConversation,
  estimateFactTokens,
  mulberry32,
  packUnderBudget,
  runEval,
  TOPIC_POOL,
} from "./query-conditioned-window-eval.js";

// Query-conditioned history-selection eval (QW-3, 2026-12-19): pure-helper
// unit tests — conversation determinism, early-target planting, budget
// packing, and a small seeded end-to-end sweep through the real Storage +
// retrieveTopK path (routed intent + density reranker vs recency truncation).

describe("query-conditioned-window-eval (QW-3 2026-12-19)", () => {
  it("buildConversation is deterministic for a given seed", () => {
    const a = buildConversation(7, 12);
    const b = buildConversation(7, 12);
    expect(a).toEqual(b);
  });

  it("mulberry32 produces a deterministic sequence", () => {
    const r1 = mulberry32(42);
    const r2 = mulberry32(42);
    expect([r1(), r1(), r1()]).toEqual([r2(), r2(), r2()]);
  });

  it("plants exactly one target fact, early, with a matching query", () => {
    const conv = buildConversation(99, 12);
    const targets = conv.facts.filter((f) => f.isTarget);
    expect(targets).toHaveLength(1);
    expect(targets[0].turnIndex).toBe(4); // floor(12/3) — outside any recency tail
    expect(conv.targetFactId).toBe(targets[0].factId);
    // The query vocabulary overlaps the target fact: at least two content
    // words of the query appear in the planted fact text (lexical ranking
    // signal), and the two share no such overlap requirement with the rest.
    const target = targets[0];
    const queryWords = conv.query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(
        (w) =>
          w.length > 3 &&
          !["what", "where", "when", "who", "how", "which", "does", "the", "can"].includes(w),
      );
    const targetWords = new Set(target.text.toLowerCase().split(/[^a-z0-9]+/));
    const overlap = queryWords.filter((w) => targetWords.has(w));
    expect(overlap.length).toBeGreaterThanOrEqual(2);
  });

  it("draws distinct topics per conversation from a shared-vocabulary pool", () => {
    const conv = buildConversation(1234, 12);
    const subjects = conv.facts.map((f) => f.text.slice(4, -2));
    expect(new Set(subjects).size).toBe(12);
    expect(TOPIC_POOL.length).toBeGreaterThanOrEqual(16);
  });

  it("packUnderBudget never exceeds the token budget", () => {
    const facts = Array.from({ length: 20 }, (_, i) => ({
      factId: `f${i}`,
      text: "The greenhouse thermal mass is crushed basalt from the Morrison quarry.",
    }));
    // Smallest budget (24t) still fits one ~19-token fact, so every pack
    // is non-empty while never exceeding the cap.
    for (const budget of [24, 32, 64, 128]) {
      const pack = packUnderBudget(facts, budget);
      const used = pack.reduce((sum, f) => sum + f.tokens, 0);
      expect(used).toBeLessThanOrEqual(budget);
      expect(used).toBeGreaterThan(0);
    }
  });

  it("packUnderBudget skips an oversized fact and still packs smaller later ones", () => {
    const facts = [
      { factId: "big", text: "x".repeat(400) }, // 101 tokens — never fits
      { factId: "small1", text: "short one" }, // 3 tokens
      { factId: "small2", text: "short two" }, // 3 tokens
    ];
    const pack = packUnderBudget(facts, 8);
    expect(pack.map((f) => f.factId)).toEqual(["small1", "small2"]);
  });

  it("estimateFactTokens matches the runtime chars-per-4 estimator", () => {
    const text = "The router admin password is stored in the vault-7 folder.";
    expect(estimateFactTokens(text)).toBe(Math.ceil(text.length / 4) + 1);
  });

  it("classifies generated queries as factual intent", () => {
    const conv = buildConversation(5, 12);
    expect(["factual", "multihop", "synthesis"]).toContain(conv.intent);
    expect(conv.intent).toBe("factual");
  });

  it("end-to-end: query-conditioned selection beats recency truncation at the same budget", async () => {
    // Real Storage + retrieveTopK (routed mode + density reranker) vs plain
    // recency order, seeded so the sweep is fully deterministic.
    const summary = await runEval({ conversations: 6, turns: 10, budgetTokens: 64, seed: 424242 });
    expect(summary.perConversation).toHaveLength(6);
    // Early-planted targets are structurally unreachable for the recency tail
    // at this budget (last ~4 turns fit; target sits at turn 3).
    expect(summary.recencyRecall).toBe(0);
    // Query-conditioned ranking must recall at least half of them, and beat
    // recency outright — the ROCC-style claim this eval exists to measure.
    expect(summary.queryConditionedRecall).toBeGreaterThanOrEqual(0.5);
    expect(summary.queryConditionedRecall).toBeGreaterThan(summary.recencyRecall);
    // Both strategies spend the same budget cap; recency fills it with tail
    // facts it can actually fit.
    expect(summary.meanRecencyTokens).toBeGreaterThan(0);
  });
});
