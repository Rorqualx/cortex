// Typed-fact long-term consolidation — the corpus-callosum bridge for the
// left brain. Walks every L2 chunk's typedFacts[], groups by slot, and
// builds a canonical "current value per slot" view at <root>/longterm-typed.md.
// When a slot's value changes across chunks, the older value is moved into
// `history[]` rather than dropped — this gives retrieval a clean current
// answer plus an audit trail of supersessions.
//
// Mirrors the prose-fact pipeline in longterm.ts but the consolidation
// semantics are different: prose accumulates evidence (recallCount = N
// confirmations), typed tracks drift (history = trail of value changes).

import { randomUUID } from "node:crypto";
import { originTrustFactor } from "./scoring.js";
import type { Storage } from "./storage.js";
import type {
  FactOrigin,
  LongTermTypedFact,
  LongTermTypedFrontmatter,
  SourceTrust,
  TypedFact,
  VolatilityClass,
} from "./types.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Volatility-class derivation — keyword heuristics on slot + value
// ---------------------------------------------------------------------------

/** Tokens in the slot or value that suggest a volatile fact. */
const VOLATILE_TOKENS = [
  "api",
  "config",
  "version",
  "path",
  "port",
  "endpoint",
  "url",
  "host",
  "ip",
  "token",
  "key",
  "secret",
  "password",
  "credential",
  "binary",
  "executable",
  "docker",
  "container",
  "pod",
  "build",
  "cache",
  "temp",
  "tmp",
  "pid",
  "runtime",
  "process",
  "session",
];

/** Tokens in the slot that suggest a stable fact. */
const STABLE_SLOT_TOKENS = [
  "preference",
  "name",
  "relationship",
  "birthday",
  "anniversary",
  "personality",
  "like",
  "dislike",
  "favorite",
  "habit",
  "allergy",
  "pronoun",
  "gender",
  "language",
  "timezone",
  "location",
];

/**
 * Derive a volatility class from the slot name and value using keyword
 * heuristics. Volatile tokens (api, config, version, path, etc.) → volatile;
 * stable slot tokens (preference, name, relationship, etc.) → stable;
 * everything else → semi-volatile.
 *
 * Matches on token boundaries (split on : _ -) rather than naive substring
 * to avoid false positives like "ip" matching "relationship".
 */
export function deriveVolatilityClass(slot: string, _value: string): VolatilityClass {
  const lowerSlot = slot.toLowerCase();
  const tokens = lowerSlot.split(/[:_-]+/);

  // Check volatile tokens first (more specific)
  for (const token of VOLATILE_TOKENS) {
    for (const slotToken of tokens) {
      if (slotToken === token) return "volatile";
    }
  }

  // Check stable slot tokens
  for (const token of STABLE_SLOT_TOKENS) {
    for (const slotToken of tokens) {
      if (slotToken === token) return "stable";
    }
  }

  return "semi-volatile";
}

// ---------------------------------------------------------------------------
// QW-2: Source-trust inference from TypedFact metadata
// ---------------------------------------------------------------------------

/**
 * Infer a SourceTrust level from a TypedFact's metadata.
 *
 * Heuristic:
 * - `statedBy === "user"` or `"human"` → "user" (highest authority)
 * - `statedBy` matches tool/web patterns ("web-search", "http-request", "browser") → "web"
 * - `statedBy === "assistant"` or `"agent"` → "agent-inferred"
 * - Unknown/absent → defaults to "user" (most typed facts originate from user conversation)
 */
export function inferSourceTrust(t: TypedFact): SourceTrust {
  const statedBy = t.statedBy;
  if (!statedBy) {
    return "user"; // Backward compat: most typed facts originate from user conversation
  }
  const lower = statedBy.toLowerCase();
  if (lower === "user" || lower === "human") {
    return "user";
  }
  // Tool/web output patterns
  const webPatterns = ["web", "search", "http", "browser", "scraper", "url", "fetch"];
  for (const pattern of webPatterns) {
    if (lower.includes(pattern)) {
      return "web";
    }
  }
  // Agent/assistant inferred
  if (lower === "assistant" || lower === "agent" || lower === "ai" || lower === "model") {
    return "agent-inferred";
  }
  // Unknown source — treat as untrusted
  return "untrusted";
}

// ---------------------------------------------------------------------------
// Origin-trust provenance (2026-11-09 daily-research QW2)
// ---------------------------------------------------------------------------

/** statedBy fragments marking fetched-content origin. */
const WEB_ORIGIN_FRAGMENTS = ["web", "search", "http", "browser", "scraper", "url", "fetch"];

/** statedBy fragments marking local-tool output origin. */
const TOOL_ORIGIN_FRAGMENTS = [
  "tool",
  "exec",
  "shell",
  "command",
  "terminal",
  "script",
  "process",
  "sensor",
  "diagnostic",
];

/**
 * Infer a FactOrigin from a TypedFact's metadata (QW2 origin-trust).
 *
 * Parallel to `inferSourceTrust()` but the taxonomy tracks the ULTIMATE
 * information origin (web | user | tool | transcript) and — critically —
 * defaults absent `statedBy` to `"unknown"` (neutral weight), not "user":
 * pre-existing facts must not silently gain provenance they never had.
 *
 * - "user" | "human" → "user"
 * - fetched-content fragments (web/search/http/browser/scraper/url/fetch) → "web"
 * - local-tool fragments (exec/shell/command/terminal/script/process/…) → "tool"
 * - "assistant" | "agent" | "ai" | "model" → "transcript" (agent's own words)
 * - absent or unrecognized → "unknown" (neutral — implicit backfill)
 */
export function inferOrigin(t: TypedFact): FactOrigin {
  const statedBy = t.statedBy;
  if (!statedBy) {
    return "unknown"; // Backfill semantics: pre-existing facts stay neutral.
  }
  const lower = statedBy.toLowerCase();
  if (lower === "user" || lower === "human") {
    return "user";
  }
  for (const fragment of WEB_ORIGIN_FRAGMENTS) {
    if (lower.includes(fragment)) {
      return "web";
    }
  }
  for (const fragment of TOOL_ORIGIN_FRAGMENTS) {
    if (lower.includes(fragment)) {
      return "tool";
    }
  }
  if (lower === "assistant" || lower === "agent" || lower === "ai" || lower === "model") {
    return "transcript";
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// QW-1: Per-fact perishability coefficient (ScrubJay-MEM-inspired)
// ---------------------------------------------------------------------------

/** Perishability modifiers for high-sensitivity slots. These are the slots
 * whose values change frequently — temporal/financial/operational data. */
const PERISHABLE_SLOT_FRAGMENTS = [
  "balance",
  "uptime",
  "load",
  "usage",
  "count",
  "total",
  "current",
  "temp",
  "cpu",
  "memory",
  "mem",
  "ram",
  "disk",
  "space",
  "latency",
  "ping",
  "status",
  "state",
  "health",
];

/** Slots that are durable — their values rarely change once set. */
const DURABLE_SLOT_FRAGMENTS = [
  "name",
  "birthday",
  "anniversary",
  "allergy",
  "pronoun",
  "gender",
  "language",
  "timezone",
  "location",
  "address",
  "phone",
  "email",
];

/**
 * Derive a per-fact perishability coefficient (0..1) from slot name,
 * value, volatility class, and source trust.
 *
 * Returns 1.0 (neutral) by default. Lower values mean the fact perishes
 * faster — applied as a multiplier in the FSRS forgetting curve:
 *   R(t) = exp(-(w2 · vc · dd · (2 - π) · t) / S)
 * where π is perishability. So π=0.5 doubles the effective decay rate,
 * π=1.0 leaves it unchanged.
 *
 * Heuristic factors:
 * - Volatile slots → π -= 0.3 (more perishable)
 * - Stable slots → π += 0.2 (more durable)
 * - Perishable slot fragments (balance, uptime, etc.) → π -= 0.2
 * - Durable slot fragments (name, birthday, etc.) → π += 0.15
 * - Untrusted source → π -= 0.15 (less confident in durability)
 * - User-stated → π += 0.1 (more durable — user authority)
 * Clamped to [0.2, 1.2].
 */
export function derivePerishability(params: {
  slot: string;
  value: string;
  volatilityClass: VolatilityClass;
  sourceTrust?: SourceTrust;
}): number {
  let pi = 1.0;
  const lowerSlot = params.slot.toLowerCase();
  const slotTokens = lowerSlot.split(/[:_-]+/);

  // Volatility class adjustment
  if (params.volatilityClass === "volatile") {
    pi -= 0.3;
  } else if (params.volatilityClass === "stable") {
    pi += 0.2;
  }

  // Perishable slot fragments
  for (const frag of PERISHABLE_SLOT_FRAGMENTS) {
    if (slotTokens.some((t) => t === frag || t.includes(frag))) {
      pi -= 0.2;
      break; // Only apply once
    }
  }

  // Durable slot fragments
  for (const frag of DURABLE_SLOT_FRAGMENTS) {
    if (slotTokens.some((t) => t === frag || t.includes(frag))) {
      pi += 0.15;
      break; // Only apply once
    }
  }

  // Source trust adjustment
  switch (params.sourceTrust) {
    case "user":
      pi += 0.1;
      break;
    case "untrusted":
      pi -= 0.15;
      break;
    case "web":
      pi -= 0.05;
      break;
    // agent-inferred: no adjustment
  }

  return Math.max(0.2, Math.min(1.2, Math.round(pi * 100) / 100));
}

export type LongTermTypedConfig = {
  /**
   * After this many ms without re-confirmation, an active canonical entry
   * is archived. Archived entries are kept on disk for forensics but
   * excluded from active retrieval.
   */
  maxAgeWithoutConfirmMs: number;
  /**
   * Minimum recall (distinct chunks) before a slot becomes canonical.
   * Default 1 — even single-occurrence typed facts get a canonical entry,
   * because they're already verbatim-grounded and useful to surface.
   */
  minRecallCount: number;
  /**
   * Maximum number of newly promoted slots per epoch. Derived from J-space
   * capacity research (~20-40 verbalizable concepts). Promoting more than
   * this floods the next session's context injection and reduces recall
   * quality for all facts. Capped candidates remain in L2 and re-surface
   * next epoch — no data loss. Default 30.
   */
  maxPromotePerEpoch: number;
  /**
   * Weight of retrieval-frequency signal in J-space promotion scoring.
   * Facts that are frequently retrieved get a score boost proportional to
   * their retrieval hit count × this weight. Default 0.1 — a gentle nudge
   * that breaks ties in favor of demonstrably useful facts without
   * overwhelming the recallCount × confidence signal.
   *
   * Inspired by UniMem's recurrence-frequency principle (arXiv:2607.03190).
   */
  retrievalHitBoost?: number;
  /**
   * QW-1 (§2 support-asymmetry guard, 2026-12-29): ratio at which a
   * superseding value's own distinct-episode backing counts as materially
   * weaker than the incumbent's accumulated provenance — the supersession
   * still fires (latest-wins is the standing semantic) but the fact is
   * stamped needsReview:true (advisory; surfaced in memory_insights next
   * to conflictWith). User-stated supersessions are exempt — user-directed
   * replacement is strong evidence by construction (TypedFact carries no
   * modality, so the exemption reads the origin signal). Set 0 to disable.
   * Default 2.
   */
  supportAsymmetryGuard?: number;
};

export const DEFAULT_LONG_TERM_TYPED_CONFIG: LongTermTypedConfig = {
  maxAgeWithoutConfirmMs: 60 * MS_PER_DAY,
  minRecallCount: 1,
  maxPromotePerEpoch: 30,
  retrievalHitBoost: 0.1,
  supportAsymmetryGuard: 2,
};

/**
 * QW-3 (LeanMem-inspired): Age threshold below which stable facts are
 * skipped during consolidation maintenance. Stable facts (preferences,
 * names, relationships) don't need regular re-evaluation — they don't
 * drift. Only re-process if the value changed (supersession) or if the
 * fact is single-source (recallCount === 1, not yet consolidated).
 */
const STABLE_SKIP_AGE_MS = 30 * MS_PER_DAY;

/**
 * Whether a long-term typed fact is stable enough to skip maintenance.
 * Returns true when ALL of:
 * - volatilityClass is "stable"
 * - recallCount > 1 (already consolidated from multiple sources)
 * - lastVerifiedAt is within STABLE_SKIP_AGE_MS (recently verified)
 */
function shouldSkipStableMaintenance(fact: LongTermTypedFact, now: number): boolean {
  if (fact.volatilityClass !== "stable") return false;
  if (fact.recallCount <= 1) return false;
  const lastVerified = fact.lastVerifiedAt ?? fact.lastConfirmedAt;
  if (now - lastVerified < STABLE_SKIP_AGE_MS) return true;
  return false;
}

export type ConsolidateLongTermTypedOutput = {
  /** Typed candidates considered this pass (all slots in the candidate map). */
  candidateCount: number;
  /** Slots that didn't exist in the canonical view and were added. */
  promotedCount: number;
  /**
   * Facts newly promoted this pass, reflecting FINAL promotions (J-space
   * cap demotions subtracted). Payload carries the full fact so callers
   * can form edges or telemetry without re-reading the store.
   */
  promotedFacts: LongTermTypedFact[];
  /** Slots whose value changed; previous value moved into history. */
  supersededCount: number;
  /** Slots that already existed with the same value; recall counters bumped. */
  reaffirmedCount: number;
  /** Active canonical entries that aged out and were archived this pass. */
  archivedCount: number;
  /** Archived entries that re-appeared and were re-activated. */
  unarchivedCount: number;
  /** Total active canonical entries after the pass (excludes archived). */
  activeCount: number;
};

type TypedCandidate = {
  slot: string;
  latest: TypedFact;
  /** Chunk ID of the L2 chunk that produced `latest`. */
  latestChunkId: string;
  firstSeenAt: number;
  recallCount: number;
  sourceChunkIds: string[];
  /** Distinct values seen with timestamps, oldest first, EXCLUDING `latest`. */
  prior: Array<{ value: string; createdAt: number }>;
  /**
   * All L2 typed fact IDs observed for this slot across chunks.
   * Used for retrieval-signal lookup during J-space capacity scoring.
   */
  factIds: string[];
  /**
   * QW-1 (§2 support-asymmetry guard, 2026-12-29): per-verbatim-value
   * distinct-chunk census — which chunks vouch for which value. The
   * candidate-level sourceChunkIds union mixes old- and new-value chunks,
   * so the guard reads the incoming value's own backing from here.
   * Internal to the fold; not serialized.
   */
  valueChunkIds: Map<string, Set<string>>;
};

/**
 * Run a typed-fact consolidation pass. Aggregates typed facts across chunks,
 * detects value changes per slot, and rewrites longterm-typed.md.
 * Idempotent — safe to call after every chunk write.
 */
export async function consolidateLongTermTyped(params: {
  storage: Storage;
  agentId: string | null;
  now: number;
  config?: LongTermTypedConfig;
  /** Session ID to stamp on newly promoted facts for provenance. */
  sessionId?: string;
  /** Model/provider identifier to stamp on newly promoted facts for provenance. */
  modelId?: string;
}): Promise<ConsolidateLongTermTypedOutput> {
  const config = params.config ?? DEFAULT_LONG_TERM_TYPED_CONFIG;
  const candidates = await aggregateTypedCandidates(params.storage);

  const existing = await params.storage.readLongTermTyped();
  const merged = new Map<string, LongTermTypedFact>(existing.facts.map((f) => [f.slot, f]));

  // QW-2 (UniMem recurrence-frequency): read retrieval signals so that facts
  // with demonstrated retrieval utility get a promotion-score boost in the
  // J-space capacity cap. Non-fatal — if signals can't be read, the boost is 0.
  let retrievalHitMap = new Map<string, number>();
  try {
    const signals = await params.storage.readRetrievalSignals();
    retrievalHitMap = new Map(signals.map((s) => [s.factId, s.recallCount]));
  } catch {
    // Retrieval signals unavailable — boost defaults to 0.
  }

  let promotedCount = 0;
  let supersededCount = 0;
  let reaffirmedCount = 0;
  let unarchivedCount = 0;
  /** Slots newly promoted this epoch, with candidate fact IDs for retrieval-signal lookup. */
  const newSlotIds: Array<{ slot: string; candidateFactIds: string[] }> = [];
  /** Newly promoted facts by slot — payload survives only if the J-space cap keeps them. */
  const newlyPromoted = new Map<string, LongTermTypedFact>();

  // QW-1 (§2): resolve the support-asymmetry guard ratio once — hand-built
  // configs that predate the field fall back to the default (on).
  const supportAsymmetryGuard =
    config.supportAsymmetryGuard ?? DEFAULT_LONG_TERM_TYPED_CONFIG.supportAsymmetryGuard ?? 2;

  for (const candidate of candidates.values()) {
    if (candidate.recallCount < config.minRecallCount) {
      continue;
    }
    const prior = merged.get(candidate.slot);
    // QW-3: Skip maintenance for stable, recently-verified facts with
    // multiple sources — UNLESS the value changed (supersession must fire).
    if (
      prior &&
      !prior.archived &&
      prior.value === candidate.latest.value &&
      shouldSkipStableMaintenance(prior, params.now)
    ) {
      continue;
    }
    if (!prior) {
      const promotedFact = promote(candidate, params.sessionId, params.modelId);
      merged.set(candidate.slot, promotedFact);
      newlyPromoted.set(candidate.slot, promotedFact);
      promotedCount += 1;
      newSlotIds.push({
        slot: candidate.slot,
        candidateFactIds: candidate.factIds,
      });
      continue;
    }
    if (prior.value === candidate.latest.value) {
      const reaffirmed = reaffirm(prior, candidate, params.sessionId, params.modelId);
      if (prior.archived && !reaffirmed.archived) {
        unarchivedCount += 1;
      } else {
        reaffirmedCount += 1;
      }
      merged.set(candidate.slot, reaffirmed);
    } else {
      merged.set(
        candidate.slot,
        supersede(
          prior,
          candidate,
          params.now,
          params.sessionId,
          params.modelId,
          supportAsymmetryGuard,
        ),
      );
      supersededCount += 1;
    }
  }

  // J-space capacity cap: if we promoted more new slots than the verbalizable
  // workspace can hold (~20-40 concepts), keep only the top-N by recallCount *
  // confidence plus a retrieval-frequency boost. The boost uses retrieval
  // signals from L2-level typed fact IDs (the candidate's source facts), since
  // newly promoted facts don't have their own retrieval history yet. Capped
  // candidates remain in L2 and re-surface next epoch.
  const retrievalHitBoost = config.retrievalHitBoost ?? 0;
  if (newSlotIds.length > config.maxPromotePerEpoch) {
    const scored = newSlotIds
      .map((entry) => {
        const fact = merged.get(entry.slot);
        if (!fact) {
          return { slot: entry.slot, score: 0 };
        }
        // Sum retrieval hits across all candidate source fact IDs.
        // This captures how often the L2 version of this fact was retrieved.
        const retrievalHits = entry.candidateFactIds.reduce(
          (sum, fid) => sum + (retrievalHitMap.get(fid) ?? 0),
          0,
        );
        const score =
          (fact.recallCount * fact.confidence + retrievalHits * retrievalHitBoost) *
          // QW2 (2026-11-09): origin-trust ladder multiplied into the
          // promotion composite — provenance is orthogonal to recallCount ×
          // confidence; web-origin facts must not outrank user-stated ones
          // on equal evidence. Unknown (pre-existing facts) is neutral.
          originTrustFactor({ origin: fact.origin });
        return { slot: entry.slot, score };
      })
      .toSorted((a, b) => b.score - a.score);
    const keep = new Set(scored.slice(0, config.maxPromotePerEpoch).map((s) => s.slot));
    for (const entry of newSlotIds) {
      if (!keep.has(entry.slot)) {
        merged.delete(entry.slot);
        promotedCount -= 1;
        newlyPromoted.delete(entry.slot);
      }
    }
  }

  let archivedCount = 0;
  for (const [slot, fact] of merged) {
    if (fact.archived) {
      continue;
    }
    if (candidates.has(slot)) {
      continue;
    }
    // QW-3: Skip archival check for stable, recently-verified facts.
    if (shouldSkipStableMaintenance(fact, params.now)) {
      continue;
    }
    const lastActive = fact.lastVerifiedAt ?? fact.lastConfirmedAt;
    if (params.now - lastActive < config.maxAgeWithoutConfirmMs) {
      continue;
    }
    merged.set(slot, archive(fact, params.now));
    archivedCount += 1;
  }

  const ordered = orderTypedFacts([...merged.values()]);
  const frontmatter: LongTermTypedFrontmatter = {
    version: 1,
    agentId: params.agentId,
    lastConsolidatedAt: params.now,
    facts: ordered,
  };
  await params.storage.writeLongTermTyped(frontmatter, formatBody(ordered));

  return {
    candidateCount: candidates.size,
    promotedCount,
    promotedFacts: [...newlyPromoted.values()],
    supersededCount,
    reaffirmedCount,
    archivedCount,
    unarchivedCount,
    activeCount: ordered.filter((f) => !f.archived).length,
  };
}

async function aggregateTypedCandidates(storage: Storage): Promise<Map<string, TypedCandidate>> {
  const out = new Map<string, TypedCandidate>();
  const paths = await storage.listL2ChunkPaths();
  for (const filePath of paths) {
    const doc = await storage.readL2ChunkAtPath(filePath);
    if (!doc) {
      continue;
    }
    const chunkId = doc.frontmatter.id;
    for (const t of doc.frontmatter.typedFacts ?? []) {
      const cur = out.get(t.slot);
      if (!cur) {
        out.set(t.slot, {
          slot: t.slot,
          latest: t,
          latestChunkId: chunkId,
          firstSeenAt: t.createdAt,
          recallCount: 1,
          sourceChunkIds: [chunkId],
          prior: [],
          factIds: [t.id],
          // QW-1 (§2): per-value census seeded from the first emission.
          valueChunkIds: new Map([[t.value, new Set([chunkId])]]),
        });
        continue;
      }
      cur.recallCount += 1;
      // QW-1 (§2): per-value distinct-chunk census for the asymmetry guard.
      const valueChunks = cur.valueChunkIds.get(t.value) ?? new Set<string>();
      valueChunks.add(chunkId);
      cur.valueChunkIds.set(t.value, valueChunks);
      if (!cur.factIds.includes(t.id)) {
        cur.factIds.push(t.id);
      }
      if (!cur.sourceChunkIds.includes(chunkId)) {
        cur.sourceChunkIds.push(chunkId);
      }
      cur.firstSeenAt = Math.min(cur.firstSeenAt, t.createdAt);
      if (t.createdAt > cur.latest.createdAt) {
        if (t.value !== cur.latest.value) {
          cur.prior.push({ value: cur.latest.value, createdAt: cur.latest.createdAt });
        }
        cur.latest = t;
        cur.latestChunkId = chunkId;
      } else if (t.value !== cur.latest.value) {
        cur.prior.push({ value: t.value, createdAt: t.createdAt });
      }
    }
  }
  return out;
}

function promote(c: TypedCandidate, sessionId?: string, modelId?: string): LongTermTypedFact {
  const history = c.prior
    .slice()
    .toSorted((a, b) => a.createdAt - b.createdAt)
    .map((p) => ({ value: p.value, supersededAt: c.latest.createdAt }));
  const fact: LongTermTypedFact = {
    id: `ltt-${randomUUID().slice(0, 8)}`,
    slot: c.slot,
    value: c.latest.value,
    unit: c.latest.unit,
    confidence: c.latest.confidence,
    firstSeenAt: c.firstSeenAt,
    lastConfirmedAt: c.latest.createdAt,
    recallCount: c.recallCount,
    sourceChunkIds: [...c.sourceChunkIds],
    history,
    validFrom: c.firstSeenAt,
    validUntil: null,
    supersededBy: null,
    archived: false,
    archivedAt: null,
    lastVerifiedAt: c.latest.lastVerifiedAt ?? c.latest.createdAt,
    validity: c.latest.validity,
    // QW-4 (Gated Memory): the winning emission's applicability scope wins.
    applicability: c.latest.applicability,
    // QW-A (LAPSE Finding 2 delta): winning emission's aspect class wins.
    temporalAspect: c.latest.temporalAspect,
    lastAccessedAt: c.latest.createdAt,
    volatilityClass: deriveVolatilityClass(c.slot, c.latest.value),
    sourceSessionId: sessionId,
    sourceModel: modelId ?? null,
    sourceTrust: inferSourceTrust(c.latest),
    origin: inferOrigin(c.latest),
    // Verification sliver (2026-10-08): thread the winning emission's
    // episodic attribution (event time, participants, mention time) through
    // promotion — previously dropped at the L2→L3 boundary.
    eventTime: c.latest.eventTime,
    participants: c.latest.participants,
    mentionTime: c.latest.mentionTime,
  };
  // QW-1: Compute per-fact perishability from slot/volatility/trust.
  fact.perishability = derivePerishability({
    slot: c.slot,
    value: c.latest.value,
    volatilityClass: fact.volatilityClass ?? "semi-volatile",
    sourceTrust: fact.sourceTrust,
  });
  // Provenance: thread the source span and chunk ID through to long-term.
  if (sessionId) {
    fact.provenance = {
      quote: c.latest.sourceSpan,
      chunkId: c.latestChunkId,
      sessionId,
    };
  }
  // QW-3δ: record the L2 typed facts folded into this promotion (all source
  // facts except the latest, which provenance already points at).
  const absorbedFactIds = c.factIds.filter((id) => id !== c.latest.id);
  if (absorbedFactIds.length > 0) {
    fact.mergedWith = absorbedFactIds;
  }
  return fact;
}

function reaffirm(
  prior: LongTermTypedFact,
  c: TypedCandidate,
  sessionId?: string,
  modelId?: string,
): LongTermTypedFact {
  const merged = mergeChunkIds(prior.sourceChunkIds, c.sourceChunkIds);
  const effectiveSession = sessionId ?? prior.sourceSessionId;
  const result: LongTermTypedFact = {
    ...prior,
    confidence: Math.max(prior.confidence, c.latest.confidence),
    firstSeenAt: Math.min(prior.firstSeenAt, c.firstSeenAt),
    lastConfirmedAt: Math.max(prior.lastConfirmedAt, c.latest.createdAt),
    lastVerifiedAt: c.latest.lastVerifiedAt ?? c.latest.createdAt,
    // QW-2 (LAPSE): the latest emission's validity window wins; a reaffirm
    // without a validity marker keeps the prior window (conservative).
    validity: c.latest.validity ?? prior.validity,
    // QW-4 (Gated Memory): same conservative threading as validity — a
    // reaffirm without applicability conditions keeps the prior scope.
    applicability: c.latest.applicability ?? prior.applicability,
    // QW-A (LAPSE Finding 2 delta): same conservative threading — a reaffirm
    // without an aspect class keeps the prior one (absent stays absent).
    temporalAspect: c.latest.temporalAspect ?? prior.temporalAspect,
    recallCount: merged.length,
    sourceChunkIds: merged,
    validFrom: prior.validFrom,
    validUntil: null,
    supersededBy: null,
    archived: false,
    archivedAt: null,
    sourceSessionId: effectiveSession,
    sourceModel: modelId !== undefined ? modelId : prior.sourceModel,
    sourceTrust: inferSourceTrust(c.latest),
    origin: inferOrigin(c.latest),
    // Verification sliver (2026-10-08): refresh attribution from the latest
    // emission; absent fields keep the prior value (conservative).
    eventTime: c.latest.eventTime ?? prior.eventTime,
    participants: c.latest.participants ?? prior.participants,
    mentionTime: c.latest.mentionTime ?? prior.mentionTime,
  };
  // Update provenance with the most recent source.
  if (effectiveSession) {
    result.provenance = {
      quote: c.latest.sourceSpan,
      chunkId: c.latestChunkId,
      sessionId: effectiveSession,
    };
  }
  // QW-3δ: the reaffirmation merged the candidate's supporting facts into
  // the survivor — keep the cumulative, deduplicated link set.
  const absorbedFactIds = c.factIds.filter((id) => id !== c.latest.id);
  const mergedIds = [...new Set([...(prior.mergedWith ?? []), ...absorbedFactIds])];
  if (mergedIds.length > 0) {
    result.mergedWith = mergedIds;
  }
  return result;
}

function supersede(
  prior: LongTermTypedFact,
  c: TypedCandidate,
  now: number,
  sessionId?: string,
  modelId?: string,
  supportAsymmetryGuard: number = DEFAULT_LONG_TERM_TYPED_CONFIG.supportAsymmetryGuard ?? 2,
): LongTermTypedFact {
  const merged = mergeChunkIds(prior.sourceChunkIds, c.sourceChunkIds);
  const effectiveSession = sessionId ?? prior.sourceSessionId;
  const result: LongTermTypedFact = {
    id: prior.id,
    slot: prior.slot,
    value: c.latest.value,
    unit: c.latest.unit,
    confidence: c.latest.confidence,
    firstSeenAt: Math.min(prior.firstSeenAt, c.firstSeenAt),
    lastConfirmedAt: c.latest.createdAt,
    lastVerifiedAt: c.latest.lastVerifiedAt ?? c.latest.createdAt,
    validity: c.latest.validity,
    // QW-4 (Gated Memory): the superseding value's scope replaces the prior
    // one — the old scope died with the old value.
    applicability: c.latest.applicability,
    temporalAspect: c.latest.temporalAspect,
    recallCount: merged.length,
    sourceChunkIds: merged,
    history: [...prior.history, { value: prior.value, supersededAt: now }],
    validFrom: c.latest.createdAt,
    validUntil: null,
    supersededBy: null,
    archived: false,
    archivedAt: null,
    lastAccessedAt: prior.lastAccessedAt,
    volatilityClass: prior.volatilityClass ?? deriveVolatilityClass(c.slot, c.latest.value),
    sourceSessionId: effectiveSession,
    sourceModel: modelId !== undefined ? modelId : prior.sourceModel,
    sourceTrust: inferSourceTrust(c.latest),
    origin: inferOrigin(c.latest),
    // Verification sliver (2026-10-08): the new value's attribution wins.
    eventTime: c.latest.eventTime,
    participants: c.latest.participants,
    mentionTime: c.latest.mentionTime,
  };
  // QW-1: Recompute perishability for the new value.
  result.perishability = derivePerishability({
    slot: c.slot,
    value: c.latest.value,
    volatilityClass: result.volatilityClass ?? "semi-volatile",
    sourceTrust: result.sourceTrust,
  });
  // Update provenance to point at the new value's source.
  if (effectiveSession) {
    result.provenance = {
      quote: c.latest.sourceSpan,
      chunkId: c.latestChunkId,
      sessionId: effectiveSession,
    };
  }
  // QW-3: Flag conflict — the new value contradicts the prior active value.
  // This is surfaced in memory_insights so cross-agent conflicts are visible.
  result.conflictWith = prior.id;
  // QW-1 (§2 support-asymmetry guard, 2026-12-29): the superseding value's
  // own distinct-episode backing is materially weaker than the incumbent's
  // accumulated provenance — record the supersession (latest-wins is the
  // standing semantic) but flag it for review instead of letting the thin
  // provenance silently launder through. Blunts the timing-attack move of
  // swapping a well-backed value with a single-sighting one. User-stated
  // supersessions are exempt (same intent as the preferenceEvidenceFloor
  // correction exemption; TypedFact has no modality field).
  if (supportAsymmetryGuard > 0) {
    const incomingBacking = c.valueChunkIds.get(c.latest.value)?.size ?? c.sourceChunkIds.length;
    if (
      inferOrigin(c.latest) !== "user" &&
      prior.sourceChunkIds.length >= supportAsymmetryGuard * Math.max(1, incomingBacking)
    ) {
      result.needsReview = true;
    }
  }
  return result;
}

function archive(fact: LongTermTypedFact, now: number): LongTermTypedFact {
  return { ...fact, archived: true, archivedAt: now, validUntil: now, supersededBy: null };
}

function mergeChunkIds(prior: ReadonlyArray<string>, incoming: ReadonlyArray<string>): string[] {
  const seen = new Set<string>(prior);
  const out: string[] = [...prior];
  for (const id of incoming) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function orderTypedFacts(facts: LongTermTypedFact[]): LongTermTypedFact[] {
  const active = facts.filter((f) => !f.archived).toSorted(bySlot);
  const archived = facts.filter((f) => f.archived).toSorted(bySlot);
  return [...active, ...archived];
}

function bySlot(a: LongTermTypedFact, b: LongTermTypedFact): number {
  return a.slot.localeCompare(b.slot);
}

export function formatBody(facts: ReadonlyArray<LongTermTypedFact>): string {
  const active = facts.filter((f) => !f.archived);
  const archived = facts.filter((f) => f.archived);
  const lines: string[] = ["## Typed facts (canonical)", ""];
  if (active.length === 0) {
    lines.push("(no active typed facts)");
  } else {
    for (const f of active) {
      const unit = f.unit ? ` ${f.unit}` : "";
      const hist =
        f.history.length > 0 ? ` _was: ${f.history.map((h) => h.value).join(" → ")}_` : "";
      // QW-4 (Gated Memory): surface the applicability scope in the
      // human-readable export so scoped facts read as conditional.
      const scope =
        f.applicability && f.applicability.length > 0
          ? ` _(if: ${f.applicability.join(", ")})_`
          : "";
      // QW-A: surface the structured aspect class so progressive/habitual
      // facts read as such in the regenerated Markdown export.
      const aspect = f.temporalAspect ? ` _(${f.temporalAspect})_` : "";
      lines.push(
        `- \`${f.slot}\` = \`${f.value}\`${unit} (recall ${f.recallCount}, conf ${f.confidence.toFixed(2)})${hist}${scope}${aspect}`,
      );
    }
  }
  if (archived.length > 0) {
    lines.push("", "## Archived", "");
    for (const f of archived) {
      const archivedDate =
        f.archivedAt !== null ? new Date(f.archivedAt).toISOString().slice(0, 10) : "?";
      lines.push(`- \`${f.slot}\` = \`${f.value}\` _(archived ${archivedDate})_`);
    }
  }
  return lines.join("\n");
}
