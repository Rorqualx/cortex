import { existsSync } from "node:fs";
import * as path from "node:path";
/**
 * Read-only trend aggregation over the L3 store: what was promoted, what
 * changed, and what keeps recurring. No LLM calls, no writes — safe to expose
 * as an agent tool and cheap enough to run on demand.
 */
import { jsonResult } from "openclaw/plugin-sdk/memory-core-host-runtime-core";
import type { OpenClawPluginToolContext } from "openclaw/plugin-sdk/plugin-entry";
import { Type } from "typebox";
import { readSharedFacts, resolveSharedMemoryDir, SHARED_STORE_DB_FILE } from "./cross-context.js";
import { fsrsRetrievability, DEFAULT_FSRS_PARAMS, DEFAULT_SCORING_CONFIG } from "./scoring.js";
import { Storage } from "./storage.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const FACT_TEXT_MAX_CHARS = 200;

export type ForgettingCandidate = {
  id: string;
  text: string;
  tier: "prose" | "typed";
  /** FSRS retrievability R(t): probability the fact is still recallable. 0 = fully forgotten. */
  retrievability: number;
  recallCount: number;
  lastConfirmedAt: number;
  ageDays: number;
};

export type ForgettingCandidates = {
  generatedAt: number;
  threshold: number;
  candidates: ForgettingCandidate[];
};

export type MemoryInsights = {
  generatedAt: number;
  windowDays: number;
  totals: {
    longTermFacts: number;
    typedSlots: number;
    epochs: number;
    l2Chunks: number;
  };
  window: {
    factsPromoted: Array<{
      text: string;
      importance: number;
      recallCount: number;
      firstSeenAt: number;
      sourceChunkIds: string[];
      /** QW-1 (§2 support-asymmetry guard, 2026-12-29): thin-swap advisory
       * review flag from the L2 fold. Absent = no asymmetry. */
      needsReview?: boolean;
    }>;
    typedSlotsChanged: Array<{
      slot: string;
      value: string;
      lastConfirmedAt: number;
      changes: number;
      provenance?: { quote: string; chunkId: string; sessionId: string };
      conflictWith?: string;
      mergedWith?: string[];
      /** QW-1 (§2 support-asymmetry guard, 2026-12-29): superseded a
       * materially-better-backed incumbent — advisory review flag. */
      needsReview?: boolean;
      /** Episodic attribution threaded from the winning L2 emission
       * (verification sliver, 2026-10-08). */
      eventTime?: number;
      participants?: string[];
      mentionTime?: number;
    }>;
    epochsCreated: Array<{ id: string; createdAt: number; representativeFactCount: number }>;
    l2Chunks: number;
  };
  topRecalled: Array<{
    text: string;
    recallCount: number;
    lastConfirmedAt: number;
    sourceChunkIds: string[];
  }>;
  /** QW-3 (§1 Engram third verdict, 2026-12-29): shared-store facts
   * carrying the cross-agent needsReview flag — ambiguous-collision
   * survivors (active) and their archived losers. Present only when a
   * shared store exists and holds flagged facts. */
  sharedNeedsReview?: Array<{
    text: string;
    dedupKey: string;
    sourceAgentId: string;
    archived: boolean;
  }>;
};

function clipFactText(text: string): string {
  return text.length > FACT_TEXT_MAX_CHARS ? `${text.slice(0, FACT_TEXT_MAX_CHARS)}…` : text;
}

/** Date partition (YYYY-MM-DD, UTC) for a timestamp; mirrors storage's L2 layout. */
function datePartitionForMs(unixMs: number): string {
  return new Date(unixMs).toISOString().slice(0, 10);
}

export async function collectMemoryInsights(params: {
  storage: Storage;
  days?: number;
  limit?: number;
  now?: number;
  /** QW-3 (§1): when set, surface shared-store needsReview facts from
   * this shared-memory dir. Callers should only pass it when the
   * shared DB exists (see createMemoryInsightsTool) so this read-only
   * view never creates a store as a side effect. */
  sharedDir?: string;
}): Promise<MemoryInsights> {
  const now = params.now ?? Date.now();
  const windowDays = params.days ?? 7;
  const limit = params.limit ?? 10;
  const cutoff = now - windowDays * DAY_MS;

  const [longTerm, longTermTyped, epochPaths, l2Paths] = await Promise.all([
    params.storage.readLongTerm(),
    params.storage.readLongTermTyped(),
    params.storage.listL3EpochPaths(),
    params.storage.listL2ChunkPaths(),
  ]);

  // Typed facts are authoritative over superseded prose; both archived tiers
  // stay on disk for forensics but never count as live memory.
  const activeFacts = longTerm.facts.filter((fact) => !fact.archived && !fact.supersededBy);
  const activeTyped = longTermTyped.facts.filter((fact) => !fact.archived);

  const factsPromoted = activeFacts
    .filter((fact) => fact.firstSeenAt >= cutoff)
    .toSorted((a, b) => b.firstSeenAt - a.firstSeenAt)
    .slice(0, limit)
    .map((fact) => ({
      text: clipFactText(fact.text),
      importance: fact.importance,
      recallCount: fact.recallCount,
      firstSeenAt: fact.firstSeenAt,
      sourceChunkIds: fact.sourceChunkIds,
      needsReview: fact.needsReview,
    }));

  const typedSlotsChanged = activeTyped
    .filter((fact) => fact.lastConfirmedAt >= cutoff)
    .toSorted((a, b) => b.lastConfirmedAt - a.lastConfirmedAt)
    .slice(0, limit)
    .map((fact) => ({
      slot: fact.slot,
      value: clipFactText(fact.value),
      lastConfirmedAt: fact.lastConfirmedAt,
      changes: fact.history.length,
      provenance: fact.provenance,
      conflictWith: fact.conflictWith,
      mergedWith: fact.mergedWith,
      needsReview: fact.needsReview,
      eventTime: fact.eventTime,
      participants: fact.participants,
      mentionTime: fact.mentionTime,
    }));

  const topRecalled = activeFacts
    .toSorted((a, b) => b.recallCount - a.recallCount || b.lastConfirmedAt - a.lastConfirmedAt)
    .slice(0, limit)
    .map((fact) => ({
      text: clipFactText(fact.text),
      recallCount: fact.recallCount,
      lastConfirmedAt: fact.lastConfirmedAt,
      sourceChunkIds: fact.sourceChunkIds,
    }));

  // QW-3 (§1 Engram third verdict, 2026-12-29): shared-store needs-
  // review section — ambiguous cross-agent collision facts. Read is
  // best-effort: a missing/unreadable shared store degrades to no
  // section, never an error.
  let sharedNeedsReview: MemoryInsights["sharedNeedsReview"] = undefined;
  if (params.sharedDir) {
    try {
      const shared = await readSharedFacts(params.sharedDir);
      const flagged = shared
        .filter((f) => f.needsReview === true)
        .slice(0, limit)
        .map((f) => ({
          text: clipFactText(f.text),
          dedupKey: f.dedupKey,
          sourceAgentId: f.sourceAgentId,
          archived: f.archived,
        }));
      if (flagged.length > 0) {
        sharedNeedsReview = flagged;
      }
    } catch {
      // Shared store unavailable — section stays absent.
    }
  }

  const epochsCreated: MemoryInsights["window"]["epochsCreated"] = [];
  for (const epochPath of epochPaths) {
    const doc = await params.storage.readL3EpochAtPath(epochPath);
    if (doc && doc.frontmatter.createdAt >= cutoff) {
      epochsCreated.push({
        id: doc.frontmatter.id,
        createdAt: doc.frontmatter.createdAt,
        representativeFactCount: doc.frontmatter.representativeFacts.length,
      });
    }
  }
  epochsCreated.sort((a, b) => b.createdAt - a.createdAt);

  // L2 paths are partitioned by UTC date dir, so window membership is a
  // string compare on the parent dir name — no chunk reads needed.
  const cutoffPartition = datePartitionForMs(cutoff);
  const l2ChunksInWindow = l2Paths.filter((chunkPath) => {
    const partition = chunkPath.split("/").at(-2) ?? "";
    return partition >= cutoffPartition;
  }).length;

  return {
    generatedAt: now,
    windowDays,
    totals: {
      longTermFacts: activeFacts.length,
      typedSlots: activeTyped.length,
      epochs: epochPaths.length,
      l2Chunks: l2Paths.length,
    },
    window: {
      factsPromoted,
      typedSlotsChanged,
      epochsCreated: epochsCreated.slice(0, limit),
      l2Chunks: l2ChunksInWindow,
    },
    topRecalled,
    ...(sharedNeedsReview ? { sharedNeedsReview } : {}),
  };
}

/**
 * Collect facts whose FSRS retrievability has dropped below `threshold`.
 * These are "forgetting candidates" — facts that the memory system considers
 * effectively forgotten (R(t) < 0.05 by default). Useful for reviewing what
 * the system is about to lose and deciding whether to re-affirm or archive.
 *
 * Read-only; no data mutation.
 */
export async function collectForgettingCandidates(params: {
  storage: Storage;
  threshold?: number;
  limit?: number;
  now?: number;
}): Promise<ForgettingCandidates> {
  const now = params.now ?? Date.now();
  const threshold = params.threshold ?? 0.05;
  const limit = params.limit ?? 20;
  const halfLifeDays = DEFAULT_SCORING_CONFIG.recencyHalfLifeDays;

  const [longTerm, longTermTyped] = await Promise.all([
    params.storage.readLongTerm(),
    params.storage.readLongTermTyped(),
  ]);

  const activeProse = longTerm.facts.filter((f) => !f.archived && !f.supersededBy);
  const activeTyped = longTermTyped.facts.filter((f) => !f.archived);

  const candidates: ForgettingCandidate[] = [];

  for (const fact of activeProse) {
    const ageMs = now - fact.lastConfirmedAt;
    const r = fsrsRetrievability({
      ageMs,
      recallCount: fact.recallCount,
      halfLifeDays,
      significant: fact.significant,
      fsrs: DEFAULT_FSRS_PARAMS,
    });
    if (r < threshold) {
      candidates.push({
        id: fact.id,
        text: clipFactText(fact.text),
        tier: "prose",
        retrievability: Math.round(r * 1e6) / 1e6,
        recallCount: fact.recallCount,
        lastConfirmedAt: fact.lastConfirmedAt,
        ageDays: Math.round((ageMs / DAY_MS) * 10) / 10,
      });
    }
  }

  for (const fact of activeTyped) {
    const ageMs = now - fact.lastConfirmedAt;
    const r = fsrsRetrievability({
      ageMs,
      recallCount: fact.recallCount,
      halfLifeDays,
      volatilityClass: fact.volatilityClass,
      fsrs: DEFAULT_FSRS_PARAMS,
    });
    if (r < threshold) {
      candidates.push({
        id: fact.id,
        text: `${fact.slot}: ${clipFactText(fact.value)}`,
        tier: "typed",
        retrievability: Math.round(r * 1e6) / 1e6,
        recallCount: fact.recallCount,
        lastConfirmedAt: fact.lastConfirmedAt,
        ageDays: Math.round((ageMs / DAY_MS) * 10) / 10,
      });
    }
  }

  // Lowest retrievability first — most-forgotten at the top
  candidates.sort((a, b) => a.retrievability - b.retrievability);

  return {
    generatedAt: now,
    threshold,
    candidates: candidates.slice(0, limit),
  };
}

const MemoryInsightsToolSchema = Type.Object(
  {
    days: Type.Optional(
      Type.Integer({
        description: "Trend window in days (default 7).",
        minimum: 1,
        maximum: 90,
      }),
    ),
    limit: Type.Optional(
      Type.Integer({
        description: "Max entries per list (default 10).",
        minimum: 1,
        maximum: 50,
      }),
    ),
  },
  { additionalProperties: false },
);

export function createMemoryInsightsTool(ctx: OpenClawPluginToolContext) {
  return {
    name: "memory_insights",
    label: "Memory Insights",
    description:
      "Read-only trends from hierarchical L3 memory: facts promoted recently, typed slots that changed, epochs created, and the most-recalled long-term facts. Use to review what the memory system has been learning.",
    parameters: MemoryInsightsToolSchema,
    execute: async (_toolCallId: string, rawParams: Record<string, unknown>) => {
      const storage = Storage.fromWorkspace(ctx.workspaceDir);
      // Close the per-call DB handle so each tool invocation does not leak a
      // SQLite connection + WAL-maintenance timer for the gateway's lifetime.
      try {
        const days = typeof rawParams.days === "number" ? rawParams.days : undefined;
        const limit = typeof rawParams.limit === "number" ? rawParams.limit : undefined;
        // QW-3 (§1): surface shared-store needs-review facts only when a
        // shared DB already exists — a read-only tool must not create
        // the shared store as a side effect.
        const sharedDir = resolveSharedMemoryDir();
        const sharedDirArg = existsSync(path.join(sharedDir, SHARED_STORE_DB_FILE))
          ? sharedDir
          : undefined;
        return jsonResult(
          await collectMemoryInsights({ storage, days, limit, sharedDir: sharedDirArg }),
        );
      } finally {
        storage.close();
      }
    },
  };
}

const ForgettingCandidatesToolSchema = Type.Object(
  {
    threshold: Type.Optional(
      Type.Number({
        description:
          "Retrievability threshold (0–1). Facts with FSRS retrievability below this value are returned. Default 0.05.",
        minimum: 0,
        maximum: 1,
      }),
    ),
    limit: Type.Optional(
      Type.Integer({
        description: "Max candidates to return (default 20).",
        minimum: 1,
        maximum: 100,
      }),
    ),
  },
  { additionalProperties: false },
);

export function createForgettingCandidatesTool(ctx: OpenClawPluginToolContext) {
  return {
    name: "memory_forgetting",
    label: "Memory Forgetting Candidates",
    description:
      "Read-only query: returns long-term facts whose FSRS retrievability has dropped below a threshold, meaning the memory system considers them effectively forgotten. Use to review fading facts and decide whether to re-affirm or let them go.",
    parameters: ForgettingCandidatesToolSchema,
    execute: async (_toolCallId: string, rawParams: Record<string, unknown>) => {
      const storage = Storage.fromWorkspace(ctx.workspaceDir);
      try {
        const threshold = typeof rawParams.threshold === "number" ? rawParams.threshold : undefined;
        const limit = typeof rawParams.limit === "number" ? rawParams.limit : undefined;
        return jsonResult(await collectForgettingCandidates({ storage, threshold, limit }));
      } finally {
        storage.close();
      }
    },
  };
}
