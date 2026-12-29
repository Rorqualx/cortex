/**
 * Cross-context memory — shared long-term fact store across agents/sessions.
 *
 * ZenBrain Layer 7: agents, cron-spawned sessions, and sub-agents all share a
 * common long-term fact store. Backed by a dedicated cross-agent SQLite DB at
 * `<sharedDir>/longterm-shared.sqlite` (default `~/.openclaw/shared-memory/`,
 * overridable via `OPENCLAW_SHARED_MEMORY_DIR`). Each agent publishes its
 * promoted long-term facts after consolidation; retrieval includes shared
 * facts as a cross-context tier.
 *
 * Why SQLite, not the old `longterm-shared.json`: this store is the one L3 tier
 * written by multiple processes concurrently (gateway, CLI, crons, sub-agents).
 * The prior atomic write-rename had no cross-process lock, so two agents
 * publishing at once could silently clobber each other's facts. `publishToFacts`
 * now does read-merge-write inside a single `BEGIN IMMEDIATE` transaction over a
 * WAL database, which serializes publishers across processes. The legacy JSON
 * store is imported once by `openclaw doctor --fix` (see `doctor-contract-api.ts`),
 * never read at runtime.
 *
 * Conflict resolution: when multiple agents promote facts with the same
 * dedupKey, the fact with the highest importance wins. Superseded facts are
 * archived (not deleted) for forensics.
 */

import * as os from "node:os";
import * as path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  closeMemorySqliteWalMaintenance,
  configureMemorySqliteWalMaintenance,
  ensureDir,
  requireNodeSqlite,
} from "openclaw/plugin-sdk/memory-core-host-engine-storage";
import { runSqliteImmediateTransactionSync } from "openclaw/plugin-sdk/sqlite-runtime";
import type { LongTermFact } from "./types.js";

export type SharedLongTermFact = LongTermFact & {
  /** Agent ID that originally promoted this fact. */
  sourceAgentId: string;
};

/**
 * Legacy on-disk wrapper shape for `longterm-shared.json`. Retained only so the
 * doctor migration can parse the shipped file; runtime no longer reads it.
 */
export type SharedStore = {
  version: 1;
  facts: SharedLongTermFact[];
  lastUpdatedAt: number;
};

/** Dedicated cross-agent DB filename under the shared-memory dir. */
export const SHARED_STORE_DB_FILE = "longterm-shared.sqlite";
/** Legacy JSON store filename the doctor migration imports from. */
export const SHARED_STORE_LEGACY_JSON_FILE = "longterm-shared.json";

const SHARED_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS l3_shared_longterm (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  fact_id TEXT NOT NULL,
  source_agent_id TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS l3_shared_longterm_dedup ON l3_shared_longterm (dedup_key);
CREATE TABLE IF NOT EXISTS l3_shared_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/** kv key holding the shared store's embedding-model identity (QW-B mirror). */
const SHARED_KV_EMBEDDING_MODEL = "embedding_model";

/**
 * Read the shared store's recorded embedding-model identity (`provider|model`)
 * or null when unset (store predates the guard). Opens and closes its own
 * handle, mirroring the other public entry points.
 */
export async function readSharedEmbeddingModelIdentity(sharedDir?: string): Promise<string | null> {
  const db = openSharedDb(sharedDir);
  try {
    return readSharedEmbeddingIdentitySync(db);
  } finally {
    closeSharedDb(db);
  }
}

function readSharedEmbeddingIdentitySync(db: DatabaseSync): string | null {
  const row = db
    .prepare("SELECT value FROM l3_shared_kv WHERE key = ?")
    .get(SHARED_KV_EMBEDDING_MODEL) as { value: string } | undefined;
  return row?.value ?? null;
}

function recordSharedEmbeddingIdentitySync(db: DatabaseSync, identity: string): void {
  db.prepare("INSERT OR REPLACE INTO l3_shared_kv (key, value) VALUES (?, ?)").run(
    SHARED_KV_EMBEDDING_MODEL,
    identity,
  );
}

/**
 * Resolve the shared memory directory path.
 * Defaults to `~/.openclaw/shared-memory/`; override via env or param.
 */
export function resolveSharedMemoryDir(override?: string): string {
  if (override && override.length > 0) {
    return override;
  }
  const fromEnv = process.env.OPENCLAW_SHARED_MEMORY_DIR;
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  return path.join(os.homedir(), ".openclaw", "shared-memory");
}

/** Absolute path to the shared-store SQLite DB. */
export function resolveSharedStoreDbPath(sharedDir?: string): string {
  return path.join(resolveSharedMemoryDir(sharedDir), SHARED_STORE_DB_FILE);
}

/**
 * Open (creating if needed) the shared-store DB with WAL maintenance. The caller
 * owns the handle and must release it via `closeSharedDb`. Each public entry
 * point opens and closes its own handle so the store stays usable from any
 * process without a long-lived connection.
 */
function openSharedDb(sharedDir?: string): DatabaseSync {
  const dbPath = resolveSharedStoreDbPath(sharedDir);
  ensureDir(path.dirname(dbPath));
  const { DatabaseSync } = requireNodeSqlite();
  const db = new DatabaseSync(dbPath);
  try {
    // busyTimeoutMs lets a publisher wait out a peer's BEGIN IMMEDIATE instead
    // of failing fast under cross-process contention.
    configureMemorySqliteWalMaintenance(db, { busyTimeoutMs: 5000, databasePath: dbPath });
    db.exec(SHARED_SCHEMA_SQL);
    return db;
  } catch (err) {
    try {
      closeMemorySqliteWalMaintenance(db);
      db.close();
    } catch {
      // Preserve the original open error; cleanup failure is secondary.
    }
    throw err;
  }
}

function closeSharedDb(db: DatabaseSync): void {
  closeMemorySqliteWalMaintenance(db);
  db.close();
}

/** Load every stored fact (active and archived), preserving insertion order. */
function readAllSync(db: DatabaseSync): SharedLongTermFact[] {
  const rows = db.prepare("SELECT payload FROM l3_shared_longterm ORDER BY row_id").all() as Array<{
    payload: string;
  }>;
  const facts: SharedLongTermFact[] = [];
  for (const row of rows) {
    try {
      facts.push(JSON.parse(row.payload) as SharedLongTermFact);
    } catch {
      // A single corrupt row must not take down cross-context recall.
    }
  }
  return facts;
}

/**
 * Options for admissible-namespace reads of the shared store.
 *
 * `admissibleAgentIds` restricts which publishers' facts are returned. When it
 * is undefined or empty the store is read in full (the historical behavior —
 * intentional cross-agent sharing). When provided, rows from other agents are
 * excluded **at the SQL level** before payload JSON parsing, so a hostile or
 * merely noisy peer cannot inflate parse cost or leak into the reader's
 * retrieval candidates.
 */
export type ReadSharedFactsOptions = {
  admissibleAgentIds?: ReadonlyArray<string>;
};

/**
 * Load facts filtered by admissible source agents, preserving insertion order.
 * The filter is applied as a SQL `WHERE source_agent_id IN (…)` pre-filter so
 * non-admissible payloads are never parsed.
 */
function readAdmissibleSync(
  db: DatabaseSync,
  admissibleAgentIds: ReadonlyArray<string>,
): SharedLongTermFact[] {
  const unique = Array.from(new Set(admissibleAgentIds.filter((id) => id.length > 0)));
  if (unique.length === 0) {
    return readAllSync(db);
  }
  const placeholders = unique.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT payload FROM l3_shared_longterm WHERE source_agent_id IN (${placeholders}) ORDER BY row_id`,
    )
    .all(...unique) as Array<{ payload: string }>;
  const facts: SharedLongTermFact[] = [];
  for (const row of rows) {
    try {
      facts.push(JSON.parse(row.payload) as SharedLongTermFact);
    } catch {
      // A single corrupt row must not take down cross-context recall.
    }
  }
  return facts;
}

/**
 * Replace the entire stored set. Mirrors the previous full-file rewrite, but as
 * a DELETE + INSERT that the caller wraps in an immediate transaction.
 */
function replaceAllSync(db: DatabaseSync, facts: ReadonlyArray<SharedLongTermFact>): void {
  db.exec("DELETE FROM l3_shared_longterm");
  const insert = db.prepare(
    "INSERT INTO l3_shared_longterm (fact_id, source_agent_id, dedup_key, archived, payload) VALUES (?, ?, ?, ?, ?)",
  );
  for (const fact of facts) {
    insert.run(
      fact.id,
      fact.sourceAgentId,
      fact.dedupKey,
      fact.archived ? 1 : 0,
      JSON.stringify(fact),
    );
  }
}

/**
 * Read shared facts from the store. Returns empty array when the store is new.
 *
 * By default every agent reads the full store (intentional cross-agent
 * sharing). Pass `opts.admissibleAgentIds` to enforce a namespace boundary:
 * only facts published by the listed agents are returned, filtered at the SQL
 * layer before payload parsing.
 */
export async function readSharedFacts(
  sharedDir?: string,
  opts?: ReadSharedFactsOptions,
): Promise<SharedLongTermFact[]> {
  const db = openSharedDb(sharedDir);
  try {
    if (opts?.admissibleAgentIds && opts.admissibleAgentIds.length > 0) {
      return readAdmissibleSync(db, opts.admissibleAgentIds);
    }
    return readAllSync(db);
  } finally {
    closeSharedDb(db);
  }
}

/**
 * Replace the shared store with `facts`, transactionally.
 */
export async function writeSharedFacts(
  facts: SharedLongTermFact[],
  sharedDir?: string,
): Promise<void> {
  const db = openSharedDb(sharedDir);
  try {
    runSqliteImmediateTransactionSync(db, () => replaceAllSync(db, facts));
  } finally {
    closeSharedDb(db);
  }
}

/**
 * Merge key for dedup: combines agent ID and dedupKey so each agent's
 * version of a fact is tracked independently before conflict resolution.
 */
function mergeKey(fact: SharedLongTermFact): string {
  return `${fact.sourceAgentId}::${fact.dedupKey}`;
}

/**
 * Publish an agent's promoted long-term facts into the shared store.
 * Dedupes by (agentId + dedupKey), keeping the most recent version, then runs
 * conflict resolution for cross-agent dedupKey collisions.
 *
 * Read-merge-write runs inside one BEGIN IMMEDIATE transaction so concurrent
 * publishers from other processes serialize instead of clobbering each other.
 */
export async function publishToFacts(
  agentId: string,
  facts: ReadonlyArray<LongTermFact>,
  sharedDir?: string,
  embeddingIdentity?: string,
): Promise<{
  published: number;
  conflicts: number;
  /** QW-B mirror (2026-11-28): embedding-identity guard outcome for this
   * publish. Present only when `embeddingIdentity` was provided. Mismatch
   * never blocks the publish — shared facts carry valid text without their
   * vectors — but is surfaced so callers can warn. */
  embeddingIdentityStatus?: "adopted" | "match" | "mismatch";
  /** QW-3 (§1 Engram third verdict, 2026-12-29): per-collision verdicts
   * for cross-agent dedupKey collisions resolved by this publish —
   * "existing" (a previously-shared fact survived), "new" (a freshly
   * published fact took over), "needs-review" (ambiguous collision;
   * the surviving fact carries the advisory needsReview flag). Present
   * only when collisions occurred. */
  collisionVerdicts?: Array<{ dedupKey: string; verdict: CollisionVerdict }>;
}> {
  // Stamp agent ID on new facts (independent of the transaction).
  const newShared: SharedLongTermFact[] = [];
  for (const fact of facts) {
    if (!fact.archived) {
      newShared.push({ ...fact, sourceAgentId: agentId });
    }
  }

  const db = openSharedDb(sharedDir);
  try {
    return runSqliteImmediateTransactionSync(db, () => {
      // QW-B mirror: record/compare the embedding-model identity of the
      // vectors riding on published facts. First publish with an identity
      // adopts (store predates the guard); a later different identity is
      // reported, not enforced — the shared tier's facts are text-first.
      let embeddingIdentityStatus: "adopted" | "match" | "mismatch" | undefined;
      if (embeddingIdentity) {
        const stored = readSharedEmbeddingIdentitySync(db);
        if (stored === null) {
          recordSharedEmbeddingIdentitySync(db, embeddingIdentity);
          embeddingIdentityStatus = "adopted";
        } else {
          embeddingIdentityStatus = stored === embeddingIdentity ? "match" : "mismatch";
        }
      }

      const existing = readAllSync(db);
      const activeExisting = existing.filter((f) => !f.archived);

      // Merge: dedupe by (agentId + dedupKey), keep most recent
      const merged = new Map<string, SharedLongTermFact>();
      for (const fact of activeExisting) {
        merged.set(mergeKey(fact), fact);
      }
      for (const fact of newShared) {
        const key = mergeKey(fact);
        const current = merged.get(key);
        if (!current || fact.lastConfirmedAt >= current.lastConfirmedAt) {
          merged.set(key, fact);
        }
      }

      // Also preserve archived facts for forensics
      const archived = existing.filter((f) => f.archived);

      // Conflict resolution: same dedupKey from different agents
      const allActive = Array.from(merged.values());
      const resolved = resolveConflicts(allActive);

      // QW-3 (§1 Engram third verdict, 2026-12-29): classify each
      // collision for the publish result. "needs-review" reads the
      // survivor's flag (sticky across publishes); otherwise the
      // verdict says which side won — a fact from THIS publish ("new")
      // or a previously-shared fact ("existing").
      const newKeys = new Set(newShared.map(mergeKey));
      const activePerDedupKey = new Map<string, number>();
      for (const fact of allActive) {
        activePerDedupKey.set(fact.dedupKey, (activePerDedupKey.get(fact.dedupKey) ?? 0) + 1);
      }
      const collisionVerdicts: Array<{ dedupKey: string; verdict: CollisionVerdict }> = [];
      for (const [dedupKey, count] of activePerDedupKey) {
        if (count <= 1) {
          continue;
        }
        const survivor = resolved.find((f) => !f.archived && f.dedupKey === dedupKey);
        if (!survivor) {
          continue;
        }
        const verdict: CollisionVerdict = survivor.needsReview
          ? "needs-review"
          : newKeys.has(mergeKey(survivor))
            ? "new"
            : "existing";
        collisionVerdicts.push({ dedupKey, verdict });
      }

      replaceAllSync(db, [...resolved, ...archived]);

      const conflicts = allActive.length - resolved.filter((f) => !f.archived).length;
      return {
        published: newShared.length,
        conflicts: Math.max(0, -conflicts),
        ...(embeddingIdentityStatus ? { embeddingIdentityStatus } : {}),
        ...(collisionVerdicts.length > 0 ? { collisionVerdicts } : {}),
      };
    });
  } finally {
    closeSharedDb(db);
  }
}

/**
 * QW-3 (§1 Engram third verdict, 2026-12-29): classification of a
 * cross-agent dedupKey collision, returned per collision in the
 * publishToFacts result — "existing" (a previously-shared fact
 * survived), "new" (a freshly published fact took over), or
 * "needs-review" (the collision was ambiguous; both sides carry the
 * advisory needsReview flag).
 */
export type CollisionVerdict = "existing" | "new" | "needs-review";

/**
 * QW-3 (§1): importance gap below which a collision win counts as thin
 * (near-tie decided by recency rather than a clear importance margin).
 * The resolver's own sort treats <=0.001 as an exact tie; 0.05 widens
 * that to "materially ambiguous" for the advisory flag.
 */
const COLLISION_THIN_IMPORTANCE_MARGIN = 0.05;

/**
 * Resolve cross-agent conflicts: when the same dedupKey appears from
 * multiple agents, keep the fact with the highest importance and archive
 * the rest. Facts already archived are left alone.
 *
 * QW-3 (§1 Engram third verdict, 2026-12-29): when a collision is
 * ambiguous — decided by a thin importance margin, or a loser carrying
 * at least the winner's distinct-episode backing — the survivor AND the
 * archived losers are stamped needsReview instead of the loser being
 * plain-archived. Advisory only: resolution semantics are unchanged;
 * the flag is what memory_insights and the publish result surface.
 */
export function resolveConflicts(facts: ReadonlyArray<SharedLongTermFact>): SharedLongTermFact[] {
  const byDedupKey = new Map<string, SharedLongTermFact[]>();
  for (const fact of facts) {
    if (fact.archived) {
      continue;
    }
    const list = byDedupKey.get(fact.dedupKey) ?? [];
    list.push(fact);
    byDedupKey.set(fact.dedupKey, list);
  }

  const result: SharedLongTermFact[] = [];
  for (const candidates of byDedupKey.values()) {
    if (candidates.length <= 1) {
      result.push(...candidates);
      continue;
    }
    // Sort by importance descending, then by lastConfirmedAt as tiebreaker
    candidates.sort((a, b) => {
      const impDiff = b.importance - a.importance;
      if (Math.abs(impDiff) > 0.001) {
        return impDiff;
      }
      return b.lastConfirmedAt - a.lastConfirmedAt;
    });
    // Winner stays active; rest get archived
    const winner = candidates[0];
    if (!winner) {
      continue;
    }
    // QW-3 (§1): ambiguity check — a thin margin or an at-least-as-well-
    // backed loser means importance-wins cannot confidently decide the
    // collision, so both sides keep the review flag (Engram's
    // needs-review verdict).
    const ambiguous = candidates
      .slice(1)
      .some(
        (loser) =>
          winner.importance - loser.importance <= COLLISION_THIN_IMPORTANCE_MARGIN ||
          (loser.sourceChunkIds?.length ?? 0) >= (winner.sourceChunkIds?.length ?? 0),
      );
    result.push(ambiguous ? { ...winner, needsReview: true } : winner);
    for (let i = 1; i < candidates.length; i++) {
      const c = candidates[i];
      if (!c) {
        continue;
      }
      result.push({
        ...c,
        archived: true,
        archivedAt: c.archivedAt ?? Date.now(),
        ...(ambiguous ? { needsReview: true } : {}),
      });
    }
  }

  return result;
}
