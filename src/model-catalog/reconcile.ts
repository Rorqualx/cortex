/**
 * Reconciles a live `/models` fetch against the persisted discovery snapshot and
 * picks nearest-capability replacements for deprecated models.
 *
 * Deprecation is install-scoped and only applied on a successful, non-empty
 * fetch: a model previously seen active that is absent from the new live set is
 * flipped to deprecated. Replacement scoring runs on merged catalog metadata
 * (the discovery endpoint itself carries no metadata).
 */
import type { EngineConnection } from "../infra/sql-connection.js";
import {
  type DiscoveredModelRecord,
  listDiscoveredModels,
  markDiscoveredModelsDeprecated,
  upsertActiveDiscoveredModels,
} from "./discovered-store.js";
import type { FetchModelsResult } from "./model-discovery.js";

/** Result of reconciling one provider's live fetch into the discovery snapshot. */
export type ReconcileResult =
  | { ok: false; reason: string }
  | { ok: true; added: string[]; deprecated: string[]; activeCount: number };

/** Pure diff: which previously-active model ids are absent from the live set. */
export function diffVanishedModels(
  liveModelIds: readonly string[],
  existingActive: readonly DiscoveredModelRecord[],
): string[] {
  const live = new Set(liveModelIds.map((id) => id.trim().toLowerCase()));
  return existingActive
    .filter((row) => !live.has(row.modelId.trim().toLowerCase()))
    .map((row) => row.modelId);
}

/**
 * Applies a fetch result to the discovery snapshot for one provider. Skips
 * (without deprecating anything) when the fetch failed or returned no models.
 */
export function reconcileProviderModels(
  db: EngineConnection,
  params: { provider: string; fetchResult: FetchModelsResult; nowMs: number },
): ReconcileResult {
  const { provider, fetchResult, nowMs } = params;
  if (!fetchResult.ok) {
    return { ok: false, reason: fetchResult.error };
  }
  const before = listDiscoveredModels(db, { provider });
  // Only /models-listed rows participate in vanish-deprecation; probe-sourced rows
  // (served-but-unlisted, e.g. an upgraded model id) are expected to be absent
  // from the /models list and must not be deprecated by it.
  const existingActive = before.filter((row) => row.status === "active" && row.source === "models");
  const existingIds = new Set(before.map((row) => row.modelId.trim().toLowerCase()));
  const liveIds = fetchResult.models.map((m) => m.modelId);
  const added = liveIds.filter((id) => !existingIds.has(id.trim().toLowerCase()));
  const deprecated = diffVanishedModels(liveIds, existingActive);

  upsertActiveDiscoveredModels(db, provider, fetchResult.models, nowMs);
  markDiscoveredModelsDeprecated(db, provider, deprecated, nowMs);

  return { ok: true, added, deprecated, activeCount: liveIds.length };
}

/**
 * Minimal capability metadata used to score a replacement, from merged catalog.
 * `input` carries the modalities the model accepts (text/image/audio/video) as
 * a plain string set, when known — unknown modalities on either side never
 * influence scoring.
 */
export type ReplacementCandidate = {
  provider: string;
  id: string;
  reasoning?: boolean;
  contextWindow?: number;
  costInput?: number;
  input?: ReadonlySet<string>;
};

/** Score tuple: lower wins. Component order documented on scoreCandidate. */
type ReplacementScore = [number, number, number, number, number, string];

function scoreCandidate(
  deprecated: ReplacementCandidate,
  candidate: ReplacementCandidate,
  defaultModelId: string | undefined,
): ReplacementScore {
  // Lower tuples win. Order: input-modality rank, reasoning parity, context
  // closeness, cost closeness, default-model preference, then id for
  // determinism. The modality rank is first so a survivor that verifiably
  // keeps the deprecated model's non-text inputs (image/audio/video) always
  // beats a text-only one, even when the text-only model is otherwise "nearer"
  // — the Jan-2027 OpenAI removals route realtime/audio pins onto the
  // gpt-6-luna family, and a cost-scoped text twin must not win that lane.
  const modalityRank = inputModalityRank(deprecated, candidate);
  const reasoningMismatch =
    (candidate.reasoning ?? false) === (deprecated.reasoning ?? false) ? 0 : 1;
  const ctxDelta = Math.abs((candidate.contextWindow ?? 0) - (deprecated.contextWindow ?? 0));
  const costDelta = Math.abs((candidate.costInput ?? 0) - (deprecated.costInput ?? 0));
  const defaultPreference = defaultModelId && candidate.id === defaultModelId ? 0 : 1;
  return [modalityRank, reasoningMismatch, ctxDelta, costDelta, defaultPreference, candidate.id];
}

/**
 * Input-modality compatibility rank for one candidate (lower wins):
 *   0 — every non-text modality the deprecated model accepted is verifiably
 *       kept by the candidate (or the deprecated model had none recorded);
 *   1 — unverifiable: the candidate declares no input modalities, so keeping
 *       e.g. an audio/realtime or vision pin on it cannot be confirmed;
 *   2 — definite drop: the candidate is known not to accept a non-text
 *       modality the deprecated model did (e.g. an audio pin repointed at a
 *       text-only survivor).
 *
 * Candidates without declared modalities therefore rank above known
 * incompatible ones but below verifiably compatible ones; when the deprecated
 * model's modalities are unknown the rank is uniformly 0 and legacy scoring
 * decides unchanged.
 */
function inputModalityRank(
  deprecated: ReplacementCandidate,
  candidate: ReplacementCandidate,
): number {
  const from = deprecated.input;
  if (!from || from.size === 0) {
    return 0;
  }
  const to = candidate.input;
  if (!to) {
    return 1;
  }
  let worst = 0;
  for (const modality of from) {
    if (modality !== "text" && !to.has(modality)) {
      worst = 2;
    }
  }
  return worst;
}

function compareScores(a: ReplacementScore, b: ReplacementScore): number {
  for (let i = 0; i < 5; i += 1) {
    const delta = (a[i] as number) - (b[i] as number);
    if (delta !== 0) {
      return delta;
    }
  }
  return a[5].localeCompare(b[5]);
}

/**
 * Picks the nearest surviving model in the same provider for a deprecated one.
 * Returns the chosen model id, or null when no active candidate exists (caller
 * then disables the cron / clears the pin / drops the alias and warns).
 */
export function pickReplacementModel(params: {
  deprecated: ReplacementCandidate;
  candidates: readonly ReplacementCandidate[];
  defaultModelId?: string;
}): string | null {
  const { deprecated, candidates, defaultModelId } = params;
  const usable = candidates.filter(
    (c) => c.provider === deprecated.provider && c.id !== deprecated.id,
  );
  if (usable.length === 0) {
    return null;
  }
  const [best] = usable
    .map((candidate) => ({
      id: candidate.id,
      score: scoreCandidate(deprecated, candidate, defaultModelId),
    }))
    .toSorted((a, b) => compareScores(a.score, b.score));
  // usable.length > 0 (checked above) and map/toSorted preserve length.
  return best!.id;
}
