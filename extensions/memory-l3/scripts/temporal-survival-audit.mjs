#!/usr/bin/env node
// Temporal-expression survival audit (QW4, 2026-10-08 — Sleeping Agent,
// arXiv:2608.11775 measurement slice).
//
// QW-A extension (2026-10-11, LAPSE Finding 2 delta): also scores ASPECTUAL
// FLATTENING — matched-pair survival of progressive/habitual/expired verb
// forms pre→post compaction, alongside the timestamp-anchor table. The
// structured temporal_aspect field (PROMPT_VERSION=20) makes the distinction
// addressable; this metric verifies the wording actually survives.
//
// QW1 extension (2026-11-22, arXiv:2609.36457): ORDER FIDELITY — for anchor
// pairs that survive within the SAME post-chunk, compare relative order
// pre vs post compaction; report the inversion rate beside survival.
//
// QW3 extension (2026-11-22, Sleeping-Agent loss taxonomy): matched-pair
// survival of the detail classes most frequently lost under compression —
// quantities (with units), negation markers, entity–attribute bindings.
//
// QW2 extension (2026-11-24, Finding 1 residual): adds the paper's core
// measurements for the GIST-ABSTRACTION path, which the L1→L2 extraction
// slice could not see. (1) Pre/post EXPRESSION-COUNT check: occurrence-level
// counts of temporal expressions in the raw pre-compaction messages vs the
// distilled output — density loss, not just distinct-anchor survival.
// (2) L2-facts → merged/abstracted-output survival slice: the compaction
// operators (compaction.ts applyCategoryBudgetWithOperators — textual merge
// and LLM abstraction) mark their output facts with reasoning "merged:N" /
// "abstract:N"; this audit partitions the persisted L2 facts by those markers
// and scores temporal-anchor survival into each partition separately. The
// paper's claim is that abstraction is where temporal info dies — this is
// the slice that watches it. Pure helpers are exported (with a .d.mts
// companion) so temporal-survival-audit.test.ts can regression-lock them;
// the CLI body is guarded so importing the module does not run the audit.
//
// QW2 axis-drift extension (2026-11-14, Axis-LoRA diagnostic): for surviving
// L3 fact texts, embed original vs time-axis-perturbed copy (year+1, month
// swap, clock+1h) and report the cosine-drift distribution. Axis-blind
// embeddings barely move when dates swap — the retrieval-side root cause of
// temporal misses. Opt-in via --drift-sample=N (embedding calls cost API
// quota); read-only either way.
//
// QW-2 population filter (2026-12-15, Sleeping Agent v21 re-measure):
// --since=<ISO> audits only L2 chunks whose store row was created on/after
// that instant (epoch-ms compare against l3_l2_chunks.created_at). Chunk
// frontmatter carries no extraction PROMPT_VERSION, so row creation time is
// the only population selector available; --since=2026-12-07 isolates the
// chunks extracted under the v21 ANCHOR rule (shipped d505c75d12e) so the
// prompt-side fix can be measured on its own population. --limit applies to
// the filtered population.
//
// Read-only diagnostic: measures what fraction of explicit temporal anchors
// (ISO dates/timestamps, slash dates, clock times, month-day references) in
// PRE-compaction messages (`l1_archive/<chunkId>.jsonl`) survive into the
// POST-compaction L2 chunk (`l3_l2_chunks` frontmatter facts/typedFacts +
// body in `l3.sqlite`). The preservation prompt rule (EXTRACT_SYSTEM_PROMPT
// TEMPORAL clause, PROMPT_VERSION=18) and the deterministic counterpart
// (src/compression/temporal.ts) already ship — this script closes the loop
// with a recorded survival number.
//
// Usage:
//   node extensions/memory-l3/scripts/temporal-survival-audit.mjs \
//     [--root=<l3 dir>] [--limit=N] [--verbose] [--since=<ISO date>] \
//     [--drift-sample=N] [--embed-provider=<id>] [--embed-model=<name>]
//
// Root resolution: --root → <cwd>/.openclaw/l3 → ~/.openclaw/workspace/.openclaw/l3.
// Output: survival table (overall + per category) and, with --verbose, a
// per-chunk breakdown. Verdict line compares against the 90% bar. Never
// writes to the store; safe to run against a live gateway.

import { readFile, readdir } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
// QW2 (2026-11-14): axis-counterfactual embedding drift helpers (pure,
// side-effect-free module so tests import them directly).
import { cosine, perturbTimeAxis, summarizeDrift } from "./axis-drift.mjs";

// Temporal-anchor regexes — MIRRORED from src/compression/temporal.ts with
// the `g` flag added for extraction (keep in sync; all run in linear time).
const ISO_DATE_RE = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)?Z?/g;
const SLASH_DATE_RE = /\d{4}\/\d{2}\/\d{2}|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g;
const CLOCK_TIME_RE = /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/gi;
const MONTH_NAME_RE =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b|\b\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi;

// Aspectual verb-form regexes (QW-A, 2026-10-11 — LAPSE Finding 2 delta):
// matched-pair survival of progressive/habitual/expired wording pre→post,
// complementing the timestamp-anchor table above. Aspectual flattening
// ("is migrating" → "migrated") is invisible to timestamp regexes; these
// catch it. All patterns run in linear time (no nested quantifiers).
// Progressive: auxiliary + participle; the matched pair is the PARTICIPLE —
// its loss (base-form rewrite) is the flattening signal.
const PROGRESSIVE_RE = /\b(?:is|are|was|were|am|be|been|being)\s+([a-z]+ing)\b/g;
// Habitual recurrence markers; pair = the whole phrase ("every tuesday").
const HABITUAL_RE =
  /\bevery\s+(?:other\s+)?(?:day|week|month|year|weekend|morning|evening|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;
// Expired-state markers; pair = the marker itself ("used to", "no longer").
const EXPIRED_RE = /\b(?:used to|no longer|stopped|formerly)\b/gi;

// Loss-taxonomy regexes (QW3, 2026-11-22 — Sleeping-Agent loss taxonomy,
// arXiv:2608.11775): matched-pair survival of the three detail classes most
// frequently lost under compression. All patterns run in linear time (no
// nested quantifiers) and mirror src/compression/loss-taxonomy.ts.
// Quantities: number + unit (compact "250ms" or spaced "4 TB"), pair = the
// whole matched string. Trailing lookahead instead of \b — \b never holds
// after "%". Mirrors src/compression/loss-taxonomy.ts.
const QUANTITY_RE =
  /\b\d+(?:\.\d+)?\s*(?:tb|gb|mb|kb|b|km|mi|m|cm|ft|in|kg|g|ms|s|h|hr|hrs|min|days?|weeks?|months?|years?|usd|eur|gbp|dollars|cents|%|x)(?![a-z0-9])/gi;
// Negations: pair = the negation marker itself.
const NEGATION_RE =
  /\b(?:not|never|no longer|cannot|can't|don't|doesn't|didn't|won't|wouldn't|isn't|aren't|wasn't|weren't|hasn't|haven't|hadn't)\b/gi;
// Entity–attribute bindings: proper-noun possessor + attribute, pair = the
// whole phrase ("Huey's disk") — losing the binding reattaches the value.
const ENTITY_BINDING_RE = /\b[A-Z][A-Za-z0-9]*'s\s+[A-Za-z][a-zA-Z0-9-]+/g;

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

const LOSS_CATEGORIES = [
  { name: "quantity", re: QUANTITY_RE, capture: 0 },
  { name: "negation", re: NEGATION_RE, capture: 0 },
  { name: "entity-binding", re: ENTITY_BINDING_RE, capture: 0 },
];

/** Extract { category → Set<anchor> } from text. Later categories run on text
 * masked of earlier matches so e.g. the clock time inside an ISO timestamp is
 * not double-counted. */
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

/** Occurrence-level temporal-expression counts per category (QW2, 2026-11-24).
 * The Sleeping Agent paper's pre/post expression-count check: counts EVERY
 * occurrence (not distinct anchors) so dropping one of two mentions of the
 * same date reads as density loss even though the anchor "survives". Masking
 * order matches extractAnchors. */
export function countTemporalExpressions(text) {
  let masked = text;
  const perCategory = new Map();
  let total = 0;
  for (const { name, re } of CATEGORIES) {
    let count = 0;
    for (const _m of masked.matchAll(re)) {
      count += 1;
    }
    perCategory.set(name, count);
    total += count;
    masked = masked.replace(re, " ");
  }
  return { perCategory, total };
}

/** Extract { category → Set<form> } aspectual verb forms (QW-A).
 * Progressive pairs on the participle (capture 1); habitual/expired pair on
 * the whole match, lowercased so case drift alone never counts as loss. */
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

/** Extract { category → Set<form> } loss-taxonomy forms (QW3): quantities,
 * negation markers, and entity–attribute bindings. Whole-match pairs,
 * lowercased so case drift alone never counts as loss. Exported for tests. */
export function extractLossForms(text) {
  const byCategory = new Map();
  for (const { name, re } of LOSS_CATEGORIES) {
    const forms = new Set();
    for (const m of text.matchAll(re)) {
      const form = m[0].trim().toLowerCase();
      if (form) forms.add(form);
    }
    byCategory.set(name, forms);
  }
  return byCategory;
}

// QW1 (2026-11-22, arXiv:2609.36457): cap on anchors entering the pairwise
// order comparison — pairs grow O(n²) and pathological chunks (logs dumps
// full of clock times) would otherwise dominate the audit.
const MAX_ORDER_ANCHORS = 20;

/** Order fidelity (QW1): given the anchors that SURVIVED into the same
 * post-chunk, compare their relative order pre vs post. Returns the number
 * of comparable pairs and how many flipped. Cross-chunk ordering is
 * deliberately not measured (ambiguous — chunk merge order is not temporal
 * order); each chunk contributes only within-chunk pairs. */
export function countOrderInversions(anchors, preText, postText) {
  const positions = [];
  for (const anchor of anchors) {
    const preIdx = preText.indexOf(anchor);
    const postIdx = postText.indexOf(anchor);
    if (preIdx < 0 || postIdx < 0) continue; // not a surviving pair
    positions.push({ anchor, preIdx, postIdx });
  }
  positions.sort((a, b) => a.preIdx - b.preIdx);
  const bounded = positions.slice(0, MAX_ORDER_ANCHORS);
  let pairs = 0;
  let inversions = 0;
  for (let i = 0; i < bounded.length; i++) {
    for (let j = i + 1; j < bounded.length; j++) {
      pairs += 1;
      // Sorted by preIdx, so i precedes j pre-compaction; an inversion is
      // j surfacing BEFORE i post-compaction. Tied postIdx (one anchor a
      // substring of another at the same spot) counts as preserved.
      if (bounded[j].postIdx < bounded[i].postIdx) inversions += 1;
    }
  }
  return { pairs, inversions };
}

/** Flatten an l1-archive message record to plain text (role + content blocks). */
export function messageText(record) {
  const parts = [];
  if (typeof record?.role === "string") parts.push(record.role);
  const content = record?.content;
  if (typeof content === "string") {
    parts.push(content);
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (typeof block === "string") parts.push(block);
      else if (block && typeof block.text === "string") parts.push(block.text);
    }
  }
  return parts.join("\n");
}

/** Concatenate the distilled (post-compaction) content of an L2 chunk row:
 * prose fact texts + reasoning, typed slot/value/unit/sourceSpan, and body. */
export function postHaystack(frontmatterJson, body) {
  let fm;
  try {
    fm = JSON.parse(frontmatterJson);
  } catch {
    fm = {};
  }
  const parts = [typeof body === "string" ? body : ""];
  for (const fact of fm.facts ?? []) {
    if (typeof fact?.text === "string") parts.push(fact.text);
    if (typeof fact?.reasoning === "string") parts.push(fact.reasoning);
  }
  for (const typed of fm.typedFacts ?? []) {
    for (const key of ["slot", "value", "unit", "sourceSpan"]) {
      const v = typed?.[key];
      if (typeof v === "string") parts.push(v);
    }
  }
  return parts.join("\n");
}

/** Partition an L2 chunk's persisted prose facts by compaction-operator marker
 * (QW2, 2026-11-24). compaction.ts stamps textual-merge output with reasoning
 * "merged:N" and LLM-abstraction output with "abstract:N"; everything else is
 * a plain extracted fact. Returns joined text per partition so the audit can
 * score temporal-anchor survival into the abstraction path separately. */
export function partitionFactsByOperatorOutput(frontmatterJson) {
  let fm;
  try {
    fm = JSON.parse(frontmatterJson);
  } catch {
    fm = {};
  }
  const plain = [];
  const merged = [];
  const abstract = [];
  for (const fact of fm.facts ?? []) {
    const text = typeof fact?.text === "string" ? fact.text : "";
    const reasoning = typeof fact?.reasoning === "string" ? fact.reasoning : "";
    if (reasoning.startsWith("merged:")) {
      merged.push(text, reasoning);
    } else if (reasoning.startsWith("abstract:")) {
      abstract.push(text, reasoning);
    } else {
      plain.push(text, reasoning);
    }
  }
  return { plain: plain.join("\n"), merged: merged.join("\n"), abstract: abstract.join("\n") };
}

/** Population filter for --since (QW-2, 2026-12-15): keep only archive files
 * whose L2 chunk row was created at/after sinceMs (epoch ms). Chunk
 * frontmatter carries no extraction PROMPT_VERSION, so row creation time is
 * the population selector — e.g. --since=2026-12-07 isolates chunks extracted
 * under the v21 ANCHOR rule (shipped d505c75d12e). Files without a chunk row
 * are dropped (the unpaired counter never sees them). No-op when sinceMs is
 * not positive. Exported for tests. */
export function filterArchiveFilesBySince(archiveFiles, createdAtById, sinceMs) {
  if (!(sinceMs > 0)) return archiveFiles;
  return archiveFiles.filter((f) => {
    const created = createdAtById.get(f.replace(/\.jsonl$/, ""));
    return created !== undefined && created >= sinceMs;
  });
}

async function main() {
  const args = process.argv.slice(2);
  const argVal = (name) => {
    const a = args.find((x) => x.startsWith(`--${name}=`));
    return a ? a.split("=").slice(1).join("=") : null;
  };
  const VERBOSE = args.includes("--verbose");
  const LIMIT = Number.parseInt(argVal("limit") ?? "0", 10);
  // QW2 (2026-11-14): opt-in axis-drift measurement. Provider resolution mirrors
  // the engine: --embed-provider → OPENCLAW_L3_EMBEDDING_PROVIDER → "openai".
  const DRIFT_SAMPLE = Number.parseInt(argVal("drift-sample") ?? "0", 10);
  const envEmbedProvider = process.env.OPENCLAW_L3_EMBEDDING_PROVIDER?.trim() || undefined;
  const EMBED_PROVIDER = argVal("embed-provider") ?? envEmbedProvider ?? "openai";
  const EMBED_MODEL = argVal("embed-model");
  // QW-2 (2026-12-15): population filter — audit only L2 chunks whose store
  // row was created on/after --since (validated here so a typo fails fast
  // instead of silently auditing an empty population).
  const SINCE_RAW = argVal("since");
  let SINCE_MS = 0;
  if (SINCE_RAW) {
    SINCE_MS = Date.parse(SINCE_RAW);
    if (Number.isNaN(SINCE_MS)) {
      console.error(
        `error: --since=${SINCE_RAW} is not a parseable date (use ISO, e.g. 2026-12-07)`,
      );
      process.exit(1);
    }
  }

  async function resolveRoot() {
    const explicit = argVal("root");
    if (explicit) return explicit;
    const cwdCandidate = path.join(process.cwd(), ".openclaw", "l3");
    try {
      await readdir(cwdCandidate);
      return cwdCandidate;
    } catch {
      return path.join(os.homedir(), ".openclaw", "workspace", ".openclaw", "l3");
    }
  }

  const root = await resolveRoot();
  const archiveDir = path.join(root, "l1_archive");
  const dbPath = path.join(root, "l3.sqlite");

  let archiveFiles;
  try {
    archiveFiles = (await readdir(archiveDir)).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    console.error(`error: no l1_archive directory under ${root} — pass --root=<l3 dir>`);
    process.exit(1);
  }

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    console.error(`error: cannot open ${dbPath} read-only`);
    process.exit(1);
  }

  // QW-2 (2026-12-15): population filter — restrict the audited population to
  // L2 chunks created on/after --since. One full-table query for the
  // id → created_at map (chunks are ≤ a few thousand); archive files without
  // a chunk row are dropped here, so the unpaired counter below reflects only
  // rows/read failures. --limit applies AFTER the filter (to the filtered
  // population, oldest-first as before).
  let totalArchiveFiles = 0;
  let populationFiltered = 0;
  if (SINCE_MS > 0) {
    totalArchiveFiles = archiveFiles.length;
    const createdAtById = new Map(
      db
        .prepare("SELECT id, created_at FROM l3_l2_chunks")
        .all()
        .map((r) => [r.id, Number(r.created_at)]),
    );
    archiveFiles = filterArchiveFilesBySince(archiveFiles, createdAtById, SINCE_MS);
    populationFiltered = totalArchiveFiles - archiveFiles.length;
  }
  if (LIMIT > 0) archiveFiles = archiveFiles.slice(0, LIMIT);

  const selectChunk = db.prepare("SELECT frontmatter, body FROM l3_l2_chunks WHERE id = ?");

  // category → { survived, total }; overall accumulates per-chunk distinct anchors.
  const stats = new Map(CATEGORIES.map(({ name }) => [name, { survived: 0, total: 0 }]));
  // QW-A: aspectual-form stats, same shape (matched-pair survival per class).
  const aspectStats = new Map(
    ASPECT_CATEGORIES.map(({ name }) => [name, { survived: 0, total: 0 }]),
  );
  // QW3: loss-taxonomy stats, same shape (matched-pair survival per class).
  const lossStats = new Map(LOSS_CATEGORIES.map(({ name }) => [name, { survived: 0, total: 0 }]));
  let chunksWithLossForms = 0;
  // QW1: within-chunk order fidelity of surviving anchor pairs.
  let orderPairs = 0;
  let orderInversions = 0;
  let chunksWithOrderPairs = 0;
  // QW2: operator-slice survival — pre anchors found in each fact partition.
  const OPERATOR_SLICES = ["plain", "merged", "abstract"];
  const sliceStats = new Map(OPERATOR_SLICES.map((s) => [s, { survived: 0, total: 0 }]));
  let chunksWithOperatorFacts = 0;
  // QW2: occurrence-level pre/post expression counts (the paper's density check).
  let preOccurrences = 0;
  let postOccurrences = 0;
  let chunksWithAspects = 0;
  const chunkRows = [];
  let unpaired = 0;
  let chunksWithAnchors = 0;
  // QW2 (2026-11-14): post-compaction fact texts that carry a temporal anchor —
  // the population --drift-sample draws from (deterministic first-N by chunk order).
  const driftCandidates = [];

  for (const file of archiveFiles) {
    const chunkId = file.replace(/\.jsonl$/, "");
    const row = selectChunk.get(chunkId);
    if (!row) {
      unpaired += 1;
      continue;
    }
    let pre = "";
    try {
      const raw = await readFile(path.join(archiveDir, file), "utf8");
      pre = raw
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .map((l) => {
          try {
            return messageText(JSON.parse(l));
          } catch {
            return "";
          }
        })
        .join("\n");
    } catch {
      unpaired += 1;
      continue;
    }

    const anchors = extractAnchors(pre);
    const post = postHaystack(row.frontmatter, row.body);
    // QW2 (2026-11-14): collect surviving fact texts with ≥1 temporal anchor.
    if (DRIFT_SAMPLE > 0 && driftCandidates.length < DRIFT_SAMPLE) {
      try {
        const fmDrift = JSON.parse(row.frontmatter);
        for (const fact of fmDrift.facts ?? []) {
          if (driftCandidates.length >= DRIFT_SAMPLE) {
            break;
          }
          if (typeof fact?.text !== "string") {
            continue;
          }
          for (const set of extractAnchors(fact.text).values()) {
            if (set.size > 0) {
              driftCandidates.push(fact.text);
              break;
            }
          }
        }
      } catch {
        // malformed frontmatter — the anchor table already reflects this chunk
      }
    }
    let chunkTotal = 0;
    let chunkSurvived = 0;
    const survivingAnchors = [];
    for (const [category, set] of anchors) {
      const s = stats.get(category);
      for (const anchor of set) {
        s.total += 1;
        chunkTotal += 1;
        // Substring survival: the exact anchor string appears in the distilled
        // output. Generic clock times can false-positive across long outputs;
        // acceptable for an audit-grade metric.
        if (post.includes(anchor)) {
          s.survived += 1;
          chunkSurvived += 1;
          survivingAnchors.push(anchor);
        }
      }
    }
    // QW1: relative order of surviving anchors, pre vs post (within-chunk
    // pairs only — cross-chunk order is not measured).
    const order = countOrderInversions(survivingAnchors, pre, post);
    orderPairs += order.pairs;
    orderInversions += order.inversions;
    if (order.pairs > 0) {
      chunksWithOrderPairs += 1;
    }
    if (chunkTotal > 0) {
      chunksWithAnchors += 1;
      if (VERBOSE) {
        chunkRows.push({
          chunkId,
          survival: chunkTotal === 0 ? null : chunkSurvived / chunkTotal,
          survived: chunkSurvived,
          total: chunkTotal,
        });
      }
    }
    // QW-A: aspectual matched-pair survival for the same chunk. Pair = the
    // participle (progressive) or marker phrase (habitual/expired); survival =
    // the exact form appears in the distilled output. A progressive participle
    // rewritten as base/past form counts as LOST — that is the flattening.
    const aspects = extractAspectForms(pre);
    const postLower = post.toLowerCase();
    let chunkAspectTotal = 0;
    for (const [category, forms] of aspects) {
      const s = aspectStats.get(category);
      for (const form of forms) {
        s.total += 1;
        chunkAspectTotal += 1;
        if (postLower.includes(form)) {
          s.survived += 1;
        }
      }
    }
    if (chunkAspectTotal > 0) {
      chunksWithAspects += 1;
    }
    // QW3: loss-taxonomy matched-pair survival — quantities (with unit),
    // negation markers, and entity–attribute bindings. Survival = the exact
    // form appears in the distilled output; a rounded quantity, dropped
    // negation, or reattached binding counts as LOST.
    const lossForms = extractLossForms(pre);
    let chunkLossTotal = 0;
    for (const [category, forms] of lossForms) {
      const s = lossStats.get(category);
      for (const form of forms) {
        s.total += 1;
        chunkLossTotal += 1;
        if (postLower.includes(form)) {
          s.survived += 1;
        }
      }
    }
    if (chunkLossTotal > 0) {
      chunksWithLossForms += 1;
    }

    // QW2 (2026-11-24): pre/post expression counts (occurrence-level density).
    preOccurrences += countTemporalExpressions(pre).total;
    postOccurrences += countTemporalExpressions(post).total;

    // QW2 (2026-11-24): L2-facts → merged/abstracted-output survival. For each
    // partition of the persisted facts (plain vs merge/abstraction operator
    // output, identified by the reasoning marker), count how many of the pre
    // chunk's distinct anchors appear in that partition. A partition is
    // measured independently: "what fraction of the chunk's anchors does the
    // merged/abstract text still carry" — the gist-abstraction loss slice.
    const slices = partitionFactsByOperatorOutput(row.frontmatter);
    if (slices.merged.length > 0 || slices.abstract.length > 0) {
      chunksWithOperatorFacts += 1;
    }
    const anchorList = [...anchors.values()].flatMap((set) => [...set]);
    if (anchorList.length > 0) {
      for (const slice of OPERATOR_SLICES) {
        const s = sliceStats.get(slice);
        for (const anchor of anchorList) {
          s.total += 1;
          if (slices[slice].includes(anchor)) {
            s.survived += 1;
          }
        }
      }
    }
  }
  db.close();

  let totalAll = 0;
  let survivedAll = 0;
  const perCategory = [];
  for (const { name } of CATEGORIES) {
    const s = stats.get(name);
    totalAll += s.total;
    survivedAll += s.survived;
    perCategory.push({ category: name, survived: s.survived, total: s.total });
  }

  const pct = (n, d) => (d === 0 ? null : `${((100 * n) / d).toFixed(1)}%`);
  const overall = totalAll === 0 ? null : survivedAll / totalAll;

  console.log(`temporal-survival-audit — root: ${root}`);
  if (SINCE_MS > 0) {
    console.log(
      `population filter: chunks created on/after ${SINCE_RAW} (${new Date(SINCE_MS).toISOString()}) — ${populationFiltered} of ${totalArchiveFiles} archive chunks excluded`,
    );
  }
  console.log(
    `chunks audited: ${archiveFiles.length - unpaired} (unpaired: ${unpaired}, with temporal anchors: ${chunksWithAnchors})`,
  );
  console.log("");
  console.log("category      survived/total  survival");
  for (const c of perCategory) {
    console.log(
      `${c.category.padEnd(13)} ${String(c.survived).padStart(4)}/${String(c.total).padEnd(6)}    ${pct(c.survived, c.total) ?? "n/a"}`,
    );
  }
  console.log("");
  console.log(
    `OVERALL: ${survivedAll}/${totalAll} distinct temporal anchors survived = ${pct(survivedAll, totalAll) ?? "n/a"}`,
  );

  // QW1 order-fidelity table (2026-11-22, arXiv:2609.36457): within-chunk
  // pairs of surviving anchors whose relative order flipped under compaction.
  console.log("");
  console.log(
    `order fidelity (within-chunk surviving pairs; chunks with pairs: ${chunksWithOrderPairs}):`,
  );
  console.log(
    `ORDER: ${orderInversions}/${orderPairs} pairs inverted = ${pct(orderInversions, orderPairs) ?? "n/a"} — inversions are temporal reordering under compaction (cross-chunk ordering not measured; ties count as preserved)`,
  );

  // QW-A aspectual-flattening table (matched-pair verb-form survival).
  let aspectTotalAll = 0;
  let aspectSurvivedAll = 0;
  const perAspect = [];
  for (const { name } of ASPECT_CATEGORIES) {
    const s = aspectStats.get(name);
    aspectTotalAll += s.total;
    aspectSurvivedAll += s.survived;
    perAspect.push({ category: name, survived: s.survived, total: s.total });
  }
  console.log("");
  console.log(
    `aspectual survival (matched-pair; chunks with aspectual forms: ${chunksWithAspects}):`,
  );
  console.log("aspect        survived/total  survival");
  for (const c of perAspect) {
    console.log(
      `${c.category.padEnd(13)} ${String(c.survived).padStart(4)}/${String(c.total).padEnd(6)}    ${pct(c.survived, c.total) ?? "n/a"}`,
    );
  }
  console.log(
    `ASPECT OVERALL: ${aspectSurvivedAll}/${aspectTotalAll} aspectual forms survived = ${pct(aspectSurvivedAll, aspectTotalAll) ?? "n/a"} — lost forms = aspectual flattening (progressive/habitual wording rewritten under compaction)`,
  );

  // QW3 loss-taxonomy table (matched-pair survival of bindings/quantities/
  // negations, 2026-11-22).
  let lossTotalAll = 0;
  let lossSurvivedAll = 0;
  const perLoss = [];
  for (const { name } of LOSS_CATEGORIES) {
    const s = lossStats.get(name);
    lossTotalAll += s.total;
    lossSurvivedAll += s.survived;
    perLoss.push({ category: name, survived: s.survived, total: s.total });
  }
  console.log("");
  console.log(
    `loss-taxonomy survival (matched-pair; chunks with loss forms: ${chunksWithLossForms}):`,
  );
  console.log("class          survived/total  survival");
  for (const c of perLoss) {
    console.log(
      `${c.category.padEnd(14)} ${String(c.survived).padStart(4)}/${String(c.total).padEnd(6)}    ${pct(c.survived, c.total) ?? "n/a"}`,
    );
  }
  console.log(
    `LOSS OVERALL: ${lossSurvivedAll}/${lossTotalAll} loss-taxonomy forms survived = ${pct(lossSurvivedAll, lossTotalAll) ?? "n/a"} — lost forms = corrupted memory (reattached bindings, rounded quantities, inverted negations)`,
  );

  // QW2 (2026-11-24): gist-abstraction slice. Survival of the pre chunk's
  // distinct anchors into each persisted fact partition — plain extracted
  // facts vs the textual-merge ("merged:") and LLM-abstraction ("abstract:")
  // operator outputs. This is the Sleeping Agent claim made addressable:
  // if anchors survive into plain facts but not into merged/abstract text,
  // abstraction is where temporal info dies.
  console.log("");
  console.log(
    `operator-slice survival (L2-facts → merged/abstracted outputs; chunks with operator facts: ${chunksWithOperatorFacts}):`,
  );
  console.log("slice         survived/total  survival");
  for (const slice of OPERATOR_SLICES) {
    const s = sliceStats.get(slice);
    console.log(
      `${slice.padEnd(13)} ${String(s.survived).padStart(4)}/${String(s.total).padEnd(6)}    ${pct(s.survived, s.total) ?? "n/a"}`,
    );
  }
  console.log(
    `ABSTRACTION: anchors carried by merged/abstract outputs vs plain facts — the fraction of the chunk's anchors each partition retains (low merged/abstract = temporal info dies at the abstraction operator)`,
  );

  // QW2 (2026-11-24): the paper's pre/post expression-count check —
  // occurrence-level density, complementing distinct-anchor survival.
  console.log("");
  console.log(
    `expression-count check (occurrences, not distinct anchors): pre=${preOccurrences}, post=${postOccurrences}, retention=${pct(postOccurrences, preOccurrences) ?? "n/a"} — post < pre = temporal density loss under compaction`,
  );

  if (overall !== null) {
    const verdict =
      overall >= 0.9
        ? "PASS — survival ≥ 90%; temporal preservation is holding (close the loop with this number)"
        : "BELOW 90% — tighten the extraction/compaction temporal rules and re-run";
    console.log(`VERDICT: ${verdict}`);
  } else {
    console.log(
      "VERDICT: no temporal anchors found in pre-compaction messages — nothing to measure",
    );
  }

  if (VERBOSE && chunkRows.length > 0) {
    console.log("");
    console.log("per-chunk (worst 10):");
    chunkRows
      .toSorted((a, b) => a.survival - b.survival)
      .slice(0, 10)
      .forEach((r) =>
        console.log(`  ${r.chunkId}  ${r.survived}/${r.total} = ${(100 * r.survival).toFixed(1)}%`),
      );
  }

  // ── QW2 (2026-11-14): axis-counterfactual embedding drift ──────────────────
  // Embed original vs time-axis-perturbed copies of surviving fact texts and
  // report the cosine-drift distribution. Never writes to the store; bounded
  // to --drift-sample facts. Degrades to a SKIPPED line on any failure so the
  // anchor/aspect tables above remain the primary output.
  if (DRIFT_SAMPLE > 0) {
    console.log("");
    try {
      if (driftCandidates.length === 0) {
        throw new Error("no surviving facts with temporal anchors to sample");
      }
      const { getMemoryEmbeddingProvider } =
        await import("openclaw/plugin-sdk/memory-core-host-engine-embeddings");
      const configPath = path.join(os.homedir(), ".openclaw", "openclaw.json");
      let config = {};
      try {
        config = JSON.parse(await readFile(configPath, "utf8"));
      } catch {
        console.log("  (no config at ~/.openclaw/openclaw.json — provider defaults apply)");
      }
      const adapter = getMemoryEmbeddingProvider(EMBED_PROVIDER, config);
      if (!adapter) {
        throw new Error(`no "${EMBED_PROVIDER}" embedding adapter found`);
      }
      const model = EMBED_MODEL || adapter.defaultModel;
      const { provider } = await adapter.create({ config, model });
      if (!provider) {
        throw new Error(`provider "${EMBED_PROVIDER}" create() returned no provider`);
      }
      const originals = [];
      const perturbed = [];
      for (const fact of driftCandidates) {
        const p = perturbTimeAxis(fact);
        if (p !== fact) {
          originals.push(fact);
          perturbed.push(p);
        }
      }
      if (originals.length === 0) {
        throw new Error("no facts with a perturbable temporal anchor");
      }
      const [origVecs, pertVecs] = await Promise.all([
        provider.embedBatch(originals),
        provider.embedBatch(perturbed),
      ]);
      const drifts = [];
      for (let i = 0; i < originals.length; i += 1) {
        const c = cosine(origVecs[i], pertVecs[i]);
        if (c !== null) {
          drifts.push(1 - c);
        }
      }
      const s = summarizeDrift(drifts);
      const fmt = (v) => (v === null ? "n/a" : v.toFixed(4));
      const skipped = driftCandidates.length - originals.length;
      console.log(
        `axis-drift (time-axis counterfactual; n=${s.n} facts embedded, provider=${EMBED_PROVIDER}, model=${model}${skipped > 0 ? `, ${skipped} skipped (no perturbable anchor)` : ""}):`,
      );
      console.log(
        `  cosine drift: mean=${fmt(s.mean)} median=${fmt(s.median)} p90=${fmt(s.p90)} min=${fmt(s.min)} max=${fmt(s.max)}`,
      );
      console.log(
        `  axis-blind facts (drift < 0.01): ${s.axisBlind} of ${s.n} — embeddings that barely move when dates swap (retrieval-side root cause of temporal misses; gates the pplx-embed-v2 swap decision)`,
      );
    } catch (e) {
      console.log(`axis-drift: SKIPPED — ${e.message}`);
    }
  }
}

// Direct-run guard: importing the module (tests) must not execute the audit.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
