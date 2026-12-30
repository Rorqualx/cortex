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
  SlotMultiplicity,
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
// QW-1 (Vayl, arXiv:2612.46553, 2026-12-30): slot registry — multiplicity +
// aliases for the typed-fact write path
// ---------------------------------------------------------------------------

/** Registry entry: how a canonical slot's values reconcile, plus aliases. */
export type SlotRegistryEntry = {
  /**
   * "list" slots accumulate distinct member values — a new statement merges
   * members instead of superseding. "singleton" is the implicit default for
   * every undeclared slot (one current value, supersession chain).
   */
  multiplicity: SlotMultiplicity;
  /**
   * Alternate slot names that fold into this canonical slot during
   * aggregation (spelling variants and renames, e.g. "favourites" →
   * "favorites"). Name-only keys without aliases are the paper's worst
   * loss mode (up to 82.2% of valid list items lost across real extractors).
   */
  aliases: string[];
};

/** Canonical slot name → registry entry. */
export type SlotRegistry = Record<string, SlotRegistryEntry>;

/**
 * Default slot registry: common collection-valued slots, declared as lists
 * with their spelling variants. Scoped slots match on their leaf segment
 * ("user:favourites" → "user:favorites"), so both bare and scoped forms
 * resolve. Undeclared slots stay singletons — the supersession chain is
 * untouched for them.
 */
export const DEFAULT_SLOT_REGISTRY: SlotRegistry = {
  favorites: { multiplicity: "list", aliases: ["favourites"] },
  hobbies: { multiplicity: "list", aliases: [] },
  allergies: { multiplicity: "list", aliases: [] },
  medications: { multiplicity: "list", aliases: [] },
  languages: { multiplicity: "list", aliases: ["spoken_languages"] },
  children: { multiplicity: "list", aliases: ["kids"] },
  siblings: { multiplicity: "list", aliases: [] },
  pets: { multiplicity: "list", aliases: [] },
  projects: { multiplicity: "list", aliases: ["active_projects"] },
  skills: { multiplicity: "list", aliases: [] },
};

/**
 * Fold a raw slot name to its canonical registry name. Exact matches and
 * full-name aliases resolve directly; scoped slots resolve on their leaf
 * segment ("user:favourites" → "user:favorites"). Unknown slots return
 * unchanged.
 */
export function canonicalizeSlot(
  slot: string,
  registry: SlotRegistry = DEFAULT_SLOT_REGISTRY,
): string {
  const trimmed = slot.trim();
  const aliasToCanonical = new Map<string, string>();
  for (const [canonical, entry] of Object.entries(registry)) {
    if (!aliasToCanonical.has(canonical)) {
      aliasToCanonical.set(canonical, canonical);
    }
    for (const alias of entry.aliases) {
      if (!aliasToCanonical.has(alias)) {
        aliasToCanonical.set(alias, canonical);
      }
    }
  }
  const whole = aliasToCanonical.get(trimmed);
  if (whole !== undefined) {
    return whole;
  }
  const colon = trimmed.lastIndexOf(":");
  if (colon >= 0) {
    const prefix = trimmed.slice(0, colon);
    const leaf = aliasToCanonical.get(trimmed.slice(colon + 1));
    if (leaf !== undefined) {
      return `${prefix}:${leaf}`;
    }
  }
  return trimmed;
}

/**
 * Resolve a slot's multiplicity through the registry (scoped slots match on
 * their leaf segment). Undeclared slots are singletons.
 */
export function resolveSlotMultiplicity(
  slot: string,
  registry: SlotRegistry = DEFAULT_SLOT_REGISTRY,
): SlotMultiplicity {
  const trimmed = slot.trim();
  const leaf = trimmed.slice(trimmed.lastIndexOf(":") + 1);
  return registry[trimmed]?.multiplicity ?? registry[leaf]?.multiplicity ?? "singleton";
}

/**
 * Split a list-slot value into its members. Separators: commas and
 * semicolons. Empty members are dropped; case is preserved (member merging
 * dedupes case-insensitively).
 */
export function splitListMembers(value: string): string[] {
  return value
    .split(/[,;]/)
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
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
   * Slot registry (Vayl, arXiv:2612.46553, QW-1): canonical list slots and
   * alias folding. Slots that resolve to multiplicity "list" merge member
   * values instead of superseding. Defaults to DEFAULT_SLOT_REGISTRY;
   * pass {} to disable alias folding and list merging entirely.
   */
  slotRegistry?: SlotRegistry;
};

export const DEFAULT_LONG_TERM_TYPED_CONFIG: LongTermTypedConfig = {
  maxAgeWithoutConfirmMs: 60 * MS_PER_DAY,
  minRecallCount: 1,
  maxPromotePerEpoch: 30,
  retrievalHitBoost: 0.1,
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
  /**
   * List-slot member merges this pass (Vayl QW-1): the value grew by union,
   * no member superseded. Absent when zero for log-shape stability.
   */
  listMergedCount?: number;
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
   * Distinct raw (pre-canonicalization) slot names that differed from the
   * canonical slot — recorded so LongTermTypedFact.slotAliases can surface
   * adoption drift.
   */
  rawSlots: string[];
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
  const registry = config.slotRegistry ?? DEFAULT_SLOT_REGISTRY;
  const candidates = await aggregateTypedCandidates(params.storage, registry);

  const existing = await params.storage.readLongTermTyped();
  // QW-1 (Vayl): index existing facts under their canonical slot so alias
  // variants written before the registry fold into one entry on the first
  // pass after this ships (active beats archived, then freshest wins, on a
  // rare pre-existing collision).
  const merged = new Map<string, LongTermTypedFact>();
  for (const f of existing.facts) {
    const key = canonicalizeSlot(f.slot, registry);
    const cur = merged.get(key);
    if (!cur) {
      merged.set(key, f);
      continue;
    }
    if (cur.archived && !f.archived) {
      merged.set(key, f);
    } else if (cur.archived === f.archived && f.lastConfirmedAt > cur.lastConfirmedAt) {
      merged.set(key, f);
    }
  }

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
  let listMergedCount = 0;
  /** Slots newly promoted this epoch, with candidate fact IDs for retrieval-signal lookup. */
  const newSlotIds: Array<{ slot: string; candidateFactIds: string[] }> = [];
  /** Newly promoted facts by slot — payload survives only if the J-space cap keeps them. */
  const newlyPromoted = new Map<string, LongTermTypedFact>();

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
      const promotedFact = promote(candidate, registry, params.sessionId, params.modelId);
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
    } else if (isListSlot(prior, candidate.slot, registry)) {
      // QW-1 (Vayl, arXiv:2612.46553): declared list slots merge members —
      // a conflicting statement adds to the set instead of destroying valid
      // members. Nothing is superseded, so no history entry is written.
      const mergedFact = mergeListMembers(prior, candidate, params.sessionId, params.modelId);
      if (mergedFact.value === prior.value) {
        reaffirmedCount += 1;
      } else {
        listMergedCount += 1;
      }
      merged.set(candidate.slot, mergedFact);
    } else {
      merged.set(
        candidate.slot,
        supersede(prior, candidate, params.now, params.sessionId, params.modelId),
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
    ...(listMergedCount > 0 ? { listMergedCount } : {}),
  };
}

async function aggregateTypedCandidates(
  storage: Storage,
  registry: SlotRegistry,
): Promise<Map<string, TypedCandidate>> {
  const out = new Map<string, TypedCandidate>();
  const paths = await storage.listL2ChunkPaths();
  for (const filePath of paths) {
    const doc = await storage.readL2ChunkAtPath(filePath);
    if (!doc) {
      continue;
    }
    const chunkId = doc.frontmatter.id;
    for (const t of doc.frontmatter.typedFacts ?? []) {
      // QW-1 (Vayl): fold alias spellings to the canonical slot so the same
      // attribute emitted under two names aggregates into ONE candidate
      // instead of two half-current entries.
      const slot = canonicalizeSlot(t.slot, registry);
      const cur = out.get(slot);
      if (!cur) {
        out.set(slot, {
          slot,
          latest: t,
          latestChunkId: chunkId,
          firstSeenAt: t.createdAt,
          recallCount: 1,
          sourceChunkIds: [chunkId],
          prior: [],
          factIds: [t.id],
          rawSlots: t.slot === slot ? [] : [t.slot],
        });
        continue;
      }
      if (t.slot !== slot && !cur.rawSlots.includes(t.slot)) {
        cur.rawSlots.push(t.slot);
      }
      cur.recallCount += 1;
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

function promote(
  c: TypedCandidate,
  registry: SlotRegistry,
  sessionId?: string,
  modelId?: string,
): LongTermTypedFact {
  // QW-1 (Vayl): list slots union ALL observed member values at promotion —
  // older emissions are additional members, not superseded values. Singleton
  // slots keep the supersession trail.
  const multiplicity = resolveSlotMultiplicity(c.slot, registry);
  let history = c.prior
    .slice()
    .toSorted((a, b) => a.createdAt - b.createdAt)
    .map((p) => ({ value: p.value, supersededAt: c.latest.createdAt }));
  let value = c.latest.value;
  if (multiplicity === "list") {
    // Chronological member order: prior emissions (oldest first) then the
    // latest emission's new members.
    const members: string[] = [];
    const seen = new Set<string>();
    const addMembers = (raw: string) => {
      for (const m of splitListMembers(raw)) {
        const key = m.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          members.push(m);
        }
      }
    };
    for (const p of c.prior) {
      addMembers(p.value);
    }
    addMembers(c.latest.value);
    value = members.join(", ");
    history = [];
  }
  const fact: LongTermTypedFact = {
    id: `ltt-${randomUUID().slice(0, 8)}`,
    slot: c.slot,
    value,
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
    ...(multiplicity === "list" ? { slotMultiplicity: "list" as const } : {}),
    ...(c.rawSlots.length > 0 ? { slotAliases: [...c.rawSlots] } : {}),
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

/**
 * QW-1 (Vayl): is this prior fact a declared list slot (directly stamped or
 * resolving through the registry)?
 */
function isListSlot(prior: LongTermTypedFact, slot: string, registry: SlotRegistry): boolean {
  return prior.slotMultiplicity === "list" || resolveSlotMultiplicity(slot, registry) === "list";
}

/**
 * QW-1 (Vayl, arXiv:2612.46553): merge members of a declared list slot
 * instead of superseding. The union keeps prior member order and appends new
 * members — a fresh statement can no longer destroy valid members (the
 * paper's 6.1%→82.2% list-loss mode under name-only keys). A candidate whose
 * members are all already present degrades to a reaffirmation.
 */
function mergeListMembers(
  prior: LongTermTypedFact,
  c: TypedCandidate,
  sessionId?: string,
  modelId?: string,
): LongTermTypedFact {
  const members = splitListMembers(prior.value);
  const seen = new Set(members.map((m) => m.toLowerCase()));
  for (const m of splitListMembers(c.latest.value)) {
    const key = m.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      members.push(m);
    }
  }
  const value = members.join(", ");
  const result = reaffirm(prior, c, sessionId, modelId);
  // The unioned value replaces the single latest emission's value; nothing
  // is superseded, so no history entry is written.
  result.value = value;
  result.slotMultiplicity = "list";
  if (c.rawSlots.length > 0) {
    result.slotAliases = [...new Set([...(prior.slotAliases ?? []), ...c.rawSlots])];
  }
  return result;
}

function supersede(
  prior: LongTermTypedFact,
  c: TypedCandidate,
  now: number,
  sessionId?: string,
  modelId?: string,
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
    // QW-1 (Vayl): slot identity survives supersession.
    slotMultiplicity: prior.slotMultiplicity,
    slotAliases: prior.slotAliases,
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
