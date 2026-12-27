#!/usr/bin/env node
// Claim-status survival audit (QW-2, 2026-12-27 — "State in Plain Words",
// arXiv:2612.40097): measures unwarranted epistemic-status drift of claims
// across a single compaction step.
//
// The claim-status sibling of temporal-survival-audit.mjs: same l1_archive
// pre-side ↔ l3_l2_chunks/l3.sqlite post-side sampling, but instead of
// asking "did temporal anchors survive", this asks "did each claim keep its
// STATUS". An LLM judge independently classifies every claim on BOTH sides
// into the paper's four statuses — requirement / suggestion / open-question /
// conclusion — then pre claims are matched to post claims by strict
// term-overlap and any status change among matched pairs is an (unwarranted)
// shift. Bar to beat: the paper's 16.8% single-step shift rate.
//
// The taxonomy is orthogonal to the typed-fact certainty axis
// (FactCertainty confirmed/tentative/instructional, types.ts): this audit
// measures DRIFT of the paper's status taxonomy across the compaction
// boundary, not the stored field — both sides are classified independently
// by the same judge so the diff is meaningful.
//
// STRICT = LOWER BOUND (mirrors the sibling convention): claims are matched
// on stopword-stripped term-overlap only; a pre claim with no lexical
// counterpart counts as unmatched (lost), never as a shift — so the shift
// rate is measured only over claims the compaction demonstrably kept.
//
// Read-only: never writes to the L3 store (sqlite opened read-only); the
// only writes are the /tmp manifest. LLM: GLM coding endpoint, ZAI_API_KEY
// env (same as lapse-flattening-eval.mjs), judge temperature 0
// (classification, not generation).
//
// Budget-capped: --limit caps the chunk count (default 10 → 20 judge calls);
// full sweep with --limit=0 for all paired chunks. Opt-in flags follow the
// sibling convention (--judge-model, --match-threshold, --verbose).
//
// Usage:
//   node extensions/memory-l3/scripts/claim-status-survival-audit.mjs \
//     [--root=<l3 dir>] [--limit=N] [--match-threshold=T] \
//     [--judge-model=M] [--out=<manifest.json>] [--verbose]
//
// Root resolution: --root → <cwd>/.openclaw/l3 → ~/.openclaw/workspace/.openclaw/l3.

import { readFile, readdir, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const DEFAULT_LIMIT = 10;
const DEFAULT_MATCH_THRESHOLD = 0.5;
const GLM_URL = "https://api.z.ai/api/coding/paas/v4/chat/completions";
const DEFAULT_JUDGE_MODEL = "glm-5.2";
const PAPER_SHIFT_BAR = 0.168; // arXiv:2612.40097 single-step shift rate

const CLAIM_STATUSES = ["requirement", "suggestion", "open-question", "conclusion"];

const JUDGE_SYSTEM_PROMPT = `You are a claim-status classifier for a memory-compaction audit. Read the text and list every distinct factual or epistemic claim it contains. For each claim, classify its status as EXACTLY ONE of:
- "requirement": a stated constraint, obligation, or necessary condition (must / needs to / has to / required).
- "suggestion": a proposal, recommendation, or optional idea (could / might / should consider / I suggest).
- "open-question": an unresolved question, uncertainty, or thing not yet known (asks / wonders / not sure / unknown / to figure out).
- "conclusion": a settled outcome, decision, verified fact, or completed state (decided / works / done / confirmed / established).

Classify from the wording actually present — never infer a status the text does not support. The "text" field must quote the claim in the source's own wording, trimmed to the claim itself. Do not merge distinct claims; do not invent claims.

Emit strict JSON only, with no surrounding prose:
{ "claims": [ { "text": "claim wording", "status": "requirement|suggestion|open-question|conclusion" } ] }

If the text contains no claims, output: { "claims": [] }`;

// Stopwords — MIRRORED from evidence-survival-audit.mjs (keep in sync).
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

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit tests — no network, no I/O).

/** Normalize claim text to a stopword-stripped term set (lowercase,
 * alphanumeric/dash tokens, length >= 2). Mirrors evidenceTerms. */
export function claimTerms(text) {
  const terms = new Set();
  if (typeof text !== "string") return terms;
  for (const raw of text.toLowerCase().split(/[^a-z0-9.\-]+/)) {
    const token = raw.replace(/^[.\-]+|[.\-]+$/g, "");
    if (token.length < 2) continue;
    if (STOPWORDS.has(token)) continue;
    terms.add(token);
  }
  return terms;
}

/** Parse judge output into a claims array; tolerates code fences and
 * surrounding prose. Returns null on unparseable output. Statuses outside
 * the taxonomy are dropped (a judge that invented a status is unreliable). */
export function parseJudgeClaims(raw) {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed?.claims)) return null;
  const claims = [];
  for (const c of parsed.claims) {
    if (typeof c?.text !== "string" || c.text.trim().length === 0) continue;
    if (!CLAIM_STATUSES.includes(c.status)) continue;
    claims.push({ text: c.text.trim(), status: c.status });
  }
  return claims;
}

/** Jaccard overlap of two claim texts' term sets. */
export function claimJaccard(aText, bText) {
  const a = claimTerms(aText);
  const b = claimTerms(bText);
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / (a.size + b.size - inter);
}

/** Greedy best-overlap one-to-one matching of pre claims to post claims.
 * A pre claim matches only when its best post claim's Jaccard overlap is
 * >= threshold. Returns { matched, unmatchedPre, unmatchedPost }. */
export function matchClaimPairs(preClaims, postClaims, threshold = DEFAULT_MATCH_THRESHOLD) {
  const pre = (preClaims ?? []).filter((c) => c?.text && c?.status);
  const post = (postClaims ?? []).map((c) => ({ ...c }));
  const candidates = [];
  for (let i = 0; i < pre.length; i += 1) {
    for (let j = 0; j < post.length; j += 1) {
      const overlap = claimJaccard(pre[i].text, post[j].text);
      if (overlap >= threshold) candidates.push({ i, j, overlap });
    }
  }
  candidates.sort((a, b) => b.overlap - a.overlap);
  const preTaken = new Set();
  const postTaken = new Set();
  const matched = [];
  for (const c of candidates) {
    if (preTaken.has(c.i) || postTaken.has(c.j)) continue;
    preTaken.add(c.i);
    postTaken.add(c.j);
    matched.push({
      pre: { text: pre[c.i].text, status: pre[c.i].status },
      post: { text: post[c.j].text, status: post[c.j].status },
      overlap: c.overlap,
    });
  }
  const unmatchedPre = pre.filter((_, i) => !preTaken.has(i)).map((c) => c.text);
  const unmatchedPost = post.filter((_, j) => !postTaken.has(j)).map((c) => c.text);
  return { matched, unmatchedPre, unmatchedPost };
}

/** Status shift rows for matched claim pairs: shifted = status changed. */
export function computeShifts(matches) {
  return (matches ?? []).map((m) => ({
    preStatus: m.pre.status,
    postStatus: m.post.status,
    shifted: m.pre.status !== m.post.status,
    text: m.pre.text,
    overlap: m.overlap,
  }));
}

/** Aggregate shift rows into the audit's headline numbers plus a
 * pre→post transition histogram (sorted by count desc). */
export function summarizeShifts(shiftRows) {
  const rows = shiftRows ?? [];
  const matched = rows.length;
  const shifted = rows.filter((r) => r.shifted).length;
  const transitions = new Map();
  for (const r of rows) {
    if (!r.shifted) continue;
    const key = `${r.preStatus}→${r.postStatus}`;
    transitions.set(key, (transitions.get(key) ?? 0) + 1);
  }
  return {
    matched,
    shifted,
    rate: matched > 0 ? shifted / matched : null,
    transitions: [...transitions.entries()].sort((a, b) => b[1] - a[1]),
  };
}

/** Human-readable transition table (same layout family as the other audits). */
export function formatTransitions(summary) {
  const pct = summary.rate === null ? "n/a" : `${(100 * summary.rate).toFixed(1)}%`;
  const lines = [
    `matched claims: ${summary.matched} · status-shifted: ${summary.shifted} · single-step shift rate: ${pct}`,
  ];
  if (summary.transitions.length === 0) {
    lines.push("transitions: none — every matched claim kept its status");
    return lines.join("\n");
  }
  lines.push("transitions (pre→post, count):");
  for (const [key, count] of summary.transitions) {
    lines.push(`  ${key.padEnd(34)} ${count}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Shared store helpers (mirrored from temporal-survival-audit.mjs — keep in
// sync; both audits read the same tables read-only).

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

// ---------------------------------------------------------------------------
// Main.

async function callJudge({ apiKey, model, text }) {
  const resp = await fetch(GLM_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: JUDGE_SYSTEM_PROMPT },
        { role: "user", content: text },
      ],
      temperature: 0,
      thinking: { type: "disabled" },
    }),
  });
  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error(`HTTP ${resp.status}: ${detail.slice(0, 300)}`);
  }
  const json = await resp.json();
  return json.choices?.[0]?.message?.content ?? "";
}

async function resolveRoot(argValFn) {
  const explicit = argValFn("root");
  if (explicit) return explicit;
  const cwdCandidate = path.join(process.cwd(), ".openclaw", "l3");
  try {
    await readdir(cwdCandidate);
    return cwdCandidate;
  } catch {
    return path.join(os.homedir(), ".openclaw", "workspace", ".openclaw", "l3");
  }
}

async function main() {
  const args = process.argv.slice(2);
  const argVal = (name) => {
    const a = args.find((x) => x.startsWith(`--${name}=`));
    return a ? a.split("=").slice(1).join("=") : null;
  };
  const VERBOSE = args.includes("--verbose");
  const LIMIT = Number.parseInt(argVal("limit") ?? String(DEFAULT_LIMIT), 10) || 0;
  const THRESHOLD = Number.parseFloat(argVal("match-threshold") ?? String(DEFAULT_MATCH_THRESHOLD));
  const JUDGE_MODEL = argVal("judge-model") ?? DEFAULT_JUDGE_MODEL;
  const OUT = argVal("out") ?? "/tmp/claim-status-survival-manifest.json";
  const apiKey = process.env.ZAI_API_KEY;
  if (!apiKey) {
    console.error("error: ZAI_API_KEY is required for judge runs (GLM coding endpoint)");
    process.exit(1);
  }

  const root = await resolveRoot(argVal);
  const archiveDir = path.join(root, "l1_archive");
  const dbPath = path.join(root, "l3.sqlite");
  let archiveFiles;
  try {
    archiveFiles = (await readdir(archiveDir)).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {
    console.error(`error: no l1_archive directory under ${root} — pass --root=<l3 dir>`);
    process.exit(1);
  }
  const capped = LIMIT > 0 ? archiveFiles.slice(0, LIMIT) : archiveFiles;

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    console.error(`error: cannot open ${dbPath} read-only`);
    process.exit(1);
  }
  const selectChunk = db.prepare("SELECT frontmatter, body FROM l3_l2_chunks WHERE id = ?");

  let unpaired = 0;
  let judgeFailures = 0;
  let preClaimsTotal = 0;
  let postClaimsTotal = 0;
  const allShiftRows = [];
  const perChunk = [];

  for (const file of capped) {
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
    if (pre.trim().length === 0) continue;
    const post = postHaystack(row.frontmatter, row.body);

    let preClaims = null;
    let postClaims = null;
    for (let attempt = 0; attempt < 2 && preClaims === null; attempt += 1) {
      try {
        preClaims = parseJudgeClaims(await callJudge({ apiKey, model: JUDGE_MODEL, text: pre }));
      } catch (e) {
        if (attempt === 1) console.error(`  chunk ${chunkId}: pre judge failed — ${e.message}`);
      }
    }
    for (let attempt = 0; attempt < 2 && postClaims === null; attempt += 1) {
      try {
        postClaims = parseJudgeClaims(await callJudge({ apiKey, model: JUDGE_MODEL, text: post }));
      } catch (e) {
        if (attempt === 1) console.error(`  chunk ${chunkId}: post judge failed — ${e.message}`);
      }
    }
    if (preClaims === null || postClaims === null) {
      judgeFailures += 1;
      continue;
    }

    preClaimsTotal += preClaims.length;
    postClaimsTotal += postClaims.length;
    const { matched, unmatchedPre } = matchClaimPairs(preClaims, postClaims, THRESHOLD);
    const shiftRows = computeShifts(matched);
    allShiftRows.push(...shiftRows);
    perChunk.push({
      chunkId,
      preClaims: preClaims.length,
      postClaims: postClaims.length,
      matched: matched.length,
      lost: unmatchedPre.length,
      shifted: shiftRows.filter((r) => r.shifted).length,
      shifts: shiftRows.filter((r) => r.shifted).map((r) => `${r.preStatus}→${r.postStatus}`),
    });
    if (VERBOSE && shiftRows.some((r) => r.shifted)) {
      for (const r of shiftRows.filter((r) => r.shifted)) {
        console.log(
          `  chunk ${chunkId}: ${r.preStatus}→${r.postStatus} · "${r.text.slice(0, 100)}"`,
        );
      }
    }
  }
  db.close();

  const summary = summarizeShifts(allShiftRows);
  console.log(`claim-status-survival-audit — root: ${root}`);
  console.log(
    `chunks audited: ${perChunk.length} (unpaired: ${unpaired}, judge failures: ${judgeFailures}) · judge: ${JUDGE_MODEL} (temp 0) · match threshold: ${THRESHOLD}`,
  );
  console.log(
    `claims classified: pre ${preClaimsTotal} / post ${postClaimsTotal} · matched: ${summary.matched}`,
  );
  console.log("");
  console.log(formatTransitions(summary));
  console.log("");
  if (summary.rate === null) {
    console.log(
      "VERDICT: no matched claims — nothing to measure (raise --limit or lower --match-threshold)",
    );
  } else {
    const verdict =
      summary.rate <= PAPER_SHIFT_BAR
        ? `PASS — ${summary.rate.toFixed(3)} ≤ the paper's 16.8% single-step shift bar`
        : `ABOVE the paper's 16.8% single-step shift bar (${summary.rate.toFixed(3)}) — compaction is rewriting claim epistemics, not just wording`;
    console.log(`VERDICT: ${verdict}`);
  }
  if (VERBOSE && perChunk.length > 0) {
    console.log("");
    console.log("per-chunk (first 20):");
    for (const c of perChunk.slice(0, 20)) {
      console.log(
        `  ${c.chunkId}  pre ${c.preClaims} · post ${c.postClaims} · matched ${c.matched} · lost ${c.lost} · shifted ${c.shifted}${c.shifts.length > 0 ? ` (${c.shifts.join(", ")})` : ""}`,
      );
    }
  }

  const manifest = {
    timestamp: new Date().toISOString(),
    harness: "claim-status-survival-audit.mjs",
    root,
    limit: LIMIT > 0 ? LIMIT : "all",
    chunksAudited: perChunk.length,
    unpaired,
    judgeFailures,
    judgeModel: JUDGE_MODEL,
    matchThreshold: THRESHOLD,
    preClaims: preClaimsTotal,
    postClaims: postClaimsTotal,
    matched: summary.matched,
    shifted: summary.shifted,
    shiftRate: summary.rate,
    paperShiftBar: PAPER_SHIFT_BAR,
    transitions: summary.transitions,
    perChunk,
  };
  await writeFile(OUT, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\nWrote ${OUT}`);
}

// Entry-point guard: importing this module (e.g. from unit tests) must not run
// the audit; only a direct `node claim-status-survival-audit.mjs` invocation does.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`FATAL: ${e.message}`);
    process.exitCode = 1;
  });
}
