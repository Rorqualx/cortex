/**
 * Persistent-Context Routing Layer for High-Consequence Facts — pure module.
 *
 * Deep-lab ARCH-1 card 8511189e (doc chain: memory/reports/lab/2026-12-13_
 * 8511189e.md … 2026-12-17_8511189e.md). Research basis: proactive-memory
 * "always-known" slots (high-consequence facts must never depend on query
 * ranking), NCA support-count modulation (e6c7dd57f05: distinct-episode
 * backing as a promotion signal), and the consolidation high-stakes lift
 * precedent (PREFERENCE_HIGH_STAKES_RE, consolidation.ts).
 *
 * Laws of this module (frozen by the 12-17 plan; probe spikes Edits 1+2 only):
 * - gate OFF ⇒ composePinnedBlock returns undefined (byte-identity at both
 *   buildMemorySection return sites is the engine's job; this module's OFF
 *   contract is the enabling half);
 * - consequence weight is a pure function of slot/value text + category,
 *   lifted to 1.0 by the medical/allergy/safety regex over `slot + value`;
 * - evaluatePin is the three-threshold AND (confidence, episode support,
 *   consequence) — no other inputs, no time, no randomness;
 * - composePinnedBlock drops lowest-consequence entries first under token
 *   pressure (linear law, pressureAdaptiveTopK shape: floor of one entry,
 *   never zero while facts exist), slot-ascending order, hard char cap with
 *   truncate-to-fit as the floor.
 */
import { TYPED_FACT_CATEGORIES, type TypedFactCategory } from "./categories.js";
import { resolveTypedFactCategory } from "./category-presets.js";
import type { LongTermTypedFact } from "./types.js";

/** Env flag; per-call read (injection-policy.ts L21 precedent). */
export const PERSISTENT_ROUTING_ENV = "OPENCLAW_MEMORY_L3_PERSISTENT_ROUTING";

/** Gate: structural default-off, exactly like OPENCLAW_MEMORY_L3_INJECTION_POLICY. */
export function readPersistentRoutingConfig(): boolean {
  return process.env[PERSISTENT_ROUTING_ENV] === "1";
}

/**
 * Consequence weight per typed-fact category — the routing decision's
 * "how bad is it if this fact is missing from context" axis. Diagnosis and
 * infra lead (wrong root-cause / wrong host = broken actions); task/subgoal/
 * project follow (in-flight work context); person/environment/attempt trail
 * (useful, rarely action-critical); preference tails.
 */
export const CONSEQUENCE_WEIGHTS: Record<TypedFactCategory, number> = {
  diagnosis: 1.0,
  infra: 1.0,
  task: 0.7,
  subgoal: 0.7,
  project: 0.7,
  person: 0.4,
  environment: 0.4,
  attempt: 0.4,
  preference: 0.2,
};

/** Slots that resolve to no canonical category (pre-category facts). */
const UNCATEGORIZED_WEIGHT = 0.2;

/**
 * High-stakes lift, PREFERENCE_HIGH_STAKES_RE-style (consolidation.ts L217):
 * a medical/allergy/safety fact is max-consequence regardless of category —
 * over-suppression of these is worse than staleness.
 */
const PIN_HIGH_STAKES_RE =
  /\b(allerg\w*|medic\w*|medication|health|doctor|emergency|safety|epipen)\b/i;

/** Minimal fact shape the weight function needs (pure, no storage imports). */
export type ConsequenceFact = Pick<LongTermTypedFact, "slot" | "value"> & {
  category?: string;
};

export function consequenceWeight(fact: ConsequenceFact): number {
  if (PIN_HIGH_STAKES_RE.test(`${fact.slot} ${fact.value}`)) {
    return 1.0;
  }
  const resolved = resolveTypedFactCategory(fact.slot, fact.category);
  const isCanonical =
    resolved !== undefined &&
    (TYPED_FACT_CATEGORIES as readonly string[]).includes(resolved);
  if (!isCanonical) {
    return UNCATEGORIZED_WEIGHT;
  }
  return CONSEQUENCE_WEIGHTS[resolved as TypedFactCategory];
}

export const PIN_MIN_CONFIDENCE = 0.8;
export const PIN_MIN_EPISODES = 3;
export const PIN_MIN_CONSEQUENCE = 0.7;

/**
 * Pin gate: confidence of the current value, distinct-episode backing
 * (sourceChunkIds — the STARK e6c7dd57f05 signal), and consequence weight.
 * Pure and deterministic; the sweep (longterm-typed.ts) runs it over merged
 * ACTIVE records every consolidation pass — re-evaluation is idempotent.
 */
export function evaluatePin(fact: LongTermTypedFact): boolean {
  return (
    fact.confidence >= PIN_MIN_CONFIDENCE &&
    fact.sourceChunkIds.length >= PIN_MIN_EPISODES &&
    consequenceWeight(fact) >= PIN_MIN_CONSEQUENCE
  );
}

/** Fixed cap for the injected block; staleness is bounded by size (risk R1). */
export const PINNED_BLOCK_MAX_CHARS = 1200;

const PINNED_BLOCK_HEADER = "## Always-known facts";

/**
 * Compose the pinned block. Returns undefined when the gate is OFF or there
 * are no pinned facts (the OFF byte-identity contract at both
 * `buildMemorySection` return sites rests on this).
 *
 * Ordering: slot-ascending `- slot: value` lines under the header.
 * Pressure: linear drop of lowest-consequence entries first, floor of one
 * entry (pressureAdaptiveTopK shape — never zero while facts exist).
 * Cap: hard `PINNED_BLOCK_MAX_CHARS`; lines that do not fit are skipped so
 * smaller entries still land (greedy fill), and truncation of the first
 * kept line is the floor when nothing at all fits.
 */
export function composePinnedBlock(
  pinnedFacts: Array<ConsequenceFact>,
  tokenPressure = 0,
): string | undefined {
  if (!readPersistentRoutingConfig() || pinnedFacts.length === 0) {
    return undefined;
  }
  const pressure = Number.isFinite(tokenPressure)
    ? Math.max(0, Math.min(1, tokenPressure))
    : 0;
  const scored = pinnedFacts
    .map((fact) => ({ fact, weight: consequenceWeight(fact) }))
    .sort(
      (a, b) =>
        a.weight - b.weight || a.fact.slot.localeCompare(b.fact.slot),
    );
  // Linear law: keepCount runs from N (no pressure) down to 1 (full pressure).
  const keepCount = Math.max(
    1,
    Math.round(scored.length - pressure * (scored.length - 1)),
  );
  const kept = scored
    .slice(scored.length - keepCount)
    .map((entry) => entry.fact)
    .sort((a, b) => a.slot.localeCompare(b.slot));

  const lines: string[] = [PINNED_BLOCK_HEADER];
  for (const fact of kept) {
    const line = `- ${fact.slot}: ${fact.value}`;
    if (lines.join("\n").length + 1 + line.length > PINNED_BLOCK_MAX_CHARS) {
      continue; // overlong line skipped — smaller entries still land
    }
    lines.push(line);
  }
  if (lines.length === 1) {
    // Floor: not even one full line fits — truncate the first kept entry
    // into the cap rather than returning an empty header (block presence is
    // the contract).
    const first = kept[0];
    const budget = PINNED_BLOCK_MAX_CHARS - PINNED_BLOCK_HEADER.length - 2;
    lines.push(`- ${first.slot}: ${first.value}`.slice(0, Math.max(0, budget)));
  }
  return lines.join("\n");
}
