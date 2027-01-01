#!/usr/bin/env node
// ────────────────────────────────────────────────────────────────────────────
// store-invariants.mjs — L3 SQLite store-invariant health checks (QW-B, 2027-01-01)
//
// Deterministic, read-only, report-only integrity pass over an L3 store
// (l3.sqlite) and the cross-agent shared store (longterm-shared.sqlite).
// No LLM budget, no writes — safe to run against a live gateway-held DB.
//
// Grounded checks (re-grounded vs current main — the ledger's supersedes[]/
// supersededFromChunks/confirmedByChunks KV fields and the per-agent
// embedding-identity guard are NOT on current main; the live substrate is
// history[]/supersededBy on LongTermTypedFact, supersedes edges in l3_edges,
// and the shared-store l3_shared_kv identity mirror):
//
//   1. l3_kv['longterm_typed'] blob parses; facts well-formed; ids unique;
//      no duplicate ACTIVE slots (the typed tier is current-value-per-slot).
//   2. Every fact sourceChunkIds[] / provenance.chunkId resolves to a real
//      chunk (l3_message_chunks.chunk_id ∪ l1_archive/<chunkId>.jsonl).
//   3. Supersession consistency: a non-null supersededBy value must exist in
//      the store (some fact's value or a history entry); history entries are
//      well-formed { value, supersededAt }.
//   4. l3_edges rows parse; endpoints resolve against typed slots ∪ prose
//      dedupKeys ∪ fact ids. Unresolved endpoints are reported as LEGACY
//      warnings (pre-migration edge formats) — not failures.
//   5. l3_fact_facets rows reference facts that exist in the typed blob
//      (no orphan facet rows; the index is full-replaced per write).
//   6. Embedding-model identity: l3_shared_kv['embedding_model'] presence
//      (advisory — the publish-time adopt-on-missing path self-heals).
//   7. Markdown export sanity: <root>/longterm-typed.md exists and is
//      non-empty (exports are regenerated, not source of truth).
//   8. Shared mirror: l3_shared_longterm payloads parse; fact_id /
//      source_agent_id / dedup_key present; per-agent row counts.
//
// Exit codes: 0 normally (report-only by design); 1 on fatal open/parse
// errors, or on any [fail] finding with --strict.
//
// Usage:
//   node extensions/memory-l3/scripts/store-invariants.mjs \
//     [--root=<l3 dir>] [--shared-db=<path>] [--json] [--strict]
// Root resolution: --root → <cwd>/.openclaw/l3 → ~/.openclaw/workspace/.openclaw/l3
// Shared-store resolution: --shared-db → $OPENCLAW_SHARED_MEMORY_DIR/
//   longterm-shared.sqlite → ~/.openclaw/shared-memory/longterm-shared.sqlite
// ────────────────────────────────────────────────────────────────────────────

import { existsSync, readdirSync, statSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Max example ids rendered per finding (keeps reports bounded). */
export const MAX_EXAMPLES = 10;

/** Parse CLI args of the form --key=value (booleans as --key). */
export function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    const m = /^--([a-z0-9-]+)(?:=(.*))?$/.exec(arg);
    if (!m) continue;
    out[m[1]] = m[2] === undefined ? true : m[2];
  }
  return out;
}

/** Severity-ordered finding kinds produced by the checks. */
export const SEVERITIES = ["ok", "warn", "fail"];

function finding(check, severity, message) {
  return { check, severity, message };
}

/** Parse the longterm_typed KV blob. Returns { facts, problems }. */
export function parseTypedBlob(raw) {
  const problems = [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { facts: [], problems: [`longterm_typed blob is not JSON: ${err.message}`] };
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray(parsed.facts)) {
    return { facts: [], problems: ["longterm_typed blob has no facts[] array"] };
  }
  for (const [i, fact] of parsed.facts.entries()) {
    if (typeof fact !== "object" || fact === null) {
      problems.push(`facts[${i}] is not an object`);
      continue;
    }
    if (typeof fact.id !== "string" || fact.id.length === 0) {
      problems.push(`facts[${i}] has no string id`);
    }
    if (typeof fact.slot !== "string" || fact.slot.length === 0) {
      problems.push(`fact ${fact.id ?? i} has no string slot`);
    }
    if (typeof fact.value !== "string") {
      problems.push(`fact ${fact.id ?? i} has no string value`);
    }
  }
  return { facts: parsed.facts, problems };
}

/** Parse the longterm (prose) KV blob. Returns { facts, problems }. */
export function parseProseBlob(raw) {
  const problems = [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { facts: [], problems: [`longterm blob is not JSON: ${err.message}`] };
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray(parsed.facts)) {
    return { facts: [], problems: ["longterm blob has no facts[] array"] };
  }
  return { facts: parsed.facts, problems };
}

/**
 * Check 1: typed-fact structural invariants — unique ids, unique ACTIVE
 * slots (current-value-per-slot is the tier's core contract).
 */
export function checkTypedFacts(facts) {
  const findings = [];
  const idCounts = new Map();
  const activeSlotCounts = new Map();
  for (const fact of facts) {
    if (typeof fact?.id === "string") {
      idCounts.set(fact.id, (idCounts.get(fact.id) ?? 0) + 1);
    }
    if (!fact?.archived && typeof fact?.slot === "string") {
      activeSlotCounts.set(fact.slot, (activeSlotCounts.get(fact.slot) ?? 0) + 1);
    }
  }
  const dupIds = [...idCounts.entries()].filter(([, n]) => n > 1).map(([id]) => id);
  if (dupIds.length > 0) {
    findings.push(
      finding(
        "typed-facts",
        "fail",
        `${dupIds.length} duplicate fact id(s): ${dupIds.slice(0, MAX_EXAMPLES).join(", ")}`,
      ),
    );
  }
  const dupSlots = [...activeSlotCounts.entries()].filter(([, n]) => n > 1).map(([s]) => s);
  if (dupSlots.length > 0) {
    findings.push(
      finding(
        "typed-facts",
        "fail",
        `${dupSlots.length} slot(s) with more than one ACTIVE fact: ${dupSlots.slice(0, MAX_EXAMPLES).join(", ")}`,
      ),
    );
  }
  if (findings.length === 0) {
    findings.push(
      finding("typed-facts", "ok", `${facts.length} typed facts: ids unique, active slots unique`),
    );
  }
  return findings;
}

/**
 * Check 2: chunk references resolve. knownChunkIds is the union of
 * l3_message_chunks.chunk_id and l1_archive basenames (sans extension).
 */
export function checkChunkReferences(facts, knownChunkIds) {
  const findings = [];
  const known = new Set(knownChunkIds);
  const unresolved = new Set();
  for (const fact of facts) {
    for (const chunkId of Array.isArray(fact?.sourceChunkIds) ? fact.sourceChunkIds : []) {
      if (!known.has(chunkId)) unresolved.add(chunkId);
    }
    const provenanceChunk = fact?.provenance?.chunkId;
    if (typeof provenanceChunk === "string" && !known.has(provenanceChunk)) {
      unresolved.add(provenanceChunk);
    }
  }
  if (unresolved.size > 0) {
    const ids = [...unresolved];
    findings.push(
      finding(
        "chunk-refs",
        "fail",
        `${ids.length} chunk id(s) referenced by typed facts resolve in neither l3_message_chunks nor l1_archive: ${ids.slice(0, MAX_EXAMPLES).join(", ")}`,
      ),
    );
  } else {
    findings.push(
      finding("chunk-refs", "ok", "every sourceChunkIds/provenance.chunkId resolves in the store"),
    );
  }
  return findings;
}

/**
 * Check 3: supersession consistency on the current substrate —
 * history[]/supersededBy (KV-record fields on LongTermTypedFact).
 */
export function checkSupersession(facts) {
  const findings = [];
  const values = new Set();
  for (const fact of facts) {
    if (typeof fact?.value === "string") values.add(fact.value);
    if (Array.isArray(fact?.history)) {
      for (const entry of fact.history) {
        if (typeof entry?.value === "string") values.add(entry.value);
        else
          findings.push(
            finding(
              "supersession",
              "fail",
              `fact ${fact?.id} has a malformed history entry (no string value)`,
            ),
          );
      }
    }
  }
  const dangling = [];
  let supersededCount = 0;
  for (const fact of facts) {
    if (typeof fact?.supersededBy === "string" && fact.supersededBy.length > 0) {
      supersededCount += 1;
      if (!values.has(fact.supersededBy)) dangling.push(`${fact.id} -> ${fact.supersededBy}`);
    }
  }
  if (dangling.length > 0) {
    findings.push(
      finding(
        "supersession",
        "fail",
        `${dangling.length} supersededBy value(s) resolve to no fact/history value: ${dangling.slice(0, MAX_EXAMPLES).join("; ")}`,
      ),
    );
  }
  if (findings.length === 0) {
    findings.push(
      finding(
        "supersession",
        "ok",
        `${supersededCount} supersededBy link(s) recorded; all resolve in the store`,
      ),
    );
  }
  return findings;
}

/**
 * Check 4: l3_edges endpoint resolution. knownIds = typed slots ∪ prose
 * dedupKeys ∪ typed/prose fact ids. Unresolved endpoints are LEGACY-format
 * warnings (pre-migration edge data), never failures.
 */
export function checkEdges(edgeRows, knownIds) {
  const findings = [];
  const known = new Set(knownIds);
  const malformed = [];
  const unresolved = [];
  let resolved = 0;
  for (const [i, raw] of edgeRows.entries()) {
    let edge;
    try {
      edge = JSON.parse(raw);
    } catch {
      malformed.push(`row ${i}`);
      continue;
    }
    if (typeof edge?.a !== "string" || typeof edge?.b !== "string") {
      malformed.push(`row ${i}`);
      continue;
    }
    if (known.has(edge.a) && known.has(edge.b)) {
      resolved += 1;
    } else {
      unresolved.push(`${edge.a} ~ ${edge.b}`);
    }
  }
  if (malformed.length > 0) {
    findings.push(
      finding(
        "edges",
        "fail",
        `${malformed.length} malformed l3_edges row(s): ${malformed.slice(0, MAX_EXAMPLES).join(", ")}`,
      ),
    );
  }
  if (unresolved.length > 0) {
    findings.push(
      finding(
        "edges",
        "warn",
        `${unresolved.length} edge(s) with endpoints outside typed slots ∪ prose dedupKeys ∪ fact ids (legacy/pre-migration format — informational): ${unresolved.slice(0, MAX_EXAMPLES).join("; ")}`,
      ),
    );
  }
  if (findings.length === 0) {
    findings.push(finding("edges", "ok", `${resolved} edge(s) with both endpoints resolved`));
  } else if (resolved > 0) {
    findings.push(finding("edges", "ok", `${resolved} edge(s) with both endpoints resolved`));
  }
  return findings;
}

/** Check 5: no orphan facet rows — facet fact_ids must exist in the typed blob. */
export function checkFacets(facetFactIds, factIds) {
  const findings = [];
  const factIdSet = new Set(factIds);
  const orphans = [...new Set(facetFactIds)].filter((id) => !factIdSet.has(id));
  if (orphans.length > 0) {
    findings.push(
      finding(
        "facets",
        "fail",
        `${orphans.length} l3_fact_facets fact_id(s) missing from the typed blob: ${orphans.slice(0, MAX_EXAMPLES).join(", ")}`,
      ),
    );
  } else {
    findings.push(
      finding(
        "facets",
        "ok",
        `${new Set(facetFactIds).size} facet fact_id(s) all resolve in the typed blob`,
      ),
    );
  }
  return findings;
}

/** Check 6: shared-store embedding-model identity row (advisory). */
export function checkSharedIdentity(sharedKvRows) {
  const rows = new Map(sharedKvRows.map(([k, v]) => [k, v]));
  const identity = rows.get("embedding_model");
  if (typeof identity !== "string" || identity.length === 0) {
    return [
      finding(
        "shared-identity",
        "warn",
        "l3_shared_kv['embedding_model'] is unset — the publish-time adopt-on-missing path will self-heal on the next publish; no per-agent identity guard exists on current main (ledger drift: 330d19f20f8 not present)",
      ),
    ];
  }
  return [finding("shared-identity", "ok", `shared embedding identity: ${identity}`)];
}

/** Check 7: markdown export sanity (exports are regenerated, not truth). */
export function checkExportFile(exportPath, exportStats) {
  if (!exportStats || !exportStats.exists || exportStats.size <= 0) {
    return [
      finding(
        "export",
        "warn",
        `${exportPath} missing or empty — regenerated on the next writeLongTermTyped pass`,
      ),
    ];
  }
  return [
    finding(
      "export",
      "ok",
      `longterm-typed.md present (${exportStats.size} bytes, regenerated export)`,
    ),
  ];
}

/**
 * Check 8: shared mirror rows — payload JSON parses, identity fields
 * present, per-agent counts reported.
 */
export function checkSharedLongterm(rows) {
  const findings = [];
  const malformed = [];
  const missingFields = [];
  const perAgent = new Map();
  for (const row of rows) {
    const { factId, sourceAgentId, dedupKey, payload } = row;
    if (!factId || !sourceAgentId || !dedupKey) {
      missingFields.push(`${factId ?? "?"}/${sourceAgentId ?? "?"}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      malformed.push(factId ?? "?");
    }
    if (typeof parsed !== "object" || parsed === null) {
      malformed.push(factId ?? "?");
    }
    perAgent.set(sourceAgentId ?? "?", (perAgent.get(sourceAgentId ?? "?") ?? 0) + 1);
  }
  if (malformed.length > 0) {
    findings.push(
      finding(
        "shared-mirror",
        "fail",
        `${malformed.length} l3_shared_longterm payload(s) fail to parse: ${malformed.slice(0, MAX_EXAMPLES).join(", ")}`,
      ),
    );
  }
  if (missingFields.length > 0) {
    findings.push(
      finding(
        "shared-mirror",
        "fail",
        `${missingFields.length} row(s) missing fact_id/source_agent_id/dedup_key: ${missingFields.slice(0, MAX_EXAMPLES).join(", ")}`,
      ),
    );
  }
  if (findings.length === 0) {
    const counts = [...perAgent.entries()].map(([agent, n]) => `${agent}=${n}`).join(" ");
    findings.push(
      finding("shared-mirror", "ok", `${rows.length} shared row(s) parse cleanly (${counts})`),
    );
  }
  return findings;
}

/**
 * Orchestrates all pure checks over raw store inputs.
 * input: { typedRaw, proseRaw, knownChunkIds, edgeRows, facetFactIds,
 *          exportPath, exportStats, sharedKvRows, sharedLongtermRows }
 * Returns { findings, summary } with severity counts.
 */
export function collectStoreInvariants(input) {
  const findings = [];
  const typed = parseTypedBlob(input.typedRaw ?? "");
  for (const problem of typed.problems) {
    findings.push(finding("typed-blob", "fail", problem));
  }
  if (typed.problems.length === 0) {
    findings.push(finding("typed-blob", "ok", "longterm_typed blob parses"));
  }
  const prose = parseProseBlob(input.proseRaw ?? "null");
  const proseProblems = prose.problems.filter((p) => !p.startsWith("longterm blob has no"));
  for (const problem of proseProblems) {
    findings.push(finding("prose-blob", "fail", problem));
  }

  if (typed.facts.length > 0 || typed.problems.length === 0) {
    findings.push(...checkTypedFacts(typed.facts));
    findings.push(...checkChunkReferences(typed.facts, input.knownChunkIds ?? []));
    findings.push(...checkSupersession(typed.facts));
    findings.push(
      ...checkEdges(input.edgeRows ?? [], [
        ...typed.facts.map((f) => f?.slot).filter((s) => typeof s === "string"),
        ...prose.facts.map((f) => f?.dedupKey).filter((s) => typeof s === "string"),
        ...typed.facts.map((f) => f?.id).filter((s) => typeof s === "string"),
        ...prose.facts.map((f) => f?.id).filter((s) => typeof s === "string"),
      ]),
    );
    findings.push(
      ...checkFacets(
        input.facetFactIds ?? [],
        typed.facts.map((f) => f?.id),
      ),
    );
  }
  findings.push(...checkExportFile(input.exportPath ?? "", input.exportStats));
  findings.push(...checkSharedIdentity(input.sharedKvRows ?? []));
  findings.push(...checkSharedLongterm(input.sharedLongtermRows ?? []));

  const summary = { ok: 0, warn: 0, fail: 0 };
  for (const f of findings) summary[f.severity] += 1;
  return { findings, summary };
}

/** Render findings as a human-readable report. */
export function renderReport(report, dbPath, sharedDbPath) {
  const lines = [];
  lines.push("# L3 store-invariant report");
  lines.push(`db: ${dbPath}`);
  if (sharedDbPath) lines.push(`shared: ${sharedDbPath}`);
  lines.push("");
  for (const f of report.findings) {
    lines.push(`[${f.severity.toUpperCase().padEnd(4)}] ${f.check}: ${f.message}`);
  }
  lines.push("");
  lines.push(
    `summary: ${report.summary.ok} ok / ${report.summary.warn} warn / ${report.summary.fail} fail`,
  );
  return lines.join("\n");
}

/** ── CLI ──────────────────────────────────────────────────────────────── */

function resolveRoot(cliRoot) {
  if (typeof cliRoot === "string" && cliRoot.length > 0) return path.resolve(cliRoot);
  const cwdDefault = path.join(process.cwd(), ".openclaw", "l3");
  if (existsSync(path.join(cwdDefault, "l3.sqlite"))) return cwdDefault;
  return path.join(os.homedir(), ".openclaw", "workspace", ".openclaw", "l3");
}

function resolveSharedDbPath(cliSharedDb) {
  if (typeof cliSharedDb === "string" && cliSharedDb.length > 0) return path.resolve(cliSharedDb);
  const envDir = process.env.OPENCLAW_SHARED_MEMORY_DIR;
  const dir =
    envDir && envDir.length > 0 ? envDir : path.join(os.homedir(), ".openclaw", "shared-memory");
  return path.join(dir, "longterm-shared.sqlite");
}

function readKvRows(db) {
  return db
    .prepare("SELECT key, value FROM l3_kv")
    .all()
    .map((r) => [r.key, r.value]);
}

function readEdges(db) {
  return db
    .prepare("SELECT data FROM l3_edges")
    .all()
    .map((r) => r.data);
}

function readFacetFactIds(db) {
  return db
    .prepare("SELECT DISTINCT fact_id FROM l3_fact_facets")
    .all()
    .map((r) => r.fact_id);
}

function readChunkIds(db) {
  return db
    .prepare("SELECT DISTINCT chunk_id FROM l3_message_chunks")
    .all()
    .map((r) => r.chunk_id);
}

function archiveChunkIds(root) {
  const archiveDir = path.join(root, "l1_archive");
  try {
    return readdirSync(archiveDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => f.slice(0, -".jsonl".length));
  } catch {
    return [];
  }
}

function readSharedRows(sharedDbPath) {
  if (!existsSync(sharedDbPath)) return { kvRows: [], longtermRows: [], present: false };
  const db = new DatabaseSync(sharedDbPath, { readOnly: true });
  try {
    const kvRows = db
      .prepare("SELECT key, value FROM l3_shared_kv")
      .all()
      .map((r) => [r.key, r.value]);
    const longtermRows = db
      .prepare("SELECT fact_id, source_agent_id, dedup_key, payload FROM l3_shared_longterm")
      .all()
      .map((r) => ({
        factId: r.fact_id,
        sourceAgentId: r.source_agent_id,
        dedupKey: r.dedup_key,
        payload: r.payload,
      }));
    return { kvRows, longtermRows, present: true };
  } finally {
    db.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = resolveRoot(args.root);
  const dbPath = path.join(root, "l3.sqlite");
  if (!existsSync(dbPath)) {
    console.error(`error: no l3.sqlite under ${root} — pass --root=<l3 dir>`);
    process.exit(1);
  }
  const sharedDbPath = resolveSharedDbPath(args["shared-db"]);

  const db = new DatabaseSync(dbPath, { readOnly: true });
  let input;
  try {
    const kv = readKvRows(db);
    const kvMap = new Map(kv);
    const shared = readSharedRows(sharedDbPath);
    const exportPath = path.join(root, "longterm-typed.md");
    let exportStats = null;
    try {
      const st = statSync(exportPath);
      exportStats = { exists: true, size: st.size };
    } catch {
      exportStats = { exists: false, size: 0 };
    }
    input = {
      typedRaw: kvMap.get("longterm_typed") ?? "",
      proseRaw: kvMap.get("longterm") ?? "",
      knownChunkIds: [...readChunkIds(db), ...archiveChunkIds(root)],
      edgeRows: readEdges(db),
      facetFactIds: readFacetFactIds(db),
      exportPath,
      exportStats,
      sharedKvRows: shared.kvRows,
      sharedLongtermRows: shared.longtermRows,
    };
    if (!shared.present) {
      // Shared store absent is a warn, not fatal (single-agent installs).
      input.sharedKvRows = [];
      input.sharedLongtermRows = [];
    }
  } finally {
    db.close();
  }

  const report = collectStoreInvariants(input);
  if (args.json) {
    console.log(JSON.stringify({ dbPath, sharedDbPath, ...report }, null, 2));
  } else {
    console.log(renderReport(report, dbPath, existsSync(sharedDbPath) ? sharedDbPath : null));
  }
  if (args.strict && report.summary.fail > 0) process.exit(1);
}

// Run only when invoked as a CLI entry point (tests import the pure fns).
if (process.argv[1] && process.argv[1].endsWith("store-invariants.mjs")) {
  await main();
}
