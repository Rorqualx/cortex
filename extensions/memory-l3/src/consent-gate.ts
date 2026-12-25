/**
 * QW-1 (2026-12-25, Auth2State-inspired): consent enforcement at the
 * memory-injection and cross-agent boundaries.
 *
 * Typed facts (and prose facts at the shared boundary) can carry two
 * optional consent fields stamped at capture and threaded through
 * consolidation (`longterm-typed.ts`):
 * - `consentScope`: authorization category. `"private"` means this agent
 *   only — the fact must never be published to the cross-agent shared
 *   store. Any other value (or absent) is unrestricted for v1: the
 *   vocabulary is deliberately left open for future policy categories
 *   rather than frozen into an enum today.
 * - `consentExpiresAt`: ms epoch. When present and in the past, consent
 *   has lapsed: the fact is dropped at the injection lane and withheld at
 *   the shared-store publish seam.
 *
 * Semantics are default-open, mirroring `applicability-gate.ts`: absent
 * fields never gate anything, so every pre-field row, benchmark corpus,
 * and LongMemEval fact (no consent metadata) is unaffected. Enforcement
 * is injection-only — dropped ≠ deleted. The canonical record stays in
 * the store for forensics and re-injection after a future re-consent.
 */

/** Minimal shape any consent-carrying fact exposes to the gate. */
export type ConsentCarryingFact = {
  consentScope?: string;
  consentExpiresAt?: number;
};

/** The single reserved scope value with v1 semantics: agent-private. */
export const PRIVATE_CONSENT_SCOPE = "private";

/**
 * Is the fact's consent still active (not expired) at `now`?
 * True when no expiry is recorded (absent = no expiry, default-open).
 * An expiry exactly at `now` counts as lapsed — the window is half-open
 * [captured, expiresAt) so a midnight boundary never leaks one extra day.
 */
export function consentActive(fact: ConsentCarryingFact, now: number): boolean {
  const { consentExpiresAt } = fact;
  if (consentExpiresAt === undefined || consentExpiresAt === null) {
    return true;
  }
  return now < consentExpiresAt;
}

/**
 * May this fact be shared cross-agent at the publish seam?
 * Active consent AND not agent-private. Absent scope = shareable
 * (everything published today keeps flowing — no silent regression).
 */
export function consentShareable(fact: ConsentCarryingFact, now: number): boolean {
  if (!consentActive(fact, now)) {
    return false;
  }
  const scope = fact.consentScope?.trim().toLowerCase();
  return scope !== PRIVATE_CONSENT_SCOPE;
}

/**
 * Filter retrieval candidates to facts whose consent is still active.
 * Generic over the result shape so it can gate `LongTermTypedFact[]`
 * directly or any wrapper around a consent-carrying payload. Returns a
 * new array; the input is untouched; order is preserved.
 */
export function filterConsentActive<T extends ConsentCarryingFact>(
  facts: readonly T[],
  now: number,
): T[] {
  return facts.filter((f) => consentActive(f, now));
}

/**
 * Filter a publish batch to facts shareable cross-agent. Mirrors
 * `filterConsentActive` but also drops `"private"` facts at the boundary.
 */
export function filterConsentShareable<T extends ConsentCarryingFact>(
  facts: readonly T[],
  now: number,
): T[] {
  return facts.filter((f) => consentShareable(f, now));
}
