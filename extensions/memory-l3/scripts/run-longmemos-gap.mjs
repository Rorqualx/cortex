#!/usr/bin/env node
// LongMemOS audit-kit gap analysis (QW-4, 2026-12-05 — LongMemOS
// public-audit-kit, github.com/LongmemOS/longmemos-benchmarks, ~10,957
// sanitized records across 5 splits).
//
// Compares OUR LongMemEval harness results (score-longmemeval.mjs verdict
// JSONL — rows carry question_type + verdict) against LongMemOS's published
// per-record results (predictions_and_judgments.sanitized.jsonl — rows carry
// category.type + judge_verdict) and emits a PER-QUESTION-TYPE gap table:
// where L3's ~71% diverges from their 95.4% (LongMemEval-S), decomposed.
//
// Directional gap analysis, NOT a strict leaderboard claim: their judge
// (gpt-4o-2024-08-06) and scoring pipeline differ from ours (calibrated
// GLM judge + LongMemEval templates). The value is the decomposition —
// which question types carry the gap — not the headline delta.
// Do NOT treat zero-LLM-write 95.4% as a target to chase wholesale: L3's
// value-add (semantic consolidation, typed facts) shows up on questions
// their design doesn't isolate.
//
// Read-only: never touches the L3 store; needs no LLM key (pure aggregation
// over two result files).
//
// Usage:
//   node extensions/memory-l3/scripts/run-longmemos-gap.mjs --ours=<scored.jsonl> \
//     [--kit=<local predictions_and_judgments.sanitized.jsonl>] \
//     [--split=longmemeval] [--out=<manifest.json>]
//
// Kit resolution: --kit=<path> reads a local file (no network); otherwise
// fetches the public split from the GitHub raw URL for --split (default
// longmemeval — the benchmark that overlaps our harness; other splits:
// beam, locomo, memoryagentbench, personamem-v2).

import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const QUESTION_TYPES = [
  "single-session-user",
  "single-session-assistant",
  "single-session-preference",
  "multi-session",
  "knowledge-update",
  "temporal-reasoning",
];

const KIT_BASE_URL =
  "https://raw.githubusercontent.com/LongmemOS/longmemos-benchmarks/main/public-audit-kit";

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit tests — no network, no I/O).

/** Parse one of OUR score-longmemeval.mjs verdict rows. judgeSpec header rows
 * (recordType: "judgeSpec") and unparseable lines return null. */
export function parseVerdictRow(line) {
  if (typeof line !== "string" || line.trim().length === 0) return null;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  if (obj.recordType === "judgeSpec") return null;
  const type = typeof obj.question_type === "string" ? obj.question_type : null;
  if (!type) return null;
  const verdict = obj.verdict === true ? true : obj.verdict === false ? false : null;
  return { type, verdict };
}

/** Parse one LongMemOS audit-kit row (predictions_and_judgments.sanitized.jsonl):
 * { item_id, split, category: { type, abstention }, prediction, judge_score,
 *   judge_verdict, judge_model } → { type, verdict, abstention }. */
export function parseKitRow(line) {
  if (typeof line !== "string" || line.trim().length === 0) return null;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const type = typeof obj.category?.type === "string" ? obj.category.type : null;
  if (!type) return null;
  const verdict = obj.judge_verdict === true || obj.judge_score === 1;
  const abstention = obj.category?.abstention === "True" || obj.category?.abstention === true;
  return { type, verdict: verdict === true, abstention };
}

/** Aggregate rows (already parsed) into { byType: Map<type, {hits,total}>,
 * overall: {hits,total}, unjudged } — verdict null counts as a miss in totals
 * but is tracked so the report can surface judge outages separately. */
export function aggregateByType(rows) {
  const byType = new Map();
  let hits = 0;
  let total = 0;
  let unjudged = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const { type, verdict } = row;
    if (typeof type !== "string" || type.length === 0) continue;
    const bucket = byType.get(type) ?? { hits: 0, total: 0 };
    bucket.total += 1;
    total += 1;
    if (verdict === true) {
      bucket.hits += 1;
      hits += 1;
    } else if (verdict === null) {
      unjudged += 1;
    }
    byType.set(type, bucket);
  }
  return { byType, overall: { hits, total }, unjudged };
}

/** Build the per-question-type gap table: ours vs theirs vs delta, plus the
 * overall row. Types present on only one side keep the other side null. */
export function buildGapTable(oursAgg, theirsAgg) {
  const types = new Set([...oursAgg.byType.keys(), ...theirsAgg.byType.keys()]);
  const known = QUESTION_TYPES.filter((t) => types.has(t));
  const extra = [...types].filter((t) => !QUESTION_TYPES.includes(t)).sort();
  const pct = (hits, total) => (total > 0 ? (100 * hits) / total : null);
  const rows = [...known, ...extra].map((type) => {
    const o = oursAgg.byType.get(type) ?? null;
    const t = theirsAgg.byType.get(type) ?? null;
    const oursPct = o ? pct(o.hits, o.total) : null;
    const theirsPct = t ? pct(t.hits, t.total) : null;
    return {
      type,
      ours: o ? { hits: o.hits, total: o.total, pct: oursPct } : null,
      theirs: t ? { hits: t.hits, total: t.total, pct: theirsPct } : null,
      deltaPct: oursPct !== null && theirsPct !== null ? oursPct - theirsPct : null,
    };
  });
  const oursOverall = pct(oursAgg.overall.hits, oursAgg.overall.total);
  const theirsOverall = pct(theirsAgg.overall.hits, theirsAgg.overall.total);
  return {
    rows,
    overall: {
      type: "OVERALL",
      ours: { ...oursAgg.overall, pct: oursOverall },
      theirs: { ...theirsAgg.overall, pct: theirsOverall },
      deltaPct: oursOverall !== null && theirsOverall !== null ? oursOverall - theirsOverall : null,
    },
  };
}

/** Human-readable table (same layout the scorer prints, plus theirs + gap). */
export function formatGapTable(table) {
  const fmt = (p) => (p === null ? "n/a" : `${p.toFixed(1)}%`);
  const lines = [];
  lines.push("question type                  ours        theirs      gap");
  for (const row of table.rows) {
    lines.push(
      `${row.type.padEnd(30)} ${fmt(row.ours?.pct ?? null).padStart(8)}   ${fmt(row.theirs?.pct ?? null).padStart(8)}   ${
        row.deltaPct === null ? "n/a" : `${row.deltaPct >= 0 ? "+" : ""}${row.deltaPct.toFixed(1)}`
      }`,
    );
  }
  const o = table.overall;
  lines.push(
    `${"OVERALL".padEnd(30)} ${fmt(o.ours?.pct ?? null).padStart(8)}   ${fmt(o.theirs?.pct ?? null).padStart(8)}   ${
      o.deltaPct === null ? "n/a" : `${o.deltaPct >= 0 ? "+" : ""}${o.deltaPct.toFixed(1)}`
    }`,
  );
  return lines.join("\n");
}

/** Split raw JSONL text into parsed rows (null entries dropped). */
export function parseJsonlRows(text, parseRow) {
  return text
    .split(/\r?\n/)
    .map((line) => parseRow(line))
    .filter((row) => row !== null);
}

// ---------------------------------------------------------------------------
// Main.

async function loadKitRows(kitPath, split) {
  let text;
  if (kitPath) {
    text = await readFile(kitPath, "utf8");
  } else {
    const url = `${KIT_BASE_URL}/${encodeURIComponent(split)}/predictions_and_judgments.sanitized.jsonl`;
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`kit fetch HTTP ${resp.status} for split ${split} — pass --kit=<local file>`);
    }
    text = await resp.text();
  }
  return parseJsonlRows(text, parseKitRow);
}

async function main() {
  const args = process.argv.slice(2);
  const argVal = (name) => {
    const a = args.find((x) => x.startsWith(`--${name}=`));
    return a ? a.split("=").slice(1).join("=") : null;
  };
  const OURS = argVal("ours");
  const KIT = argVal("kit");
  const SPLIT = argVal("split") ?? "longmemeval";
  const OUT = argVal("out") ?? "longmemos-gap-manifest.json";
  if (!OURS) {
    console.error("error: --ours=<score-longmemeval output .jsonl> is required");
    process.exit(1);
  }

  const oursText = await readFile(OURS, "utf8");
  const oursRows = parseJsonlRows(oursText, parseVerdictRow);
  const theirsRows = await loadKitRows(KIT, SPLIT);

  const oursAgg = aggregateByType(oursRows);
  const theirsAgg = aggregateByType(theirsRows);
  const table = buildGapTable(oursAgg, theirsAgg);

  console.log(`longmemos-gap — split: ${SPLIT} (LongMemOS public-audit-kit)`);
  console.log(
    `ours: ${oursRows.length} verdicts (${oursAgg.unjudged} unjudged) · theirs: ${theirsRows.length} sanitized records`,
  );
  console.log("");
  console.log(formatGapTable(table));
  console.log("");
  console.log(
    "NOTE: directional gap analysis, not a leaderboard claim — judges and scoring pipelines differ (ours: calibrated GLM judge; theirs: gpt-4o-2024-08-06).",
  );
  const worst = table.rows
    .filter((r) => r.deltaPct !== null)
    .toSorted((a, b) => a.deltaPct - b.deltaPct)[0];
  if (worst && worst.deltaPct < 0) {
    console.log(
      `Largest gap: ${worst.type} (${worst.deltaPct.toFixed(1)} pts) — the type where L3 loses most against the zero-LLM-write design.`,
    );
  }

  const manifest = {
    timestamp: new Date().toISOString(),
    harness: "run-longmemos-gap.mjs",
    kit: KIT ?? `github.com/LongmemOS/longmemos-benchmarks public-audit-kit/${SPLIT}`,
    ours: OURS,
    oursOverall: oursAgg.overall,
    theirsOverall: theirsAgg.overall,
    unjudged: oursAgg.unjudged,
    rows: table.rows,
    overall: table.overall,
  };
  await writeFile(OUT, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\nWrote ${OUT}`);
}

// Entry-point guard: importing this module (e.g. from unit tests) must not run
// the gap analysis; only a direct `node run-longmemos-gap.mjs` invocation does.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`FATAL: ${e.message}`);
    process.exitCode = 1;
  });
}
