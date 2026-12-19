import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  closeMemorySqliteWalMaintenance,
  configureMemorySqliteWalMaintenance,
  ensureDir,
  parseEmbedding,
  requireNodeSqlite,
} from "openclaw/plugin-sdk/memory-core-host-engine-storage";
import { runSqliteImmediateTransactionSync } from "openclaw/plugin-sdk/sqlite-runtime";
import {
  type FrontmatterDocument,
  INITIAL_INSIGHT_FRONTMATTER,
  INITIAL_L3_STATE,
  INITIAL_LONG_TERM_FRONTMATTER,
  INITIAL_LONG_TERM_TYPED_FRONTMATTER,
  type InsightFrontmatter,
  type L2ChunkFrontmatter,
  type L3EpochFrontmatter,
  type L3State,
  type LongTermFrontmatter,
  type LongTermTypedFrontmatter,
  type LongTermTypedFact,
  type MessageChunk,
  type MessageChunkFacets,
  type Entity,
  type TopicLink,
  type RetrievalSignal,
  type L3MetricEntry,
} from "./types.js";

const DB_FILENAME = "l3.sqlite";
const L1_ARCHIVE_DIR = "l1_archive";
const L2_DIR = "l2";
const L3_DIR = "l3";
const LONG_TERM_FILENAME = "longterm.md";
const LONG_TERM_TYPED_FILENAME = "longterm-typed.md";

const KV_STATE = "state";
const KV_LONG_TERM = "longterm";
const KV_LONG_TERM_TYPED = "longterm_typed";
const KV_INSIGHTS = "insights";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS l3_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS l3_l2_chunks (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  frontmatter TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS l3_l2_chunks_created ON l3_l2_chunks (created_at, id);
CREATE TABLE IF NOT EXISTS l3_epochs (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  frontmatter TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS l3_epochs_created ON l3_epochs (created_at, id);
CREATE TABLE IF NOT EXISTS l3_message_chunks (
  id TEXT PRIMARY KEY,
  chunk_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  start_msg_index INTEGER NOT NULL,
  end_msg_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  embedding TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  actor TEXT,
  channel TEXT
);
CREATE INDEX IF NOT EXISTS l3_message_chunks_chunk ON l3_message_chunks (chunk_id, seq);
-- Facet indexes live in FACET_INDEXES_SQL: they can only be created after
-- ensureMessageFacetColumns() has added the actor/channel columns to
-- pre-facet databases (CREATE INDEX on a missing column would throw).
CREATE TABLE IF NOT EXISTS l3_entities (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
-- Typed-fact facet axes (QW-2 2026-11-08, Axis-LoRA): queryable person/date/
-- place columns derived from the structured typed-fact fields at every
-- writeLongTermTyped pass (full-replace, so the index is self-backfilling).
-- Actor facets for message chunks live on l3_message_chunks (actor/channel
-- columns); this table covers the typed-fact axes embedding models are
-- near-blind to (date/place swaps).
CREATE TABLE IF NOT EXISTS l3_fact_facets (
  fact_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (fact_id, kind, value)
);
CREATE INDEX IF NOT EXISTS l3_fact_facets_kind_value ON l3_fact_facets (kind, value);
CREATE TABLE IF NOT EXISTS l3_topic_links (
  source_chunk_id TEXT NOT NULL,
  target_chunk_id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (source_chunk_id, target_chunk_id)
);
CREATE TABLE IF NOT EXISTS l3_retrieval_signals (
  fact_id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS l3_edges (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS l3_hype_queries (
  fact_id TEXT NOT NULL,
  query_seq INTEGER NOT NULL,
  query_text TEXT NOT NULL,
  embedding TEXT NOT NULL,
  PRIMARY KEY (fact_id, query_seq)
);
CREATE INDEX IF NOT EXISTS l3_hype_queries_fact ON l3_hype_queries (fact_id);
CREATE TABLE IF NOT EXISTS l3_metrics (
  session_id TEXT NOT NULL,
  consolidations INTEGER NOT NULL DEFAULT 0,
  promotions INTEGER NOT NULL DEFAULT 0,
  demotions INTEGER NOT NULL DEFAULT 0,
  merges INTEGER NOT NULL DEFAULT 0,
  tokens_spent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS l3_metrics_created ON l3_metrics (created_at, session_id);
CREATE TABLE IF NOT EXISTS retrieval_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  session_key TEXT,
  intent_class TEXT,
  preset TEXT,
  top_k INTEGER,
  fact_ids TEXT NOT NULL,
  est_tokens INTEGER,
  source TEXT NOT NULL DEFAULT 'engine'
);
CREATE INDEX IF NOT EXISTS retrieval_events_session ON retrieval_events (session_id, ts);
CREATE INDEX IF NOT EXISTS retrieval_events_session_key ON retrieval_events (session_key);
CREATE TABLE IF NOT EXISTS retrieval_outcomes (
  session_key TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  detail TEXT
);
`;

const FACET_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS l3_message_chunks_actor ON l3_message_chunks (actor);
CREATE INDEX IF NOT EXISTS l3_message_chunks_channel ON l3_message_chunks (channel);
`;

/**
 * Idempotent column migration for databases created before the actor/channel
 * facets existed (EGCForest-style facets, 2026-10-17). SQLite has no
 * ADD COLUMN IF NOT EXISTS, so guard with PRAGMA table_info. NULLable —
 * legacy rows stay null (facet-free) until backfilled.
 */
function ensureMessageFacetColumns(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info(l3_message_chunks)").all() as Array<{
    name: string;
  }>;
  const names = new Set(columns.map((c) => c.name));
  if (!names.has("actor")) {
    db.exec("ALTER TABLE l3_message_chunks ADD COLUMN actor TEXT");
  }
  if (!names.has("channel")) {
    db.exec("ALTER TABLE l3_message_chunks ADD COLUMN channel TEXT");
  }
}

/** Facet axis kinds indexed for typed facts (QW-2 2026-11-08, Axis-LoRA). */
export type FactFacetKind = "person" | "date" | "place";

/**
 * One queryable facet axis value on a typed fact. Values are normalized
 * (trimmed, lowercased; dates as UTC YYYY-MM-DD) for exact-match filtering.
 */
export type FactFacet = { kind: FactFacetKind; value: string };

/** Slot-pattern heuristic: slots naming a location carry a place facet. */
const PLACE_SLOT_PATTERN = /locat|city|country|place|address|timezone/;

/**
 * Derive person/date/place facet axes from a typed fact's structured fields.
 * Pure and total — missing fields simply yield no facets for that kind.
 * Person facets come from `participants`, date facets from `eventTime` and
 * `mentionTime` (UTC YYYY-MM-DD), place facets from location-like slot values.
 * These axes exist because embedding models are near-blind to date/place
 * swaps (Axis-LoRA); facets are a boost/filter signal, never the sole signal.
 */
export function extractFactFacets(fact: LongTermTypedFact): FactFacet[] {
  const facets: FactFacet[] = [];
  for (const participant of fact.participants ?? []) {
    const value = participant.trim().toLowerCase();
    if (value.length > 0) {
      facets.push({ kind: "person", value });
    }
  }
  const dates = new Set<string>();
  for (const t of [fact.eventTime, fact.mentionTime]) {
    if (typeof t === "number" && Number.isFinite(t) && t >= 0) {
      dates.add(new Date(t).toISOString().slice(0, 10));
    }
  }
  for (const value of dates) {
    facets.push({ kind: "date", value });
  }
  if (PLACE_SLOT_PATTERN.test(fact.slot.toLowerCase())) {
    const value = fact.value.trim().toLowerCase();
    if (value.length > 0) {
      facets.push({ kind: "place", value });
    }
  }
  return facets;
}

/**
 * Full-replace sync of the typed-fact facet index. The typed tier is
 * rewritten wholesale on every writeLongTermTyped pass (the KV blob is the
 * source of truth), so mirroring that semantic keeps the index consistent
 * and self-backfilling: the first consolidation after this ships rebuilds
 * facets for every existing fact — no separate migration pass needed.
 */
function syncFactFacets(db: DatabaseSync, facts: ReadonlyArray<LongTermTypedFact>): void {
  runSqliteImmediateTransactionSync(db, () => {
    db.exec("DELETE FROM l3_fact_facets");
    const insert = db.prepare(
      "INSERT OR REPLACE INTO l3_fact_facets (fact_id, kind, value) VALUES (?, ?, ?)",
    );
    for (const fact of facts) {
      for (const facet of extractFactFacets(fact)) {
        insert.run(fact.id, facet.kind, facet.value);
      }
    }
  });
}

/**
 * SQLite-backed storage for one L3 root.
 *
 * Canonical state lives in a dedicated per-root database at `<root>/l3.sqlite`
 * (WAL). A dedicated DB — rather than the shared per-agent `openclaw-agent.sqlite`
 * — is justified by L3's distinct schema, embedding volume, and workspace-scoped
 * lifecycle (the same reasoning behind the cross-agent shared store; see the
 * decision record in `AGENTS.md`). `new Storage(root)` and `fromWorkspace` keep
 * their original signatures so every caller and test is unchanged.
 *
 * Human-inspectable tiers (`l2/*.md`, `l3/*.md`, `longterm.md`,
 * `longterm-typed.md`) are written through as regenerated EXPORTS after each
 * commit so operators keep their grep/diff workflow; reads always come from the
 * DB, so the exports can never drift from the source of truth. The raw L1
 * archive (`l1_archive/*.jsonl`) stays a file — it is an append-only replay
 * artifact, not index state.
 */
/** Retrieval telemetry event (ARCH-2 v1, 2026-11-11 — MemCon correlation join).
 * Written fire-and-forget at both engine injection lanes; never blocks assembly. */
export type RetrievalEventRow = {
  ts: number;
  sessionId: string;
  sessionKey?: string | null;
  intentClass?: string | null;
  preset?: string | null;
  topK?: number | null;
  factIds: string[];
  estTokens?: number | null;
  source: string;
};

/** Terminal run outcome, upserted per session_key (offline join lane). */
export type RetrievalOutcomeRow = {
  sessionKey: string;
  ts: number;
  ok: boolean;
  detail?: string | null;
};

export class Storage {
  readonly root: string;
  private db: DatabaseSync | null = null;

  constructor(root: string) {
    this.root = root;
  }

  /**
   * Create a Storage rooted at `<workspaceDir>/.openclaw/l3/`. Falls back to
   * a per-process temp dir when no workspaceDir is available so engines can
   * still operate in test environments without a workspace.
   */
  static fromWorkspace(workspaceDir: string | undefined): Storage {
    if (workspaceDir && workspaceDir.length > 0) {
      return new Storage(path.join(workspaceDir, ".openclaw", "l3"));
    }
    const fallback = path.join(os.tmpdir(), `openclaw-memory-l3-${randomUUID()}`);
    return new Storage(fallback);
  }

  /** Open (once) and return the per-root WAL database, ensuring the L3 schema. */
  private database(): DatabaseSync {
    if (this.db) {
      return this.db;
    }
    ensureDir(this.root);
    const dbPath = path.join(this.root, DB_FILENAME);
    const { DatabaseSync } = requireNodeSqlite();
    const db = new DatabaseSync(dbPath);
    try {
      configureMemorySqliteWalMaintenance(db, { busyTimeoutMs: 5000, databasePath: dbPath });
      db.exec(SCHEMA_SQL);
      ensureMessageFacetColumns(db);
      db.exec(FACET_INDEXES_SQL);
    } catch (err) {
      try {
        closeMemorySqliteWalMaintenance(db);
        db.close();
      } catch {
        // Preserve the original open error; cleanup failure is secondary.
      }
      throw err;
    }
    this.db = db;
    return db;
  }

  /** Close the database handle. Safe to call when never opened. */
  close(): void {
    if (!this.db) {
      return;
    }
    closeMemorySqliteWalMaintenance(this.db);
    this.db.close();
    this.db = null;
  }

  async ensureLayout(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    await fs.mkdir(path.join(this.root, L1_ARCHIVE_DIR), { recursive: true });
    // Open the DB up front so a fresh root is immediately usable.
    this.database();
  }

  // -----------------------------------------------------------------
  // Engine state
  // -----------------------------------------------------------------

  /** Read engine state, returning a fresh INITIAL_L3_STATE when absent. */
  async readState(): Promise<L3State> {
    const raw = this.readKv(KV_STATE);
    if (raw === null) {
      return { ...INITIAL_L3_STATE };
    }
    return { ...INITIAL_L3_STATE, ...(JSON.parse(raw) as Partial<L3State>) };
  }

  async writeState(state: L3State): Promise<void> {
    this.writeKv(KV_STATE, JSON.stringify(state));
  }

  // -----------------------------------------------------------------
  // L1 archive — append-only replay artifact, kept as a JSONL file
  // -----------------------------------------------------------------

  /** Append one JSONL record to the L1 archive for `chunkId`. */
  async appendL1Archive(chunkId: string, entry: unknown): Promise<void> {
    const target = path.join(this.root, L1_ARCHIVE_DIR, `${chunkId}.jsonl`);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.appendFile(target, `${JSON.stringify(entry)}\n`, "utf8");
  }

  // -----------------------------------------------------------------
  // L2 chunks (summary tier) — DB canonical, markdown export
  // -----------------------------------------------------------------

  async writeL2Chunk(frontmatter: L2ChunkFrontmatter, body: string): Promise<string> {
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      db.prepare(
        "INSERT OR REPLACE INTO l3_l2_chunks (id, created_at, frontmatter, body) VALUES (?, ?, ?, ?)",
      ).run(frontmatter.id, frontmatter.createdAt, JSON.stringify(frontmatter), markdownBody(body));
    });
    const exportPath = this.l2ChunkPath(frontmatter.id, frontmatter.createdAt);
    await this.exportFrontmatterDocument(exportPath, frontmatter, body);
    return exportPath;
  }

  async readL2Chunk(
    chunkId: string,
    _createdAt: number,
  ): Promise<FrontmatterDocument<L2ChunkFrontmatter> | null> {
    return this.readChunkRow<L2ChunkFrontmatter>("l3_l2_chunks", chunkId);
  }

  /**
   * Read an L2 chunk. The arg is a token from `listL2ChunkPaths` — an export
   * path whose basename is the chunk id (see class doc); reads come from the DB.
   */
  async readL2ChunkAtPath(
    chunkToken: string,
  ): Promise<FrontmatterDocument<L2ChunkFrontmatter> | null> {
    return this.readChunkRow<L2ChunkFrontmatter>("l3_l2_chunks", chunkIdFromToken(chunkToken));
  }

  /**
   * List every L2 chunk as an export-path token, chronological (oldest first).
   * Tokens are `<root>/l2/<YYYY-MM-DD>/<id>.md` so callers that derive the date
   * partition or round-trip through `readL2ChunkAtPath` keep working.
   */
  async listL2ChunkPaths(): Promise<string[]> {
    const rows = this.database()
      .prepare("SELECT id, created_at FROM l3_l2_chunks ORDER BY created_at, id")
      .all() as Array<{ id: string; created_at: number }>;
    return rows.map((row) => this.l2ChunkPath(row.id, row.created_at));
  }

  /** Delete one L2 chunk (DB row + best-effort export file). Used for pruning. */
  async deleteL2Chunk(chunkToken: string): Promise<void> {
    const id = chunkIdFromToken(chunkToken);
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      db.prepare("DELETE FROM l3_l2_chunks WHERE id = ?").run(id);
    });
    if (chunkToken.includes(path.sep) || chunkToken.endsWith(".md")) {
      await fs.rm(chunkToken, { force: true });
    }
  }

  // -----------------------------------------------------------------
  // L3 epochs (roll-up tier) — DB canonical, markdown export
  // -----------------------------------------------------------------

  async writeL3Epoch(frontmatter: L3EpochFrontmatter, body: string): Promise<string> {
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      db.prepare(
        "INSERT OR REPLACE INTO l3_epochs (id, created_at, frontmatter, body) VALUES (?, ?, ?, ?)",
      ).run(frontmatter.id, frontmatter.createdAt, JSON.stringify(frontmatter), markdownBody(body));
    });
    const exportPath = path.join(this.root, L3_DIR, `${frontmatter.id}.md`);
    await this.exportFrontmatterDocument(exportPath, frontmatter, body);
    return exportPath;
  }

  async readL3Epoch(epochId: string): Promise<FrontmatterDocument<L3EpochFrontmatter> | null> {
    return this.readChunkRow<L3EpochFrontmatter>("l3_epochs", epochId);
  }

  /** List every L3 epoch as an export-path token `<root>/l3/<id>.md`, oldest first. */
  async listL3EpochPaths(): Promise<string[]> {
    const rows = this.database()
      .prepare("SELECT id FROM l3_epochs ORDER BY created_at, id")
      .all() as Array<{ id: string }>;
    return rows.map((row) => path.join(this.root, L3_DIR, `${row.id}.md`));
  }

  /** Read an L3 epoch. The arg is a token from `listL3EpochPaths` (see class doc). */
  async readL3EpochAtPath(
    epochToken: string,
  ): Promise<FrontmatterDocument<L3EpochFrontmatter> | null> {
    return this.readChunkRow<L3EpochFrontmatter>("l3_epochs", chunkIdFromToken(epochToken));
  }

  // -----------------------------------------------------------------
  // Long-term tiers (prose + typed) — DB canonical, markdown export
  // -----------------------------------------------------------------

  /**
   * Read the long-term tier. Returns a fresh INITIAL_LONG_TERM_FRONTMATTER (no
   * facts) when absent, so callers can treat the tier as always-readable.
   */
  async readLongTerm(): Promise<LongTermFrontmatter> {
    const raw = this.readKv(KV_LONG_TERM);
    if (raw === null) {
      return { ...INITIAL_LONG_TERM_FRONTMATTER };
    }
    return JSON.parse(raw) as LongTermFrontmatter;
  }

  /**
   * Persist the long-term tier, then regenerate `<root>/longterm.md` (a stable,
   * ordered, human-inspectable listing). The DB frontmatter is the source of
   * truth; the markdown is a derived export.
   */
  async writeLongTerm(frontmatter: LongTermFrontmatter, body: string): Promise<string> {
    this.writeKv(KV_LONG_TERM, JSON.stringify(frontmatter));
    const exportPath = path.join(this.root, LONG_TERM_FILENAME);
    await this.exportFrontmatterDocument(exportPath, frontmatter, body);
    return exportPath;
  }

  /** Read the long-term typed-fact tier. Returns INITIAL when absent. */
  async readLongTermTyped(): Promise<LongTermTypedFrontmatter> {
    const raw = this.readKv(KV_LONG_TERM_TYPED);
    if (raw === null) {
      return { ...INITIAL_LONG_TERM_TYPED_FRONTMATTER };
    }
    return JSON.parse(raw) as LongTermTypedFrontmatter;
  }

  /** Persist the typed long-term tier, then regenerate `<root>/longterm-typed.md`. */
  async writeLongTermTyped(frontmatter: LongTermTypedFrontmatter, body: string): Promise<string> {
    this.writeKv(KV_LONG_TERM_TYPED, JSON.stringify(frontmatter));
    // QW-2 (2026-11-08): keep the facet index consistent with the rewritten
    // tier (full-replace mirrors the KV write; idempotent).
    syncFactFacets(this.database(), frontmatter.facts);
    const exportPath = path.join(this.root, LONG_TERM_TYPED_FILENAME);
    await this.exportFrontmatterDocument(exportPath, frontmatter, body);
    return exportPath;
  }

  /**
   * Fact IDs carrying an exact facet axis value (normalized match). Kind is
   * open (person/date/place today); unknown kinds return an empty set.
   * Backs retrieval-side facet pre-filtering without loading every fact.
   */
  async factIdsWithFacet(kind: string, value: string): Promise<Set<string>> {
    const rows = this.database()
      .prepare("SELECT fact_id FROM l3_fact_facets WHERE kind = ? AND value = ?")
      .all(kind, value.trim().toLowerCase()) as Array<{ fact_id: string }>;
    return new Set(rows.map((row) => row.fact_id));
  }

  /** Read the G1 reflection insight tier. Returns INITIAL when absent. */
  async readInsights(): Promise<InsightFrontmatter> {
    const raw = this.readKv(KV_INSIGHTS);
    if (raw === null) {
      return { ...INITIAL_INSIGHT_FRONTMATTER };
    }
    return JSON.parse(raw) as InsightFrontmatter;
  }

  /** Persist the insight tier. Canonical state is the KV blob; no markdown
   * export (insights are synthesized, not an operator grep artifact). */
  async writeInsights(frontmatter: InsightFrontmatter): Promise<void> {
    this.writeKv(KV_INSIGHTS, JSON.stringify(frontmatter));
  }

  // -----------------------------------------------------------------
  // Message-level embedding chunks
  // -----------------------------------------------------------------

  /** Write message-level chunks for a given L2 chunk (replaces that chunk's rows). */
  async writeMessageChunks(chunks: ReadonlyArray<MessageChunk>): Promise<void> {
    const first = chunks[0];
    if (!first) {
      return;
    }
    const db = this.database();
    const parentChunkId = first.chunkId;
    runSqliteImmediateTransactionSync(db, () => {
      db.prepare("DELETE FROM l3_message_chunks WHERE chunk_id = ?").run(parentChunkId);
      const insert = db.prepare(
        "INSERT OR REPLACE INTO l3_message_chunks " +
          "(id, chunk_id, seq, start_msg_index, end_msg_index, text, embedding, created_at, actor, channel) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const c of chunks) {
        insert.run(
          c.id,
          c.chunkId,
          c.seq,
          c.startMsgIndex,
          c.endMsgIndex,
          c.text,
          JSON.stringify(c.embedding),
          c.createdAt,
          c.actor ?? null,
          c.channel ?? null,
        );
      }
    });
  }

  /** Read message-level chunks for a given L2 chunk ID, ordered by sequence.
   *
   * Optional facet filter (mirrors the sharedAdmissibleAgentIds SQL-level
   * pre-filter pattern): when `facets.actors` / `facets.channels` is a
   * non-empty list, only rows whose actor/channel is IN the list survive.
   * NULL facet rows are excluded by an active filter (IN never matches NULL) —
   * filtering by facet is an explicit "only these surfaces" request. */
  async readMessageChunks(chunkId: string, facets?: MessageChunkFacets): Promise<MessageChunk[]> {
    const clauses: string[] = ["chunk_id = ?"];
    const binds: Array<string> = [chunkId];
    const actors = (facets?.actors ?? []).filter((a) => typeof a === "string" && a.length > 0);
    const channels = (facets?.channels ?? []).filter((c) => typeof c === "string" && c.length > 0);
    if (actors.length > 0) {
      clauses.push(`actor IN (${actors.map(() => "?").join(", ")})`);
      binds.push(...actors);
    }
    if (channels.length > 0) {
      clauses.push(`channel IN (${channels.map(() => "?").join(", ")})`);
      binds.push(...channels);
    }
    const rows = this.database()
      .prepare(
        "SELECT id, chunk_id, seq, start_msg_index, end_msg_index, text, embedding, created_at, actor, channel " +
          `FROM l3_message_chunks WHERE ${clauses.join(" AND ")} ORDER BY seq`,
      )
      .all(...binds) as Array<{
      id: string;
      chunk_id: string;
      seq: number;
      start_msg_index: number;
      end_msg_index: number;
      text: string;
      embedding: string;
      created_at: number;
      actor: string | null;
      channel: string | null;
    }>;
    return rows.map((row) => ({
      id: row.id,
      seq: row.seq,
      startMsgIndex: row.start_msg_index,
      endMsgIndex: row.end_msg_index,
      text: row.text,
      embedding: parseEmbedding(row.embedding),
      createdAt: row.created_at,
      chunkId: row.chunk_id,
      actor: row.actor,
      channel: row.channel,
    }));
  }

  /** List all chunk IDs that have message-level index data. */
  async listMessageChunkIds(): Promise<string[]> {
    const rows = this.database()
      .prepare("SELECT DISTINCT chunk_id FROM l3_message_chunks")
      .all() as Array<{ chunk_id: string }>;
    return rows.map((row) => row.chunk_id);
  }

  /**
   * Backfill actor facets on legacy message-chunk rows from the L1 archive.
   * The archive (`l1_archive/<chunkId>.jsonl`) holds the exact messages the
   * chunk windows were built from (same order), so each row's actor can be
   * recomputed from the roles in [startMsgIndex, endMsgIndex). NULL-safe by
   * design: chunks whose archive is missing, unreadable, or role-less keep
   * actor = null, and already-stamped rows are never touched. Idempotent —
   * a second run finds no pending rows and returns 0.
   *
   * Returns the number of rows updated.
   */
  async backfillMessageChunkActors(): Promise<number> {
    const db = this.database();
    const pending = db
      .prepare("SELECT DISTINCT chunk_id FROM l3_message_chunks WHERE actor IS NULL")
      .all() as Array<{ chunk_id: string }>;
    let updated = 0;
    for (const { chunk_id: chunkId } of pending) {
      const archivePath = path.join(this.root, L1_ARCHIVE_DIR, `${chunkId}.jsonl`);
      let text: string;
      try {
        text = await fs.readFile(archivePath, "utf8");
      } catch {
        continue; // No archive for this chunk — actor stays null (NULL-safe).
      }
      const roles: Array<string | null> = [];
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) {
          continue;
        }
        try {
          const parsed = JSON.parse(trimmed) as { role?: unknown };
          roles.push(
            typeof parsed.role === "string" && parsed.role.length > 0 ? parsed.role : null,
          );
        } catch {
          roles.push(null);
        }
      }
      const rows = db
        .prepare(
          "SELECT id, start_msg_index, end_msg_index FROM l3_message_chunks " +
            "WHERE chunk_id = ? AND actor IS NULL",
        )
        .all(chunkId) as Array<{ id: string; start_msg_index: number; end_msg_index: number }>;
      const update = db.prepare("UPDATE l3_message_chunks SET actor = ? WHERE id = ?");
      for (const row of rows) {
        let seen: string | null = null;
        let mixed = false;
        for (let i = row.start_msg_index; i < row.end_msg_index && i < roles.length; i++) {
          const role = roles[i];
          if (role === null) {
            continue;
          }
          if (seen === null) {
            seen = role;
          } else if (seen !== role) {
            mixed = true;
          }
        }
        if (seen === null) {
          continue;
        }
        update.run(mixed ? "mixed" : seen, row.id);
        updated += 1;
      }
    }
    return updated;
  }

  // -----------------------------------------------------------------
  // Entity index (full replacement)
  // -----------------------------------------------------------------

  async writeEntityIndex(entities: ReadonlyArray<Entity>): Promise<void> {
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      db.exec("DELETE FROM l3_entities");
      const insert = db.prepare("INSERT OR REPLACE INTO l3_entities (id, data) VALUES (?, ?)");
      for (const entity of entities) {
        insert.run(entity.id, JSON.stringify(entity));
      }
    });
  }

  async readEntityIndex(): Promise<Entity[]> {
    return this.readJsonRows<Entity>("SELECT data FROM l3_entities");
  }

  // -----------------------------------------------------------------
  // Topic links (cross-session graph) — dedup by (source, target) PK
  // -----------------------------------------------------------------

  async appendTopicLinks(links: ReadonlyArray<TopicLink>): Promise<void> {
    if (links.length === 0) {
      return;
    }
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      const insert = db.prepare(
        "INSERT OR IGNORE INTO l3_topic_links (source_chunk_id, target_chunk_id, data) VALUES (?, ?, ?)",
      );
      for (const link of links) {
        insert.run(link.sourceChunkId, link.targetChunkId, JSON.stringify(link));
      }
    });
  }

  async readTopicLinks(): Promise<TopicLink[]> {
    return this.readJsonRows<TopicLink>("SELECT data FROM l3_topic_links");
  }

  // -----------------------------------------------------------------
  // Retrieval signals (dynamic importance) — full replacement
  // -----------------------------------------------------------------

  async writeRetrievalSignals(signals: ReadonlyArray<RetrievalSignal>): Promise<void> {
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      db.exec("DELETE FROM l3_retrieval_signals");
      const insert = db.prepare(
        "INSERT OR REPLACE INTO l3_retrieval_signals (fact_id, data) VALUES (?, ?)",
      );
      for (const signal of signals) {
        insert.run(signal.factId, JSON.stringify(signal));
      }
    });
  }

  async readRetrievalSignals(): Promise<RetrievalSignal[]> {
    return this.readJsonRows<RetrievalSignal>("SELECT data FROM l3_retrieval_signals");
  }

  // -----------------------------------------------------------------
  // Hebbian edge map (opaque array, full replacement)
  // -----------------------------------------------------------------

  async readEdgeMap(): Promise<unknown[]> {
    return this.readJsonRows<unknown>("SELECT data FROM l3_edges ORDER BY row_id");
  }

  async writeEdgeMap(edges: unknown[]): Promise<void> {
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      db.exec("DELETE FROM l3_edges");
      const insert = db.prepare("INSERT INTO l3_edges (data) VALUES (?)");
      for (const edge of edges) {
        insert.run(JSON.stringify(edge));
      }
    });
  }

  // -----------------------------------------------------------------
  // HyPE query embeddings (Hypothetical Prompt Embeddings)
  // -----------------------------------------------------------------
  // Pre-generated hypothetical user queries (2-3 per fact) that would
  // retrieve each typed fact. At retrieval time, the query matches against
  // both fact embeddings and HyPE query embeddings, improving recall for
  // phrasings that differ from how the fact was originally stored.

  /** Write HyPE queries for a specific fact (replaces any existing). */
  async writeHypeQueries(
    factId: string,
    queries: ReadonlyArray<{ text: string; embedding?: number[] }>,
  ): Promise<void> {
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      db.prepare("DELETE FROM l3_hype_queries WHERE fact_id = ?").run(factId);
      const insert = db.prepare(
        "INSERT OR REPLACE INTO l3_hype_queries (fact_id, query_seq, query_text, embedding) VALUES (?, ?, ?, ?)",
      );
      queries.forEach((q, i) => {
        insert.run(factId, i, q.text, JSON.stringify(q.embedding ?? []));
      });
    });
  }

  /** Read HyPE queries for a specific fact. */
  async readHypeQueries(
    factId: string,
  ): Promise<Array<{ querySeq: number; queryText: string; embedding: number[] }>> {
    const rows = this.database()
      .prepare(
        "SELECT query_seq, query_text, embedding FROM l3_hype_queries WHERE fact_id = ? ORDER BY query_seq",
      )
      .all(factId) as Array<{ query_seq: number; query_text: string; embedding: string }>;
    return rows.map((row) => ({
      querySeq: row.query_seq,
      queryText: row.query_text,
      embedding: parseEmbedding(row.embedding),
    }));
  }

  /** Read all HyPE queries (for retrieval-time scan). */
  async readAllHypeQueries(): Promise<
    Array<{ factId: string; querySeq: number; queryText: string; embedding: number[] }>
  > {
    const rows = this.database()
      .prepare(
        "SELECT fact_id, query_seq, query_text, embedding FROM l3_hype_queries ORDER BY fact_id, query_seq",
      )
      .all() as Array<{
      fact_id: string;
      query_seq: number;
      query_text: string;
      embedding: string;
    }>;
    return rows.map((row) => ({
      factId: row.fact_id,
      querySeq: row.query_seq,
      queryText: row.query_text,
      embedding: parseEmbedding(row.embedding),
    }));
  }

  // -----------------------------------------------------------------
  // Cost-attribution metrics (arXiv:2608.11879) — append-only
  // -----------------------------------------------------------------
  // One row per completed engine cycle so per-session memory cost is
  // attributable. Evidence base for the Q3-2026-deferred decisions:
  // construction admission control (trigger p95 > 5s) and sqlite-vec ANN
  // (trigger ~10k chunks).

  /** Append one cost-attribution metric row for a completed engine cycle. */
  async recordMetric(entry: L3MetricEntry, now: number = Date.now()): Promise<void> {
    this.database()
      .prepare(
        "INSERT INTO l3_metrics (session_id, consolidations, promotions, demotions, merges, tokens_spent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        entry.sessionId,
        Math.max(0, Math.trunc(entry.consolidations)),
        Math.max(0, Math.trunc(entry.promotions)),
        Math.max(0, Math.trunc(entry.demotions)),
        Math.max(0, Math.trunc(entry.merges)),
        Math.max(0, Math.trunc(entry.tokensSpent)),
        now,
      );
  }

  /** Read metric rows, optionally restricted to those at/after `sinceMs`. */
  async readMetrics(sinceMs?: number): Promise<Array<L3MetricEntry & { createdAt: number }>> {
    const rows = (
      sinceMs === undefined
        ? this.database()
            .prepare(
              "SELECT session_id, consolidations, promotions, demotions, merges, tokens_spent, created_at FROM l3_metrics ORDER BY created_at",
            )
            .all()
        : this.database()
            .prepare(
              "SELECT session_id, consolidations, promotions, demotions, merges, tokens_spent, created_at FROM l3_metrics WHERE created_at >= ? ORDER BY created_at",
            )
            .all(sinceMs)
    ) as Array<{
      session_id: string;
      consolidations: number;
      promotions: number;
      demotions: number;
      merges: number;
      tokens_spent: number;
      created_at: number;
    }>;
    return rows.map((row) => ({
      sessionId: row.session_id,
      consolidations: row.consolidations,
      promotions: row.promotions,
      demotions: row.demotions,
      merges: row.merges,
      tokensSpent: row.tokens_spent,
      createdAt: row.created_at,
    }));
  }
  // -----------------------------------------------------------------

  private readKv(key: string): string | null {
    const row = this.database().prepare("SELECT value FROM l3_kv WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  private writeKv(key: string, value: string): void {
    const db = this.database();
    runSqliteImmediateTransactionSync(db, () => {
      db.prepare("INSERT OR REPLACE INTO l3_kv (key, value) VALUES (?, ?)").run(key, value);
    });
  }

  /** Public raw kv read (ARCH-2 v2 bandit state consult; local store only). */
  readKvPublic(key: string): string | null {
    return this.readKv(key);
  }

  /** Public raw kv write (ARCH-2 v2 offline bandit-state write-back). */
  writeKvPublic(key: string, value: string): void {
    this.writeKv(key, value);
  }

  // -----------------------------------------------------------------
  // Retrieval telemetry (ARCH-2 v1, 2026-11-11 — MemCon correlation join).
  // Write-only from the engine (fire-and-forget, non-fatal); read by the
  // offline correlation report. Events join to outcomes on session_key.
  // -----------------------------------------------------------------

  /** Append one retrieval event row. Sync + cheap; callers wrap in try/catch. */
  recordRetrievalEvent(event: RetrievalEventRow): void {
    const db = this.database();
    db.prepare(
      `INSERT INTO retrieval_events
        (ts, session_id, session_key, intent_class, preset, top_k, fact_ids, est_tokens, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.ts,
      event.sessionId,
      event.sessionKey ?? null,
      event.intentClass ?? null,
      event.preset ?? null,
      event.topK ?? null,
      JSON.stringify(event.factIds),
      event.estTokens ?? null,
      event.source,
    );
  }

  /** Upsert a terminal run outcome keyed on session_key (latest wins). */
  recordRetrievalOutcome(outcome: RetrievalOutcomeRow): void {
    const db = this.database();
    db.prepare(
      `INSERT OR REPLACE INTO retrieval_outcomes (session_key, ts, ok, detail)
       VALUES (?, ?, ?, ?)`,
    ).run(outcome.sessionKey, outcome.ts, outcome.ok ? 1 : 0, outcome.detail ?? null);
  }

  /** List retrieval events (optionally ts >= sinceTs) in insertion order. */
  listRetrievalEvents(filter?: { sinceTs?: number }): RetrievalEventRow[] {
    const db = this.database();
    const rows = (
      filter?.sinceTs !== undefined
        ? db
            .prepare("SELECT * FROM retrieval_events WHERE ts >= ? ORDER BY ts, id")
            .all(filter.sinceTs)
        : db.prepare("SELECT * FROM retrieval_events ORDER BY ts, id").all()
    ) as Array<{
      ts: number;
      session_id: string;
      session_key: string | null;
      intent_class: string | null;
      preset: string | null;
      top_k: number | null;
      fact_ids: string;
      est_tokens: number | null;
      source: string;
    }>;
    return rows.map((row) => ({
      ts: row.ts,
      sessionId: row.session_id,
      sessionKey: row.session_key,
      intentClass: row.intent_class,
      preset: row.preset,
      topK: row.top_k,
      factIds: JSON.parse(row.fact_ids) as string[],
      estTokens: row.est_tokens,
      source: row.source,
    }));
  }

  /** List all recorded outcomes (joined on session_key by the report). */
  listRetrievalOutcomes(): RetrievalOutcomeRow[] {
    const rows = this.database()
      .prepare("SELECT session_key, ts, ok, detail FROM retrieval_outcomes ORDER BY ts")
      .all() as Array<{ session_key: string; ts: number; ok: number; detail: string | null }>;
    return rows.map((row) => ({
      sessionKey: row.session_key,
      ts: row.ts,
      ok: row.ok === 1,
      detail: row.detail,
    }));
  }

  /** Delete events older than beforeTs; returns the deleted row count. */
  pruneRetrievalEvents(beforeTs: number): number {
    const result = this.database()
      .prepare("DELETE FROM retrieval_events WHERE ts < ?")
      .run(beforeTs) as unknown as { changes?: number | bigint };
    return Number(result.changes ?? 0);
  }

  private async readChunkRow<TFrontmatter>(
    table: "l3_l2_chunks" | "l3_epochs",
    id: string,
  ): Promise<FrontmatterDocument<TFrontmatter> | null> {
    const row = this.database()
      .prepare(`SELECT frontmatter, body FROM ${table} WHERE id = ?`)
      .get(id) as { frontmatter: string; body: string } | undefined;
    if (!row) {
      return null;
    }
    return { frontmatter: JSON.parse(row.frontmatter) as TFrontmatter, body: row.body };
  }

  /** Export-path token for an L2 chunk, matching the on-disk markdown layout. */
  private l2ChunkPath(id: string, createdAt: number): string {
    return path.join(this.root, L2_DIR, formatDatePartition(createdAt), `${id}.md`);
  }

  private readJsonRows<T>(sql: string): T[] {
    const stmt: StatementSync = this.database().prepare(sql);
    const rows = stmt.all() as Array<{ data: string }>;
    const out: T[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.data) as T);
      } catch {
        // A single corrupt row must not take down the whole index read.
      }
    }
    return out;
  }

  /**
   * Write a regenerated `.md` export of a tier. Best-effort: an export failure
   * (e.g. read-only workspace) must not fail the canonical DB write that already
   * committed. Bytes match the previous on-disk format so operator grep/diff
   * workflows are preserved.
   */
  private async exportFrontmatterDocument(
    target: string,
    frontmatter: unknown,
    body: string,
  ): Promise<void> {
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await atomicWriteFile(target, formatFrontmatterDocument(frontmatter, body));
    } catch {
      // Export is derived from the DB; losing it is recoverable on next write.
    }
  }
}

async function atomicWriteFile(target: string, contents: string): Promise<void> {
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  await fs.writeFile(tmp, contents, "utf8");
  await fs.rename(tmp, target);
}

/**
 * Normalize a tier body to the exact bytes the prior markdown round-trip
 * produced (`<trimmed body>\n`), so DB readback matches the legacy file readback.
 */
function markdownBody(body: string): string {
  return `${body.trimEnd()}\n`;
}

/** Extract the chunk/epoch id from a list token (export path) or bare id. */
function chunkIdFromToken(token: string): string {
  return path.basename(token).replace(/\.md$/, "");
}

function formatDatePartition(unixMs: number): string {
  const d = new Date(unixMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function formatFrontmatterDocument(frontmatter: unknown, body: string): string {
  const trimmedBody = body.trimEnd();
  return `---\n${JSON.stringify(frontmatter, null, 2)}\n---\n${trimmedBody}\n`;
}
