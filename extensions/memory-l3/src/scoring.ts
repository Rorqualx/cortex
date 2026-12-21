import type { FactCertainty, FactOrigin, FactValidity, L2Fact, SourceTrust } from "./types.js";
export type ScoringConfig = {
  weightLexical: number;
  /** BM25 lexical signal. Augments Jaccard with term-frequency/document-rarity
   * weighting so rare exact matches (IPs, paths, project names) score higher
   * than common-word overlaps. Default 0 — set to 0.2-0.4 to opt in. */
  weightBm25: number;
  /**
   * IMPRINT identifier-exactness signal (arXiv:2612.30095, Zhang et al.
   * 2026-12-18). Sum of IDF over query tokens that appear *exactly* in the
   * fact text, with a min-IDF floor (common tokens contribute nothing) and
   * a hard cap (one ultra-rare identifier cannot dominate). Unlike BM25:
   * no length normalization — a rare-token exact match is the recall carrier
   * and must not be diluted by fact length. Default 0 (opt-in) so live
   * retrieval is untouched until the LongMemEval A/B (harness `--imprint`
   * lane / ZENBRAIN_SCORING_JSON sweep) says otherwise.
   */
  weightImprint?: number;
  weightImportance: number;
  /**
   * Recency/forgetting signal weight. When `useFsrs` is true, this weight
   * applies to the FSRS retrievability score instead of simple exponential
   * decay. Default 0.1.
   */
  weightRecency: number;
  /** ε-weighted L3-epoch boost. Soft additive prior; default 0.1. */
  weightL3Boost: number;
  /**
   * Flat additive bonus applied to any long-term tier hit that has a
   * positive lexical match. Lets evergreen facts edge out fresh L2 facts
   * at similar scoring without dominating unrelated queries. Default 0.15.
   */
  weightLongTermTierBoost: number;
  /**
   * Multiplier applied to memory-core QMD result scores to bring them into
   * the same 0-0.7 range as our composite, so the cross-store tier
   * participates in unified top-K ranking instead of competing on a
   * different scale. Default 0.7.
   */
  weightMemoryCoreTierMultiplier: number;
  /**
   * Flat additive bonus applied to typed-fact hits (left brain) that have a
   * positive lexical match. Smaller than the long-term boost because typed
   * facts already get a strong signal from confidence + the slot:value text
   * matching the query directly. Default 0.1.
   */
  weightTypedFactTierBoost: number;
  /** Base half-life in days for FSRS recency scoring. Default 7. */
  recencyHalfLifeDays: number;
  /**
   * When true, use FSRS-based per-fact forgetting instead of simple
   * exponential decay. Facts with higher recallCount get longer half-lives.
   * Default true.
   */
  useFsrs: boolean;
  /**
   * Weight for embedding-based semantic similarity signal. Only applies when
   * both the query and the fact have pre-computed embeddings. When 0 or when
   * embeddings are unavailable, this signal is skipped entirely.
   * Default 0.15.
   */
  weightSemantic: number;
  /**
   * Weight for the source chunk's information-gain (session novelty) signal.
   * Small by design: novel L2 facts (high 1−cosine to long-term) get a slight
   * lift so genuinely new session content surfaces over rehashed evergreen
   * facts, without letting novelty override lexical/semantic relevance.
   * Only L2 facts carry an informationGain; other tiers score it as 0.
   */
  weightInformationGain: number;
  /**
   * Weight for goal-relevance signal. When a query-goal embedding is
   * available, facts semantically aligned with the current task/goal get
   * a boost. Default 0.1.
   */
  weightGoalRelevance: number;
  /**
   * Weight for source-reliability signal. Facts with higher certainty
   * (confirmed > instructional > tentative) score higher. Default 0.1.
   */
  weightReliability: number;
  /**
   * Weight for semantic-entropy confidence signal. Facts with higher
   * semantic-entropy scores (more confident / lower entropy) get a slight
   * boost. Default 0.1. Set to 0 to disable.
   */
  weightSemanticEntropy: number;
  /**
   * Weight for episodic-validity signal (RaMem-inspired contextual
   * reinstatement). Facts whose `eventTime` is stale relative to the
   * query context receive a soft penalty. Default 0.05. Set to 0 to
   * disable.
   */
  weightValidity: number;
  /**
   * Weight for entity-overlap signal. When the query and fact share named
   * entities (people, projects, IPs, tools), the fact gets a slight boost.
   * Only active when `useEntityScoring` is true. Default 0.08.
   */
  weightEntity: number;
  /**
   * Toggle for entity-overlap scoring. When true, `scoreFact()` computes
   * an entity-overlap signal using the capitalized-token heuristic and
   * applies `weightEntity` in the composite. Default false (opt-in).
   */
  useEntityScoring: boolean;
  /**
   * MERIT-inspired polarity demotion multiplier for negative-polarity facts.
   * When a fact has `polarity: 'negative'`, its composite score is multiplied
   * by this value (0–1). Default 0.5 — down-ranks "what didn't work" to 50%
   * unless the query explicitly seeks past failures. Set to 1.0 to disable.
   */
  polarityDemotionFactor: number;
  /**
   * Age in days beyond which a fact with zero retrieval recallCount is
   * considered stale. The demotion multiplier is then applied to its
   * composite score. Default 21 (≈3 weekly epochs).
   */
  staleZeroRecallAgeDays?: number;
  /**
   * Multiplier applied to the composite score of a fact that has never
   * been retrieved and is older than staleZeroRecallAgeDays. Default 0.5.
   * Set to 1.0 to disable demotion entirely.
   */
  staleZeroRecallDemotion?: number;
  /**
   * How much load-bearing centrality attenuates the stale demotion penalty
   * (EngramRAG CATD). Facts many downstream facts link through (high 2-hop
   * Hebbian degree) keep more of their score even with zero recalls — they
   * are structural, not stale. 0 disables the centrality term (pure RMM
   * behavior); the multiplier lerps toward 1.0 proportionally to
   * attenuation × centrality. Default 0.5.
   */
  staleCentralityAttenuation?: number;
  /**
   * 2-hop Hebbian degree at which centrality saturates to 1.0. Default 6 —
   * a fact reachable from six-plus other facts within two hops is fully
   * load-bearing for recall purposes.
   */
  staleCentralityMaxDegree?: number;
  /** TEMPS (temporal-fusion ranking): weight of the temporal-alignment
   * signal — interval overlap between a time-scoped query ("what did we do in
   * March 2026", "since June", "last week") and the fact's temporal footprint
   * (eventTime ?? createdAt, extended to validity.validThrough). Cautious
   * default 0.05 (same start as weightValidity); raise only against
   * LongMemEval temporal-category gains. 0 disables. */
  weightTemporalAlignment?: number;
  /**
   * Fact count threshold above which BM25 weight is scaled up. Research
   * (arXiv:2607.26497) shows BM25 overtakes agent-based retrieval at
   * ~10M tokens (~50k facts at current avg fact length). Below this,
   * current weights are validated. Default 50000.
   */
  corpusSizeBm25Threshold?: number;
  /**
   * Multiplier applied to weightBm25 when corpusStats.total exceeds
   * corpusSizeBm25Threshold. Default 1.5 (50% boost). Set to 1.0 to disable.
   */
  corpusSizeBm25ScaleFactor?: number;
};

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  // Phase 1 rebalance: with semantic embeddings now active, reduce lexical
  // dominance and give BM25 + semantic their proper weight. This moves us
  // from keyword-matching-over-compressed-summaries to true hybrid retrieval.
  weightLexical: 0.25,
  weightBm25: 0.3,
  // IMPRINT (arXiv:2612.30095): identifier lane ships OFF by default —
  // live ranking is unchanged until the A/B proves the boost on our stack.
  weightImprint: 0,
  weightImportance: 0.15,
  weightRecency: 0.05,
  weightL3Boost: 0.1,
  weightLongTermTierBoost: 0.15,
  weightMemoryCoreTierMultiplier: 0.7,
  weightTypedFactTierBoost: 0.1,
  recencyHalfLifeDays: 7,
  useFsrs: true,
  weightSemantic: 0.35,
  weightInformationGain: 0.05,
  weightGoalRelevance: 0.1,
  weightReliability: 0.1,
  weightSemanticEntropy: 0.1,
  weightValidity: 0.05,
  weightEntity: 0.08,
  useEntityScoring: false,
  polarityDemotionFactor: 0.5,
  staleZeroRecallAgeDays: 21,
  staleZeroRecallDemotion: 0.5,
  staleCentralityAttenuation: 0.5,
  staleCentralityMaxDegree: 6,
  weightTemporalAlignment: 0.05,
  corpusSizeBm25Threshold: 50_000,
  corpusSizeBm25ScaleFactor: 1.5,
};

// ---------------------------------------------------------------------------
// FSRS-inspired per-fact forgetting (ZenBrain / FSFM research)
// ---------------------------------------------------------------------------

/**
 * FSRS (Free Spaced Repetition Scheduler) parameters for per-fact stability.
 * Unlike the one-size-fits-all recencyScore(), FSRS models each fact's
 * retrievability based on how often it's been recalled and how stable it is.
 *
 * Inspired by:
 * - ZenBrain: FSRS scheduling with Hebbian learning and Ebbinghaus curves
 * - FSFM: per-fact stability × difficulty × retrievability
 * - Microsoft "Forgetting Is the Fix": exponential decay with per-fact rates
 *
 * The key insight: a fact recalled 20 times (like an IP address) should have
 * a MUCH longer half-life than a fact recalled once (a one-off conversation).
 */

/** FSRS parameters that control the forgetting curve shape. */
export type FsrsParams = {
  /** Difficulty parameter (0..1). Higher = harder to remember. Default 0.3. */
  w0: number;
  /** Stability growth on successful recall. Default 1.3. */
  w1: number;
  /**
   * Global decay-rate multiplier on the forgetting curve. 1.0 = neutral
   * Ebbinghaus (half-life = stability·ln2); >1 forgets faster, <1 slower.
   * Default 1.0.
   */
  w2: number;
  /** Significance multiplier — "remember this" facts decay 2.7× slower. Default 2.7. */
  significanceBoost: number;
  /**
   * Per-class decay multipliers — stable facts decay slower, volatile faster.
   * Applied as an additional multiplier in R(t) = e^(-(w2 · vc · t) / S).
   * Default: stable=0.3, semi-volatile=1.0, volatile=2.5.
   */
  volatilityMultipliers: Record<string, number>;
};

export const DEFAULT_FSRS_PARAMS: FsrsParams = {
  w0: 0.3,
  w1: 1.3,
  w2: 1.0,
  significanceBoost: 2.7,
  volatilityMultipliers: { stable: 0.3, "semi-volatile": 1.0, volatile: 2.5 },
};

/**
 * Compute the volatility-class multiplier for a given volatility class.
 * Falls back to 1.0 (semi-volatile) for unknown/nullish values.
 */
export function volatilityMultiplier(
  volatilityClass: string | null | undefined,
  fsrs: FsrsParams = DEFAULT_FSRS_PARAMS,
): number {
  if (!volatilityClass) return 1.0;
  return fsrs.volatilityMultipliers[volatilityClass] ?? 1.0;
}

/**
 * Compute FSRS-based retrievability for a fact.
 *
 * R(t) = e^(-(w2 · vc · t) / S)   (vc = volatility-class multiplier)
 *
 * Where S (stability) grows with recallCount:
 *   S = baseHalfLifeDays × w1^(recallCount - 1) × (1 + difficulty)
 *
 * And for significant facts:
 *   S *= significanceBoost
 *
 * This means:
 * - First recall (recallCount=1): S = baseHalfLifeDays × (1 + difficulty)
 * - Each subsequent recall multiplies S by w1 (1.3×)
 * - "Remember this" facts get 2.7× longer stability
 * - Stable facts (preferences) decay 0.3× as fast; volatile (APIs/configs) 2.5× faster
 * - Result: infrastructure facts (recalled 20×) have ~190 day half-life
 *   vs one-off facts at ~7 days
 */
export function fsrsRetrievability(params: {
  ageMs: number;
  recallCount: number;
  halfLifeDays: number;
  significant?: boolean;
  volatilityClass?: string | null;
  fsrs?: FsrsParams;
  /**
   * Transient drift-demotion multiplier (default 1.0 = neutral).
   * Set > 1.0 to accelerate forgetting for facts whose source intent has
   * drifted — e.g., an intent pivot detected via cooperative steering.
   * Applied alongside the volatility class in the forgetting curve:
   *   R(t) = e^(-(w2 · vc · driftDemotion · t) / S)
   * This is a scoring-time modifier, not a persisted fact attribute.
   */
  driftDemotion?: number;
  /**
   * QW-1 (ScrubJay-MEM-inspired): Per-fact perishability coefficient (0..1+).
   * Lower = more perishable. Applied as: effective decay *= (2 - π),
   * so π=0.5 doubles decay rate, π=1.0 is neutral. Default 1.0 (neutral).
   */
  perishability?: number;
}): number {
  const fsrs = params.fsrs ?? DEFAULT_FSRS_PARAMS;
  const ageDays = Math.max(0, params.ageMs) / MS_PER_DAY;
  if (params.halfLifeDays <= 0) {
    return 1;
  }

  // Compute per-fact stability based on recall history
  let stability = params.halfLifeDays * fsrs.w1 ** Math.max(0, params.recallCount - 1);
  stability *= 1 + fsrs.w0; // difficulty adjustment

  // Significance boost (emotional tagging from ZenBrain)
  if (params.significant) {
    stability *= fsrs.significanceBoost;
  }

  // Volatility-class multiplier — modulates the effective decay rate
  const vc = volatilityMultiplier(params.volatilityClass, fsrs);

  // Drift-demotion multiplier — transient penalty for facts whose source
  // intent has drifted (set by retrieval callers, not persisted on facts).
  const dd = params.driftDemotion ?? 1.0;

  // QW-1: Per-fact perishability coefficient. Lower π = faster decay.
  // Applied as: decayRate *= (2 - π), so π=0.5 → 1.5× faster, π=1.0 neutral.
  const pi = params.perishability ?? 1.0;
  const perishabilityMult = 2 - Math.max(0.2, Math.min(1.2, pi));

  // R(t) = e^(-(w2 · vc · dd · perishabilityMult · t) / S) — Ebbinghaus curve
  // with per-fact stability, where vc accelerates/brakes decay per volatility class:
  //   stable=0.3 (preferences decay 3× slower)
  //   semi-volatile=1.0 (default)
  //   volatile=2.5 (APIs/configs decay 2.5× faster)
  // and dd further accelerates decay when intent drift is detected.
  // QW-1: perishabilityMult further adjusts per-fact decay rate.
  return Math.exp(-(fsrs.w2 * vc * dd * perishabilityMult * ageDays) / stability);
}

export type Signals = {
  lexical: number;
  bm25: number;
  importance: number;
  recency: number;
  l3Boost: number;
  /** Embedding-based cosine similarity. 0 when embeddings unavailable. */
  semantic: number;
  /** IMPRINT identifier-exactness signal (arXiv:2612.30095): capped sum of
   * IDF over query tokens exactly present in the fact text (min-IDF floor
   * applied). 0 when weightImprint is 0/absent or corpusStats unavailable.
   * Optional so neutral Signals literals (memory-core tiers) stay valid. */
  imprint?: number;
  /** Source chunk's session-novelty metric. 0 when the chunk predates it. */
  informationGain: number;
  /** Goal-relevance score from query-goal embedding alignment. 0 when unavailable. */
  goalRelevance: number;
  /** Source reliability derived from fact certainty (confirmed=1, instructional=0.85, tentative=0.5). */
  reliability: number;
  /** Semantic-entropy confidence score (0–1). Higher = more confident / lower entropy. */
  semanticEntropy: number;
  /** Episodic-validity score (0–1). Lower = stale or context-incompatible.
   * Default 1.0 (neutral) when no episodic context is available. */
  validity: number;
  /** Entity-overlap score (0–1). Fraction of named entities in the fact
   * text that appear in the query. 0 when entity scoring is disabled or
   * no entities are found. */
  entityScore: number;
  /** TEMPS temporal-alignment score (0–1). Interval overlap between the
   * query's parsed time range and the fact's temporal footprint
   * (eventTime ?? createdAt, extended to validity.validThrough).
   * 1 = overlap, 0.5 = within one query-span of the range, 0 = otherwise
   * or when the query carries no parseable time expression (uniform 0
   * across facts — non-temporal rankings unchanged). */
  temporalAlignment: number;
  /**
   * Polarity multiplier (0–1). Defaults to 1.0 (neutral). For negative-
   * polarity facts, this is set to `config.polarityDemotionFactor` (0.5)
   * to down-rank known-failure approaches. Applied multiplicatively in
   * `composite()`.
   */
  polarityMultiplier: number;
  /**
   * Origin-trust provenance multiplier (2026-11-09 QW2). Defaults to 1.0
   * (neutral — absent origin, or any origin without the attack shape).
   * Set to `ORIGIN_INSTRUCTIONAL_WEB_PENALTY` when the fact is BOTH
   * `certainty: "instructional"` AND web-origin: imperatives from fetched
   * pages are the MemoryDojo poisoning vector — epistemically mid-tier
   * (instructional 0.85) and provenance-mid-tier (web 0.75) still compose
   * to a dangerous directive. Applied multiplicatively in `composite()`.
   */
  provenanceMultiplier: number;
};

// Match alphabetic words, multi-char numeric runs (preserving internal . and ,
// so "$1,234.56" and "192.168.50.128" survive as single tokens), and single
// digits. Anything else is treated as a separator.
const TOKEN_PATTERN = /[a-z]+|\d[\d.,]*\d|\d/g;

/** Pattern for named entities: capitalized tokens, IPs, version strings. */
const ENTITY_PATTERN =
  /\b(?:[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|v?\d+\.\d+\.\d+|[A-Z][A-Za-z0-9-]+)\b/g;

/** Extract named entities from text as a Set of lowercased strings. */
function extractEntities(text: string): Set<string> {
  const matches = text.match(ENTITY_PATTERN);
  if (!matches) return new Set();
  return new Set(matches.map((m) => m.toLowerCase()));
}

/**
 * Compute entity-overlap score: fraction of fact entities that appear in
 * the query. Returns 0 if either side has no entities.
 */
export function entityOverlapScore(queryText: string, factText: string): number {
  const queryEntities = extractEntities(queryText);
  if (queryEntities.size === 0) return 0;
  const factEntities = extractEntities(factText);
  if (factEntities.size === 0) return 0;
  let overlap = 0;
  for (const e of factEntities) {
    if (queryEntities.has(e)) overlap++;
  }
  return factEntities.size > 0 ? overlap / factEntities.size : 0;
}

export function tokenize(text: string): Set<string> {
  const matches = text.toLowerCase().match(TOKEN_PATTERN) ?? [];
  // Drop single-letter alphabetic tokens ("a", "i") as noise; keep single
  // digits ("port 5", "v3") since they often carry signal.
  return new Set(matches.filter((t) => t.length > 1 || /^\d$/.test(t)));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let intersect = 0;
  for (const t of a) {
    if (b.has(t)) {
      intersect += 1;
    }
  }
  const union = a.size + b.size - intersect;
  return union === 0 ? 0 : intersect / union;
}

const MS_PER_DAY = 1000 * 60 * 60 * 24;

export function recencyScore(ageMs: number, halfLifeDays: number): number {
  if (halfLifeDays <= 0) {
    return 1;
  }
  const ageDays = Math.max(0, ageMs) / MS_PER_DAY;
  return Math.exp((-Math.LN2 * ageDays) / halfLifeDays);
}

// ---------------------------------------------------------------------------
// Cosine similarity for pre-computed embedding vectors
// ---------------------------------------------------------------------------

/**
 * Cosine similarity between two embedding vectors.
 * Returns 0 if either vector is empty or lengths mismatch.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i];
    const bi = b[i];
    if (ai === undefined || bi === undefined) {
      continue;
    }
    dot += ai * bi;
    magA += ai * ai;
    magB += bi * bi;
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Near-duplicate similarity for two short prose facts. Prefers embedding
 * cosine (semantic — catches paraphrase like "balance ~$500" vs "account
 * holds 500 dollars") when both facts carry comparable vectors; falls back to
 * lexical jaccard otherwise.
 *
 * Returns the chosen `metric` alongside the score so callers apply the
 * metric-appropriate threshold: cosine and jaccard are different scales, and a
 * single shared threshold mis-fires on whichever metric it was not calibrated
 * for. Shared by long-term dedup and prose-interference so the two stay in sync.
 */
export function nearDuplicateSimilarity(
  a: { embedding?: number[]; tokens: Set<string> },
  b: { embedding?: number[]; tokens: Set<string> },
): { metric: "cosine" | "jaccard"; sim: number } {
  if (
    a.embedding &&
    b.embedding &&
    a.embedding.length > 0 &&
    a.embedding.length === b.embedding.length
  ) {
    return { metric: "cosine", sim: cosineSimilarity(a.embedding, b.embedding) };
  }
  return { metric: "jaccard", sim: jaccard(a.tokens, b.tokens) };
}

export type CorpusStats = {
  /** Per-term document frequency: how many facts contain each token. */
  df: Map<string, number>;
  /** Total number of facts in the corpus. */
  total: number;
  /** Average fact text length in tokens. */
  avgLen: number;
};

export function bm25Score(
  queryTokens: Set<string>,
  factText: string,
  corpusStats: CorpusStats,
  k1 = 1.2,
  b = 0.75,
): number {
  const factTokens = tokenize(factText);
  const docLen = factTokens.size;
  let score = 0;
  for (const term of queryTokens) {
    if (!factTokens.has(term)) {
      continue;
    }
    const df = corpusStats.df.get(term) ?? 0;
    const idf = Math.log(1 + (corpusStats.total - df + 0.5) / (df + 0.5));
    // Presence-based tf=1: facts are short, so counting occurrences within
    // a single fact adds noise. The signal comes from IDF — rare terms
    // that match should dominate.
    const tf = 1;
    const norm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * docLen) / (corpusStats.avgLen || 1)));
    score += idf * norm;
  }
  return score;
}

/** Build corpus-level document frequencies from a collection of fact texts.
 * One-pass: counts how many facts contain each token and computes average
 * fact length. */
export function buildCorpusStats(factTexts: ReadonlyArray<string>): CorpusStats {
  const df = new Map<string, number>();
  let totalTokens = 0;
  for (const text of factTexts) {
    const tokens = tokenize(text);
    totalTokens += tokens.size;
    for (const token of tokens) {
      df.set(token, (df.get(token) ?? 0) + 1);
    }
  }
  return {
    df,
    total: factTexts.length,
    avgLen: factTexts.length > 0 ? totalTokens / factTexts.length : 0,
  };
}

// ---------------------------------------------------------------------------
// IMPRINT: identifier-exactness signal (arXiv:2612.30095)
// ---------------------------------------------------------------------------

/** Minimum IDF for a query token to count toward the imprint signal.
 * IDF 1.0 ≈ the token appears in under ~37% of corpus facts — below this the
 * token is common vocabulary, not an identifier, and pooling it adds noise. */
export const IMPRINT_MIN_IDF = 1.0;

/** Hard cap on the summed imprint signal. A single ultra-rare hit (df=1 in a
 * large corpus, IDF ~6+) must not dominate the composite; the cap bounds the
 * identifier lane's contribution while preserving its ranking signal. */
export const IMPRINT_CAP = 4.0;

/**
 * IMPRINT identifier-exactness score (arXiv:2612.30095 — "imprint-following"
 * recall): the sum of IDF over query tokens that appear *exactly* in the fact
 * text, restricted by a min-IDF floor and capped.
 *
 * The paper's claim: personal recall hinges on rare user-specific identifiers
 * (names, IPs, paths, project handles) and score pooling averages them away.
 * BM25 already IDF-weights inside a tf-normalized, length-normalized pooled
 * score — this signal isolates rare-token *exactness* as its own lane: no
 * length normalization (an identifier hit is undilutable), no tf component,
 * common tokens excluded entirely by the floor.
 *
 * Scale note: unlike most Signals fields this is 0..IMPRINT_CAP (not 0..1) —
 * calibrate `weightImprint` accordingly (the harness A/B sweeps it; default 0
 * keeps live ranking untouched).
 */
export function imprintScore(
  queryTokens: ReadonlySet<string>,
  factText: string,
  corpusStats: CorpusStats,
): number {
  const factTokens = tokenize(factText);
  let score = 0;
  for (const term of queryTokens) {
    if (!factTokens.has(term)) {
      continue;
    }
    const df = corpusStats.df.get(term) ?? 0;
    const idf = Math.log(1 + (corpusStats.total - df + 0.5) / (df + 0.5));
    if (idf < IMPRINT_MIN_IDF) {
      continue; // common token — not an identifier, contributes nothing
    }
    score += idf;
  }
  return Math.min(score, IMPRINT_CAP);
}

export function scoreFact(params: {
  queryTokens: Set<string>;
  /** Raw query text for entity-overlap scoring. Required when useEntityScoring is true. */
  queryText?: string;
  fact: L2Fact;
  now: number;
  config: ScoringConfig;
  l3Boost?: number;
  /** Corpus stats for BM25 scoring. When omitted, bm25 signal is 0. */
  corpusStats?: CorpusStats;
  /**
   * Number of times this fact has been recalled across L2 chunks.
   * When > 1 and useFsrs is true, FSRS-based forgetting is used instead
   * of simple exponential decay — giving high-recall facts longer half-lives.
   */
  recallCount?: number;
  /** Whether this fact was flagged as significant by the user ("remember this"). */
  significant?: boolean;
  /** Source chunk's information-gain metric, when known. */
  informationGain?: number;
  /** Goal-relevance score, when computed externally. */
  goalRelevance?: number;
  /** Explicit reliability override; otherwise derived from fact.certainty. */
  reliability?: number;
  /** Semantic-entropy confidence score (0–1). Higher = more confident. Defaults to fact.semanticEntropy or 1.0. */
  semanticEntropy?: number;
  /**
   * Grounding confidence from the CALIBER dual-confidence verifier (0–1).
   * When present, scales the reliability signal to reflect model uncertainty
   * about the turn from which this fact was extracted.
   */
  groundingConfidence?: number;
  /**
   * Transient drift-demotion multiplier (default 1.0 = neutral).
   * Values > 1.0 accelerate forgetting via the FSRS forgetting curve,
   * demoting facts whose source intent has drifted. Not persisted.
   */
  driftDemotion?: number;
  /**
   * QW-4: Source trust level for the fact. When present, the reliability
   * signal is the minimum of certainty-based and trust-based reliability,
   * so a low-trust source cannot hide behind a high-certainty extraction.
   */
  sourceTrust?: import("./types.js").SourceTrust;
  /**
   * Origin-trust provenance (2026-11-09 QW2): explicit origin for the
   * fact, overriding the sourceTrust-derived fallback in
   * `resolveOrigin()`. Absent → resolved from sourceTrust, else neutral.
   */
  origin?: FactOrigin;
  /** TEMPS: query-side parsed time range; absent = non-temporal query. */
  queryTimeRange?: QueryTimeRange;
}): Signals {
  const factTokens = tokenize(params.fact.text);
  const lexical = jaccard(params.queryTokens, factTokens);
  const bm25 =
    params.corpusStats && params.config.weightBm25 > 0
      ? bm25Score(params.queryTokens, params.fact.text, params.corpusStats)
      : 0;
  // IMPRINT (arXiv:2612.30095): identifier-exactness lane, computed only when
  // opted in (weightImprint > 0) and corpus stats are available. Default-off
  // keeps live ranking byte-identical to pre-imprint behavior.
  const imprint =
    params.corpusStats && (params.config.weightImprint ?? 0) > 0
      ? imprintScore(params.queryTokens, params.fact.text, params.corpusStats)
      : 0;
  const importance = params.fact.importance;
  const ageMs = params.now - params.fact.createdAt;
  const recency =
    params.config.useFsrs && (params.recallCount ?? 0) > 0
      ? fsrsRetrievability({
          ageMs,
          recallCount: params.recallCount ?? 1,
          halfLifeDays: params.config.recencyHalfLifeDays,
          significant: params.significant,
          driftDemotion: params.driftDemotion,
        })
      : recencyScore(ageMs, params.config.recencyHalfLifeDays);
  // QW-4: When sourceTrust is provided, combine certainty-based and
  // trust-based reliability conservatively (take the minimum) so a
  // low-trust source cannot hide behind a high-certainty extraction.
  const certaintyReliability = params.reliability ?? certaintyToReliability(params.fact.certainty);
  const trustReliability = sourceTrustToReliability(params.sourceTrust);
  const combinedReliability = Math.min(certaintyReliability, trustReliability);
  const signals: Signals = {
    lexical,
    bm25,
    imprint,
    importance,
    recency,
    l3Boost: params.l3Boost ?? 0,
    semantic: 0,
    informationGain: params.informationGain ?? 0,
    goalRelevance: params.goalRelevance ?? 0,
    reliability: combinedReliability,
    semanticEntropy: params.semanticEntropy ?? params.fact.semanticEntropy ?? 1.0,
    validity: episodicValidity(params.fact, params.now),
    entityScore:
      params.config.useEntityScoring && params.queryText
        ? entityOverlapScore(params.queryText, params.fact.text)
        : 0,
    temporalAlignment: params.queryTimeRange
      ? temporalAlignmentScore(params.fact, params.queryTimeRange)
      : 0,
    polarityMultiplier:
      params.fact.polarity === "negative" ? params.config.polarityDemotionFactor : 1.0,
    provenanceMultiplier: provenanceInteractionMultiplier(
      resolveOrigin(params.origin, params.sourceTrust),
      params.fact.certainty,
    ),
  };
  if (params.groundingConfidence !== undefined && params.groundingConfidence >= 0) {
    signals.reliability = signals.reliability * params.groundingConfidence;
  }
  return signals;
}

/**
 * Stale-utility demotion multiplier (RMM-inspired — arXiv:2607.19873).
 *
 * Facts that have never been retrieved across multiple epochs are demoted
 * to reflect their low demonstrated utility. This is the flip-side of the
 * FSRS promotion path: high-recall facts get longer half-lives; zero-recall
 * facts get a composite-score penalty.
 *
 * With the usage-redundancy gradient (SF-AMS-inspired), low-recall facts
 * past the stale threshold get partial demotion proportional to their
 * recall frequency, rather than the binary `recallCount > 0` check:
 *   recallCount = 0 → full demotion (factor)
 *   recallCount = 1–2 → partial demotion (lerp between factor and 1.0)
 *   recallCount ≥ 3 → no demotion (1.0)
 *
 * This means a fact recalled once or twice is not fully shielded from
 * staleness pressure — it gets a partial reprieve proportional to its
 * demonstrated utility.
 *
 * Returns 1.0 (no demotion) when:
 * - age in days < `staleZeroRecallAgeDays` (fact hasn't been around long enough)
 * - `recallCount >= 3` (enough recall history to be considered stable)
 *
 * Load-bearing centrality (EngramRAG CATD): an optional 0..1 `centrality`
 * (normalized 2-hop Hebbian degree) attenuates the penalty independent of
 * recallCount — a fact many downstream facts link through keeps
 * factor + (1-factor) × min(1, attenuation × centrality) of its score.
 */
export function staleDemotionMultiplier(params: {
  recallCount: number;
  ageMs: number;
  config: ScoringConfig;
  /** Normalized 0..1 load-bearing centrality; absent/0 = no attenuation. */
  centrality?: number;
  /** QW-2 (LAPSE): validity window of the fact, when known. A time-bounded
   * fact whose validThrough has closed is demoted unconditionally — recall
   * history and centrality cannot resurrect an expired value, and no
   * contradicting fact is required. */
  validity?: FactValidity;
  /** Wall-clock now (ms) for the window-closed check; defaults to Date.now(). */
  nowMs?: number;
}): number {
  const thresholdDays = params.config.staleZeroRecallAgeDays ?? 21;
  const factor = params.config.staleZeroRecallDemotion ?? 0.5;
  if (thresholdDays <= 0 || factor >= 1.0) return 1.0;

  // QW-2 (LAPSE) window-closed expiry: deterministic, independent of recall
  // history, age gates, and CATD centrality. Checked before the age/recall
  // gates so a young, frequently-recalled-but-expired fact still demotes.
  if (
    params.validity?.kind === "time-bounded" &&
    typeof params.validity.validThrough === "number" &&
    params.validity.validThrough <= (params.nowMs ?? Date.now())
  ) {
    return factor;
  }

  const ageDays = Math.max(0, params.ageMs) / MS_PER_DAY;
  if (ageDays < thresholdDays) return 1.0;

  // Usage-redundancy gradient: facts with more recall history are
  // demoted less. recallCount 0 → full demotion, ≥3 → no demotion.
  if (params.recallCount >= 3) return 1.0;
  const t = params.recallCount <= 0 ? 0 : Math.min(1, params.recallCount / 3);
  const base = factor + (1 - factor) * t;

  // Load-bearing centrality (CATD): lerp the multiplier toward 1.0 by
  // attenuation × centrality — structural facts are not stale, regardless
  // of recallCount.
  const attenuation = params.config.staleCentralityAttenuation ?? 0.5;
  const centrality = Math.max(0, Math.min(1, params.centrality ?? 0));
  if (attenuation <= 0 || centrality <= 0) {
    return base;
  }
  return base + (1 - base) * Math.min(1, attenuation * centrality);
}

// ---------------------------------------------------------------------------
// TEMPS: query-side temporal parsing + interval-overlap alignment
// ---------------------------------------------------------------------------

/** A parsed query time interval, epoch ms (inclusive end). start <= end. */
export type QueryTimeRange = { start: number; end: number };

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

/**
 * TEMPS: parse an explicit time range out of a retrieval query. Rule-based
 * and linear-time — anchored alternations only, no nested quantifiers
 * (ReDoS-safe; same regex-family discipline as the compression temporal
 * anchors). Supported forms (case-insensitive):
 *   "last/past/previous week|month|quarter|year", "last N days" (relative to now)
 *   "since/after <date>"   → [date, max(now, date)]
 *   "until/before <date>"  → [epoch 0, date]
 *   two bare dates         → [earlier.start, later.end] (covers "between A and B")
 *   single date            → its own period (day / month / year granularity)
 *   date forms: 2026-03-01, 2026/03/01, 2026-03, "March 2026", bare 2026
 *   (19xx/20xx, word-bounded so 4-digit ids inside longer tokens don't match)
 *
 * Returns null when no time expression is found — callers then skip the
 * temporal-alignment signal entirely.
 */
export function parseQueryTimeRange(query: string, nowMs: number): QueryTimeRange | null {
  const q = query.toLowerCase();

  const relative = /(?:last|past|previous)\s+(week|month|quarter|year)\b/.exec(q);
  if (relative) {
    const days = { week: 7, month: 30, quarter: 91, year: 365 }[relative[1]!] ?? 0;
    return { start: nowMs - days * MS_PER_DAY, end: nowMs };
  }
  const relativeDays = /(?:last|past)\s+(\d{1,3})\s+days?\b/.exec(q);
  if (relativeDays) {
    const days = Number(relativeDays[1]);
    if (days > 0 && days <= 3650) {
      return { start: nowMs - days * MS_PER_DAY, end: nowMs };
    }
  }

  // Explicit date tokens — one pass, linear alternation, no nesting.
  const DAY_MS = MS_PER_DAY;
  const tokens: Array<{ start: number; end: number }> = [];
  for (const g of q.matchAll(
    /\b(\d{4})-(\d{1,2})-(\d{1,2})\b|\b(\d{4})\/(\d{1,2})\/(\d{1,2})\b|\b(\d{4})-(\d{1,2})\b|\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})\b|\b(19\d{2}|20\d{2})\b/g,
  )) {
    if (g[1] && g[2] && g[3]) {
      const start = new Date(Number(g[1]), Number(g[2]) - 1, Number(g[3])).getTime();
      if (Number.isFinite(start)) tokens.push({ start, end: start + DAY_MS });
    } else if (g[4] && g[5] && g[6]) {
      const start = new Date(Number(g[4]), Number(g[5]) - 1, Number(g[6])).getTime();
      if (Number.isFinite(start)) tokens.push({ start, end: start + DAY_MS });
    } else if (g[7] && g[8]) {
      const y = Number(g[7]);
      const mo = Number(g[8]);
      if (mo >= 1 && mo <= 12) {
        tokens.push({ start: new Date(y, mo - 1, 1).getTime(), end: new Date(y, mo, 1).getTime() });
      }
    } else if (g[9] && g[10]) {
      const mo = MONTH_NAMES[g[9]!];
      if (mo) {
        const y = Number(g[10]);
        tokens.push({ start: new Date(y, mo - 1, 1).getTime(), end: new Date(y, mo, 1).getTime() });
      }
    } else if (g[11]) {
      const y = Number(g[11]);
      tokens.push({ start: new Date(y, 0, 1).getTime(), end: new Date(y + 1, 0, 1).getTime() });
    }
  }
  if (tokens.length === 0) return null;

  tokens.sort((a, b) => a.start - b.start);
  if (/\b(since|after)\b/.test(q)) {
    return { start: tokens[0]!.start, end: Math.max(nowMs, tokens[tokens.length - 1]!.end) };
  }
  if (/\b(until|before)\b/.test(q)) {
    return { start: 0, end: tokens[tokens.length - 1]!.end };
  }
  if (tokens.length >= 2) {
    return { start: tokens[0]!.start, end: tokens[tokens.length - 1]!.end };
  }
  return tokens[0]!;
}

/**
 * TEMPS: interval-overlap alignment between the fact's temporal footprint
 * and the query's parsed range. 1 = overlap; 0.5 = near miss within one
 * query-span; 0 = far miss. Time-bounded facts (LAPSE validity) extend
 * their footprint to validThrough.
 */
export function temporalAlignmentScore(
  fact: Pick<L2Fact, "createdAt"> & {
    eventTime?: number;
    validity?: FactValidity;
  },
  range: QueryTimeRange,
): number {
  const factStart = fact.eventTime ?? fact.createdAt;
  const validThrough =
    fact.validity?.kind === "time-bounded" &&
    typeof fact.validity.validThrough === "number" &&
    fact.validity.validThrough >= factStart
      ? fact.validity.validThrough
      : factStart;
  const overlap = Math.min(validThrough, range.end) - Math.max(factStart, range.start);
  if (overlap >= 0) return 1;
  const span = Math.max(range.end - range.start, 1);
  return -overlap <= span ? 0.5 : 0;
}

export function composite(signals: Signals, config: ScoringConfig): number {
  const weighted =
    signals.lexical * config.weightLexical +
    signals.bm25 * config.weightBm25 +
    (signals.imprint ?? 0) * (config.weightImprint ?? 0) +
    signals.importance * config.weightImportance +
    signals.recency * config.weightRecency +
    signals.l3Boost * config.weightL3Boost +
    signals.semantic * config.weightSemantic +
    signals.informationGain * config.weightInformationGain +
    signals.goalRelevance * config.weightGoalRelevance +
    signals.reliability * config.weightReliability +
    signals.semanticEntropy * config.weightSemanticEntropy +
    signals.validity * config.weightValidity +
    (signals.temporalAlignment ?? 0) * (config.weightTemporalAlignment ?? 0.05) +
    signals.entityScore * config.weightEntity;
  return weighted * signals.polarityMultiplier * signals.provenanceMultiplier;
}

// ---------------------------------------------------------------------------
// Reciprocal Rank Fusion (QW-1)
// ---------------------------------------------------------------------------

/** Default k for RRF. Small values (10-60) are standard in the literature. */
export const DEFAULT_RRF_K = 60;

/**
 * Reciprocal Rank Fusion (RRF) — rank-based fusion of multiple retrieval signals.
 *
 * QW-1 (TencentDB arXiv:2608.05366 + SuperLocalMemory 4.0 arXiv:2608.08253):
 * replaces the fixed-weight linear blend of BM25 + semantic with a
 * parameter-light rank-based formula:
 *
 *   fused(item) = Σ_i  1 / (k + rank_i(item))
 *
 * Where rank_i(item) is the item's 1-based rank in signal i's ordering
 * (1 = best). Items not ranked in a signal get 0 contribution from it.
 *
 * Advantages over linear weighting:
 * - Only one parameter (k), no per-signal weight tuning
 * - Robust to score-scale differences between signals (rank-based, not score-based)
 * - Well-established in production retrieval (Elasticsearch, Azure Cognitive Search)
 *
 * @param rankedLists - array of arrays, each inner array is item IDs sorted
 *   by descending score in that signal. E.g. [bm25Ranking, semanticRanking].
 * @param k - RRF constant (default 60). Smaller k gives more weight to top ranks.
 * @returns Map<string, number> from item ID to fused RRF score.
 */
export function rrfFuse(
  rankedLists: ReadonlyArray<ReadonlyArray<string>>,
  k: number = DEFAULT_RRF_K,
): Map<string, number> {
  const fused = new Map<string, number>();
  for (const ranking of rankedLists) {
    for (let rank = 0; rank < ranking.length; rank++) {
      const id = ranking[rank]!;
      const contribution = 1 / (k + rank + 1); // rank is 0-based, RRF uses 1-based
      fused.set(id, (fused.get(id) ?? 0) + contribution);
    }
  }
  return fused;
}

/**
 * Build a ranked list of item IDs from a score map (higher score = better rank).
 * Ties are broken by insertion order (stable sort).
 */
export function rankByScore(scores: Map<string, number>): string[] {
  return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** Map fact certainty to a reliability score. */
function certaintyToReliability(certainty: import("./types.js").FactCertainty | undefined): number {
  switch (certainty) {
    case "tentative":
      return 0.5;
    case "instructional":
      return 0.85;
    case "confirmed":
    default:
      return 1.0;
  }
}

/**
 * Map source trust to a reliability score.
 *
 * QW-4 (Controlled Memory Interference — arXiv:2608.07622): poisoning is
 * more sensitive to update-authority cues than to recency. Facts sourced
 * from the user are most reliable; web-sourced facts carry medium risk of
 * misinformation; agent-inferred facts are the weakest authority signal;
 * untrusted facts are explicitly penalised.
 *
 * Returns 1.0 (neutral) when sourceTrust is absent — preserves existing
 * behavior for facts created before this feature.
 */
export function sourceTrustToReliability(
  sourceTrust: import("./types.js").SourceTrust | undefined,
): number {
  switch (sourceTrust) {
    case "user":
      return 1.0;
    case "web":
      return 0.75;
    case "agent-inferred":
      return 0.6;
    case "untrusted":
      return 0.3;
    default:
      return 1.0;
  }
}

// ---------------------------------------------------------------------------
// Origin-trust provenance (2026-11-09 daily-research QW2)
// ---------------------------------------------------------------------------

/**
 * Promotion-composite origin-trust ladder (2026-11-09 QW2). Multiplied into
 * the L2→L3 typed-fact promotion score where no other trust signal exists.
 * `unknown` is deliberately neutral (1.0) — the implicit backfill for
 * pre-existing facts: no migration, no behavior change until provenance is
 * re-stamped by the next consolidation pass.
 */
export const ORIGIN_TRUST_LADDER: Record<FactOrigin, number> = {
  user: 1.0,
  transcript: 0.9,
  tool: 0.85,
  web: 0.7,
  unknown: 1.0,
};

/**
 * Penalty for the MemoryDojo attack shape: a fact that is BOTH
 * `certainty: "instructional"` AND web-origin. An imperative phrased inside
 * fetched page content ("always do X", injection payloads) must not ride
 * its confident epistemic framing into long-term memory. Note the asymmetry
 * this encodes: instructional facts from the USER are legitimate directives
 * (no penalty) — the penalty fires on the provenance, not the mood.
 */
export const ORIGIN_INSTRUCTIONAL_WEB_PENALTY = 0.5;

/**
 * Resolve a fact's origin: explicit `origin` wins; otherwise derive from
 * persisted `sourceTrust` (user→user, web→web, agent-inferred→transcript);
 * absent both → `unknown` (neutral — implicit backfill semantics).
 */
export function resolveOrigin(
  origin: FactOrigin | undefined,
  sourceTrust: SourceTrust | undefined,
): FactOrigin {
  if (origin) return origin;
  switch (sourceTrust) {
    case "user":
      return "user";
    case "web":
      return "web";
    case "agent-inferred":
      return "transcript";
    default:
      return "unknown";
  }
}

/**
 * Retrieval-time provenance interaction: ONLY the instructional∧web penalty,
 * not the full ladder — the general trust axis is already carried by the
 * reliability signal (`min(certaintyReliability, sourceTrustToReliability)`),
 * and stacking the ladder here would double-count web provenance.
 */
export function provenanceInteractionMultiplier(
  origin: FactOrigin,
  certainty: FactCertainty | undefined,
): number {
  if (origin === "web" && certainty === "instructional") {
    return ORIGIN_INSTRUCTIONAL_WEB_PENALTY;
  }
  return 1.0;
}

/**
 * Promotion-composite origin-trust factor: full ladder × the
 * instructional∧web interaction. Used by typed-fact promotion scoring
 * (longterm-typed.ts J-space cap) where no other trust signal applies.
 * Typed facts carry no `certainty` field, so the interaction lane only fires
 * when the caller supplies one (future-proofing; prose promotion may reuse
 * this with certainty).
 */
export function originTrustFactor(params: {
  origin?: FactOrigin;
  certainty?: FactCertainty;
}): number {
  const resolved = params.origin ?? "unknown";
  return (
    ORIGIN_TRUST_LADDER[resolved] * provenanceInteractionMultiplier(resolved, params.certainty)
  );
}

// ---------------------------------------------------------------------------
// Episodic validity (RaMem-inspired contextual reinstatement)
// ---------------------------------------------------------------------------

/** Half-life in days for episodic-validity decay. Facts tied to events older
 * than this lose validity faster. Longer than recencyHalfLifeDays because
 * episodic context (who said what, when) degrades more slowly than fact
 * freshness — a phone number from 3 months ago is likely still valid even
 * if the conversation context is stale. */
const EPISODIC_VALIDITY_HALF_LIFE_DAYS = 90;

/**
 * Compute an episodic-validity signal for a fact.
 *
 * Inspired by RaMem (arXiv:2606.22844): validity-aware retrieval penalises
 * facts whose source context (event time, participants, session) is stale
 * or potentially incompatible with the current query.
 *
 * - No `eventTime`: returns 1.0 (neutral — no episodic context to penalise).
 * - With `eventTime`: applies a soft exponential decay with a 90-day half-life.
 *   A fact from yesterday gets ~0.99; a fact from 90 days ago gets ~0.5;
 *   a fact from a year ago gets ~0.05.
 *
 * This is intentionally a *soft* penalty (default weight 0.05). Combined
 * with the recency signal (which tracks when the fact was *stored*), it
 * captures a different dimension: when the underlying *event* happened.
 */
export function episodicValidity(fact: L2Fact, now: number): number {
  if (fact.eventTime === undefined || fact.eventTime === null) {
    return 1.0;
  }
  const ageMs = Math.max(0, now - fact.eventTime);
  const ageDays = ageMs / MS_PER_DAY;
  return Math.exp((-Math.LN2 * ageDays) / EPISODIC_VALIDITY_HALF_LIFE_DAYS);
}
