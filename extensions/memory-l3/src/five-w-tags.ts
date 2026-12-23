// Five-W (5W) tag extraction and overlap scoring for L3 retrieval.
//
// TagGraph v2 (arXiv:2612.36145) indexes agent-memory facts with grounded
// hierarchical Who/What/When/Where/Why/Extra tags so evidence selection is
// auditable and context-aligned facts surface ahead of lexically-similar but
// context-free ones. This module supplies the *text-only* deterministic tag
// layer — the structured typed-fact fields (participants, eventTime,
// temporalAspect, provenance) are flattened into fact text at retrieval, so
// extraction here is pure regex/heuristic over query and fact text, mirroring
// the existing `parseQueryTimeRange` (TEMPS) temporal-alignment seam.
//
// No LLM anywhere in this module: tags are grounded lexical hints, so the
// cost is a handful of anchored regexes per text. Overlap is a weighted
// Jaccard-style score in [0, 1]; the When/Where/Who dimensions carry more
// weight than the What/Why remainder because temporal/geographic/actor
// mismatch is the strongest context-alignment signal.

export type FiveWTagKind = "who" | "what" | "when" | "where" | "why" | "extra";

export type FiveWTags = Record<FiveWTagKind, string[]>;

/** Tag kind → weight for overlap scoring (must sum meaningfully; extra=0 by design). */
export const FIVE_W_KIND_WEIGHTS: Record<FiveWTagKind, number> = {
  who: 0.25,
  what: 0.15,
  when: 0.25,
  where: 0.25,
  why: 0.1,
  extra: 0,
};

const WHO_PRONOUNS = new Set([
  "i",
  "me",
  "my",
  "you",
  "your",
  "he",
  "she",
  "we",
  "they",
  "them",
  "user",
  "assistant",
  "agent",
  "human",
  "client",
  "team",
  "owner",
]);

const QUESTION_WORDS = new Set([
  "what",
  "which",
  "who",
  "whom",
  "when",
  "where",
  "why",
  "how",
  "whose",
]);

const MONTHS = new Set([
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "jan",
  "feb",
  "mar",
  "apr",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
]);

const STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "of",
  "for",
  "on",
  "with",
  "without",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "do",
  "does",
  "did",
  "have",
  "has",
  "had",
  "to",
  "in",
  "at",
  "by",
  "from",
  "about",
  "into",
  "this",
  "that",
  "these",
  "those",
  "it",
  "its",
  "as",
  "if",
  "then",
  "than",
  "so",
  "not",
  "no",
  "there",
  "here",
  "my",
  "our",
  "their",
  "his",
  "her",
  "your",
  "what",
  "which",
  "who",
  "whom",
  "when",
  "where",
  "why",
  "how",
  "can",
  "could",
  "will",
  "would",
  "should",
  "shall",
  "may",
  "might",
  "must",
  "get",
  "got",
  "say",
  "said",
  "tell",
  "told",
  "did",
  "does",
  "do",
]);

const YEAR_RE = /\b(?:19|20)\d{2}\b/gu;
const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/gu;
const MONTH_RE =
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\b/giu;
const RELATIVE_WHEN_RE =
  /\b(?:today|yesterday|tomorrow|tonight|now|recently|last\s+(?:night|week|month|year)|next\s+(?:week|month|year)|this\s+(?:week|month|year))\b/giu;
const WHERE_PREP_RE = /\b(?:in|at|from|near|to)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)\b/gu;
const WHY_MARKER_RE = /\b(?:because|since|so\s+that|in\s+order\s+to|why|reason|due\s+to)\b/giu;
const TITLE_CASE_RE = /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b/gu;

function uniqueInOrder(items: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const normalized = item.toLowerCase().trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

/** Time/date expressions: years, ISO dates, month names, and relative phrases. */
export function extractWhenTags(text: string): string[] {
  const found: string[] = [];
  for (const re of [ISO_DATE_RE, YEAR_RE, MONTH_RE, RELATIVE_WHEN_RE]) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      found.push(m[0].toLowerCase());
    }
  }
  return uniqueInOrder(found);
}

/** Location phrases following an in/at/from/near/to preposition. */
export function extractWhereTags(text: string): string[] {
  const found: string[] = [];
  WHERE_PREP_RE.lastIndex = 0;
  for (const m of text.matchAll(WHERE_PREP_RE)) {
    found.push(m[1]);
  }
  return uniqueInOrder(found);
}

/** Person/actor tags: pronouns + title-case proper-noun phrases. */
export function extractWhoTags(text: string): string[] {
  const found: string[] = [];
  for (const pronoun of WHO_PRONOUNS) {
    if (new RegExp(`\\b${pronoun}\\b`, "iu").test(text)) {
      found.push(pronoun);
    }
  }
  TITLE_CASE_RE.lastIndex = 0;
  for (const m of text.matchAll(TITLE_CASE_RE)) {
    const phrase = m[0].trim();
    const words = phrase.split(/\s+/);
    const single = words.length === 1;
    const lowered = phrase.toLowerCase();
    if (single && QUESTION_WORDS.has(lowered)) {
      continue;
    }
    if (single && MONTHS.has(lowered)) {
      continue;
    }
    found.push(phrase);
  }
  return uniqueInOrder(found);
}

/** Reason/cause markers (why dimension). */
export function extractWhyTags(text: string): string[] {
  const found: string[] = [];
  WHY_MARKER_RE.lastIndex = 0;
  for (const m of text.matchAll(WHY_MARKER_RE)) {
    found.push(m[0].toLowerCase().replace(/\s+/gu, " "));
  }
  return uniqueInOrder(found);
}

/** Remaining significant tokens (the "what" subject remainder). */
export function extractWhatTags(text: string, excluded: ReadonlySet<string>): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((t) => t.length > 0);
  const out: string[] = [];
  for (const token of tokens) {
    if (STOPWORDS.has(token)) {
      continue;
    }
    if (token.length < 2) {
      continue;
    }
    if (excluded.has(token)) {
      continue;
    }
    out.push(token);
  }
  return uniqueInOrder(out).slice(0, 16);
}

/** Extract all five W tags from arbitrary text (query or fact). */
export function extractFiveWTags(text: string): FiveWTags {
  const when = extractWhenTags(text);
  const where = extractWhereTags(text);
  const who = extractWhoTags(text);
  const why = extractWhyTags(text);
  const excluded = new Set<string>([...when, ...where, ...who, ...why]);
  const what = extractWhatTags(text, excluded);
  return { who, what, when, where, why, extra: [] };
}

/**
 * Weighted Jaccard-style overlap in [0, 1]. For each tag kind where at least
 * one side is non-empty, the per-kind overlap is |intersection| / max(|a|, |b|);
 * the final score is the weight-weighted average over such kinds. Returns 0
 * when both sides are empty on every weighted kind.
 */
export function fiveWTagOverlap(a: FiveWTags, b: FiveWTags): number {
  let numerator = 0;
  let denominator = 0;
  for (const kind of Object.keys(FIVE_W_KIND_WEIGHTS) as FiveWTagKind[]) {
    const weight = FIVE_W_KIND_WEIGHTS[kind];
    if (weight === 0) {
      continue;
    }
    const setA = new Set(a[kind]);
    const setB = new Set(b[kind]);
    if (setA.size === 0 && setB.size === 0) {
      continue;
    }
    let intersection = 0;
    for (const tag of setA) {
      if (setB.has(tag)) {
        intersection += 1;
      }
    }
    const overlap = intersection / Math.max(setA.size, setB.size);
    numerator += weight * overlap;
    denominator += weight;
  }
  if (denominator === 0) {
    return 0;
  }
  return numerator / denominator;
}

/**
 * Convenience: overlap between query tags and a fact's text, scaled by `weight`.
 * Returns 0 when `queryTags` is null (caller disables 5W via config).
 */
export function fiveWTagBoost(
  queryTags: FiveWTags | null,
  factText: string,
  weight: number,
): number {
  if (!queryTags || weight <= 0) {
    return 0;
  }
  return fiveWTagOverlap(queryTags, extractFiveWTags(factText)) * weight;
}

/** Default weight applied to the 5W alignment boost when enabled. */
export const DEFAULT_FIVE_W_WEIGHT = 0.05;
