#!/usr/bin/env node
// Answer-critical-evidence preservation scorer (QW-5, 2026-12-08 — UniCoRn
// "answer-critical evidence survival" adapted to our repeated-compaction
// corpus; arXiv UniCoRn defines the metric with gold evidence spans, we
// approximate via oracle answers + optional evidence fields + term-overlap on
// the surviving fact pool).
//
// The compression analogue of temporal-survival-audit.mjs: instead of asking
// "did temporal anchors survive the compaction transform", this asks "did the
// evidence a QA answer depends on survive". For each pass depth of a
// repeated-compaction-test.mjs run it measures the fraction of answer-critical
// terms still present in the compacted fact pool, plus the per-pass delta —
// the curve shows where compaction starts eating answer-critical evidence.
//
// STRICT = LOWER BOUND: terms are matched on word boundaries only (no
// substring, no morphological variants), mirroring the 2.9%-unweighted
// lower-bound convention of the temporal audit — a survived term definitely
// survived; a "lost" term may live on in a variant we cannot see.
//
// Read-only: never touches the L3 store; no LLM key (pure aggregation over
// the corpus artifact + oracle).
//
// Usage:
//   node extensions/memory-l3/scripts/evidence-survival-audit.mjs \
//     --corpus=/tmp/longmemeval/compaction-degradation-<type>-n<limit>.json \
//     [--oracle=/tmp/longmemeval/oracle.json] \
//     [--messages=<session-messages.jsonl>] \
//     [--out=<manifest.json>]
//
// --messages (optional) attaches REMORY compaction proxy metrics (re-issued
// tool calls / recurring tool errors — compaction damage signals) to the
// manifest via compaction-proxy-metrics.mjs.
//
// The corpus artifact must carry per-pass factPool/typedPool snapshots —
// repeated-compaction-test.mjs persists them since 2026-12-08. Older artifacts
// without pools are rejected with an explicit message.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  computeCompactionProxyMetrics,
  sumCompactionProxyMetrics,
} from "./compaction-proxy-metrics.mjs";

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit tests — no network, no I/O).

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "but",
  "of",
  "to",
  "in",
  "on",
  "at",
  "for",
  "with",
  "by",
  "from",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "am",
  "do",
  "does",
  "did",
  "have",
  "has",
  "had",
  "will",
  "would",
  "can",
  "could",
  "should",
  "may",
  "might",
  "must",
  "not",
  "no",
  "yes",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "i",
  "you",
  "he",
  "she",
  "we",
  "they",
  "them",
  "his",
  "her",
  "their",
  "our",
  "your",
  "my",
  "me",
  "what",
  "which",
  "who",
  "whom",
  "when",
  "where",
  "why",
  "how",
  "there",
  "here",
  "about",
  "into",
  "over",
  "after",
  "before",
  "between",
  "out",
  "up",
  "down",
  "than",
  "then",
  "so",
  "also",
  "just",
  "only",
  "very",
]);

/** Normalize one evidence text into a strict unigram term set:
 * lowercase, alphanumeric/dash tokens, length >= 2, stopwords dropped.
 * Numbers, dates, IPs and version strings survive verbatim. */
export function evidenceTerms(text) {
  if (typeof text !== "string") return new Set();
  const terms = new Set();
  for (const raw of text.toLowerCase().split(/[^a-z0-9.\-]+/)) {
    const token = raw.replace(/^[.\-]+|[.\-]+$/g, "");
    if (token.length < 2) continue;
    if (STOPWORDS.has(token)) continue;
    terms.add(token);
  }
  return terms;
}

/** Answer-critical terms for one oracle question: the answer plus any
 * evidence spans the oracle carries (duck-typed field names). */
export function answerCriticalTerms(question) {
  const terms = new Set();
  if (!question || typeof question !== "object") return terms;
  const texts = [question.answer];
  for (const key of ["answer_evidence", "evidence", "evidence_span", "evidence_spans"]) {
    const v = question[key];
    if (typeof v === "string") texts.push(v);
    else if (Array.isArray(v)) texts.push(...v.filter((x) => typeof x === "string"));
  }
  for (const t of texts) {
    for (const term of evidenceTerms(t)) terms.add(term);
  }
  return terms;
}

/** All matchable strings of one pass's fact-pool snapshot. */
export function poolTexts(entry) {
  const texts = [];
  if (!entry || typeof entry !== "object") return texts;
  if (Array.isArray(entry.factPool)) {
    texts.push(...entry.factPool.filter((t) => typeof t === "string"));
  }
  if (Array.isArray(entry.typedPool)) {
    for (const t of entry.typedPool) {
      if (t && typeof t === "object") {
        if (typeof t.value === "string") texts.push(t.value);
        if (typeof t.slot === "string") texts.push(t.slot);
      } else if (typeof t === "string") {
        texts.push(t);
      }
    }
  }
  return texts;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Strict word-boundary survival of each term across the pool texts.
 * A term "survives" only when it appears as a whole word — variants
 * (plurals, case, substrings) count as lost, keeping the number a bound. */
export function measureSurvival(terms, texts) {
  const haystacks = (texts ?? []).filter((t) => typeof t === "string").map((t) => t.toLowerCase());
  const survived = [];
  const lost = [];
  for (const term of terms ?? []) {
    const re = new RegExp(`\\b${escapeRegExp(term)}\\b`);
    if (haystacks.some((h) => re.test(h))) survived.push(term);
    else lost.push(term);
  }
  const total = survived.length + lost.length;
  return {
    survived,
    lost,
    total,
    fraction: total > 0 ? survived.length / total : null,
  };
}

/** Per-pass survival rows from a corpus artifact's results[]. */
export function buildSurvivalRows(results, terms) {
  const rows = [];
  let baseline = null;
  for (const entry of results ?? []) {
    const survival = measureSurvival(terms, poolTexts(entry));
    const pct = survival.total > 0 ? 100 * survival.fraction : null;
    if (baseline === null) baseline = pct;
    rows.push({
      pass: entry?.pass,
      factCount: entry?.factCount ?? null,
      typedCount: entry?.typedCount ?? null,
      terms: survival.total,
      survived: survival.survived.length,
      lost: survival.lost.length,
      pct,
      deltaPct: pct !== null && baseline !== null ? pct - baseline : null,
    });
  }
  return rows;
}

/** Human-readable table (same layout family as the other audits). */
export function formatSurvivalRows(rows) {
  const fmt = (p) => (p === null ? "n/a" : `${p.toFixed(1)}%`);
  const lines = ["pass   facts  typed  terms  survived  lost  survival  Δ"];
  for (const r of rows ?? []) {
    const delta =
      r.deltaPct === null ? "n/a" : `${r.deltaPct >= 0 ? "+" : ""}${r.deltaPct.toFixed(1)}`;
    lines.push(
      `${String(r.pass).padEnd(6)} ${String(r.factCount).padEnd(6)} ${String(r.typedCount).padEnd(6)} ${String(r.terms).padEnd(6)} ${String(r.survived).padEnd(9)} ${String(r.lost).padEnd(5)} ${fmt(r.pct).padEnd(9)} ${delta}`,
    );
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Main.

async function main() {
  const args = process.argv.slice(2);
  const argVal = (name) => {
    const a = args.find((x) => x.startsWith(`--${name}=`));
    return a ? a.split("=").slice(1).join("=") : null;
  };
  const CORPUS = argVal("corpus");
  const ORACLE = argVal("oracle") ?? "/tmp/longmemeval/oracle.json";
  const MESSAGES = argVal("messages");
  const OUT = argVal("out") ?? "/tmp/longmemeval/evidence-survival-manifest.json";
  if (!CORPUS) {
    console.error("error: --corpus=<repeated-compaction-test degradation .json> is required");
    process.exit(1);
  }

  const corpus = JSON.parse(await readFile(CORPUS, "utf8"));
  const results = Array.isArray(corpus?.results) ? corpus.results : [];
  if (results.length === 0 || !results.some((r) => Array.isArray(r?.factPool))) {
    console.error(
      "error: corpus artifact carries no per-pass factPool snapshots — regenerate it with\n" +
        "  node extensions/memory-l3/scripts/repeated-compaction-test.mjs ...\n" +
        "(pools are persisted in the degradation JSON since 2026-12-08)",
    );
    process.exit(1);
  }

  const oracle = JSON.parse(await readFile(ORACLE, "utf8"));
  const questions = (Array.isArray(oracle) ? oracle : [])
    .filter((q) => q?.question_type === corpus.type)
    .slice(0, corpus.limit ?? Infinity);
  const terms = new Set();
  for (const q of questions) {
    for (const t of answerCriticalTerms(q)) terms.add(t);
  }

  const rows = buildSurvivalRows(results, terms);
  console.log(`evidence-survival — corpus: ${path.basename(CORPUS)}`);
  console.log(
    `questions: ${questions.length} (${corpus.type}) · answer-critical terms: ${terms.size}`,
  );
  console.log("");
  console.log(formatSurvivalRows(rows));
  console.log("");
  console.log(
    "NOTE: strict word-boundary term matching — the survival column is a LOWER BOUND;\n" +
      "lost terms may survive as morphological or case variants this matcher cannot see.\n" +
      "Approximates UniCoRn's gold-evidence metric via oracle answers + term overlap.",
  );

  let proxy = null;
  if (MESSAGES) {
    const text = await readFile(MESSAGES, "utf8");
    const messages = text
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((m) => m !== null);
    proxy = sumCompactionProxyMetrics([computeCompactionProxyMetrics(messages)]);
    console.log(`proxy metrics (${MESSAGES}): ${JSON.stringify(proxy)}`);
  }

  await mkdir(path.dirname(OUT), { recursive: true });
  const manifest = {
    timestamp: new Date().toISOString(),
    harness: "evidence-survival-audit.mjs",
    corpus: CORPUS,
    oracle: ORACLE,
    questionCount: questions.length,
    type: corpus.type ?? null,
    terms: terms.size,
    rows,
    proxyMetrics: proxy,
  };
  await writeFile(OUT, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\nWrote ${OUT}`);
}

// Entry-point guard: importing this module (e.g. from unit tests) must not run
// the audit; only a direct `node evidence-survival-audit.mjs` invocation does.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`FATAL: ${e.message}`);
    process.exitCode = 1;
  });
}
