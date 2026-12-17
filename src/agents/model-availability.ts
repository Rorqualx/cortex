// Derives a dynamic model fallback order from known provider reset windows.
import { sanitizeForLog } from "../../packages/terminal-core/src/ansi.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";

const MAX_RESET_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
// A reset timestamp that already reads as "in the past" usually means the
// provider's clock/zone differs from our UTC assumption. Keep the candidate
// benched briefly instead of letting it hot-loop 429s.
const STALE_RESET_GRACE_MS = 24 * 60 * 60 * 1000;
const STALE_RESET_RETRY_MS = 15 * 60 * 1000;

export type ModelResetTimestamp = {
  untilMs: number;
  source: "provider_error_reset";
  evidence: string;
  tzAssumed: "UTC";
  tzUncertain?: boolean;
};

function collectErrorText(error: unknown, depth = 0): string {
  if (error === null || error === undefined || depth > 4) {
    return "";
  }
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    const extra = error as Error & { rawError?: unknown; cause?: unknown };
    return [
      error.message,
      typeof extra.rawError === "string" ? extra.rawError : "",
      collectErrorText(extra.cause, depth + 1),
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (typeof error === "object") {
    const record = error as {
      message?: unknown;
      rawError?: unknown;
      error?: unknown;
      cause?: unknown;
    };
    return [
      typeof record.message === "string" ? record.message : "",
      typeof record.rawError === "string" ? record.rawError : "",
      collectErrorText(record.error, depth + 1),
      collectErrorText(record.cause, depth + 1),
    ]
      .filter(Boolean)
      .join(" ");
  }
  return String(error);
}

const RESET_AT_RE =
  /(?:reset|resets|resetting)\s+(?:at|on)\s+(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/i;
const RETRY_AFTER_RE =
  /retry[\s-]*(?:after|in)[:\s]+(\d+)\s*(s|sec|secs|seconds|m|min|mins|minutes|h|hr|hrs|hours)\b/i;

function parseDurationMs(value: number, unit: string): number {
  const lower = unit.toLowerCase();
  if (lower.startsWith("h")) {
    return value * 60 * 60 * 1000;
  }
  if (lower.startsWith("m")) {
    return value * 60 * 1000;
  }
  return value * 1000;
}

/**
 * Extract a provider-reported quota/model reset timestamp from an error.
 * Naive timestamps (no zone offset) are interpreted as UTC. If the parsed
 * timestamp already reads as past (zone/clock mismatch), we keep a short
 * retry bench instead of letting the candidate hot-loop; the next failure
 * re-evaluates the provider's message.
 */
export function extractModelResetTimestamp(
  error: unknown,
  now = Date.now(),
): ModelResetTimestamp | undefined {
  const text = collectErrorText(error);
  if (!text) {
    return undefined;
  }
  const resetMatch = RESET_AT_RE.exec(text);
  if (resetMatch?.[1]) {
    const raw = resetMatch[1];
    const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed)) {
      if (parsed > now && parsed - now <= MAX_RESET_WINDOW_MS) {
        return {
          untilMs: parsed,
          source: "provider_error_reset",
          evidence: sanitizeForLog(resetMatch[0]),
          tzAssumed: "UTC",
        };
      }
      if (parsed <= now && now - parsed <= STALE_RESET_GRACE_MS) {
        return {
          untilMs: now + STALE_RESET_RETRY_MS,
          source: "provider_error_reset",
          evidence: sanitizeForLog(resetMatch[0]),
          tzAssumed: "UTC",
          tzUncertain: true,
        };
      }
    }
    return undefined;
  }
  const retryMatch = RETRY_AFTER_RE.exec(text);
  if (retryMatch?.[1] && retryMatch[2]) {
    const numeric = Number(retryMatch[1]);
    if (Number.isFinite(numeric) && numeric > 0) {
      const untilMs = now + parseDurationMs(numeric, retryMatch[2]);
      if (untilMs > now && untilMs - now <= MAX_RESET_WINDOW_MS) {
        return {
          untilMs,
          source: "provider_error_reset",
          evidence: sanitizeForLog(retryMatch[0]),
          tzAssumed: "UTC",
        };
      }
    }
  }
  return undefined;
}

/**
 * Stable availability ordering: available candidates keep canonical order;
 * candidates with a known unusable-until time move behind them (soonest first).
 * Returns a new array of the same candidate objects; nothing is dropped, so
 * expired windows automatically restore the original order on the next run.
 */
export function orderModelFallbackCandidatesByAvailability<
  T extends { provider: string; model: string },
>(
  candidates: readonly T[],
  options: {
    now: number;
    unavailableUntil: (candidate: T) => number | null | undefined;
  },
): T[] {
  const available: T[] = [];
  const benched: Array<{ candidate: T; untilMs: number | null; index: number }> = [];
  candidates.forEach((candidate, index) => {
    const untilMs = options.unavailableUntil(candidate);
    if (untilMs === undefined) {
      available.push(candidate);
      return;
    }
    if (typeof untilMs === "number" && untilMs <= options.now) {
      available.push(candidate);
      return;
    }
    benched.push({ candidate, untilMs, index });
  });
  if (benched.length === 0) {
    return [...candidates];
  }
  benched.sort((left, right) => {
    const leftUntil = left.untilMs ?? Number.POSITIVE_INFINITY;
    const rightUntil = right.untilMs ?? Number.POSITIVE_INFINITY;
    if (leftUntil !== rightUntil) {
      return leftUntil - rightUntil;
    }
    return left.index - right.index;
  });
  return [...available, ...benched.map((entry) => entry.candidate)];
}

type ModelAvailabilityState = {
  /** provider -> provider-wide reset bench; provider\0model -> model-scoped bench. */
  benches: Map<string, number>;
};

const availabilityState = resolveGlobalSingleton<ModelAvailabilityState>(
  Symbol.for("openclaw.modelAvailabilityState"),
  () => ({ benches: new Map() }),
);

function benchKey(provider: string, model?: string): string {
  return model ? `${provider}\u0000${model}` : provider;
}

/** Mirror a persisted provider reset block into the process-wide ordering ledger. */
export function noteModelAvailabilityReset(params: {
  provider: string;
  model?: string;
  untilMs: number;
}): void {
  if (!Number.isFinite(params.untilMs) || params.untilMs <= Date.now()) {
    return;
  }
  const key = benchKey(params.provider, params.model);
  const previous = availabilityState.benches.get(key) ?? 0;
  if (params.untilMs > previous) {
    availabilityState.benches.set(key, params.untilMs);
  }
}

export function resolveModelAvailabilityBenchUntil(params: {
  provider: string;
  model: string;
  now?: number;
}): number | undefined {
  const now = params.now ?? Date.now();
  let untilMs = 0;
  for (const key of [benchKey(params.provider, params.model), benchKey(params.provider)]) {
    const value = availabilityState.benches.get(key);
    if (value === undefined) {
      continue;
    }
    if (value <= now) {
      availabilityState.benches.delete(key);
      continue;
    }
    untilMs = Math.max(untilMs, value);
  }
  return untilMs > 0 ? untilMs : undefined;
}

/** Apply the process-wide availability ledger to a resolved candidate chain. */
export function applyModelAvailabilityOrdering<T extends { provider: string; model: string }>(
  candidates: readonly T[],
  now = Date.now(),
): T[] {
  if (availabilityState.benches.size === 0) {
    return [...candidates];
  }
  return orderModelFallbackCandidatesByAvailability(candidates, {
    now,
    unavailableUntil: (candidate) =>
      resolveModelAvailabilityBenchUntil({
        provider: candidate.provider,
        model: candidate.model,
        now,
      }),
  });
}

type AuthStoreAvailabilityLike = {
  profiles?: Record<string, { provider?: string } | undefined>;
  usageStats?: Record<
    string,
    { blockedUntil?: number; blockedSource?: string; blockedModel?: string } | undefined
  >;
};

/** Hydrate the ordering ledger from persisted auth-profile reset blocks. */
export function hydrateModelAvailabilityFromAuthStore(
  store: AuthStoreAvailabilityLike,
  now = Date.now(),
): void {
  const usage = store.usageStats;
  if (!usage) {
    return;
  }
  const activeResetBlocks = new Map<
    string,
    { provider: string; model?: string; untilMs: number }
  >();
  for (const [profileId, stats] of Object.entries(usage)) {
    if (!stats || stats.blockedSource !== "provider_reset") {
      continue;
    }
    if (typeof stats.blockedUntil !== "number" || stats.blockedUntil <= now) {
      continue;
    }
    const provider =
      (profileId.startsWith("inline-api-key:")
        ? profileId.slice("inline-api-key:".length)
        : undefined) ?? store.profiles?.[profileId]?.provider;
    if (!provider) {
      continue;
    }
    activeResetBlocks.set(profileId, {
      provider,
      model: stats.blockedModel,
      untilMs: stats.blockedUntil,
    });
  }
  const providerProfiles = new Map<string, string[]>();
  for (const [profileId, profile] of Object.entries(store.profiles ?? {})) {
    if (!profile?.provider) {
      continue;
    }
    const list = providerProfiles.get(profile.provider) ?? [];
    list.push(profileId);
    providerProfiles.set(profile.provider, list);
  }
  for (const [profileId, entry] of activeResetBlocks) {
    if (entry.model) {
      noteModelAvailabilityReset({
        provider: entry.provider,
        model: entry.model,
        untilMs: entry.untilMs,
      });
      continue;
    }
    const knownProfiles = providerProfiles.get(entry.provider) ?? [profileId];
    const allBlocked = knownProfiles.every((id) => {
      const block = activeResetBlocks.get(id);
      return block !== undefined && !block.model;
    });
    if (allBlocked) {
      noteModelAvailabilityReset({ provider: entry.provider, untilMs: entry.untilMs });
    }
  }
}

export function clearModelAvailabilityStateForTests(): void {
  availabilityState.benches.clear();
}
