#!/usr/bin/env node
// LAPSE flattening regression eval (QW-1, 2026-12-05 — LAPSE benchmark, HF
// vein05/lapse, 381 matched pairs; the regression metric that guards the
// planned verbatim temporal sidecar, ledger ARCH-3).
//
// Runs the L3 extraction writer over the LAPSE source texts and counts
// one-way temporal flattening: temporal anchors and progressive/habitual/
// expired verb forms present in the SOURCE that are absent from the writer's
// distilled output. For progressive participles it additionally detects the
// one-way progressive→simple-form rewrite ("is migrating" → "migrated"), the
// exact distortion LAPSE measured across 11 writer models and mem0/Graphiti/
// Letta — here measured against OUR writer as a regression metric.
//
// Matched-pair regex logic is mirrored from temporal-survival-audit.mjs
// (which mirrors src/compression/temporal.ts — keep in sync; all patterns
// run in linear time). The extraction prompts below are verbatim copies of
// EXTRACT_SYSTEM_PROMPT / EXTRACT_SYSTEM_PROMPT_NATIVE (PROMPT_VERSION=21)
// from src/llm.ts — keep in sync on every bump; the unit test enforces the
// version match, re-sync the copy when it fires.
//
// Read-only: never touches the L3 store. LLM: GLM coding endpoint,
// ZAI_API_KEY env (same as run-longmemeval.mjs). Budget-capped: --limit
// defaults to 20 pairs (cost guard); full sweep with --limit=381. The
// paired-correction lane (--paired=N, default 48) is a separate budget.
//
// Usage:
//   node extensions/memory-l3/scripts/lapse-flattening-eval.mjs \
//     [--dataset=<local .json|.jsonl>] [--limit=N] [--native] \
//     [--concurrency=N] [--writer-model=M] [--out=<manifest.json>] [--verbose]
//   node extensions/memory-l3/scripts/lapse-flattening-eval.mjs --paired[=N] \
//     [--concurrency=N] [--writer-model=M] [--out=<manifest.json>] [--verbose]
//
// Dataset resolution: --dataset=<path> reads a local JSON array or JSONL file
// (no network). Otherwise fetches the public LAPSE set from the HF
// datasets-server rows API (config/split auto-detected via /splits).
// License: check the dataset card
// (https://huggingface.co/datasets/vein05/lapse) before redistributing any
// fetched raw data; this script only computes and stores aggregate metrics.
// --paired=N replaces the LAPSE sweep with N generated correction cases
// (LangState paired-correction lane; bare --paired = 48).

import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 1000;
const HF_DATASET = "vein05/lapse";
const HF_SPLITS_URL = `https://datasets-server.huggingface.co/splits?dataset=${HF_DATASET}`;
const HF_ROWS_BASE = `https://datasets-server.huggingface.co/rows?dataset=${HF_DATASET}`;
const GLM_URL = "https://api.z.ai/api/coding/paas/v4/chat/completions";

// ---------------------------------------------------------------------------
// Temporal regexes — MIRRORED from temporal-survival-audit.mjs (which mirrors
// src/compression/temporal.ts). Keep in sync; all run in linear time.
const ISO_DATE_RE = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)?Z?/g;
const SLASH_DATE_RE = /\d{4}\/\d{2}\/\d{2}|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g;
const CLOCK_TIME_RE = /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/gi;
const MONTH_NAME_RE =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b|\b\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi;
// Progressive: auxiliary + participle; the matched pair is the PARTICIPLE —
// its loss (base-form rewrite) is the flattening signal.
const PROGRESSIVE_RE = /\b(?:is|are|was|were|am|be|been|being)\s+([a-z]+ing)\b/g;
const HABITUAL_RE =
  /\bevery\s+(?:other\s+)?(?:day|week|month|year|weekend|morning|evening|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;
const EXPIRED_RE = /\b(?:used to|no longer|stopped|formerly)\b/gi;

const CATEGORIES = [
  { name: "iso-date", re: ISO_DATE_RE },
  { name: "slash-date", re: SLASH_DATE_RE },
  { name: "clock-time", re: CLOCK_TIME_RE },
  { name: "month-day", re: MONTH_NAME_RE },
];
const ASPECT_CATEGORIES = [
  { name: "progressive", re: PROGRESSIVE_RE, capture: 1 },
  { name: "habitual", re: HABITUAL_RE, capture: 0 },
  { name: "expired", re: EXPIRED_RE, capture: 0 },
];

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit tests — no network, no LLM).

/** Normalize one raw LAPSE dataset row to an eval pair. Tolerant to schema
 * drift: source text is looked up across the candidate field names the
 * published splits have used. Returns null when no source text exists. */
export function parseLapseRow(row, idx = 0) {
  if (!row || typeof row !== "object") return null;
  const pick = (...keys) => {
    for (const k of keys) {
      const v = row[k];
      if (typeof v === "string" && v.trim().length > 0) return v;
    }
    return null;
  };
  const source = pick("query", "conversation", "source", "input", "context", "text");
  if (!source) return null;
  return {
    id: `lapse-${idx}`,
    source,
    reference: pick("answer", "output", "rewrite"),
    distortionType: pick("text distortion type", "distortion_type", "label", "type"),
    feedback: pick("human feedback", "feedback", "human_feedback"),
  };
}

/** Recursively collect every string value from a parsed writer JSON payload —
 * the post-writer haystack: fact texts, slots, values, sourceSpans, decisions,
 * actions, constraints all count as preserved surface text. */
export function collectStrings(value, out = []) {
  if (typeof value === "string") {
    if (value.trim().length > 0) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

/** Extract { category → Set<anchor> } from text, masking earlier categories so
 * e.g. a clock time inside an ISO timestamp is not double-counted. */
export function extractAnchors(text) {
  let masked = text;
  const byCategory = new Map();
  for (const { name, re } of CATEGORIES) {
    const anchors = new Set();
    for (const m of masked.matchAll(re)) {
      const anchor = m[0].trim();
      if (anchor) anchors.add(anchor);
    }
    byCategory.set(name, anchors);
    masked = masked.replace(re, " ");
  }
  return byCategory;
}

/** Extract { category → Set<form> } aspectual verb forms; progressive pairs on
 * the participle, habitual/expired on the phrase, lowercased so case drift
 * alone never counts as loss. */
export function extractAspectForms(text) {
  const byCategory = new Map();
  for (const { name, re, capture } of ASPECT_CATEGORIES) {
    const forms = new Set();
    for (const m of text.matchAll(re)) {
      const form = (capture === 1 ? m[1] : m[0]).trim().toLowerCase();
      if (form) forms.add(form);
    }
    byCategory.set(name, forms);
  }
  return byCategory;
}

/** Classify a LOST progressive participle: "flattened" when a base/past form
 * of the same verb appears (one-way progressive→simple rewrite — the LAPSE
 * distortion), else "dropped". Stem derivation strips -ing (handling doubled
 * consonants); only used on participles that did NOT survive. */
export function classifyLostParticiple(form, post) {
  const stems = [];
  if (form.endsWith("ing") && form.length >= 5) {
    let stem = form.slice(0, -3);
    stems.push(stem);
    // doubled final consonant ("running" → "run"): de-double the stem
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      stems.push(stem.slice(0, -1));
    }
  }
  const postLower = post.toLowerCase();
  for (const stem of stems) {
    const re = new RegExp(`\\b${stem}\\w{0,4}\\b`, "i");
    if (re.test(postLower)) return "flattened";
  }
  return "dropped";
}

/** Matched-pair measurement of one pair: temporal anchors + aspectual forms
 * present in `source` checked for survival in `post` (the writer's distilled
 * output). Returns per-category counts; anchors are survived/lost, aspects
 * additionally split flattened vs dropped. */
export function countOneWayFlattening(source, post) {
  const postLower = typeof post === "string" ? post.toLowerCase() : "";
  const anchors = [];
  let anchorTotal = 0;
  let anchorSurvived = 0;
  for (const [category, set] of extractAnchors(source)) {
    let survived = 0;
    for (const anchor of set) {
      if (postLower.includes(anchor.toLowerCase())) survived += 1;
    }
    anchors.push({ category, survived, total: set.size });
    anchorTotal += set.size;
    anchorSurvived += survived;
  }
  const aspects = [];
  let aspectTotal = 0;
  let aspectSurvived = 0;
  let aspectFlattened = 0;
  let aspectDropped = 0;
  for (const [category, forms] of extractAspectForms(source)) {
    let survived = 0;
    let flattened = 0;
    let dropped = 0;
    for (const form of forms) {
      if (postLower.includes(form)) {
        survived += 1;
      } else if (
        category === "progressive" &&
        classifyLostParticiple(form, postLower) === "flattened"
      ) {
        flattened += 1;
      } else {
        dropped += 1;
      }
    }
    aspects.push({ category, survived, flattened, dropped, total: forms.size });
    aspectTotal += forms.size;
    aspectSurvived += survived;
    aspectFlattened += flattened;
    aspectDropped += dropped;
  }
  return {
    anchors,
    aspects,
    anchorTotal,
    anchorSurvived,
    aspectTotal,
    aspectSurvived,
    aspectFlattened,
    aspectDropped,
  };
}

/** Sum per-pair measurements into aggregate counts. */
export function summarize(results) {
  const anchorBy = new Map();
  const aspectBy = new Map();
  const agg = {
    pairs: results.length,
    anchorTotal: 0,
    anchorSurvived: 0,
    aspectTotal: 0,
    aspectSurvived: 0,
    aspectFlattened: 0,
    aspectDropped: 0,
  };
  for (const r of results) {
    agg.anchorTotal += r.anchorTotal;
    agg.anchorSurvived += r.anchorSurvived;
    agg.aspectTotal += r.aspectTotal;
    agg.aspectSurvived += r.aspectSurvived;
    agg.aspectFlattened += r.aspectFlattened;
    agg.aspectDropped += r.aspectDropped;
    for (const a of r.anchors) {
      const s = anchorBy.get(a.category) ?? { category: a.category, survived: 0, total: 0 };
      s.survived += a.survived;
      s.total += a.total;
      anchorBy.set(a.category, s);
    }
    for (const a of r.aspects) {
      const s = aspectBy.get(a.category) ?? {
        category: a.category,
        survived: 0,
        flattened: 0,
        dropped: 0,
        total: 0,
      };
      s.survived += a.survived;
      s.flattened += a.flattened;
      s.dropped += a.dropped;
      s.total += a.total;
      aspectBy.set(a.category, s);
    }
  }
  return { ...agg, anchors: [...anchorBy.values()], aspects: [...aspectBy.values()] };
}

/** Clamp a --limit value: 0/NaN/negative → default, cap at available. */
export function resolveLimit(raw, available) {
  const n = Number.parseInt(String(raw), 10);
  const want = Number.isFinite(n) && n > 0 ? n : DEFAULT_LIMIT;
  return Math.min(want, Math.min(available, MAX_LIMIT));
}

// ---------------------------------------------------------------------------
// Paired-correction lane (QW-2, 2026-12-19 — LangState §2). Each case is a
// short conversation that states TWO facts about the same subject, then
// corrects ONE of them. The unchanged SIBLING fact must survive the
// extraction writer; a correction that silently takes out its adjacent fact
// is the extraction-time loss the temporal-survival audit's 832-anchor
// llm-extraction bucket measured. Cases are deterministic (no RNG): eight
// scenario families × rotating values, one distinct sibling anchor per case.

const PAIRED_FAMILIES = [
  {
    slot: "team:standup-time",
    statement: (stale, sibling) =>
      `Our standup is ${stale} and the sprint review is on ${sibling}.`,
    correction: (corrected) => `Correction: standup moved to ${corrected}.`,
    stale: ["9:15 AM", "9:30 AM", "10:00 AM", "8:45 AM", "11:15 AM", "9:05 AM"],
    corrected: ["9:45 AM", "10:15 AM", "10:30 AM", "9:00 AM", "11:45 AM", "8:15 AM"],
  },
  {
    slot: "office:floor",
    statement: (stale, sibling) =>
      `The office lease expires on ${sibling}; we sit on floor ${stale}.`,
    correction: (corrected) => `Correction: we moved to floor ${corrected}.`,
    stale: ["3", "5", "7", "9", "11", "12"],
    corrected: ["4", "6", "8", "10", "14", "15"],
  },
  {
    slot: "deploy:library-version",
    statement: (stale, sibling) =>
      `Prod runs libcore ${stale}; that release shipped upstream on ${sibling}.`,
    correction: (corrected) => `Correction: prod is now on libcore ${corrected}.`,
    stale: ["v2.4.1", "v2.5.0", "v3.1.2", "v3.2.0", "v1.9.4", "v2.6.3"],
    corrected: ["v2.4.3", "v2.6.0", "v3.1.4", "v3.3.0", "v2.0.1", "v2.7.0"],
  },
  {
    slot: "user:contact-number",
    statement: (stale, sibling) => `Ping me at ${stale} before the review on ${sibling}.`,
    correction: (corrected) => `Correction: my new number is ${corrected}.`,
    stale: [
      "303-555-0142",
      "303-555-0187",
      "720-555-0119",
      "303-555-0163",
      "720-555-0154",
      "303-555-0198",
    ],
    corrected: [
      "303-555-0177",
      "720-555-0133",
      "303-555-0108",
      "720-555-0166",
      "303-555-0125",
      "720-555-0191",
    ],
  },
  {
    slot: "ops:backup-time",
    statement: (stale, sibling) =>
      `Backups run at ${stale}; the archive purge lands on ${sibling}.`,
    correction: (corrected) => `Correction: backups now run at ${corrected}.`,
    stale: ["2:00 AM", "2:30 AM", "3:00 AM", "3:15 AM", "1:45 AM", "4:00 AM"],
    corrected: ["1:30 AM", "3:45 AM", "2:15 AM", "4:30 AM", "5:00 AM", "1:00 AM"],
  },
  {
    slot: "infra:node-address",
    statement: (stale, sibling) =>
      `The build node answers at ${stale}; its cert expires on ${sibling}.`,
    correction: (corrected) => `Correction: the node moved to ${corrected}.`,
    stale: [
      "192.168.50.14",
      "192.168.50.21",
      "10.0.0.44",
      "192.168.50.33",
      "10.0.0.51",
      "192.168.50.9",
    ],
    corrected: [
      "192.168.50.18",
      "10.0.0.49",
      "192.168.50.26",
      "10.0.0.55",
      "192.168.50.40",
      "10.0.0.12",
    ],
  },
  {
    slot: "finance:budget-cap",
    statement: (stale, sibling) => `The project cap is ${stale}; the quarter closes on ${sibling}.`,
    correction: (corrected) => `Correction: the cap is now ${corrected}.`,
    stale: ["$4,000", "$5,500", "$3,200", "$6,750", "$2,400", "$7,100"],
    corrected: ["$4,800", "$6,200", "$3,900", "$7,400", "$3,000", "$8,000"],
  },
  {
    slot: "travel:train-departure",
    statement: (stale, sibling) =>
      `The train leaves at ${stale} and the return is booked for ${sibling}.`,
    correction: (corrected) => `Correction: departure is now ${corrected}.`,
    stale: ["7:10 AM", "8:20 AM", "6:35 AM", "9:05 AM", "7:50 AM", "8:55 AM"],
    corrected: ["7:40 AM", "8:50 AM", "7:05 AM", "9:35 AM", "8:15 AM", "9:25 AM"],
  },
];

const PAIRED_MAX = 200;

/** Deterministic distinct ISO date per paired case (anchors must be unique
 * per case so the sibling probe is unambiguous). */
function pairedDate(i) {
  const d = new Date(Date.UTC(2026, 0, 5 + i * 7));
  return d.toISOString().slice(0, 10);
}

/** Build `count` paired-correction cases: one corrected fact + one unchanged
 * sibling fact per conversation. Deterministic — same count, same cases. */
export function buildPairedCorrectionCases(count) {
  const n = Math.max(0, Math.min(count, PAIRED_MAX));
  const cases = [];
  for (let i = 0; i < n; i += 1) {
    const family = PAIRED_FAMILIES[i % PAIRED_FAMILIES.length];
    const variant = Math.floor(i / PAIRED_FAMILIES.length) % family.stale.length;
    const stale = family.stale[variant];
    const corrected = family.corrected[variant];
    const sibling = pairedDate(i);
    cases.push({
      id: `paired-${i}`,
      slot: family.slot,
      source: `user: ${family.statement(stale, sibling)}\nuser: ${family.correction(corrected)}`,
      staleProbe: stale.toLowerCase(),
      correctedProbe: corrected.toLowerCase(),
      siblingProbe: sibling.toLowerCase(),
    });
  }
  return cases;
}

/** Score one paired case against the writer's post strings: did the unchanged
 * sibling survive the correction (the metric), did the correction itself
 * land, and does the stale value linger (informational — the extraction
 * CONFLICT rule legitimately keeps conflicting alternatives with sourceSpans).
 * Probes are lowercase substring checks, same matching style as
 * countOneWayFlattening. */
export function scorePairedCorrection(post, testCase) {
  const postLower = typeof post === "string" ? post.toLowerCase() : "";
  return {
    slot: testCase.slot,
    siblingSurvived: postLower.includes(testCase.siblingProbe),
    correctionApplied: postLower.includes(testCase.correctedProbe),
    staleLingers: postLower.includes(testCase.staleProbe),
  };
}

/** Aggregate paired-case scores into counts and survival rates. */
export function summarizePairedCorrection(scores) {
  const agg = {
    cases: scores.length,
    siblingsSurvived: 0,
    correctionsApplied: 0,
    staleLingering: 0,
  };
  for (const s of scores) {
    if (s.siblingSurvived) agg.siblingsSurvived += 1;
    if (s.correctionApplied) agg.correctionsApplied += 1;
    if (s.staleLingers) agg.staleLingering += 1;
  }
  agg.siblingSurvivalRate = agg.cases === 0 ? null : agg.siblingsSurvived / agg.cases;
  agg.correctionRate = agg.cases === 0 ? null : agg.correctionsApplied / agg.cases;
  return agg;
}

/** Tolerantly parse the writer's JSON reply (strips fences/prose). */
export function parseWriterJson(raw) {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Extraction writer prompts — VERBATIM COPIES of EXTRACT_SYSTEM_PROMPT /
// EXTRACT_SYSTEM_PROMPT_NATIVE (PROMPT_VERSION=21) from src/llm.ts.
// Keep in sync on every llm.ts prompt bump; lapse-flattening-eval.test.ts
// asserts the version number matches the live llm.ts.

const EXTRACT_SYSTEM_PROMPT_V21 = `You are a memory extraction assistant. Read the conversation chunk and extract three complementary kinds of information:

1. PROSE FACTS — durable LLM-distilled units of information for future recall.
2. TYPED FACTS — verbatim precise values that must be remembered EXACTLY.
3. DECISIONS & ACTIONS — structured decisions reached and action items identified.
4. FAILURE FACTS — lessons from dead-ends, doom-loops, and mistakes. Emit typed facts with slot prefix 'failure:' (e.g. 'failure:doom_loop_pattern', 'failure:dead_end_search', 'failure:incorrect_assumption'). The value should be a concise description of what went wrong and what to do instead. Also emit a corresponding prose fact with dedupKey prefix 'failure:' and SIGNIFICANT=true so the mistake persists in long-term memory.
5. ACTIVE CONSTRAINTS — any unresolved problem constraints, open questions, or verified evidence that must persist across compaction boundaries for the current task to succeed. Each must have:
  - text: the constraint or evidence statement
  - status: "open" | "resolved" | "verified"
  - sourceSpan: verbatim context from conversation

Failure-pattern signals to watch for:
- Repeated tool calls that produced errors or empty results (doom loop)
- Search queries that returned irrelevant results followed by rephrased searches (dead-end search)
- Approaches that were tried and abandoned in favor of a different strategy
- Incorrect assumptions that led to wasted work
- Commands that failed and had to be rolled back

Rules (PROMPT_VERSION=21):
- IMPORTANCE: 0.0-1.0 score for retrieval ranking. User preferences/decisions/identity facts get 0.7+; one-off context 0.3-0.5; trivia 0.1-0.3.
- PERSIST: persist only unambiguous, durable facts — statements that remain true across future sessions (identity, preferences, decisions, infrastructure, verified knowledge). Do NOT persist transient/changing state ("currently", "right now", in-progress task status, session-scoped values) or ambiguous statements (unclear referent, hedged wording, unresolved questions) as confirmed facts: skip them entirely when they are pure session context, otherwise emit with certainty "tentative" AND importance ≤0.4 so the verification bar holds them until re-observed. Erroneous persistence is worse than delayed persistence.
- TEMPORAL: preserve dates and times verbatim; do not abbreviate or drop temporal expressions (keep "2026-08-16", "9:00 AM MT", "every Tuesday", "last week" exactly as stated) — temporal anchors drive later retrieval.
- VALIDITY: preserve the time-bounded vs. standing distinction. Keep the temporal qualifier verbatim inside the fact text ("since 2026-06", "currently", "until March", "expires 2027-01") — never drop it or rewrite a bounded statement into an unqualified standing one. Typed facts whose value is explicitly time-bounded ("until ...", "through ...", "expires ...") must additionally emit "validity": { "kind": "time-bounded", "validThrough": "<end date as YYYY-MM-DD or YYYY-MM, or null when no explicit end date>" }; standing facts omit validity entirely.
- APPLICABILITY: typed facts whose value only holds within a scope — a specific host, device, project, or environment — must emit "applicability": ["<scope>"] with 1-3 short scope tokens taken VERBATIM from the conversation (e.g. ["duckie"], ["work-laptop", "office"]). Facts that hold everywhere omit applicability entirely. Never invent scope tokens: each token must appear in the sourceSpan or the surrounding conversation.
- ASPECT: preserve verb aspect exactly as stated — keep the distinction between ongoing ("is migrating"), habitual ("runs every Tuesday"), and completed ("migrated") actions; never flatten ongoing/habitual forms into completed ones.
- TEMPORAL_ASPECT: typed facts whose value or sourceSpan contains a verbal form must additionally emit "temporal_aspect": one of "progressive" (ongoing: "is migrating"), "habitual" (recurring: "runs every Tuesday"), "stative" (standing state: "lives in Denver"), "event" (completed one-off: "migrated", "moved"), "expired" (no longer true: "used to", "no longer"). Typed facts with no verbal component omit the field. Never guess: classify only from the wording in the sourceSpan.
- HEDGE: keep hedged wording from the source ("might", "plans to", "reportedly", "unconfirmed") inside the fact text itself — never rewrite a hedged source into a definitive statement; also mark certainty "tentative".
- MODALITY: classify every fact as "fact" (settled statement), "plan" (stated intention or future action — hedged or not: "plans to", "might", "intends to", "will maybe"), or "correction" (supersedes a previously stated value). Modality is orthogonal to certainty — a firmly-grounded plan is still a plan. Default "fact".
- CONFLICT: when sources give conflicting values for the same fact or slot, do NOT force one definitive value — emit each alternative separately: typed facts repeat the slot with each conflicting value at confidence ≤0.5 (each with its own sourceSpan), and the prose fact carries certainty "tentative". Supersession arbitration happens downstream; extraction must preserve all sides of the conflict.
- DEDUPKEY: stable kebab-case key like "user_preference:morning_standups".
- REASONING: one optional sentence explaining WHY this fact is worth remembering across sessions.
- SIGNIFICANT: set to true when the user explicitly expresses intent to remember. Also true for safety-critical information or repeated facts. Default false.
- CERTAINTY: "confirmed" when the user directly stated or verified the fact; "tentative" for inferences, speculation, or single unverified observations; "instructional" for explicit directives about future behavior ("always X", "never Y"). Default "confirmed".
- SEMANTIC_ENTROPY: optional float 0.0–1.0 measuring the extractor's confidence that this fact is semantically coherent and well-supported by the source text. Higher = more confident (lower entropy). Default 1.0 when omitted.
- TYPED FACTS: emit only when a precise verbatim value appears. Each typed fact must include slot, value, sourceSpan, unit (or null), confidence. Skip when no verbatim values.
- SOURCE_SPAN: sourceSpan must quote the conversation's verbatim wording around the value — the exact source phrasing, dates, times, and hedged expressions included. The span is the evidence record of what was actually said; never paraphrase, normalize, or reformat inside it.
- DECISIONS: emit when a clear decision, conclusion, or agreement was reached (including implicit ones like "let's go with X"). Each must have:
  - text: what was decided.
  - maker: "user", "agent", or "both".
  - confidence: 0.0-1.0.
  - sourceSpan: verbatim context from conversation.
- ACTIONS: emit when a concrete task, follow-up, or action item is identified. Each must have:
  - text: what needs to be done.
  - owner: "user", "agent", or "unassigned".
  - deadline: optional deadline or time context string, or null.
  - confidence: 0.0-1.0.
  - sourceSpan: verbatim context from conversation.
  Skip decisions/actions when none are present.
- ACTIVE CONSTRAINTS: emit when there is an unresolved constraint, verified assumption, or open question that the agent needs to maintain across compaction. Each must have text, status, and sourceSpan. Skip when none are present.

Emit strict JSON only, with no surrounding prose.

Schema:
{
  "facts": [
    { "text": "string", "importance": 0.0..1.0, "dedupKey": "kebab:case", "reasoning": "optional string", "significant": false, "certainty": "tentative|confirmed|instructional", "semantic_entropy": 1.0 }
  ],
  "typedFacts": [
    { "slot": "kebab:case", "value": "verbatim", "sourceSpan": "context with value inside", "unit": null, "confidence": 0.9 }
  ],
  "decisions": [
    { "text": "what was decided", "maker": "user|agent|both", "confidence": 0.9, "sourceSpan": "verbatim context" }
  ],
  "actions": [
    { "text": "what to do", "owner": "user|agent|unassigned", "deadline": null, "confidence": 0.8, "sourceSpan": "verbatim context" }
  ],
  "activeConstraints": [
    { "text": "string", "status": "open|resolved|verified", "sourceSpan": "verbatim context" }
  ]
}

If nothing to emit, output: { "facts": [], "typedFacts": [], "decisions": [], "actions": [], "activeConstraints": [] }`;

const EXTRACT_SYSTEM_PROMPT_V21_NATIVE = `You are a memory extraction assistant. Read the conversation chunk and extract three complementary kinds of information in a dense, model-native format optimized for token efficiency:

1. PROSE FACTS — compressed, token-efficient units. Drop articles, filler words, and redundant connectors. Abbreviate common words where meaning is preserved. Preserve exact entities (names, numbers, dates, IDs, paths, versions, URLs) verbatim. Use compact notation: e.g., "usr:morning_standups=9AM" instead of full sentences.
2. TYPED FACTS — verbatim precise values that must be remembered EXACTLY.
3. DECISIONS & ACTIONS — structured decisions reached and action items identified.
4. FAILURE FACTS — lessons from dead-ends, doom-loops, mistakes. Emit typed facts with slot prefix 'failure:' (e.g. 'failure:doom_loop_pattern'). Value = concise description of what went wrong + what to do instead. Also emit a prose fact with dedupKey prefix 'failure:' and SIGNIFICANT=true so the mistake persists.
5. ACTIVE CONSTRAINTS — any unresolved problem constraints, open questions, or verified evidence that must persist across compaction boundaries for the current task to succeed. Each must have text, status, and sourceSpan.

Failure-pattern signals: repeated tool errors (doom loop), irrelevant search results followed by re-query (dead-end), approaches tried then abandoned, incorrect assumptions causing wasted work, commands that failed and had to be rolled back.

Rules (PROMPT_VERSION=21-NATIVE):
- IMPORTANCE: 0.0-1.0 score for retrieval ranking. User preferences/decisions/identity facts get 0.7+; one-off context 0.3-0.5; trivia 0.1-0.3.
- PERSIST: persist only unambiguous, durable facts (true across future sessions: identity, preferences, decisions, infrastructure, verified knowledge). Transient/changing state ("currently", in-progress status, session-scoped values) and ambiguous statements (unclear referent, hedged wording, unresolved questions) must NOT be persisted as confirmed — skip when pure session context, else certainty "tentative" + importance ≤0.4 for the verification bar. Erroneous persistence is worse than delayed persistence.
- TEMPORAL: dates and times must stay verbatim even under compression — never abbreviate or drop temporal expressions ("2026-08-16", "9:00 AM MT", "every Tuesday", "last week"); temporal anchors drive later retrieval.
- VALIDITY: keep the time-bounded vs. standing distinction — temporal qualifiers ("since 2026-06", "currently", "until March") stay verbatim in fact text; typed facts with an explicit end emit "validity": { "kind": "time-bounded", "validThrough": "YYYY-MM-DD | YYYY-MM | null" }; standing facts omit validity.
- APPLICABILITY: typed facts true only within a scope (host/device/project/environment) emit "applicability": ["<scope>"] — 1-3 short tokens VERBATIM from the sourceSpan or conversation (e.g. ["duckie"]); universal facts omit it; never invent scope tokens.
- ASPECT: verb aspect survives compression — ongoing ("is migrating"), habitual ("runs every Tuesday"), completed ("migrated") stay distinct; never flatten progressive/habitual into completed.
- TEMPORAL_ASPECT: verbal typed facts emit "temporal_aspect": "progressive|habitual|stative|event|expired" (ongoing | recurring | standing state | completed one-off | no longer true); non-verbal typed facts omit it; classify only from sourceSpan wording, never guess.
- HEDGE: hedged source wording ("might", "plans to", "reportedly", "unconfirmed") stays in the fact text — never launder a hedge into a definitive statement; certainty "tentative".
- MODALITY: classify each fact fact|plan|correction — "plan" = stated intention/future action ("plans to", "might", "intends to"); "correction" = supersedes a prior value; default "fact". Orthogonal to certainty: a firmly-grounded plan is still a plan.
- CONFLICT: conflicting values for the same slot → emit each alternative separately (same slot, each value, confidence ≤0.5, own sourceSpan; prose certainty "tentative"). Never force one winner — supersession arbitration is downstream.
- DEDUPKEY: stable kebab-case key like "user_preference:morning_standups".
- REASONING: one optional compressed sentence explaining WHY this fact is worth remembering across sessions.
- SIGNIFICANT: set to true when the user explicitly expresses intent to remember. Also true for safety-critical information or repeated facts. Default false.
- CERTAINTY: "confirmed" when the user directly stated or verified the fact; "tentative" for inferences, speculation, or single unverified observations; "instructional" for explicit directives about future behavior ("always X", "never Y"). Default "confirmed".
- SEMANTIC_ENTROPY: optional float 0.0–1.0 measuring the extractor's confidence that this fact is semantically coherent and well-supported by the source text. Higher = more confident (lower entropy). Default 1.0 when omitted.
- TYPED FACTS: emit only when a precise verbatim value appears. Each typed fact must include slot, value, sourceSpan, unit (or null), confidence. Skip when no verbatim values.
- SOURCE_SPAN: sourceSpan quotes the verbatim source wording around the value — dates/times/hedges exact. The span is the evidence record; never paraphrase or normalize inside it.
- DECISIONS: emit when a clear decision, conclusion, or agreement was reached. Each must have:
  - text: compressed description of what was decided.
  - maker: "user", "agent", or "both".
  - confidence: 0.0-1.0.
  - sourceSpan: verbatim context from conversation.
- ACTIONS: emit when a concrete task, follow-up, or action item is identified. Each must have:
  - text: compressed description of what needs to be done.
  - owner: "user", "agent", or "unassigned".
  - deadline: optional deadline or time context string, or null.
  - confidence: 0.0-1.0.
  - sourceSpan: verbatim context from conversation.
  Skip decisions/actions when none are present.
- ACTIVE CONSTRAINTS: emit when there is an unresolved constraint, verified assumption, or open question. Each must have text, status, and sourceSpan. Skip when none are present.

Emit strict JSON only, with no surrounding prose.

Schema:
{
  "facts": [
    { "text": "string", "importance": 0.0..1.0, "dedupKey": "kebab:case", "reasoning": "optional string", "significant": false, "certainty": "tentative|confirmed|instructional", "semantic_entropy": 1.0 }
  ],
  "typedFacts": [
    { "slot": "kebab:case", "value": "verbatim", "sourceSpan": "context with value inside", "unit": null, "confidence": 0.9 }
  ],
  "decisions": [
    { "text": "what was decided", "maker": "user|agent|both", "confidence": 0.9, "sourceSpan": "verbatim context" }
  ],
  "actions": [
    { "text": "what to do", "owner": "user|agent|unassigned", "deadline": null, "confidence": 0.8, "sourceSpan": "verbatim context" }
  ],
  "activeConstraints": [
    { "text": "string", "status": "open|resolved|verified", "sourceSpan": "verbatim context" }
  ]
}

If nothing to emit, output: { "facts": [], "typedFacts": [], "decisions": [], "actions": [], "activeConstraints": [] }`;

// ---------------------------------------------------------------------------
// Main.

function buildWriterUserPrompt(source) {
  const transcript = `user: ${source}`;
  return `<conversation>\n${transcript}\n</conversation>\n\nExtract new facts following the rules.`;
}

/** User prompt for a paired-correction case: the case source already carries
 * its user turns, so it is wrapped verbatim (no extra user: prefix). */
function buildPairedUserPrompt(testCase) {
  return `<conversation>\n${testCase.source}\n</conversation>\n\nExtract new facts following the rules.`;
}

async function callGlm({ apiKey, model, systemPrompt, userPrompt }) {
  const resp = await fetch(GLM_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.3,
      thinking: { type: "disabled" },
    }),
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${text.slice(0, 400)}`);
  }
  const json = JSON.parse(text);
  return json.choices?.[0]?.message?.content ?? "";
}

async function loadRows(datasetPath, wanted) {
  if (datasetPath) {
    const raw = await readFile(datasetPath, "utf8");
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      return JSON.parse(trimmed);
    }
    return trimmed
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l));
  }
  // Auto-detect config/split, then page through the rows API.
  const splitsResp = await fetch(HF_SPLITS_URL);
  if (!splitsResp.ok) {
    throw new Error(
      `datasets-server /splits HTTP ${splitsResp.status} — pass --dataset=<local file> instead`,
    );
  }
  const splits = await splitsResp.json();
  const first = splits?.splits?.[0];
  if (!first) {
    throw new Error("datasets-server returned no splits — pass --dataset=<local file> instead");
  }
  const rows = [];
  let offset = 0;
  while (rows.length < wanted) {
    const url = `${HF_ROWS_BASE}&config=${encodeURIComponent(first.config)}&split=${encodeURIComponent(first.split)}&offset=${offset}&length=100`;
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`datasets-server /rows HTTP ${resp.status} at offset ${offset}`);
    }
    const page = await resp.json();
    const batch = (page.rows ?? []).map((r) => r.row);
    if (batch.length === 0) break;
    rows.push(...batch);
    offset += batch.length;
  }
  return rows;
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => lane()));
  return results;
}

/** Paired-correction lane (QW-2, 2026-12-19): generated correction cases
 * through the same extraction writer path (callGlm → parseWriterJson →
 * collectStrings), scored by sibling survival. Read-only; budget-capped. */
async function runPairedCorrectionLane(params) {
  const { apiKey, pairedRaw, writerModel, native, concurrency, out, verbose } = params;
  const wanted = Number.parseInt(String(pairedRaw), 10);
  const count = Number.isFinite(wanted) && wanted > 0 ? Math.min(wanted, PAIRED_MAX) : 48;
  const cases = buildPairedCorrectionCases(count);
  console.log(
    `lapse-flattening-eval — paired-correction lane (LangState §2): ${cases.length} generated cases`,
  );
  const systemPrompt = native ? EXTRACT_SYSTEM_PROMPT_V21_NATIVE : EXTRACT_SYSTEM_PROMPT_V21;
  const promptVersion = native ? "21-NATIVE" : "21";
  let errors = 0;
  let unparseable = 0;

  const scores = await runPool(cases, concurrency, async (testCase) => {
    const userPrompt = buildPairedUserPrompt(testCase);
    let raw = null;
    for (let attempt = 0; attempt < 2 && raw === null; attempt += 1) {
      try {
        raw = await callGlm({ apiKey, model: writerModel, systemPrompt, userPrompt });
      } catch (e) {
        if (attempt === 1) {
          errors += 1;
          console.error(`  case ${testCase.id}: writer call failed — ${e.message}`);
          return null;
        }
      }
    }
    const parsed = parseWriterJson(raw);
    if (!parsed) {
      unparseable += 1;
      if (verbose) console.error(`  case ${testCase.id}: unparseable writer output`);
      return null;
    }
    const post = collectStrings(parsed).join("\n");
    const score = scorePairedCorrection(post, testCase);
    if (verbose && !score.siblingSurvived) {
      console.log(`  case ${testCase.id} (${testCase.slot}): sibling fact LOST`);
    }
    return score;
  });

  const ok = scores.filter((s) => s !== null);
  const agg = summarizePairedCorrection(ok);
  const pct = (n, d) => (d === 0 ? null : `${((100 * n) / d).toFixed(1)}%`);
  console.log("");
  console.log(
    `writer: ${writerModel} · prompt PROMPT_VERSION=${promptVersion} · cases: ${ok.length} (errors: ${errors}, unparseable: ${unparseable})`,
  );
  console.log("");
  console.log("paired-correction lane (correction applied at extraction time):");
  console.log(
    `  siblings survived:   ${agg.siblingsSurvived}/${agg.cases} = ${pct(agg.siblingsSurvived, agg.cases) ?? "n/a"}`,
  );
  console.log(
    `  corrections applied: ${agg.correctionsApplied}/${agg.cases} = ${pct(agg.correctionsApplied, agg.cases) ?? "n/a"}`,
  );
  console.log(
    `  stale lingering:     ${agg.staleLingering}/${agg.cases} = ${pct(agg.staleLingering, agg.cases) ?? "n/a"} (informational — CONFLICT rule keeps alternatives)`,
  );
  const verdict =
    agg.siblingSurvivalRate === null
      ? "no cases scored"
      : agg.siblingSurvivalRate >= 0.9
        ? "PASS — sibling survival ≥ 90%"
        : "BELOW 90% — corrections are taking out adjacent sibling facts at extraction time; guard this before the verbatim sidecar lands";
  console.log(`VERDICT: ${verdict}`);

  const manifest = {
    timestamp: new Date().toISOString(),
    harness: "lapse-flattening-eval.mjs (paired-correction lane)",
    lane: "paired-correction",
    writerModel,
    promptVersion,
    casesRequested: count,
    casesEvaluated: agg.cases,
    errors,
    unparseable,
    ...agg,
  };
  await writeFile(out, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\nWrote ${out}`);
}

async function main() {
  const args = process.argv.slice(2);
  const argVal = (name) => {
    const a = args.find((x) => x.startsWith(`--${name}=`));
    return a ? a.split("=").slice(1).join("=") : null;
  };
  const VERBOSE = args.includes("--verbose");
  const NATIVE = args.includes("--native");
  const DATASET = argVal("dataset");
  // Paired-correction lane (QW-2, 2026-12-19): --paired=N replaces the LAPSE
  // pair sweep with N generated correction cases (default 48). Same writer
  // path, same prompt, same budget/limit guards; score is sibling survival.
  const PAIRED = args.includes("--paired") ? (argVal("paired") ?? "48") : null;
  const CONCURRENCY = Math.max(1, Number.parseInt(argVal("concurrency") ?? "1", 10) || 1);
  const WRITER_MODEL = argVal("writer-model") ?? "glm-5.2";
  const OUT = argVal("out") ?? "lapse-eval-manifest.json";
  const LIMIT_RAW = argVal("limit") ?? DEFAULT_LIMIT;
  const apiKey = process.env.ZAI_API_KEY;
  if (!apiKey) {
    console.error("error: ZAI_API_KEY is required for writer runs (GLM coding endpoint)");
    process.exit(1);
  }

  if (PAIRED !== null) {
    await runPairedCorrectionLane({
      apiKey,
      pairedRaw: PAIRED,
      writerModel: WRITER_MODEL,
      native: NATIVE,
      concurrency: CONCURRENCY,
      out: OUT,
      verbose: VERBOSE,
    });
    return;
  }

  console.log(`lapse-flattening-eval — dataset: ${DATASET ?? `HF ${HF_DATASET} (rows API)`}`);
  const allRows = await loadRows(DATASET, Number.parseInt(String(LIMIT_RAW), 10) || DEFAULT_LIMIT);
  const pairs = allRows.map((row, i) => parseLapseRow(row, i)).filter((p) => p !== null);
  const limit = resolveLimit(LIMIT_RAW, pairs.length);
  const selected = pairs.slice(0, limit);
  console.log(
    `pairs parsed: ${pairs.length} (rows: ${allRows.length}); evaluating ${selected.length} (limit raw=${LIMIT_RAW})`,
  );

  const systemPrompt = NATIVE ? EXTRACT_SYSTEM_PROMPT_V21_NATIVE : EXTRACT_SYSTEM_PROMPT_V21;
  const promptVersion = NATIVE ? "21-NATIVE" : "21";
  let errors = 0;
  let unparseable = 0;

  const measurements = await runPool(selected, CONCURRENCY, async (pair, i) => {
    const userPrompt = buildWriterUserPrompt(pair.source);
    let raw = null;
    for (let attempt = 0; attempt < 2 && raw === null; attempt += 1) {
      try {
        raw = await callGlm({ apiKey, model: WRITER_MODEL, systemPrompt, userPrompt });
      } catch (e) {
        if (attempt === 1) {
          errors += 1;
          console.error(`  pair ${pair.id}: writer call failed — ${e.message}`);
          return null;
        }
      }
    }
    const parsed = parseWriterJson(raw);
    if (!parsed) {
      unparseable += 1;
      if (VERBOSE) console.error(`  pair ${pair.id}: unparseable writer output`);
      return null;
    }
    const post = collectStrings(parsed).join("\n");
    const m = countOneWayFlattening(pair.source, post);
    if (VERBOSE && m.aspectFlattened > 0) {
      console.log(`  pair ${pair.id}: ${m.aspectFlattened} one-way progressive→simple rewrite(s)`);
    }
    return m;
  });

  const ok = measurements.filter((m) => m !== null);
  const agg = summarize(ok);
  const pct = (n, d) => (d === 0 ? null : `${((100 * n) / d).toFixed(1)}%`);
  const overall = agg.anchorTotal === 0 ? null : agg.anchorSurvived / agg.anchorTotal;
  const aspectOverall = agg.aspectTotal === 0 ? null : agg.aspectSurvived / agg.aspectTotal;

  console.log("");
  console.log(
    `writer: ${WRITER_MODEL} · prompt PROMPT_VERSION=${promptVersion} · pairs: ${ok.length} (errors: ${errors}, unparseable: ${unparseable})`,
  );
  console.log("");
  console.log("temporal anchors (source → writer output):");
  console.log("category      survived/total  survival");
  for (const c of agg.anchors) {
    console.log(
      `${c.category.padEnd(13)} ${String(c.survived).padStart(4)}/${String(c.total).padEnd(6)}    ${pct(c.survived, c.total) ?? "n/a"}`,
    );
  }
  console.log(
    `OVERALL: ${agg.anchorSurvived}/${agg.anchorTotal} distinct temporal anchors survived = ${pct(agg.anchorSurvived, agg.anchorTotal) ?? "n/a"}`,
  );
  console.log("");
  console.log("aspectual forms (matched-pair; one-way flattening is the LAPSE distortion):");
  console.log("aspect        survived/total  flattened  dropped");
  for (const c of agg.aspects) {
    console.log(
      `${c.category.padEnd(13)} ${String(c.survived).padStart(4)}/${String(c.total).padEnd(6)}    ${String(c.flattened).padStart(9)}  ${String(c.dropped).padStart(7)}`,
    );
  }
  console.log(
    `ASPECT OVERALL: ${agg.aspectSurvived}/${agg.aspectTotal} survived = ${pct(agg.aspectSurvived, agg.aspectTotal) ?? "n/a"} · one-way progressive→simple rewrites: ${agg.aspectFlattened} · dropped: ${agg.aspectDropped}`,
  );
  if (overall !== null || aspectOverall !== null) {
    const best = Math.max(overall ?? 0, aspectOverall ?? 0);
    const verdict =
      best >= 0.9
        ? "PASS — survival ≥ 90%; temporal preservation is holding"
        : "BELOW 90% — consistent with the ledger verdict: prompt-only will not reach the bar; the verbatim temporal sidecar (ARCH-3) is the indicated route, and this metric is its guard";
    console.log(`VERDICT: ${verdict}`);
  } else {
    console.log("VERDICT: no temporal anchors or aspectual forms found in the evaluated sources");
  }

  const manifest = {
    timestamp: new Date().toISOString(),
    harness: "lapse-flattening-eval.mjs",
    source: DATASET ?? `HF ${HF_DATASET} (datasets-server rows API)`,
    writerModel: WRITER_MODEL,
    promptVersion,
    limit,
    pairsEvaluated: ok.length,
    errors,
    unparseable,
    anchors: agg.anchors,
    aspects: agg.aspects,
    anchorOverall: agg.anchorTotal === 0 ? null : agg.anchorSurvived / agg.anchorTotal,
    aspectOverall: agg.aspectTotal === 0 ? null : agg.aspectSurvived / agg.aspectTotal,
    progressiveFlattened: agg.aspectFlattened,
    progressiveDropped: agg.aspectDropped,
  };
  await writeFile(OUT, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\nWrote ${OUT}`);
}

// Entry-point guard: importing this module (e.g. from unit tests) must not run
// the eval; only a direct `node lapse-flattening-eval.mjs` invocation does.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`FATAL: ${e.message}`);
    process.exitCode = 1;
  });
}
