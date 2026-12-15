/**
 * Write-time temporal-anchor verifier (QW-2, 2026-12-09, DoubtMem-derived).
 *
 * The ANCHOR extraction rule requires every fact resting
 * on a time/date/period to carry its temporal anchor VERBATIM — never
 * invented, normalized, or backfilled. (Authored as PROMPT_VERSION=21 in
 * d505c75d12e, merge-lost from the prompts, restored at PROMPT_VERSION=22
 * on 2026-12-15.) This module is the deterministic
 * complement: at promotion, anchors cited in a candidate fact's text must
 * substring-match its source material (the emitting L2 chunk bodies and,
 * when available, the L1 archive replays of those chunks — the exact
 * messages). A mismatch flags the fact for review; it never blocks
 * promotion (flag-not-reject, config-gated, typed-fact candidates only).
 *
 * Anchor patterns are MIRRORED from `src/compression/temporal.ts` —
 * memory-l3 must not import from `src/**` (same mirroring convention as
 * `scripts/temporal-survival-audit.mjs`, whose measurement buckets this
 * verifier attacks). All patterns run in linear time — no nested or
 * overlapping quantifiers.
 */

// Mirrored from src/compression/temporal.ts, global-flag variants so every
// match in the text is collected (the mirrors there only test for presence).
const ANCHOR_PATTERNS: RegExp[] = [
  /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)?Z?/g,
  /\d{4}\/\d{2}\/\d{2}|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,
  /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/gi,
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b|\b\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi,
];

/**
 * All distinct explicit temporal anchors in `text`, in first-match order
 * (an ISO-style date/timestamp, a slash-formatted date, a clock time, or a
 * month-day reference). Empty for anchor-less text.
 */
export function extractTemporalAnchors(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const re of ANCHOR_PATTERNS) {
    re.lastIndex = 0; // Module-level /g regexes carry state — reset before use.
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const anchor = m[0].trim();
      if (anchor && !seen.has(anchor)) {
        seen.add(anchor);
        out.push(anchor);
      }
    }
  }
  return out;
}

/**
 * Anchors cited in `factText` that appear verbatim in NONE of the source
 * texts — i.e. anchors the extractor may have invented, normalized, or
 * backfilled. Empty when every cited anchor is grounded somewhere in the
 * source material, or when the fact cites no anchor at all.
 */
export function findUnverifiedAnchors(params: {
  factText: string;
  sourceTexts: ReadonlyArray<string>;
}): string[] {
  const anchors = extractTemporalAnchors(params.factText);
  if (anchors.length === 0) {
    return [];
  }
  const unverified: string[] = [];
  for (const anchor of anchors) {
    const grounded = params.sourceTexts.some((s) => s.includes(anchor));
    if (!grounded) {
      unverified.push(anchor);
    }
  }
  return unverified;
}
