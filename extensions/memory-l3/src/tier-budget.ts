// ---------------------------------------------------------------------------
// ARCH-2 (card 0f708fae): Query-aware tier budget allocation
// ---------------------------------------------------------------------------
// OmniDelta-inspired (arXiv:2607.25669) intent-driven budget redistribution
// between the episodic (l2/typed) and long-term (longterm/longterm-typed/
// insight) regions of the scored retrieval pool. The total budget (topK
// count / token budget) is always preserved — the split only re-weights
// which region fills how much of it.
//
// Pure functions only: zero I/O, zero storage imports. Wired into
// retrieveTopK's selection seam behind RetrievalConfig.tierBudgetAllocation
// (default off; env arm OPENCLAW_MEMORY_L3_TIER_BUDGET=1).
// ---------------------------------------------------------------------------
import type { QueryIntent, RetrievedFact, RetrievalTier } from "./retrieval.js";

export type TierGroup = "episodic" | "longterm";

/**
 * Map a retrieval tier to its budget group.
 * l2/typed → episodic; longterm-typed/longterm/insight → longterm;
 * memory-core/procedural/shared → null (bypass lanes: never pooled, never
 * budgeted — defensive, they should never reach the scored pool).
 */
export function tierGroupOf(tier: RetrievalTier): TierGroup | null {
  switch (tier) {
    case "l2":
    case "typed":
      return "episodic";
    case "longterm-typed":
    case "longterm":
    case "insight":
      return "longterm";
    case "memory-core":
    case "procedural":
    case "shared":
      return null;
  }
}

export type TierBudgetSplit = {
  /** Fraction (0–1) of the count/token budget for the episodic group. */
  episodicShare: number;
  /** Fraction (0–1) of the count/token budget for the longterm group. */
  longtermShare: number;
  /** Best-effort minimum selected count for the episodic group. */
  episodicFloor: number;
  /** Best-effort minimum selected count for the longterm group. */
  longtermFloor: number;
};

/**
 * v0 intent→share table (ablatable). Factual queries favor recent episodic
 * context; synthesis queries favor long-term consolidated knowledge.
 */
export const DEFAULT_INTENT_TIER_BUDGETS: Record<QueryIntent, TierBudgetSplit> = {
  factual: { episodicShare: 0.7, longtermShare: 0.3, episodicFloor: 2, longtermFloor: 1 },
  multihop: { episodicShare: 0.55, longtermShare: 0.45, episodicFloor: 2, longtermFloor: 1 },
  synthesis: { episodicShare: 0.35, longtermShare: 0.65, episodicFloor: 2, longtermFloor: 1 },
};

/**
 * Floor-aware deterministic integer count split.
 * Invariants: a + b === total (total ≥ 0); floors clamped to total; when
 * both floors cannot fit in total, the episodic floor wins (recency-safe
 * priority — a small topK never starves the recent tier entirely).
 */
export function splitCounts(
  total: number,
  split: TierBudgetSplit,
): { episodic: number; longterm: number } {
  if (total <= 0) {
    return { episodic: 0, longterm: 0 };
  }
  const fE = Math.min(Math.max(0, split.episodicFloor), total);
  const fL = Math.min(Math.max(0, split.longtermFloor), total);
  let e = Math.round(total * split.episodicShare);
  e = Math.max(e, fE); // episodic floor as lower bound
  e = Math.min(e, total - fL); // longterm floor as upper bound
  e = Math.max(e, fE); // floor conflict → episodic priority
  e = Math.min(e, total);
  return { episodic: e, longterm: total - e };
}

/**
 * Share-scaled token split. Invariant: a + b === totalTokens (≥ 0).
 * No token floors — count floors act at the selection seam.
 */
export function splitTokens(
  totalTokens: number,
  split: TierBudgetSplit,
): { episodicTokens: number; longtermTokens: number } {
  if (totalTokens <= 0) {
    return { episodicTokens: 0, longtermTokens: 0 };
  }
  const e = Math.max(0, Math.min(totalTokens, Math.round(totalTokens * split.episodicShare)));
  return { episodicTokens: e, longtermTokens: totalTokens - e };
}

/** Caller-supplied per-group selector (legacy slice closure or submodularSelect). */
export type GroupSelector = (
  pool: RetrievedFact[],
  k: number,
  tokenBudget: number | null,
) => RetrievedFact[];

/**
 * Run the caller's selector per tier group with per-group counts (and
 * share-scaled token budgets when an explicit tokenBudget is given), spill
 * a group's unfilled slots to the other group's remainder (single pass),
 * merge, and stably sort score-desc (the documented trimToTokenBudget
 * input invariant). Generic over the selector so it composes with BOTH the
 * legacy `pool.slice(0, k)` path and a `submodularSelect(...)` closure.
 *
 * Total selected ≤ topK; === topK whenever the pool allows. Null-group
 * (bypass) items are never selectable here.
 */
export function selectWithTierBudgets(
  scored: RetrievedFact[],
  selectGroup: GroupSelector,
  topK: number,
  split: TierBudgetSplit,
  tokenBudget?: number | null,
): RetrievedFact[] {
  if (topK <= 0 || scored.length === 0) {
    return [];
  }
  const counts = splitCounts(topK, split);
  const tokenSplit =
    tokenBudget == null
      ? { episodic: null as number | null, longterm: null as number | null }
      : splitTokens(tokenBudget, split);

  const pools: Record<"episodic" | "longterm", RetrievedFact[]> = { episodic: [], longterm: [] };
  for (const item of scored) {
    const group = tierGroupOf(item.tier);
    if (group) {
      pools[group].push(item); // preserve stable input order within each pool
    }
  }

  const eSel = selectGroup(pools.episodic, counts.episodic, tokenSplit.episodic);
  const lSel = selectGroup(pools.longterm, counts.longterm, tokenSplit.longterm);

  // Single spill pass: a group's unfilled count slots draw from the other
  // group's unselected remainder (when that pool was richer than its count).
  const eSelSet = new Set(eSel);
  const lSelSet = new Set(lSel);
  const eRem = pools.episodic.filter((f) => !eSelSet.has(f));
  const lRem = pools.longterm.filter((f) => !lSelSet.has(f));
  const eDeficit = Math.max(0, counts.episodic - eSel.length);
  const lDeficit = Math.max(0, counts.longterm - lSel.length);
  const extraFromEpisodic = eRem.slice(0, lDeficit);
  const extraFromLongterm = lRem.slice(0, eDeficit);

  const merged = [...eSel, ...extraFromEpisodic, ...lSel, ...extraFromLongterm];
  // Array.prototype.sort is stable (ES2019+): equal scores keep merge order.
  merged.sort((a, b) => b.score - a.score);
  return merged.slice(0, topK);
}

/** Accepted item shape: RetrievedFact[] or the cache lane's {chunkId, tier}[] entries. */
export type TierMixItem = { tier: RetrievalTier; fact?: { text: string } };

export type TierMix = {
  episodic: number;
  longterm: number;
  bypass: number;
  episodicTokens: number;
  longtermTokens: number;
};

/**
 * Count/token summary of a selected mix, for retrieval telemetry
 * (retrieval_events.tier_counts / tier_tokens). Token estimate mirrors
 * trimToTokenBudget's estimator: Math.ceil((text.length + 20) / 4);
 * items without text (cache-lane entries) contribute 0 tokens.
 */
export function summarizeTierMix(items: TierMixItem[]): TierMix {
  const mix: TierMix = {
    episodic: 0,
    longterm: 0,
    bypass: 0,
    episodicTokens: 0,
    longtermTokens: 0,
  };
  for (const item of items) {
    const group = tierGroupOf(item.tier);
    const tokens = item.fact?.text ? Math.ceil((item.fact.text.length + 20) / 4) : 0;
    if (group === "episodic") {
      mix.episodic += 1;
      mix.episodicTokens += tokens;
    } else if (group === "longterm") {
      mix.longterm += 1;
      mix.longtermTokens += tokens;
    } else {
      mix.bypass += 1;
    }
  }
  return mix;
}
