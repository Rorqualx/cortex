import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  type ConsolidationCandidate,
  type ConsolidationConfig,
  DEFAULT_CONSOLIDATION_CONFIG,
  runVerificationGate,
  selectPromotable,
} from "./consolidation.js";
import { adjustImportance } from "./entities.js";
import type { LlmCaller } from "./llm.js";
import { DEFAULT_FSRS_PARAMS, nearDuplicateSimilarity, tokenize } from "./scoring.js";
import type { Storage } from "./storage.js";
import type {
  FactModality,
  FactStatus,
  LongTermFact,
  LongTermFrontmatter,
  RetrievalSignal,
} from "./types.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEBUG_ENABLED = process.env.OPENCLAW_MEMORY_L3_DEBUG === "1";
function l3debug(msg: string): void {
  if (DEBUG_ENABLED) {
    console.error(`[memory-l3/longterm] ${msg}`);
  }
}

export type LongTermConfig = {
  /**
   * After this many ms without re-confirmation, an active long-term fact is
   * archived. Archived facts are kept on disk for forensics but excluded
   * from active retrieval.
   */
  maxAgeWithoutConfirmMs: number;
  /**
   * Multiplier applied to `maxAgeWithoutConfirmMs` when archiving would drop
   * the last active fact from its epoch cluster (facts that first appeared on
   * the same day). Prevents "Region Wipe-out" where an entire topic
   * disappears at once because all its facts age out in the same pass.
   * Set to 1.0 to disable epoch-aware grace.
   * Default: 1.5 (50% extension).
   */
  epochGraceMultiplier: number;
  /**
   * Jaccard (lexical) threshold for redundancy dedup, used as the FALLBACK
   * when a fact pair lacks comparable embeddings. Short prose facts make
   * lexical overlap a strong signal. Set both thresholds to 1.0 to disable
   * semantic dedup. Default: 0.85.
   */
  semanticDedupThreshold: number;
  /**
   * Cosine threshold for redundancy dedup when both facts carry embeddings —
   * the common path now that promotion computes vectors. Kept SEPARATE from
   * the jaccard threshold because the two are different scales; one shared
   * value mis-fires on whichever metric it was not calibrated for. Inspired
   * by FSFM's redundancy-based forgetting (cosine > ~0.95 → demote). Default
   * 0.85 preserves prior behavior pending harness calibration (likely raise
   * toward 0.92 to avoid over-merging distinct facts).
   */
  semanticDedupCosineThreshold: number;
  /**
   * G3 (testing effect): when true, retrieval counts as reaffirmation for the
   * purpose of forgetting. A fact's archival clock runs from
   * max(lastConfirmedAt, lastRecalledAt) and its survival window grows with how
   * often it has been retrieved (FSRS-style stability: maxAge × w1^retrievals),
   * so a fact you keep *using* resists archival even if it is never restated in
   * conversation. Default false — enabling is a measured change (proof-gated).
   */
  retrievalStabilityEnabled: boolean;
  /** Cap on retrieval recallCount fed into stability growth, so a hot fact can't
   * grow an unbounded half-life. Mirrors the Hebbian maxEdgeWeight cap. Default 10. */
  retrievalStabilityMaxRecall: number;
  /**
   * Speculation gate (PROMPT_VERSION=18): a long-term fact promoted from a
   * plan modality lands with status "pending". If it is never confirmed —
   * no later occurrence with fact/correction modality — this many ms after
   * its last confirmation it is expired (status "expired") and archived,
   * ahead of the regular maxAgeWithoutConfirmMs sweep and without epoch
   * grace: an abandoned intention is stale memory, not a topic survivor.
   * Default 30 days (half the regular archival window).
   */
  pendingPlanExpiryMs: number;
  /**
   * Speculation gate for factual claims: single-source facts land "pending"
   * until a second distinct chunk corroborates. Default false = legacy
   * behavior (facts land confirmed instantly).
   */
  factualPendingGate?: boolean;
};

export const DEFAULT_LONG_TERM_CONFIG: LongTermConfig = {
  maxAgeWithoutConfirmMs: 60 * MS_PER_DAY,
  epochGraceMultiplier: 1.5,
  semanticDedupThreshold: 0.85,
  semanticDedupCosineThreshold: 0.85,
  retrievalStabilityEnabled: false,
  retrievalStabilityMaxRecall: 10,
  pendingPlanExpiryMs: 30 * MS_PER_DAY,
  factualPendingGate: false,
};

export type ConsolidationOutput = {
  /** Candidates that were not previously in long-term and were added. */
  promotedCount: number;
  /** Candidates that already existed; recall/timestamp/source counters bumped. */
  reaffirmedCount: number;
  /** Active facts that aged out and were marked archived in this pass. */
  archivedCount: number;
  /** Active facts that would have aged out but received an epoch-cluster grace extension. */
  epochGraceCount: number;
  /** Archived facts that re-appeared in candidates and were re-activated. */
  unarchivedCount: number;
  /** Facts archived as semantically redundant of a higher-importance fact (FSFM). */
  semanticDedupCount: number;
  /** Total active facts after the pass (excludes archived). */
  activeCount: number;
  /** Candidates blocked by the TRUSTMEM verification gate (0 when gate is disabled). */
  verificationBlocked: number;
};

/**
 * Run a consolidation pass: aggregate L2 candidates, promote new evergreen
 * facts, re-affirm existing ones, archive stale active facts, and persist
 * `<root>/longterm.md`. Idempotent — safe to call repeatedly.
 */
export async function consolidateLongTerm(params: {
  storage: Storage;
  agentId: string | null;
  now: number;
  consolidationConfig?: ConsolidationConfig;
  longTermConfig?: LongTermConfig;
  /**
   * When provided, additionally write a QMD-friendly snapshot of active
   * long-term facts to `<workspaceDir>/memory/.l3/<YYYY-MM-DD>.md` so
   * memory-core's existing dreaming + retrieval pipeline picks them up
   * without any modification to memory-core source.
   */
  workspaceDir?: string;
  /**
   * Optional embedding provider for pre-computing vectors at promotion time.
   * When provided, promoted/reaffirmed facts get an `embedding` field
   * enabling cosine-similarity semantic dedup and retrieval signals.
   * Falls back to jaccard when unavailable.
   */
  embeddingProvider?: { embedBatch(texts: string[]): Promise<number[][]> };
  /**
   * Optional LLM caller for the TRUSTMEM verification gate. When provided
   * AND `consolidationConfig.verification.enabled` is true, each promotable
   * candidate is scored on coverage/preservation/faithfulness before L3
   * write. When null/undefined or verification is disabled, all candidates
   * pass through (existing behavior).
   */
  llm?: LlmCaller | null;
}): Promise<ConsolidationOutput> {
  const consolidationConfig = params.consolidationConfig ?? DEFAULT_CONSOLIDATION_CONFIG;
  const longTermConfig = params.longTermConfig ?? DEFAULT_LONG_TERM_CONFIG;

  let promotable = await selectPromotable(params.storage, consolidationConfig);

  // TRUSTMEM 3-axis verification gate: when enabled and an LLM caller is
  // available, score each promotable candidate on coverage, preservation,
  // and faithfulness before any L3 write. Candidates that fail any axis
  // are blocked from promotion (but can still be reaffirmed if they
  // already exist in L3).
  let verificationBlocked = 0;
  if (consolidationConfig.verification?.enabled && params.llm) {
    const existingLt = await params.storage.readLongTerm();
    const priorFactsMap = new Map<string, LongTermFact>();
    for (const f of existingLt.facts) {
      priorFactsMap.set(f.dedupKey, f);
    }
    const gateResult = await runVerificationGate({
      candidates: promotable,
      storage: params.storage,
      priorFacts: priorFactsMap,
      llm: params.llm,
      config: consolidationConfig.verification,
    });
    promotable = gateResult.passed;
    verificationBlocked = gateResult.blockedCount;
    if (verificationBlocked > 0) {
      l3debug(
        `verification gate: blocked ${verificationBlocked}/${promotable.length + verificationBlocked} candidates`,
      );
    }
  }

  const promotableByKey = new Map(promotable.map((c) => [c.dedupKey, c]));

  const existing = await params.storage.readLongTerm();
  const merged = new Map<string, LongTermFact>();
  for (const fact of existing.facts) {
    merged.set(fact.dedupKey, fact);
  }

  let promotedCount = 0;
  let reaffirmedCount = 0;
  let unarchivedCount = 0;

  // Collect all facts that need embedding computation.
  const factsNeedingEmbedding: Array<{ dedupKey: string; text: string }> = [];
  const pendingFacts = new Map<string, LongTermFact>();

  for (const candidate of promotable) {
    const prior = merged.get(candidate.dedupKey);
    const gate = longTermConfig.factualPendingGate === true;
    if (!prior) {
      const fact = promote(candidate, gate);
      pendingFacts.set(candidate.dedupKey, fact);
      factsNeedingEmbedding.push({ dedupKey: candidate.dedupKey, text: candidate.text });
      promotedCount += 1;
      continue;
    }
    const reaffirmed = reaffirm(prior, candidate, gate);
    if (prior.archived && !reaffirmed.archived) {
      unarchivedCount += 1;
    } else {
      reaffirmedCount += 1;
    }
    pendingFacts.set(candidate.dedupKey, reaffirmed);
    // Re-compute embedding on reaffirmation (text may have updated)
    if (!reaffirmed.archived) {
      factsNeedingEmbedding.push({ dedupKey: candidate.dedupKey, text: reaffirmed.text });
    }
  }

  // Batch-compute embeddings for all promoted/reaffirmed facts at once.
  if (params.embeddingProvider && factsNeedingEmbedding.length > 0) {
    try {
      const texts = factsNeedingEmbedding.map((f) => f.text);
      const vectors = await params.embeddingProvider.embedBatch(texts);
      for (let i = 0; i < factsNeedingEmbedding.length; i++) {
        const needing = factsNeedingEmbedding[i];
        const vector = vectors[i];
        if (!needing) {
          continue;
        }
        const dedupKey = needing.dedupKey;
        const fact = pendingFacts.get(dedupKey);
        if (fact && vector) {
          pendingFacts.set(dedupKey, { ...fact, embedding: vector });
        }
      }
    } catch (embedErr) {
      // Non-fatal: facts without embeddings fall back to jaccard in dedup
      l3debug(`embedding batch failed, continuing without vectors: ${(embedErr as Error).message}`);
    }
  }

  // Merge pending facts into the merged map
  for (const [key, fact] of pendingFacts) {
    merged.set(key, fact);
  }

  let archivedCount = 0;
  let epochGraceCount = 0;
  let semanticDedupCount = 0;

  // Load retrieval signals once. Reused by the archival pass (G3 — retrieval
  // reaffirms durability, when retrievalStabilityEnabled) and the Phase-3
  // dynamic-importance pass below. Non-fatal on failure (empty map).
  let signalMap = new Map<string, RetrievalSignal>();
  try {
    const signals = await params.storage.readRetrievalSignals();
    signalMap = new Map(signals.map((s) => [s.factId, s]));
  } catch (signalErr) {
    l3debug(`retrieval signals unavailable: ${(signalErr as Error).message}`);
  }

  // Build a SNAPSHOT of epoch densities BEFORE any archival decisions.
  // Facts that first appeared on the same day likely came from the same
  // consolidation epoch. Dropping the last one means the entire topic
  // disappears at once ("Region Wipe-out" problem). The snapshot must be
  // frozen before the loop so archiving one fact doesn't shift the count
  // for another fact in the same epoch — that caused sequential archivals
  // to incorrectly grant grace to the second-to-last fact.
  const epochPopSnapshot = new Map<string, number>();
  for (const fact of merged.values()) {
    if (fact.archived) {
      continue;
    }
    const epochKey = formatDateString(fact.firstSeenAt);
    epochPopSnapshot.set(epochKey, (epochPopSnapshot.get(epochKey) ?? 0) + 1);
  }

  // Collect all archivable facts first, then decide grace/commit in one pass.
  // This avoids order-dependent grace when multiple facts share an epoch.
  const archivalCandidates: Array<{
    key: string;
    fact: LongTermFact;
    age: number;
    effectiveMaxAge: number;
    epochKey: string;
  }> = [];
  for (const [key, fact] of merged) {
    if (fact.archived) {
      continue;
    }
    if (promotableByKey.has(key)) {
      continue;
    }
    // G3: retrieval reaffirms durability. When enabled, the forgetting clock
    // runs from the later of last confirmation and last retrieval, and the
    // survival window grows FSRS-style with retrieval count (capped). When
    // disabled, signal is undefined → identical to the prior lastConfirmedAt
    // behavior.
    const signal = longTermConfig.retrievalStabilityEnabled ? signalMap.get(fact.id) : undefined;
    const lastActive = signal
      ? Math.max(fact.lastConfirmedAt, signal.lastRecalledAt)
      : fact.lastConfirmedAt;
    const stabilityFactor = signal
      ? DEFAULT_FSRS_PARAMS.w1 **
        Math.min(signal.recallCount, longTermConfig.retrievalStabilityMaxRecall)
      : 1;
    const age = params.now - lastActive;
    const effectiveMaxAge =
      fact.status === "pending"
        ? Math.min(
            longTermConfig.maxAgeWithoutConfirmMs * stabilityFactor,
            longTermConfig.pendingPlanExpiryMs,
          )
        : longTermConfig.maxAgeWithoutConfirmMs * stabilityFactor;
    if (age < effectiveMaxAge) {
      continue;
    }
    archivalCandidates.push({
      key,
      fact,
      age,
      effectiveMaxAge,
      epochKey: formatDateString(fact.firstSeenAt),
    });
  }

  // Sort by importance ascending so lower-importance facts archive first.
  // This ensures grace, if granted, protects the most important fact.
  archivalCandidates.sort((a, b) => a.fact.importance - b.fact.importance);

  // Track remaining epoch pop as we commit archivals.
  const remainingEpochPop = new Map(epochPopSnapshot);
  for (const { key, fact, age, effectiveMaxAge, epochKey } of archivalCandidates) {
    // Use the FROZEN snapshot for the grace decision, not the running count.
    // This prevents sequential archivals from incorrectly granting grace
    // to a fact that was part of a multi-fact epoch cluster.
    const originalPop = epochPopSnapshot.get(epochKey) ?? 0;
    const pop = remainingEpochPop.get(epochKey) ?? 0;
    // Grace: protect the LAST survivor of a multi-fact epoch cluster from
    // Region Wipe-out. Conditions:
    //   (a) pop == 1 — this is the last fact currently standing
    //   (b) originalPop >= 3 — the epoch was a genuine cluster, not just a
    //       pair. Two-fact epochs don't get grace because a pair doesn't
    //       represent enough topical depth to warrant protection. A single
    //       original fact (solitary epoch) DOES get grace — it's the only
    //       representative of its topic.
    // This means: 2-fact epochs archive both, 3+ epochs protect the last one.
    const isSolitary = originalPop === 1;
    const isLastOfCluster = originalPop >= 3 && pop <= 1;
    // Speculation gate: expired plans get NO epoch grace — an abandoned
    // intention lingering as the "last survivor of its topic" is exactly the
    // stale memory the gate exists to remove.
    if (
      fact.status !== "pending" &&
      (isSolitary || isLastOfCluster) &&
      longTermConfig.epochGraceMultiplier > 1
    ) {
      const graceThreshold = effectiveMaxAge * longTermConfig.epochGraceMultiplier;
      if (age < graceThreshold) {
        epochGraceCount += 1;
        continue;
      }
    }
    merged.set(key, archive(fact, params.now));
    archivedCount += 1;
    if (pop > 0) {
      remainingEpochPop.set(epochKey, pop - 1);
    }
  }

  // -----------------------------------------------------------------
  // Semantic dedup (FSFM-inspired redundancy-based forgetting)
  // -----------------------------------------------------------------
  // Runs AFTER archival so it doesn't interfere with epoch-grace logic.
  // Uses cosine similarity on pre-computed embeddings when available,
  // falls back to jaccard for facts without embeddings.
  //
  // When two active facts exceed the similarity threshold, the lower-
  // importance one is archived as redundant. This prevents semantically
  // duplicate facts from accumulating (e.g., "fork is on memory-fork" and
  // "the branch is memory-fork" have different dedupKeys but are
  // semantically identical).
  if (
    longTermConfig.semanticDedupThreshold < 1 ||
    longTermConfig.semanticDedupCosineThreshold < 1
  ) {
    const activeFacts = [...merged.values()].filter((f) => !f.archived);
    if (activeFacts.length >= 2) {
      // Pre-compute jaccard tokens for the fallback metric.
      const factTokens = new Map<string, Set<string>>();
      for (const f of activeFacts) {
        factTokens.set(f.dedupKey, tokenize(f.text));
      }

      // For each pair, check if they're semantically redundant. The shared
      // helper prefers embedding cosine and tells us which metric it used, so
      // we apply the matching (separately-calibrated) threshold.
      const toArchive = new Set<string>();
      for (let i = 0; i < activeFacts.length; i++) {
        for (let j = i + 1; j < activeFacts.length; j++) {
          const a = activeFacts[i];
          const b = activeFacts[j];
          if (!a || !b) {
            continue;
          }
          if (toArchive.has(a.dedupKey) || toArchive.has(b.dedupKey)) {
            continue;
          }

          const { metric, sim } = nearDuplicateSimilarity(
            { embedding: a.embedding, tokens: factTokens.get(a.dedupKey)! },
            { embedding: b.embedding, tokens: factTokens.get(b.dedupKey)! },
          );
          const threshold =
            metric === "cosine"
              ? longTermConfig.semanticDedupCosineThreshold
              : longTermConfig.semanticDedupThreshold;
          if (sim < threshold) {
            continue;
          }

          // Archive the lower-importance (or older if tied) fact
          const victim =
            a.importance < b.importance ||
            (a.importance === b.importance && a.firstSeenAt < b.firstSeenAt)
              ? a
              : b;
          toArchive.add(victim.dedupKey);
        }
      }

      for (const dedupKey of toArchive) {
        const fact = merged.get(dedupKey);
        if (fact && !fact.archived) {
          merged.set(dedupKey, archive(fact, params.now));
          semanticDedupCount += 1;
        }
      }
    }
  }

  const orderedFacts = orderFacts([...merged.values()]);

  // -----------------------------------------------------------------
  // Dynamic importance scoring (Phase 3)
  // -----------------------------------------------------------------
  // Adjust fact importance based on retrieval frequency signals.
  // Facts that are frequently recalled get boosted; idle facts decay.
  let adjustedFacts = orderedFacts;
  try {
    if (signalMap.size > 0) {
      adjustedFacts = adjustImportance({
        facts: orderedFacts,
        signals: signalMap,
        now: params.now,
      });
      const changed = adjustedFacts.filter(
        (f, i) => Math.abs(f.importance - (orderedFacts[i]?.importance ?? f.importance)) >= 0.01,
      ).length;
      if (changed > 0) {
        l3debug(`dynamic importance: adjusted ${changed}/${orderedFacts.length} facts`);
      }
    }
  } catch (importanceErr) {
    // Non-fatal: proceed with existing importance values
    l3debug(`dynamic importance failed: ${(importanceErr as Error).message}`);
  }

  const frontmatter: LongTermFrontmatter = {
    version: 1,
    agentId: params.agentId,
    lastConsolidatedAt: params.now,
    facts: adjustedFacts,
  };

  await params.storage.writeLongTerm(frontmatter, formatLongTermBody(adjustedFacts));

  if (params.workspaceDir) {
    await writeQmdMirror({
      workspaceDir: params.workspaceDir,
      facts: adjustedFacts,
      now: params.now,
    });
  }

  return {
    promotedCount,
    reaffirmedCount,
    archivedCount,
    epochGraceCount,
    unarchivedCount,
    semanticDedupCount,
    activeCount: adjustedFacts.filter((f) => !f.archived).length,
    verificationBlocked,
  };
}

/**
 * Speculation gate predicate (factualPendingGate, 2026-11-19): with the
 * gate OFF, returns exactly today's modality rule (plan → pending, else
 * confirmed). With the gate ON, single-source factual claims land pending
 * until a second distinct chunk corroborates (>= 2 sourceChunkIds);
 * correction stays confirmed; plan lane is untouched.
 */
function gateStatus(
  modality: FactModality | undefined,
  distinctChunkCount: number,
  flag: boolean,
): FactStatus {
  if (!flag) return modality === "plan" ? "pending" : "confirmed";
  if (modality === "plan") return "pending";
  if (modality === "correction") return "confirmed";
  return distinctChunkCount >= 2 ? "confirmed" : "pending";
}

function promote(candidate: ConsolidationCandidate, gate: boolean): LongTermFact {
  return {
    id: `lt-${randomUUID().slice(0, 8)}`,
    text: candidate.text,
    dedupKey: candidate.dedupKey,
    importance: candidate.importance,
    firstSeenAt: candidate.firstSeenAt,
    lastConfirmedAt: candidate.lastConfirmedAt,
    recallCount: candidate.recallCount,
    sourceChunkIds: [...candidate.sourceChunkIds],
    archived: false,
    archivedAt: null,
    supersededBy: null,
    // Speculation gate: plans land pending — an intention is not yet memory.
    // With factualPendingGate, single-source facts land pending too.
    status: gateStatus(candidate.modality, candidate.sourceChunkIds.length, gate),
    // QW-1 (§2 support-asymmetry guard): advisory review flag from the L2
    // fold's thin-swap guard.
    ...(candidate.needsReview ? { needsReview: true } : {}),
  };
}

/** Revision trail cap: keeps frontmatter bounded for facts whose text churns. */
const FACT_HISTORY_LIMIT = 5;

function reaffirm(
  prior: LongTermFact,
  candidate: ConsolidationCandidate,
  gate: boolean,
): LongTermFact {
  const merged = mergeChunkIds(prior.sourceChunkIds, candidate.sourceChunkIds);
  // EvoMem-style revision trail: when reaffirmation rewrites the canonical
  // text, keep the superseded text (mirrors LongTermTypedFact.history) so
  // drift in prose facts stays inspectable.
  const history: NonNullable<LongTermFact["history"]> = prior.history ? [...prior.history] : [];
  if (prior.text !== candidate.text) {
    history.push({ text: prior.text, supersededAt: candidate.lastConfirmedAt });
    if (history.length > FACT_HISTORY_LIMIT) {
      history.shift();
    }
  }
  return {
    id: prior.id,
    text: candidate.text,
    dedupKey: prior.dedupKey,
    importance: Math.max(prior.importance, candidate.importance),
    firstSeenAt: Math.min(prior.firstSeenAt, candidate.firstSeenAt),
    lastConfirmedAt: Math.max(prior.lastConfirmedAt, candidate.lastConfirmedAt),
    recallCount: merged.length,
    sourceChunkIds: merged,
    archived: false,
    archivedAt: null,
    // Preserve any cross-brain reconciliation mark — re-affirmation alone
    // doesn't resolve a stale-vs-typed contradiction; the reconciler must
    // run again with current data to decide.
    supersededBy: prior.supersededBy ?? null,
    ...(history.length > 0 ? { history } : {}),
    // QW-1 (§2 support-asymmetry guard): sticky — a later same-key merge
    // does not clear the flag; only review (or supersession at the typed
    // level) resolves it.
    ...(prior.needsReview || candidate.needsReview ? { needsReview: true } : {}),
    // Speculation gate: a confirming (non-plan) occurrence flips a pending
    // plan to confirmed; a still-plan occurrence keeps it pending (and can
    // re-pend a fact whose latest evidence regressed to plan-only).
    // With the gate OFF this is byte-identical to the legacy rule. With the
    // gate ON, a confirmed ancestor is sticky (corroboration cannot demote
    // a settled fact back to pending).
    status: !gate
      ? candidate.modality === "plan"
        ? "pending"
        : "confirmed"
      : prior.status === "confirmed"
        ? "confirmed"
        : gateStatus(candidate.modality, merged.length, gate),
  };
}

function archive(fact: LongTermFact, now: number): LongTermFact {
  // Speculation gate: archiving a still-pending plan means the intention
  // aged out unconfirmed — stamp it expired so the lifecycle is auditable.
  return {
    ...fact,
    archived: true,
    archivedAt: now,
    ...(fact.status === "pending" ? { status: "expired" as const } : {}),
  };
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

/** Stable ordering: active facts by importance desc, then archived facts. */
function orderFacts(facts: LongTermFact[]): LongTermFact[] {
  const active = facts.filter((f) => !f.archived).toSorted(byImportanceDesc);
  const archived = facts.filter((f) => f.archived).toSorted(byImportanceDesc);
  return [...active, ...archived];
}

function byImportanceDesc(a: LongTermFact, b: LongTermFact): number {
  if (b.importance !== a.importance) {
    return b.importance - a.importance;
  }
  return a.dedupKey.localeCompare(b.dedupKey);
}

/**
 * Mirror the active long-term tier into a QMD-indexable markdown file at
 * `<workspaceDir>/memory/.l3/<YYYY-MM-DD>.md`. The path is chosen to match
 * memory-core's SHORT_TERM_PATH_RE (`memory/<...>/YYYY-MM-DD.md`) so the
 * existing memory-core indexer + dreaming pipeline picks the facts up
 * automatically, no patches needed. Each fact gets its own H2 heading so
 * QMD chunks them sensibly.
 *
 * Format is plain markdown — NO JSON frontmatter — so memory-core's regular
 * parsers don't fight it. The file is purely a derived artifact of
 * consolidation; user edits will be overwritten on the next pass.
 */
async function writeQmdMirror(params: {
  workspaceDir: string;
  facts: ReadonlyArray<LongTermFact>;
  now: number;
}): Promise<void> {
  const active = params.facts.filter((f) => !f.archived);
  const datePart = formatDateString(params.now);
  const mirrorDir = path.join(params.workspaceDir, "memory", ".l3");
  const mirrorPath = path.join(mirrorDir, `${datePart}.md`);

  if (active.length === 0) {
    // No active facts — leave any prior mirror in place rather than churn it.
    // It will be overwritten on the next consolidation that has facts.
    return;
  }

  await fs.mkdir(mirrorDir, { recursive: true });
  const body = formatQmdMirror(active);
  const tmp = `${mirrorPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  await fs.writeFile(tmp, body, "utf8");
  await fs.rename(tmp, mirrorPath);
}

function formatQmdMirror(facts: ReadonlyArray<LongTermFact>): string {
  const lines: string[] = [
    "# Long-term memory (memory-l3 derived)",
    "",
    "_Auto-generated snapshot of evergreen facts that have promoted into hierarchical-l3's long-term tier. Edits are overwritten on the next consolidation pass._",
    "",
  ];
  for (const fact of facts) {
    const firstSeen = formatDateString(fact.firstSeenAt);
    const lastConfirmed = formatDateString(fact.lastConfirmedAt);
    lines.push(`## ${fact.dedupKey}`);
    lines.push("");
    lines.push(fact.text);
    lines.push("");
    lines.push(
      `_recallCount=${fact.recallCount}, importance=${fact.importance.toFixed(2)}, firstSeen=${firstSeen}, lastConfirmed=${lastConfirmed}_`,
    );
    lines.push("");
  }
  return lines.join("\n");
}

function formatDateString(unixMs: number): string {
  const d = new Date(unixMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function formatLongTermBody(facts: ReadonlyArray<LongTermFact>): string {
  const active = facts.filter((f) => !f.archived);
  const archived = facts.filter((f) => f.archived);
  const lines: string[] = ["## Long-term facts", ""];
  if (active.length === 0) {
    lines.push("(no active long-term facts)");
  } else {
    for (const fact of active) {
      const supersededMark = fact.supersededBy
        ? ` _(superseded by typed fact \`${fact.supersededBy}\`)_`
        : "";
      lines.push(
        `- [${fact.importance.toFixed(2)}] \`${fact.dedupKey}\` — ${fact.text}${supersededMark}`,
      );
    }
  }
  if (archived.length > 0) {
    lines.push("", "## Archived", "");
    for (const fact of archived) {
      const archivedDate =
        fact.archivedAt !== null ? new Date(fact.archivedAt).toISOString().slice(0, 10) : "?";
      lines.push(
        `- [${fact.importance.toFixed(2)}] \`${fact.dedupKey}\` — ${fact.text} _(archived ${archivedDate})_`,
      );
    }
  }
  return lines.join("\n");
}
