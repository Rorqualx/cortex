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
// QW2 extension (2026-11-14, Axis-LoRA diagnostic): axis-counterfactual
// EMBEDDING DRIFT — for surviving L3 fact texts, embed original vs
// time-axis-perturbed copy (year+1, month swap, clock+1h) and report the
// cosine-drift distribution. Axis-blind embeddings barely move when dates
// swap — the retrieval-side root cause of temporal misses. Opt-in via
// --drift-sample=N (embedding calls cost API quota); read-only either way.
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
//     [--root=<l3 dir>] [--limit=N] [--verbose] \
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
// QW2 (2026-11-14): axis-counterfactual embedding drift helpers (pure,
// side-effect-free module so tests import them directly).
import { cosine, perturbTimeAxis, summarizeDrift } from "./axis-drift.mjs";
// QW-C (2027-01-02): de-noised pre-side helpers for the position axis — same
// denoiser the 2026-11-28 loss-attribution slice used (ambient tool/system
// timestamps stripped so queue noise cannot dominate the position buckets).
import {
  denoisedTextFromLines,
  POSITION_BUCKETS,
  positionBucketForOffset,
} from "./temporal-attribution.mjs";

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

/** Extract { category → Set<anchor> } from text. Later categories run on text
 * masked of earlier matches so e.g. the clock time inside an ISO timestamp is
 * not double-counted. */
function extractAnchors(text) {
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

/** Extract { category → Set<form> } aspectual verb forms (QW-A).
 * Progressive pairs on the participle (capture 1); habitual/expired pair on
 * the whole match, lowercased so case drift alone never counts as loss. */
function extractAspectForms(text) {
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

/** Flatten an l1-archive message record to plain text (role + content blocks). */
function messageText(record) {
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
function postHaystack(frontmatterJson, body) {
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
if (LIMIT > 0) archiveFiles = archiveFiles.slice(0, LIMIT);

let db;
try {
  db = new DatabaseSync(dbPath, { readOnly: true });
} catch {
  console.error(`error: cannot open ${dbPath} read-only`);
  process.exit(1);
}

const selectChunk = db.prepare("SELECT frontmatter, body FROM l3_l2_chunks WHERE id = ?");

// category → { survived, total }; overall accumulates per-chunk distinct anchors.
const stats = new Map(CATEGORIES.map(({ name }) => [name, { survived: 0, total: 0 }]));
// QW-A: aspectual-form stats, same shape (matched-pair survival per class).
const aspectStats = new Map(ASPECT_CATEGORIES.map(({ name }) => [name, { survived: 0, total: 0 }]));
// QW-C: per-position-bucket anchor survival on the de-noised pre side.
const positionStats = new Map(
  POSITION_BUCKETS.map((bucket) => [bucket, { survived: 0, total: 0 }]),
);
let chunksWithAspects = 0;
const chunkRows = [];
let unpaired = 0;
let chunksWithAnchors = 0;
// QW2: post-compaction fact texts that carry a temporal anchor — the
// population --drift-sample draws from (deterministic first-N by chunk order).
const driftCandidates = [];

for (const file of archiveFiles) {
  const chunkId = file.replace(/\.jsonl$/, "");
  const row = selectChunk.get(chunkId);
  if (!row) {
    unpaired += 1;
    continue;
  }
  let pre = "";
  let denoisedPre = "";
  try {
    const raw = await readFile(path.join(archiveDir, file), "utf8");
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    pre = lines
      .map((l) => {
        try {
          return messageText(JSON.parse(l));
        } catch {
          return "";
        }
      })
      .join("\n");
    denoisedPre = denoisedTextFromLines(lines);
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
      }
    }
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
  // QW-C (2027-01-02): within-chunk position axis on the DE-NOISED pre side.
  // Position WITHIN chunk (first-occurrence offset over the de-noised chunk
  // length), distinct from position within any single message: segmented
  // compaction sees chunk text, so edge dilution shows up here. Survival is
  // still substring presence in the same distilled post haystack. First
  // occurrence keeps a repeated anchor attributable to where it entered the
  // chunk; anchors the denoiser removed never reach this table.
  if (denoisedPre.length > 0) {
    const denoisedAnchors = extractAnchors(denoisedPre);
    for (const set of denoisedAnchors.values()) {
      for (const anchor of set) {
        const bucket = positionBucketForOffset(denoisedPre.indexOf(anchor), denoisedPre.length);
        if (!bucket) continue;
        const s = positionStats.get(bucket);
        s.total += 1;
        if (post.includes(anchor)) {
          s.survived += 1;
        }
      }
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

// QW-C (2027-01-02): position-within-chunk survival table (de-noised pre).
const bucketRates = [];
for (const bucket of POSITION_BUCKETS) {
  const s = positionStats.get(bucket);
  bucketRates.push(s.total > 0 ? { bucket, rate: s.survived / s.total } : null);
}
const live = bucketRates.filter((r) => r !== null);
const best = live.length > 0 ? live.reduce((a, b) => (b.rate > a.rate ? b : a)) : null;
const worst = live.length > 0 ? live.reduce((a, b) => (b.rate < a.rate ? b : a)) : null;
console.log("");
console.log(
  "position-within-chunk survival (de-noised pre side; first-occurrence offset, thirds):",
);
console.log("bucket        survived/total  survival");
for (const bucket of POSITION_BUCKETS) {
  const s = positionStats.get(bucket);
  console.log(
    `${bucket.padEnd(13)} ${String(s.survived).padStart(4)}/${String(s.total).padEnd(6)}    ${pct(s.survived, s.total) ?? "n/a"}`,
  );
}
const positionGap =
  best && worst && best !== worst
    ? `${(100 * (best.rate - worst.rate)).toFixed(1)}pp (best: ${best.bucket}, worst: ${worst.bucket})`
    : "n/a";
console.log(
  `POSITION best-to-worst bucket gap: ${positionGap} — Spark-Regroup phase-gap reference: 28.71pp; a large gap says segmented compaction dilutes anchors near chunk edges`,
);

if (overall !== null) {
  const verdict =
    overall >= 0.9
      ? "PASS — survival ≥ 90%; temporal preservation is holding (close the loop with this number)"
      : "BELOW 90% — tighten the extraction/compaction temporal rules and re-run";
  console.log(`VERDICT: ${verdict}`);
} else {
  console.log("VERDICT: no temporal anchors found in pre-compaction messages — nothing to measure");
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
