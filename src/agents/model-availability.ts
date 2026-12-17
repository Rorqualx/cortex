// Derives a dynamic model fallback order from known provider reset windows.
import { sanitizeForLog } from "../../packages/terminal-core/src/ansi.js";

const MAX_RESET_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export type ModelResetTimestamp = {
  untilMs: number;
  source: "provider_error_reset";
  evidence: string;
  tzAssumed: "UTC";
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
 * Naive timestamps (no zone offset) are interpreted as UTC; ambiguity is
 * handled conservatively by retrying the candidate after expiry and re-benching
 * if the provider still reports a limit.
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
    if (Number.isFinite(parsed) && parsed > now && parsed - now <= MAX_RESET_WINDOW_MS) {
      return {
        untilMs: parsed,
        source: "provider_error_reset",
        evidence: sanitizeForLog(resetMatch[0]),
        tzAssumed: "UTC",
      };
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
