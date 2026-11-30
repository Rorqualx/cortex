// ARCH-1 (intent-slot, arXiv:2607.20734): user-intent state as a typed slot.
// Frozen test manifest (2026-11-27 design doc, laws A1-A16): the intent-boost
// composite lane ships OFF (weightIntentBoost 0 — OFF-identity), while the
// consolidation-side laws (confidence guard, volatile-by-prefix, same-slot
// supersession) are ON. A17 reset-clean was verified pre-implementation:
// zero `intentBoost` residue at clean tip.
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  consolidateLongTermTyped,
  defaultVolatilityForSlot,
  INTENT_MIN_CONFIDENCE,
} from "./longterm-typed.js";
import { retrieveTopK } from "./retrieval.js";
import { composite, DEFAULT_SCORING_CONFIG, scoreFact, type Signals } from "./scoring.js";
import { Storage } from "./storage.js";
import type { L2Fact, TypedFact } from "./types.js";

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

const baseSignals = (): Signals => ({
  lexical: 0.5,
  bm25: 0,
  importance: 0.7,
  recency: 1,
  l3Boost: 0,
  semantic: 0,
  informationGain: 0,
  goalRelevance: 0,
  reliability: 0.9,
  semanticEntropy: 1,
  validity: 1,
  entityScore: 0,
  temporalAlignment: 0,
  polarityMultiplier: 1,
});

const minimalFact = (): L2Fact => ({
  id: "f-min",
  text: "pi-hole runs on the nuc",
  importance: 0.7,
  createdAt: NOW,
  dedupKey: "k-min",
});

let tmpRoot: string;
let storage: Storage;

beforeEach(() => {
  tmpRoot = mkdtempSync(path.join(os.tmpdir(), "memory-l3-intent-"));
  storage = new Storage(path.join(tmpRoot, ".openclaw", "l3"));
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

const writeChunkWithTyped = async (
  chunkId: string,
  typedFacts: TypedFact[],
  createdAt: number,
): Promise<void> => {
  await storage.writeL2Chunk(
    {
      id: chunkId,
      agentId: "a",
      startTurnIndex: 0,
      endTurnIndex: 1,
      createdAt,
      facts: [],
      typedFacts,
      dedupKeys: [],
    },
    "",
  );
};

describe("intentBoost composite (scoring.ts)", () => {
  it("A1: OFF-identity with undefined weight", () => {
    const cfg = { ...DEFAULT_SCORING_CONFIG, weightIntentBoost: undefined };
    expect(composite({ ...baseSignals(), intentBoost: 1 }, cfg)).toBe(
      composite(baseSignals(), cfg),
    );
  });

  it("A2: OFF-identity with weight 0", () => {
    const cfg = { ...DEFAULT_SCORING_CONFIG, weightIntentBoost: 0 };
    expect(composite({ ...baseSignals(), intentBoost: 1 }, cfg)).toBe(
      composite(baseSignals(), cfg),
    );
  });

  it("A3: armed delta = weight × signal", () => {
    const cfg = { ...DEFAULT_SCORING_CONFIG, weightIntentBoost: 0.25 };
    const armed = composite({ ...baseSignals(), intentBoost: 1 }, cfg);
    const unarmed = composite(baseSignals(), cfg);
    expect(armed - unarmed).toBeCloseTo(0.25 * 1, 12);
  });

  it("A4: absent signal treated as 0", () => {
    const armed = composite(baseSignals(), {
      ...DEFAULT_SCORING_CONFIG,
      weightIntentBoost: 0.25,
    });
    const unarmed = composite(baseSignals(), { ...DEFAULT_SCORING_CONFIG, weightIntentBoost: 0 });
    expect(armed).toBe(unarmed);
  });

  it("A5: DEFAULT-OFF law — ships at weight 0", () => {
    expect(DEFAULT_SCORING_CONFIG.weightIntentBoost).toBe(0);
  });

  it("A6: scoreFact threads the intentBoost param into Signals", () => {
    const withBoost = scoreFact({
      queryTokens: new Set(["pi", "hole"]),
      fact: minimalFact(),
      now: NOW,
      config: DEFAULT_SCORING_CONFIG,
      intentBoost: 1,
    });
    expect(withBoost.intentBoost).toBe(1);
    const without = scoreFact({
      queryTokens: new Set(["pi", "hole"]),
      fact: minimalFact(),
      now: NOW,
      config: DEFAULT_SCORING_CONFIG,
    });
    expect(without.intentBoost).toBe(0);
  });
});

describe("defaultVolatilityForSlot (longterm-typed.ts)", () => {
  it("A7: intent:* slots are volatile", () => {
    expect(defaultVolatilityForSlot("intent:current")).toBe("volatile");
  });

  it("A8: non-intent slots fall back to semi-volatile", () => {
    expect(defaultVolatilityForSlot("user:phone")).toBe("semi-volatile");
  });

  it("A9: lookalike prefix is safe", () => {
    expect(defaultVolatilityForSlot("intentional:x")).toBe("semi-volatile");
  });
});

describe("intent-slot consolidation (longterm-typed.ts)", () => {
  it("A10: confident intent fact promotes as VOLATILE (construction site)", async () => {
    await writeChunkWithTyped(
      "chunk-a10",
      [
        {
          id: "tf-a10",
          slot: "intent:current",
          value: "planning the greenhouse",
          sourceSpan: "I am currently planning the greenhouse build",
          unit: null,
          confidence: INTENT_MIN_CONFIDENCE,
          createdAt: NOW,
        },
      ],
      NOW,
    );
    const out = await consolidateLongTermTyped({ storage, agentId: "a", now: NOW });
    expect(out.promotedCount).toBe(1);
    const ltt = await storage.readLongTermTyped();
    expect(ltt.facts).toHaveLength(1);
    expect(ltt.facts[0]!.slot).toBe("intent:current");
    expect(ltt.facts[0]!.volatilityClass).toBe("volatile");
  });

  it("A11: low-confidence intent candidate dropped by the guard", async () => {
    await writeChunkWithTyped(
      "chunk-a11",
      [
        {
          id: "tf-a11",
          slot: "intent:current",
          value: "maybe japan",
          sourceSpan: "maybe thinking about japan",
          unit: null,
          confidence: 0.5,
          createdAt: NOW,
        },
      ],
      NOW,
    );
    const out = await consolidateLongTermTyped({ storage, agentId: "a", now: NOW });
    expect(out.promotedCount).toBe(0);
    const ltt = await storage.readLongTermTyped();
    expect(ltt.facts).toHaveLength(0);
  });

  it("A12: non-intent low-confidence candidate UNAFFECTED (guard is intent-only)", async () => {
    await writeChunkWithTyped(
      "chunk-a12",
      [
        {
          id: "tf-a12",
          slot: "user:phone",
          value: "555-1234",
          sourceSpan: "my phone is 555-1234",
          unit: null,
          confidence: 0.5,
          createdAt: NOW,
        },
      ],
      NOW,
    );
    const out = await consolidateLongTermTyped({ storage, agentId: "a", now: NOW });
    expect(out.promotedCount).toBe(1);
    const ltt = await storage.readLongTermTyped();
    expect(ltt.facts).toHaveLength(1);
    expect(ltt.facts[0]!.slot).toBe("user:phone");
  });

  it("A13: same-slot supersession archives the predecessor and retains history", async () => {
    await writeChunkWithTyped(
      "chunk-a13-old",
      [
        {
          id: "tf-a13-old",
          slot: "intent:current",
          value: "planning the greenhouse",
          sourceSpan: "I am currently planning the greenhouse build",
          unit: null,
          confidence: INTENT_MIN_CONFIDENCE,
          createdAt: NOW,
        },
      ],
      NOW,
    );
    await consolidateLongTermTyped({ storage, agentId: "a", now: NOW });
    await writeChunkWithTyped(
      "chunk-a13-new",
      [
        {
          id: "tf-a13-new",
          slot: "intent:current",
          value: "booking japan trip",
          sourceSpan: "now I am booking the japan trip",
          unit: null,
          confidence: INTENT_MIN_CONFIDENCE,
          createdAt: NOW + 1,
        },
      ],
      NOW + 1,
    );
    const out = await consolidateLongTermTyped({ storage, agentId: "a", now: NOW + 2 });
    expect(out.supersededCount).toBe(1);
    const ltt = await storage.readLongTermTyped();
    // One active fact for the slot, carrying the new value...
    const active = ltt.facts.filter((f) => f.slot === "intent:current");
    expect(active).toHaveLength(1);
    expect(active[0]!.value).toBe("booking japan trip");
    // ...with the predecessor's value retained in history (same-slot law).
    expect(active[0]!.history).toContainEqual({
      value: "planning the greenhouse",
      supersededAt: NOW + 2,
    });
  });

  it("A14: update path stays volatile across a second pass", async () => {
    await writeChunkWithTyped(
      "chunk-a14-old",
      [
        {
          id: "tf-a14-old",
          slot: "intent:current",
          value: "planning the greenhouse",
          sourceSpan: "I am currently planning the greenhouse build",
          unit: null,
          confidence: INTENT_MIN_CONFIDENCE,
          createdAt: NOW,
        },
      ],
      NOW,
    );
    await consolidateLongTermTyped({ storage, agentId: "a", now: NOW });
    await writeChunkWithTyped(
      "chunk-a14-new",
      [
        {
          id: "tf-a14-new",
          slot: "intent:current",
          value: "booking japan trip",
          sourceSpan: "now I am booking the japan trip",
          unit: null,
          confidence: INTENT_MIN_CONFIDENCE,
          createdAt: NOW + 1,
        },
      ],
      NOW + 1,
    );
    await consolidateLongTermTyped({ storage, agentId: "a", now: NOW + 2 });
    const ltt = await storage.readLongTermTyped();
    const active = ltt.facts.find((f) => f.slot === "intent:current");
    expect(active).toBeDefined();
    expect(active!.volatilityClass).toBe("volatile");
  });
});

describe("intent-slot retrieval (retrieval.ts)", () => {
  // Fixture seeds BOTH lanes: goal:current is consolidated first (canonical →
  // long-term typed lane); intent:current is written after and stays in the
  // L2 typed lane. Identical fact text shape keeps the base composite equal,
  // so unarmed the long-term tierBoost (0.15 vs 0.10) ranks goal first.
  const seedBothLanes = async (): Promise<void> => {
    await writeChunkWithTyped(
      "chunk-goal",
      [
        {
          id: "tf-goal",
          slot: "goal:current",
          value: "japan trip",
          sourceSpan: "the current goal is the japan trip",
          unit: null,
          confidence: 0.9,
          createdAt: NOW,
        },
      ],
      NOW,
    );
    await consolidateLongTermTyped({ storage, agentId: "a", now: NOW });
    await writeChunkWithTyped(
      "chunk-intent",
      [
        {
          id: "tf-intent",
          slot: "intent:current",
          value: "japan trip",
          sourceSpan: "currently focused on the japan trip",
          unit: null,
          confidence: 0.9,
          createdAt: NOW,
        },
      ],
      NOW,
    );
  };

  it("A15: intent typed fact outranks non-intent when armed", async () => {
    await seedBothLanes();
    const res = await retrieveTopK({
      query: "japan trip",
      storage,
      topK: 2,
      now: NOW,
      config: { ...DEFAULT_SCORING_CONFIG, weightIntentBoost: 2 },
    });
    expect(res.facts).toHaveLength(2);
    expect(res.facts[0]!.fact.dedupKey).toBe("intent:current");
    expect(res.facts[1]!.fact.dedupKey).toBe("goal:current");
  });

  it("A15b: unarmed (weight 0) ordering is the lane baseline", async () => {
    await seedBothLanes();
    const res = await retrieveTopK({
      query: "japan trip",
      storage,
      topK: 2,
      now: NOW,
      config: { ...DEFAULT_SCORING_CONFIG, weightIntentBoost: 0 },
    });
    expect(res.facts).toHaveLength(2);
    // Baseline: identical composites, long-term tierBoost wins the rank.
    expect(res.facts[0]!.fact.dedupKey).toBe("goal:current");
    expect(res.facts[1]!.fact.dedupKey).toBe("intent:current");
  });
});

describe("env composition seam (run-longmemeval-engine.ts)", () => {
  it("A16: ZENBRAIN_SCORING_JSON carries weightIntentBoost (Object.assign law)", () => {
    // Mirrors the sweep seam: Object.assign(scoring, JSON.parse(env)).
    const scoring = { ...DEFAULT_SCORING_CONFIG };
    Object.assign(scoring, JSON.parse('{"weightIntentBoost": 0.25}'));
    expect(scoring.weightIntentBoost).toBe(0.25);
    // scoreFact output honors the composed config through composite().
    const signals = scoreFact({
      queryTokens: new Set(["pi", "hole"]),
      fact: minimalFact(),
      now: NOW,
      config: scoring,
      intentBoost: 1,
    });
    const armed = composite(signals, scoring);
    const unarmed = composite({ ...signals, intentBoost: 0 }, { ...DEFAULT_SCORING_CONFIG });
    expect(armed - unarmed).toBeCloseTo(0.25, 12);
  });
});
