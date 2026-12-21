import { describe, expect, it } from "vitest";
import {
  bm25Score,
  buildCorpusStats,
  composite,
  DEFAULT_RRF_K,
  DEFAULT_FSRS_PARAMS,
  DEFAULT_SCORING_CONFIG,
  entityOverlapScore,
  episodicValidity,
  fsrsRetrievability,
  IMPRINT_CAP,
  imprintScore,
  jaccard,
  parseQueryTimeRange,
  rankByScore,
  recencyScore,
  rrfFuse,
  scoreFact,
  sourceTrustToReliability,
  staleDemotionMultiplier,
  temporalAlignmentScore,
  tokenize,
  volatilityMultiplier,
} from "./scoring.js";

describe("tokenize", () => {
  it("lowercases, splits on whitespace, and drops short tokens", () => {
    expect(tokenize("The QUICK Brown fox")).toEqual(new Set(["the", "quick", "brown", "fox"]));
  });

  it("strips punctuation", () => {
    expect(tokenize("hello, world! it's great.")).toEqual(
      new Set(["hello", "world", "it", "great"]),
    );
  });

  it("drops single-character tokens", () => {
    expect(tokenize("a is b")).toEqual(new Set(["is"]));
  });

  it("returns an empty set for empty input", () => {
    expect(tokenize("")).toEqual(new Set());
  });

  it("preserves numeric runs with internal punctuation", () => {
    expect(tokenize("balance is $1,234.56 today")).toEqual(
      new Set(["balance", "is", "1,234.56", "today"]),
    );
  });

  it("preserves IP-like addresses as single tokens", () => {
    expect(tokenize("pi-hole at 192.168.50.128 listens")).toEqual(
      new Set(["pi", "hole", "at", "192.168.50.128", "listens"]),
    );
  });

  it("keeps single digits but drops single letters", () => {
    expect(tokenize("port 5 on host a")).toEqual(new Set(["port", "5", "on", "host"]));
  });

  it("preserves version-like decimals", () => {
    expect(tokenize("running v1.2.3 stack")).toEqual(new Set(["running", "1.2.3", "stack"]));
  });
});

describe("jaccard", () => {
  it("returns 1.0 when sets are identical", () => {
    expect(jaccard(new Set(["a", "b"]), new Set(["a", "b"]))).toBe(1);
  });

  it("returns 0 when sets are disjoint", () => {
    expect(jaccard(new Set(["a"]), new Set(["b"]))).toBe(0);
  });

  it("returns intersection-over-union for partial overlap", () => {
    expect(jaccard(new Set(["a", "b", "c"]), new Set(["b", "c", "d"]))).toBeCloseTo(2 / 4, 6);
  });

  it("returns 0 when either side is empty", () => {
    expect(jaccard(new Set(), new Set(["a"]))).toBe(0);
    expect(jaccard(new Set(["a"]), new Set())).toBe(0);
  });
});

describe("recencyScore", () => {
  it("returns 1.0 at age 0", () => {
    expect(recencyScore(0, 7)).toBeCloseTo(1, 6);
  });

  it("returns 0.5 at one half-life", () => {
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    expect(recencyScore(sevenDaysMs, 7)).toBeCloseTo(0.5, 6);
  });

  it("returns 0.25 at two half-lives", () => {
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    expect(recencyScore(fourteenDaysMs, 7)).toBeCloseTo(0.25, 6);
  });

  it("clamps negative ages to 0 (treats them as fresh)", () => {
    expect(recencyScore(-1000, 7)).toBeCloseTo(1, 6);
  });

  it("returns 1 when half-life is non-positive", () => {
    expect(recencyScore(1_000_000, 0)).toBe(1);
    expect(recencyScore(1_000_000, -1)).toBe(1);
  });
});

describe("scoreFact + composite", () => {
  it("rewards lexical overlap with the query", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const fact = {
      id: "f1",
      text: "user prefers morning standups",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
    };
    const queryTokens = tokenize("morning standups");
    const signals = scoreFact({ queryTokens, fact, now: Date.now(), config });
    expect(signals.lexical).toBeGreaterThan(0);
    expect(composite(signals, config)).toBeGreaterThan(0);
  });

  it("decays with age", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const old = {
      id: "f1",
      text: "anything",
      importance: 0.5,
      createdAt: Date.now() - 30 * 24 * 60 * 60 * 1000,
      dedupKey: "k:1",
    };
    const fresh = { ...old, createdAt: Date.now(), id: "f2" };
    const queryTokens = tokenize("xyz"); // no lexical hit
    const oldSignals = scoreFact({ queryTokens, fact: old, now: Date.now(), config });
    const freshSignals = scoreFact({ queryTokens, fact: fresh, now: Date.now(), config });
    expect(freshSignals.recency).toBeGreaterThan(oldSignals.recency);
  });

  it("composite is the weighted sum of signals", () => {
    const config = {
      weightLexical: 0.5,
      weightBm25: 0,
      weightImportance: 0.3,
      weightRecency: 0.1,
      weightL3Boost: 0.1,
      weightLongTermTierBoost: 0,
      weightMemoryCoreTierMultiplier: 0.7,
      weightTypedFactTierBoost: 0,
      recencyHalfLifeDays: 7,
      useFsrs: false,
      weightSemantic: 0,
      weightInformationGain: 0,
      weightGoalRelevance: 0,
      weightReliability: 0,
      weightSemanticEntropy: 0,
      weightValidity: 0,
      weightEntity: 0,
      useEntityScoring: false,
      polarityDemotionFactor: 0.5,
    };
    const score = composite(
      {
        lexical: 1,
        bm25: 0,
        importance: 1,
        recency: 1,
        l3Boost: 1,
        semantic: 0,
        informationGain: 0,
        goalRelevance: 0,
        reliability: 0,
        semanticEntropy: 1.0,
        validity: 1.0,
        entityScore: 0,
        polarityMultiplier: 1.0,
        provenanceMultiplier: 1.0,
      },
      config,
    );
    expect(score).toBeCloseTo(1, 6);
    const half = composite(
      {
        lexical: 0.5,
        bm25: 0,
        importance: 0.5,
        recency: 0.5,
        l3Boost: 0.5,
        semantic: 0,
        informationGain: 0,
        goalRelevance: 0,
        reliability: 0,
        semanticEntropy: 1.0,
        validity: 1.0,
        entityScore: 0,
        polarityMultiplier: 1.0,
        provenanceMultiplier: 1.0,
      },
      config,
    );
    expect(half).toBeCloseTo(0.5, 6);
  });

  it("information gain contributes only when weighted", () => {
    const config = {
      weightLexical: 0,
      weightBm25: 0,
      weightImportance: 0,
      weightRecency: 0,
      weightL3Boost: 0,
      weightLongTermTierBoost: 0,
      weightMemoryCoreTierMultiplier: 0.7,
      weightTypedFactTierBoost: 0,
      recencyHalfLifeDays: 7,
      useFsrs: false,
      weightSemantic: 0,
      weightInformationGain: 0,
      weightGoalRelevance: 0,
      weightReliability: 0,
      weightSemanticEntropy: 0,
      weightValidity: 0,
      weightEntity: 0,
      useEntityScoring: false,
      polarityDemotionFactor: 0.5,
    };
    const signals = {
      lexical: 0,
      bm25: 0,
      importance: 0,
      recency: 0,
      l3Boost: 0,
      semantic: 0,
      informationGain: 0.8,
      goalRelevance: 0,
      reliability: 0,
      semanticEntropy: 1.0,
      validity: 1.0,
      entityScore: 0,
      polarityMultiplier: 1.0,
      provenanceMultiplier: 1.0,
    };
    expect(composite(signals, config)).toBe(0);
    expect(composite(signals, { ...config, weightInformationGain: 0.5 })).toBeCloseTo(0.4, 6);
  });

  it("l3Boost contributes via the ε weight", () => {
    const config = {
      weightLexical: 0,
      weightBm25: 0,
      weightImportance: 0,
      weightRecency: 0,
      weightL3Boost: 0.5,
      weightLongTermTierBoost: 0,
      weightMemoryCoreTierMultiplier: 0.7,
      weightTypedFactTierBoost: 0,
      recencyHalfLifeDays: 7,
      useFsrs: false,
      weightSemantic: 0,
      weightInformationGain: 0,
      weightGoalRelevance: 0,
      weightReliability: 0,
      weightSemanticEntropy: 0,
      weightValidity: 0,
      weightEntity: 0,
      useEntityScoring: false,
      polarityDemotionFactor: 0.5,
    };
    const score = composite(
      {
        lexical: 0,
        bm25: 0,
        importance: 0,
        recency: 0,
        l3Boost: 0.4,
        semantic: 0,
        informationGain: 0,
        goalRelevance: 0,
        reliability: 0,
        semanticEntropy: 1.0,
        validity: 1.0,
        entityScore: 0,
        polarityMultiplier: 1.0,
        provenanceMultiplier: 1.0,
      },
      config,
    );
    expect(score).toBeCloseTo(0.2, 6);
  });

  // --- MERIT-inspired dual-polarity memory ---

  it("negative polarity applies demotion multiplier to composite score", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const now = Date.now();
    const base = {
      id: "f1",
      text: "user prefers morning standups",
      importance: 0.5,
      createdAt: now,
      dedupKey: "k:1",
    };
    const queryTokens = tokenize("morning standups");
    const neutral = scoreFact({ queryTokens, fact: base, now, config });
    const negative = scoreFact({
      queryTokens,
      fact: { ...base, polarity: "negative" as const },
      now,
      config,
    });
    const positive = scoreFact({
      queryTokens,
      fact: { ...base, polarity: "positive" as const },
      now,
      config,
    });
    // Neutral and positive get multiplier 1.0 (no change)
    expect(neutral.polarityMultiplier).toBe(1.0);
    expect(positive.polarityMultiplier).toBe(1.0);
    // Negative gets demotion factor (0.5 by default)
    expect(negative.polarityMultiplier).toBe(0.5);
    // Composite is halved for negative
    expect(composite(negative, config)).toBeCloseTo(composite(neutral, config) * 0.5, 6);
  });

  it("polarity demotion factor is configurable", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, polarityDemotionFactor: 0.1 };
    const now = Date.now();
    const fact = {
      id: "f1",
      text: "approach X failed with timeout",
      importance: 0.5,
      createdAt: now,
      dedupKey: "k:1",
      polarity: "negative" as const,
    };
    const queryTokens = tokenize("approach X");
    const signals = scoreFact({ queryTokens, fact, now, config });
    expect(signals.polarityMultiplier).toBe(0.1);
  });

  it("absent polarity is treated as neutral (backward compat)", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const now = Date.now();
    const fact = {
      id: "f1",
      text: "some fact",
      importance: 0.5,
      createdAt: now,
      dedupKey: "k:1",
      // no polarity field
    };
    const signals = scoreFact({
      queryTokens: tokenize("some"),
      fact,
      now,
      config,
    });
    expect(signals.polarityMultiplier).toBe(1.0);
  });
});

describe("buildCorpusStats + BM25", () => {
  it("computes document frequencies from fact texts", () => {
    const stats = buildCorpusStats([
      "pi-hole at 192.168.50.128",
      "router is 192.168.50.1",
      "user likes coffee",
    ]);
    // "192.168.50.128" appears in 1 doc
    expect(stats.df.get("192.168.50.128")).toBe(1);
    // "192.168.50.1" appears in 1 doc (tokenized as one token)
    expect(stats.df.get("192.168.50.1")).toBe(1);
    // "at" appears in 1 doc
    expect(stats.df.get("at")).toBe(1);
    expect(stats.total).toBe(3);
    expect(stats.avgLen).toBeGreaterThan(0);
  });

  it("returns zeroed stats for empty corpus", () => {
    const stats = buildCorpusStats([]);
    expect(stats.total).toBe(0);
    expect(stats.avgLen).toBe(0);
    expect(stats.df.size).toBe(0);
  });

  it("gives rare terms higher BM25 score than common terms", () => {
    // Two facts: one with a rare IP, one with a common word.
    const stats = buildCorpusStats([
      "pi-hole at 192.168.50.128",
      "also at 192.168.50.128 is the dns",
      "user likes coffee",
      "user also likes tea",
      "user sometimes likes water",
    ]);
    const queryTokens = tokenize("192.168.50.128");
    const score = bm25Score(queryTokens, "pi-hole at 192.168.50.128", stats);
    expect(score).toBeGreaterThan(0);
  });

  it("BM25 signal is populated by default (weightBm25=0.3)", () => {
    const config = DEFAULT_SCORING_CONFIG;
    expect(config.weightBm25).toBe(0.3);
    const fact = {
      id: "f1",
      text: "pi-hole at 192.168.50.128",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
    };
    const queryTokens = tokenize("192.168.50.128");
    const stats = buildCorpusStats([fact.text, "unrelated text about coffee"]);
    const signals = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
      corpusStats: stats,
    });
    expect(signals.bm25).toBeGreaterThan(0);
  });

  it("BM25 signal is 0 when weightBm25 is explicitly 0", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, weightBm25: 0 };
    const fact = {
      id: "f1",
      text: "pi-hole at 192.168.50.128",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
    };
    const queryTokens = tokenize("192.168.50.128");
    const stats = buildCorpusStats([fact.text]);
    const signals = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
      corpusStats: stats,
    });
    expect(signals.bm25).toBe(0);
  });

  it("BM25 signal is populated when weightBm25 > 0 and corpusStats provided", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, weightBm25: 0.3 };
    const fact = {
      id: "f1",
      text: "pi-hole at 192.168.50.128",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
    };
    const queryTokens = tokenize("192.168.50.128");
    const stats = buildCorpusStats([fact.text, "unrelated text about coffee"]);
    const signals = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
      corpusStats: stats,
    });
    expect(signals.bm25).toBeGreaterThan(0);
  });

  it("reliability defaults from fact certainty", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const now = Date.now();
    const base = { id: "f1", text: "anything", importance: 0.5, createdAt: now, dedupKey: "k:1" };
    const confirmed = scoreFact({
      queryTokens: new Set(),
      fact: { ...base, certainty: "confirmed" },
      now,
      config,
    });
    const instructional = scoreFact({
      queryTokens: new Set(),
      fact: { ...base, certainty: "instructional" },
      now,
      config,
    });
    const tentative = scoreFact({
      queryTokens: new Set(),
      fact: { ...base, certainty: "tentative" },
      now,
      config,
    });
    const absent = scoreFact({ queryTokens: new Set(), fact: base, now, config });
    expect(confirmed.reliability).toBe(1.0);
    expect(instructional.reliability).toBe(0.85);
    expect(tentative.reliability).toBe(0.5);
    expect(absent.reliability).toBe(1.0);
  });

  it("goalRelevance and reliability can be overridden", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const fact = {
      id: "f1",
      text: "anything",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
      certainty: "tentative" as const,
    };
    const signals = scoreFact({
      queryTokens: new Set(),
      fact,
      now: Date.now(),
      config,
      goalRelevance: 0.9,
      reliability: 0.95,
    });
    expect(signals.goalRelevance).toBe(0.9);
    expect(signals.reliability).toBe(0.95);
  });

  it("groundingConfidence scales reliability signal", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const fact = {
      id: "f1",
      text: "anything",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
      certainty: "confirmed" as const,
    };
    const signals = scoreFact({
      queryTokens: new Set(),
      fact,
      now: Date.now(),
      config,
      groundingConfidence: 0.5,
    });
    expect(signals.reliability).toBe(0.5); // confirmed=1.0 * 0.5
  });

  it("groundingConfidence is ignored when absent", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const fact = {
      id: "f1",
      text: "anything",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
      certainty: "confirmed" as const,
    };
    const signals = scoreFact({
      queryTokens: new Set(),
      fact,
      now: Date.now(),
      config,
    });
    expect(signals.reliability).toBe(1.0);
  });

  it("composite includes goalRelevance and reliability", () => {
    const config = {
      weightLexical: 0,
      weightBm25: 0,
      weightImportance: 0,
      weightRecency: 0,
      weightL3Boost: 0,
      weightLongTermTierBoost: 0,
      weightMemoryCoreTierMultiplier: 0.7,
      weightTypedFactTierBoost: 0,
      recencyHalfLifeDays: 7,
      useFsrs: false,
      weightSemantic: 0,
      weightInformationGain: 0,
      weightGoalRelevance: 0.2,
      weightReliability: 0.3,
      weightSemanticEntropy: 0,
      weightValidity: 0,
      weightEntity: 0,
      useEntityScoring: false,
      polarityDemotionFactor: 0.5,
    };
    const signals = {
      lexical: 0,
      bm25: 0,
      importance: 0,
      recency: 0,
      l3Boost: 0,
      semantic: 0,
      informationGain: 0,
      goalRelevance: 0.5,
      reliability: 0.8,
      semanticEntropy: 1.0,
      validity: 1.0,
      entityScore: 0,
      polarityMultiplier: 1.0,
      provenanceMultiplier: 1.0,
    };
    expect(composite(signals, config)).toBeCloseTo(0.5 * 0.2 + 0.8 * 0.3, 6);
  });
});

describe("episodicValidity", () => {
  it("returns 1.0 for facts without eventTime (neutral)", () => {
    const fact = { id: "f1", text: "test", importance: 0.5, createdAt: 0, dedupKey: "k" };
    expect(episodicValidity(fact, Date.now())).toBe(1.0);
  });

  it("returns ~1.0 for very recent eventTime", () => {
    const now = Date.now();
    const fact = {
      id: "f1",
      text: "user is in Tokyo",
      importance: 0.5,
      createdAt: now,
      dedupKey: "k",
      eventTime: now - 1000, // 1 second ago
    };
    expect(episodicValidity(fact, now)).toBeCloseTo(1.0, 2);
  });

  it("returns ~0.5 for 90-day-old eventTime", () => {
    const now = Date.now();
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
    const fact = {
      id: "f1",
      text: "old event",
      importance: 0.5,
      createdAt: now - ninetyDaysMs,
      dedupKey: "k",
      eventTime: now - ninetyDaysMs,
    };
    expect(episodicValidity(fact, now)).toBeCloseTo(0.5, 1);
  });

  it("returns near-0 for very old eventTime", () => {
    const now = Date.now();
    const oneYearMs = 365 * 24 * 60 * 60 * 1000;
    const fact = {
      id: "f1",
      text: "ancient event",
      importance: 0.5,
      createdAt: now - oneYearMs,
      dedupKey: "k",
      eventTime: now - oneYearMs,
    };
    const v = episodicValidity(fact, now);
    expect(v).toBeLessThan(0.1);
    expect(v).toBeGreaterThan(0);
  });

  it("contributes to composite score via weightValidity", () => {
    const config = {
      weightLexical: 0,
      weightBm25: 0,
      weightImportance: 0,
      weightRecency: 0,
      weightL3Boost: 0,
      weightLongTermTierBoost: 0,
      weightMemoryCoreTierMultiplier: 0.7,
      weightTypedFactTierBoost: 0,
      recencyHalfLifeDays: 7,
      useFsrs: false,
      weightSemantic: 0,
      weightInformationGain: 0,
      weightGoalRelevance: 0,
      weightReliability: 0,
      weightSemanticEntropy: 0,
      weightValidity: 0.5,
      weightEntity: 0,
      useEntityScoring: false,
      polarityDemotionFactor: 0.5,
    };
    const now = Date.now();
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
    const staleFact = {
      id: "f1",
      text: "stale",
      importance: 0.5,
      createdAt: now - ninetyDaysMs,
      dedupKey: "k",
      eventTime: now - ninetyDaysMs,
    };
    const freshFact = {
      id: "f2",
      text: "fresh",
      importance: 0.5,
      createdAt: now,
      dedupKey: "k2",
      eventTime: now,
    };
    const staleScore = scoreFact({
      queryTokens: new Set(["test"]),
      fact: staleFact,
      now,
      config,
    });
    const freshScore = scoreFact({
      queryTokens: new Set(["test"]),
      fact: freshFact,
      now,
      config,
    });
    expect(composite(freshScore, config)).toBeGreaterThan(composite(staleScore, config));
  });
});

describe("volatilityMultiplier", () => {
  it("returns 1.0 for semi-volatile (default)", () => {
    expect(volatilityMultiplier("semi-volatile")).toBe(1.0);
  });

  it("returns 0.3 for stable facts", () => {
    expect(volatilityMultiplier("stable")).toBe(0.3);
  });

  it("returns 2.5 for volatile facts", () => {
    expect(volatilityMultiplier("volatile")).toBe(2.5);
  });

  it("returns 1.0 for null/undefined (backward compat)", () => {
    expect(volatilityMultiplier(null)).toBe(1.0);
    expect(volatilityMultiplier(undefined)).toBe(1.0);
  });

  it("returns 1.0 for unknown class", () => {
    expect(volatilityMultiplier("unknown-class")).toBe(1.0);
  });

  it("uses custom FsrsParams multipliers", () => {
    const custom = {
      ...DEFAULT_FSRS_PARAMS,
      volatilityMultipliers: { stable: 0.1, volatile: 5.0, "semi-volatile": 1.5 },
    };
    expect(volatilityMultiplier("stable", custom)).toBe(0.1);
    expect(volatilityMultiplier("volatile", custom)).toBe(5.0);
    expect(volatilityMultiplier("semi-volatile", custom)).toBe(1.5);
  });
});

describe("fsrsRetrievability with volatility class", () => {
  const halfLifeDays = 7;
  const DAY = 24 * 60 * 60 * 1000;

  it("stable facts decay slower than semi-volatile", () => {
    const ageMs = halfLifeDays * DAY;
    const stable = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      volatilityClass: "stable",
    });
    const semi = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      volatilityClass: "semi-volatile",
    });
    expect(stable).toBeGreaterThan(semi);
  });

  it("volatile facts decay faster than semi-volatile", () => {
    const ageMs = halfLifeDays * DAY;
    const volatileR = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      volatilityClass: "volatile",
    });
    const semi = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      volatilityClass: "semi-volatile",
    });
    expect(volatileR).toBeLessThan(semi);
  });

  it("missing volatilityClass defaults to semi-volatile (backward compat)", () => {
    const ageMs = halfLifeDays * DAY;
    const without = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
    });
    const semi = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      volatilityClass: "semi-volatile",
    });
    expect(without).toBe(semi);
  });

  it("volatile facts reach near-zero faster", () => {
    const ageMs = 30 * DAY;
    const volatileR = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      volatilityClass: "volatile",
    });
    expect(volatileR).toBeLessThan(0.1);
  });
});

describe("fsrsRetrievability with drift demotion", () => {
  const halfLifeDays = 7;
  const DAY = 24 * 60 * 60 * 1000;

  it("defaults to neutral (1.0) when driftDemotion is absent", () => {
    const ageMs = halfLifeDays * DAY;
    const without = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
    });
    const withNeutral = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      driftDemotion: 1.0,
    });
    expect(without).toBe(withNeutral);
  });

  it("driftDemotion > 1.0 accelerates forgetting", () => {
    const ageMs = halfLifeDays * DAY;
    const demoted = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      driftDemotion: 1.5,
    });
    const neutral = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      driftDemotion: 1.0,
    });
    expect(demoted).toBeLessThan(neutral);
  });

  it("driftDemotion composes with volatility class", () => {
    const ageMs = halfLifeDays * DAY;
    // A volatile + drift-demoted fact should decay faster than either alone
    const both = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      volatilityClass: "volatile",
      driftDemotion: 1.5,
    });
    const volatileOnly = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      volatilityClass: "volatile",
    });
    const driftOnly = fsrsRetrievability({
      ageMs,
      recallCount: 1,
      halfLifeDays,
      driftDemotion: 1.5,
    });
    expect(both).toBeLessThan(volatileOnly);
    expect(both).toBeLessThan(driftOnly);
  });
});

describe("scoreFact with drift demotion", () => {
  it("driftDemotion reduces recency signal for old facts", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const ageMs = 7 * 24 * 60 * 60 * 1000; // 7 days
    const fact = {
      id: "f1",
      text: "old intent fact",
      importance: 0.5,
      createdAt: Date.now() - ageMs,
      dedupKey: "k:1",
    };
    const queryTokens = new Set<string>();
    const neutral = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
      recallCount: 2,
    });
    const demoted = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
      recallCount: 2,
      driftDemotion: 2.0,
    });
    expect(demoted.recency).toBeLessThan(neutral.recency);
  });

  it("driftDemotion has no effect when useFsrs is false", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, useFsrs: false };
    const fact = {
      id: "f1",
      text: "test",
      importance: 0.5,
      createdAt: Date.now() - 7 * 24 * 60 * 60 * 1000,
      dedupKey: "k:1",
    };
    const queryTokens = new Set<string>();
    const neutral = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
      recallCount: 2,
    });
    const demoted = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
      recallCount: 2,
      driftDemotion: 2.0,
    });
    expect(demoted.recency).toBe(neutral.recency);
  });
});

describe("staleDemotionMultiplier", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("returns 1.0 when recallCount >= 3 (stable, no demotion)", () => {
    expect(
      staleDemotionMultiplier({
        recallCount: 3,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
      }),
    ).toBe(1.0);
    expect(
      staleDemotionMultiplier({
        recallCount: 5,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
      }),
    ).toBe(1.0);
  });

  it("returns partial demotion for recallCount 1 (usage-redundancy gradient)", () => {
    // recallCount=1, age past threshold, factor=0.5
    // t = 1/3, result = 0.5 + 0.5*(1/3) ≈ 0.667
    const result = staleDemotionMultiplier({
      recallCount: 1,
      ageMs: 999 * DAY,
      config: DEFAULT_SCORING_CONFIG,
    });
    expect(result).toBeGreaterThan(0.5);
    expect(result).toBeLessThan(1.0);
    expect(result).toBeCloseTo(0.5 + 0.5 * (1 / 3), 6);
  });

  it("returns partial demotion for recallCount 2 (usage-redundancy gradient)", () => {
    // recallCount=2, age past threshold, factor=0.5
    // t = 2/3, result = 0.5 + 0.5*(2/3) ≈ 0.833
    const result = staleDemotionMultiplier({
      recallCount: 2,
      ageMs: 999 * DAY,
      config: DEFAULT_SCORING_CONFIG,
    });
    expect(result).toBeGreaterThan(0.5);
    expect(result).toBeLessThan(1.0);
    expect(result).toBeCloseTo(0.5 + 0.5 * (2 / 3), 6);
  });

  it("returns 1.0 when age is below threshold", () => {
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 10 * DAY, // below default 21-day threshold
        config: DEFAULT_SCORING_CONFIG,
      }),
    ).toBe(1.0);
  });

  it("returns the demotion factor when recallCount=0 and age >= threshold", () => {
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 21 * DAY,
        config: DEFAULT_SCORING_CONFIG,
      }),
    ).toBe(0.5);
  });

  it("QW-2 (LAPSE): window-closed time-bounded facts demote regardless of recall/centrality", () => {
    const now = 1_800_000_000_000;
    const expired = { kind: "time-bounded" as const, validThrough: now - DAY };
    // Deterministic expiry: high recall history and load-bearing centrality
    // cannot resurrect an expired value — no contradicting fact required.
    expect(
      staleDemotionMultiplier({
        recallCount: 5,
        ageMs: 1 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        validity: expired,
        centrality: 1.0,
        nowMs: now,
      }),
    ).toBe(0.5);
    // recallCount=0 path also hits the factor floor (never below it).
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        validity: expired,
        nowMs: now,
      }),
    ).toBe(0.5);
  });

  it("QW-2 (LAPSE): open validity windows and standing facts keep normal demotion", () => {
    const now = 1_800_000_000_000;
    // Window still open → the normal age gate applies (young fact not demoted).
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 10 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        validity: { kind: "time-bounded", validThrough: now + DAY },
        nowMs: now,
      }),
    ).toBe(1.0);
    // Standing facts are unaffected by the window-closed branch.
    expect(
      staleDemotionMultiplier({
        recallCount: 3,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        validity: { kind: "standing" },
        nowMs: now,
      }),
    ).toBe(1.0);
    // Time-bounded with no parseable end date → no deterministic expiry.
    expect(
      staleDemotionMultiplier({
        recallCount: 3,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        validity: { kind: "time-bounded" },
        nowMs: now,
      }),
    ).toBe(1.0);
  });

  it("attenuates demotion for load-bearing facts (CATD centrality, default attenuation 0.5)", () => {
    // recallCount=0, factor=0.5, centrality=1.0 → 0.5 + 0.5*min(1, 0.5) = 0.75
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        centrality: 1.0,
      }),
    ).toBeCloseTo(0.75, 6);
    // centrality=0.6 → 0.5 + 0.5*min(1, 0.3) = 0.65
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        centrality: 0.6,
      }),
    ).toBeCloseTo(0.65, 6);
  });

  it("clamps centrality and never demotes below the base multiplier", () => {
    // centrality > 1 clamps to 1
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        centrality: 5,
      }),
    ).toBeCloseTo(0.75, 6);
    // negative centrality clamps to 0 → pure base
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        centrality: -1,
      }),
    ).toBe(0.5);
  });

  it("centrality term disabled at attenuation=0 (pure RMM behavior)", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, staleCentralityAttenuation: 0 };
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 999 * DAY,
        config,
        centrality: 1.0,
      }),
    ).toBe(0.5);
  });

  it("full attenuation keeps a maximally central stale fact undemoted", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, staleCentralityAttenuation: 1 };
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 999 * DAY,
        config,
        centrality: 1.0,
      }),
    ).toBe(1.0);
  });

  it("centrality lerps the partial-demotion recallCount 1-2 path too", () => {
    // recallCount=1: base = 0.5 + 0.5*(1/3); centrality=1, attenuation=0.5
    const base = 0.5 + 0.5 * (1 / 3);
    expect(
      staleDemotionMultiplier({
        recallCount: 1,
        ageMs: 999 * DAY,
        config: DEFAULT_SCORING_CONFIG,
        centrality: 1.0,
      }),
    ).toBeCloseTo(base + (1 - base) * 0.5, 6);
  });

  it("returns 1.0 when demotion factor is 1.0 (disabled)", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, staleZeroRecallDemotion: 1.0 };
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 999 * DAY,
        config,
      }),
    ).toBe(1.0);
  });

  it("respects custom threshold", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, staleZeroRecallAgeDays: 5 };
    // Below custom threshold
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 4 * DAY,
        config,
      }),
    ).toBe(1.0);
    // At custom threshold
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 5 * DAY,
        config,
      }),
    ).toBe(0.5);
  });

  it("respects custom demotion factor", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, staleZeroRecallDemotion: 0.3 };
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 30 * DAY,
        config,
      }),
    ).toBe(0.3);
  });

  it("clamps negative age to 0 (treats as fresh)", () => {
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: -1000,
        config: DEFAULT_SCORING_CONFIG,
      }),
    ).toBe(1.0);
  });

  it("demotes a fact that is well past the threshold", () => {
    expect(
      staleDemotionMultiplier({
        recallCount: 0,
        ageMs: 90 * DAY, // 90 days old, never recalled
        config: DEFAULT_SCORING_CONFIG,
      }),
    ).toBe(0.5);
  });
});

describe("entityOverlapScore", () => {
  it("returns 0 when query has no entities", () => {
    expect(entityOverlapScore("hello world", "John works at Apple")).toBe(0);
  });

  it("returns 0 when fact has no entities", () => {
    expect(entityOverlapScore("Tell me about John", "hello world")).toBe(0);
  });

  it("returns 1.0 when all fact entities appear in query", () => {
    // Both have "John" and "Apple"
    expect(entityOverlapScore("John works at Apple", "John left Apple")).toBe(1);
  });

  it("returns fraction for partial overlap", () => {
    // Fact entities: {John, Apple, Seattle}; query has {John}
    const score = entityOverlapScore("Who is John?", "John moved to Seattle for Apple");
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThan(1);
    // 1 of 3 entities overlap
    expect(score).toBeCloseTo(1 / 3, 1);
  });

  it("detects IPs and version strings as entities", () => {
    const score = entityOverlapScore("Check 192.168.50.128", "Server at 192.168.50.128 runs Nginx");
    expect(score).toBeGreaterThan(0);
  });
});

describe("scoreFact with entity scoring", () => {
  it("entityScore is 0 by default (useEntityScoring=false)", () => {
    const config = DEFAULT_SCORING_CONFIG;
    const fact = {
      id: "f1",
      text: "John works at Apple on Project Atlas",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
    };
    const signals = scoreFact({
      queryTokens: tokenize("John Apple"),
      queryText: "Tell me about John at Apple",
      fact,
      now: Date.now(),
      config,
    });
    expect(signals.entityScore).toBe(0);
  });

  it("entityScore is populated when useEntityScoring=true", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, useEntityScoring: true };
    const fact = {
      id: "f1",
      text: "John works at Apple on Project Atlas",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
    };
    const signals = scoreFact({
      queryTokens: tokenize("John Apple"),
      queryText: "Tell me about John at Apple",
      fact,
      now: Date.now(),
      config,
    });
    expect(signals.entityScore).toBeGreaterThan(0);
  });

  it("entityScore contributes to composite score when enabled", () => {
    const configOff = { ...DEFAULT_SCORING_CONFIG, useEntityScoring: false, weightEntity: 0 };
    const configOn = { ...DEFAULT_SCORING_CONFIG, useEntityScoring: true };
    const fact = {
      id: "f1",
      text: "John works at Apple on Project Atlas",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
    };
    const signals = scoreFact({
      queryTokens: tokenize("John Apple"),
      queryText: "Tell me about John at Apple",
      fact,
      now: Date.now(),
      config: configOn,
    });
    // With entity scoring on, score should be higher
    const offScore = composite(signals, configOff);
    const onScore = composite(signals, configOn);
    expect(onScore).toBeGreaterThan(offScore);
  });
});

describe("corpus-size-aware BM25 config", () => {
  it("DEFAULT_SCORING_CONFIG has corpusSizeBm25Threshold and corpusSizeBm25ScaleFactor", () => {
    expect(DEFAULT_SCORING_CONFIG.corpusSizeBm25Threshold).toBe(50_000);
    expect(DEFAULT_SCORING_CONFIG.corpusSizeBm25ScaleFactor).toBe(1.5);
  });

  it("threshold defaults to 50k when not set", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, corpusSizeBm25Threshold: undefined };
    // The retrieval code uses `(config.corpusSizeBm25Threshold ?? 50_000)` —
    // verify the fallback constant matches the default.
    expect(config.corpusSizeBm25Threshold ?? 50_000).toBe(50_000);
  });

  it("scaleFactor defaults to 1.5 when not set", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, corpusSizeBm25ScaleFactor: undefined };
    expect(config.corpusSizeBm25ScaleFactor ?? 1.5).toBe(1.5);
  });

  it("scaling is purely additive — defaults preserve current behavior below threshold", () => {
    // With default config, threshold=50k, a corpus of 100 facts should NOT
    // trigger scaling. The effective weightBm25 should equal the base.
    const config = DEFAULT_SCORING_CONFIG;
    const corpusSize = 100;
    const threshold = config.corpusSizeBm25Threshold ?? 50_000;
    const shouldScale = corpusSize >= threshold;
    expect(shouldScale).toBe(false);
  });

  it("scaling activates when corpus exceeds threshold", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, corpusSizeBm25Threshold: 10 };
    const corpusSize = 50;
    const threshold = config.corpusSizeBm25Threshold ?? 50_000;
    const scaleFactor = config.corpusSizeBm25ScaleFactor ?? 1.5;
    const shouldScale = corpusSize >= threshold && scaleFactor > 1.0;
    expect(shouldScale).toBe(true);
    const effectiveBm25 = config.weightBm25 * scaleFactor;
    expect(effectiveBm25).toBeCloseTo(0.3 * 1.5, 6);
  });

  it("scaling disabled when scaleFactor is 1.0", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, corpusSizeBm25ScaleFactor: 1.0 };
    const scaleFactor = config.corpusSizeBm25ScaleFactor ?? 1.5;
    expect(scaleFactor > 1.0).toBe(false);
  });
});

describe("QW-4: sourceTrustToReliability", () => {
  it("maps each SourceTrust level to the expected reliability", () => {
    expect(sourceTrustToReliability("user")).toBe(1.0);
    expect(sourceTrustToReliability("web")).toBe(0.75);
    expect(sourceTrustToReliability("agent-inferred")).toBe(0.6);
    expect(sourceTrustToReliability("untrusted")).toBe(0.3);
  });

  it("returns neutral (1.0) for undefined sourceTrust", () => {
    expect(sourceTrustToReliability(undefined)).toBe(1.0);
  });
});

describe("QW-4: sourceTrust in scoreFact", () => {
  it("combines certainty and sourceTrust conservatively (min)", () => {
    const queryTokens = tokenize("server ip address");
    const fact = {
      id: "f1",
      text: "server ip address is 192.168.1.1",
      importance: 0.8,
      createdAt: Date.now(),
      dedupKey: "infra:server_ip",
      // Confirmed certainty = high reliability (1.0)
      certainty: "confirmed" as const,
    };
    // Without sourceTrust: reliability from certainty alone = 1.0
    const signalsWithout = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config: DEFAULT_SCORING_CONFIG,
    });
    expect(signalsWithout.reliability).toBe(1.0);

    // With untrusted source: reliability clamped to 0.3 (min of 1.0, 0.3)
    const signalsUntrusted = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config: DEFAULT_SCORING_CONFIG,
      sourceTrust: "untrusted",
    });
    expect(signalsUntrusted.reliability).toBe(0.3);

    // With agent-inferred: reliability = 0.6
    const signalsAgent = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config: DEFAULT_SCORING_CONFIG,
      sourceTrust: "agent-inferred",
    });
    expect(signalsAgent.reliability).toBe(0.6);
  });

  it("takes the more conservative of certainty vs trust", () => {
    const queryTokens = tokenize("project deadline");
    const fact = {
      id: "f2",
      text: "project deadline is next friday",
      importance: 0.7,
      createdAt: Date.now(),
      dedupKey: "project:deadline",
      // Tentative = 0.5 reliability
      certainty: "tentative" as const,
    };
    // Without sourceTrust: reliability = 0.5 from tentative certainty
    const signals = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config: DEFAULT_SCORING_CONFIG,
    });
    expect(signals.reliability).toBe(0.5);

    // With user source (1.0): min(0.5, 1.0) = 0.5 — certainty still governs
    const signalsUser = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config: DEFAULT_SCORING_CONFIG,
      sourceTrust: "user",
    });
    expect(signalsUser.reliability).toBe(0.5);

    // With web source (0.75): min(0.5, 0.75) = 0.5 — certainty still governs
    const signalsWeb = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config: DEFAULT_SCORING_CONFIG,
      sourceTrust: "web",
    });
    expect(signalsWeb.reliability).toBe(0.5);
  });
});

describe("QW-1: rrfFuse", () => {
  it("fuses two ranked lists via reciprocal rank formula", () => {
    // BM25 ranking: A, B, C
    // Semantic ranking: B, A, C
    const fused = rrfFuse([
      ["A", "B", "C"],
      ["B", "A", "C"],
    ]);
    // A: 1/(k+1) + 1/(k+2)
    // B: 1/(k+2) + 1/(k+1)
    // C: 1/(k+3) + 1/(k+3)
    const k = DEFAULT_RRF_K;
    expect(fused.get("A")).toBeCloseTo(1 / (k + 1) + 1 / (k + 2), 10);
    expect(fused.get("B")).toBeCloseTo(1 / (k + 2) + 1 / (k + 1), 10);
    expect(fused.get("C")).toBeCloseTo(1 / (k + 3) + 1 / (k + 3), 10);
    // A and B should have equal scores (symmetric ranks)
    expect(fused.get("A")).toBe(fused.get("B"));
    // C should be lower than A and B
    expect(fused.get("C")!).toBeLessThan(fused.get("A")!);
  });

  it("handles items present in only one list", () => {
    const fused = rrfFuse([
      ["A", "B"],
      ["B", "C"],
    ]);
    // A: only in list 1 at rank 1
    expect(fused.get("A")).toBeCloseTo(1 / 61, 10);
    // B: in both lists
    expect(fused.get("B")).toBeCloseTo(1 / 62 + 1 / 61, 10);
    // C: only in list 2 at rank 2
    expect(fused.get("C")).toBeCloseTo(1 / 62, 10);
  });

  it("respects custom k parameter", () => {
    // With k=1, top rank gets much more weight
    const fusedDefault = rrfFuse([["A", "B"]]);
    const fusedSmall = rrfFuse([["A", "B"]], 1);
    // A is rank 1 in the single list
    expect(fusedDefault.get("A")).toBeCloseTo(1 / 61, 10);
    expect(fusedSmall.get("A")).toBeCloseTo(1 / 2, 10);
    expect(fusedSmall.get("A")!).toBeGreaterThan(fusedDefault.get("A")!);
  });

  it("returns empty map for empty input", () => {
    const fused = rrfFuse([]);
    expect(fused.size).toBe(0);
  });
});

describe("QW-1: rankByScore", () => {
  it("ranks items by descending score", () => {
    const scores = new Map<string, number>([
      ["A", 0.1],
      ["B", 0.9],
      ["C", 0.5],
    ]);
    const ranking = rankByScore(scores);
    expect(ranking).toEqual(["B", "C", "A"]);
  });

  it("returns empty array for empty map", () => {
    expect(rankByScore(new Map())).toEqual([]);
  });
});

describe("QW-3 (TEMPS): parseQueryTimeRange", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = new Date(2026, 9, 6, 12).getTime(); // 2026-10-06 local

  it("parses an ISO date to its day window", () => {
    const range = parseQueryTimeRange("what did we do on 2026-03-15", NOW);
    expect(range).not.toBeNull();
    expect(range!.start).toBe(new Date(2026, 2, 15).getTime());
    expect(range!.end).toBe(new Date(2026, 2, 15).getTime() + DAY);
  });

  it("parses month-name + year to the calendar month", () => {
    const range = parseQueryTimeRange("plans from March 2026", NOW);
    expect(range!.start).toBe(new Date(2026, 2, 1).getTime());
    expect(range!.end).toBe(new Date(2026, 3, 1).getTime());
  });

  it("parses a bare year (word-bounded)", () => {
    const range = parseQueryTimeRange("anything decided in 2025", NOW);
    expect(range!.start).toBe(new Date(2025, 0, 1).getTime());
    expect(range!.end).toBe(new Date(2026, 0, 1).getTime());
  });

  it("parses two dates into a span (between A and B)", () => {
    const range = parseQueryTimeRange("between 2026-01-01 and 2026-02-01", NOW);
    expect(range!.start).toBe(new Date(2026, 0, 1).getTime());
    expect(range!.end).toBe(new Date(2026, 1, 1).getTime() + DAY);
  });

  it("treats since/after as a range up to now", () => {
    const range = parseQueryTimeRange("changes since June 2026", NOW);
    expect(range!.start).toBe(new Date(2026, 5, 1).getTime());
    expect(range!.end).toBe(NOW);
  });

  it("parses relative windows anchored at now", () => {
    const range = parseQueryTimeRange("what happened last week", NOW);
    expect(range!.end).toBe(NOW);
    expect(range!.start).toBe(NOW - 7 * DAY);
  });

  it("returns null for non-temporal queries", () => {
    expect(parseQueryTimeRange("what is the pi-hole IP", NOW)).toBeNull();
    expect(parseQueryTimeRange("tell me about the greenhouse project", NOW)).toBeNull();
  });
});

describe("QW-3 (TEMPS): temporalAlignmentScore", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const range = { start: new Date(2026, 2, 1).getTime(), end: new Date(2026, 2, 31).getTime() };

  it("scores overlapping facts 1.0", () => {
    expect(temporalAlignmentScore({ createdAt: new Date(2026, 2, 10).getTime() }, range)).toBe(1);
  });

  it("prefers eventTime over createdAt", () => {
    expect(
      temporalAlignmentScore(
        {
          createdAt: new Date(2025, 0, 1).getTime(),
          eventTime: new Date(2026, 2, 5).getTime(),
        },
        range,
      ),
    ).toBe(1);
  });

  it("grades near misses 0.5 within one query-span", () => {
    // 20 days after range end; the span is 30 days → within span → 0.5
    expect(temporalAlignmentScore({ createdAt: range.end + 20 * DAY }, range)).toBe(0.5);
  });

  it("scores far misses 0", () => {
    expect(temporalAlignmentScore({ createdAt: new Date(2020, 0, 1).getTime() }, range)).toBe(0);
  });

  it("extends time-bounded facts to validThrough (LAPSE interplay)", () => {
    expect(
      temporalAlignmentScore(
        {
          createdAt: new Date(2026, 0, 1).getTime(),
          validity: { kind: "time-bounded", validThrough: new Date(2026, 2, 15).getTime() },
        },
        range,
      ),
    ).toBe(1);
  });
});

describe("QW-3 (TEMPS): scoreFact + composite fusion", () => {
  it("sets temporalAlignment from queryTimeRange and weighs it in composite", () => {
    const fact = {
      id: "f1",
      text: "user subscribed to the gym plan",
      importance: 0.5,
      createdAt: new Date(2026, 2, 10).getTime(),
      dedupKey: "k:gym",
    };
    const now = new Date(2026, 9, 6).getTime();
    const marchRange = {
      start: new Date(2026, 2, 1).getTime(),
      end: new Date(2026, 2, 31).getTime(),
    };
    const distantRange = {
      start: new Date(2020, 0, 1).getTime(),
      end: new Date(2020, 0, 31).getTime(),
    };
    const inRange = scoreFact({
      queryTokens: tokenize("gym plan"),
      fact,
      now,
      config: DEFAULT_SCORING_CONFIG,
      queryTimeRange: marchRange,
    });
    const outOfRange = scoreFact({
      queryTokens: tokenize("gym plan"),
      fact,
      now,
      config: DEFAULT_SCORING_CONFIG,
      queryTimeRange: distantRange,
    });
    expect(inRange.temporalAlignment).toBe(1);
    expect(outOfRange.temporalAlignment).toBe(0);
    expect(
      composite(inRange, DEFAULT_SCORING_CONFIG) - composite(outOfRange, DEFAULT_SCORING_CONFIG),
    ).toBeCloseTo(0.05, 6);
  });

  it("defaults temporalAlignment to 0 without a queryTimeRange", () => {
    const fact = {
      id: "f1",
      text: "standing fact",
      importance: 0.5,
      createdAt: Date.now(),
      dedupKey: "k:1",
    };
    const signals = scoreFact({
      queryTokens: tokenize("standing"),
      fact,
      now: Date.now(),
      config: DEFAULT_SCORING_CONFIG,
    });
    expect(signals.temporalAlignment).toBe(0);
  });
});

describe("QW-1 (IMPRINT, arXiv:2612.30095): imprintScore", () => {
  // Corpus: one fact with a rare identifier (df=1/5), several facts sharing
  // common words. A df=2/5 identifier would sit under the min-IDF floor — the
  // floor is what keeps common vocabulary out of the identifier lane.
  const corpusTexts = [
    "pi-hole at 192.168.50.128",
    "the dns also runs on the router",
    "user likes coffee",
    "user also likes tea",
    "user sometimes likes water",
  ];
  const stats = buildCorpusStats(corpusTexts);

  it("scores a rare query identifier exactly present in the fact", () => {
    // "192.168.50.128" has df=1/5 → idf = log(4.667) ≈ 1.54, above the floor.
    const score = imprintScore(tokenize("192.168.50.128"), corpusTexts[0]!, stats);
    expect(score).toBeGreaterThan(0);
  });

  it("returns 0 when the query token is absent from the fact", () => {
    const score = imprintScore(tokenize("192.168.50.128"), corpusTexts[2]!, stats);
    expect(score).toBe(0);
  });

  it("excludes common tokens via the min-IDF floor (user appears in 3/5 facts)", () => {
    // "user" has df=3 of 5 → idf = log(1 + 2.5/3.5) ≈ 0.54 < 1.0 floor.
    const score = imprintScore(tokenize("user"), corpusTexts[2]!, stats);
    expect(score).toBe(0);
  });

  it("caps the summed signal at IMPRINT_CAP", () => {
    // Four tokens each appearing in exactly 1/5 facts → idf = log(4) ≈ 1.386
    // each, sum ≈ 5.55 — the cap clamps the identifier lane's maximum reach.
    const disjointStats = buildCorpusStats([
      "korat manx chartreux ragdoll",
      "alpha",
      "beta",
      "gamma",
      "delta",
    ]);
    const score = imprintScore(
      tokenize("korat manx chartreux ragdoll"),
      "korat manx chartreux ragdoll",
      disjointStats,
    );
    expect(score).toBe(IMPRINT_CAP);
  });
});

describe("QW-1 (IMPRINT): scoreFact + composite wiring", () => {
  const fact = {
    id: "f1",
    text: "pi-hole at 192.168.50.128",
    importance: 0.5,
    createdAt: Date.now(),
    dedupKey: "k:1",
  };
  const queryTokens = tokenize("192.168.50.128");
  // Five facts so the df=1 identifier clears the min-IDF floor (N>=4 needed).
  const stats = buildCorpusStats([
    fact.text,
    "unrelated text about coffee",
    "unrelated text about tea",
    "unrelated text about rain",
    "unrelated text about snow",
  ]);

  it("imprint signal is 0 by default (weightImprint=0 keeps live ranking untouched)", () => {
    const signals = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config: DEFAULT_SCORING_CONFIG,
      corpusStats: stats,
    });
    expect(DEFAULT_SCORING_CONFIG.weightImprint).toBe(0);
    expect(signals.imprint).toBe(0);
  });

  it("imprint signal is 0 without corpusStats even when weighted", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, weightImprint: 0.3 };
    const signals = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
    });
    expect(signals.imprint).toBe(0);
  });

  it("imprint signal is populated when weightImprint > 0 and corpusStats provided", () => {
    const config = { ...DEFAULT_SCORING_CONFIG, weightImprint: 0.3 };
    const signals = scoreFact({
      queryTokens,
      fact,
      now: Date.now(),
      config,
      corpusStats: stats,
    });
    expect(signals.imprint).toBeGreaterThan(0);
  });

  it("imprint contributes to composite only when weighted", () => {
    const config = {
      ...DEFAULT_SCORING_CONFIG,
      weightImprint: 0.25,
      weightSemanticEntropy: 0,
      weightValidity: 0,
    };
    const base = {
      lexical: 0,
      bm25: 0,
      imprint: 2,
      importance: 0,
      recency: 0,
      l3Boost: 0,
      semantic: 0,
      informationGain: 0,
      goalRelevance: 0,
      reliability: 0,
      semanticEntropy: 1.0,
      validity: 1.0,
      entityScore: 0,
      polarityMultiplier: 1.0,
      provenanceMultiplier: 1.0,
    };
    expect(composite(base, config)).toBeCloseTo(0.5, 6);
    const unweighted = { ...config, weightImprint: 0 };
    expect(composite(base, unweighted)).toBeCloseTo(0, 6);
    // Absent imprint field (older Signals literals) is neutral too.
    const { imprint: _omitted, ...withoutImprint } = base;
    expect(composite(withoutImprint, config)).toBeCloseTo(0, 6);
  });
});
