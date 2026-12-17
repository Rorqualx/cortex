/**
 * Quarantined Admission Gate for untrusted web_fetch results (APPA-inspired v0).
 *
 * Pure digest construction + bounded in-memory park store. Raw untrusted text
 * NEVER appears in the digest — it is parked (TTL + LRU by insertion time) and
 * released only through the explicit web_fetch_release tool. Config-gated,
 * default OFF: a null config is the caller's early-exit marker (OFF =
 * byte-identical legacy path).
 *
 * `now` is injected on every mutating call for deterministic tests.
 */
import { randomBytes } from "node:crypto";
import { resolveIntegerOption } from "@openclaw/normalization-core/number-coercion";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  detectSuspiciousPatterns,
  sanitizeModelSpecialTokens,
  truncateSanitizedExternalContent,
  wrapExternalContent,
} from "../../security/external-content.js";

export type QuarantineConfig = {
  enabled: boolean;
  snippetChars: number;
  parkTtlMs: number;
  parkMaxBytes: number;
};

const DEFAULT_SNIPPET_CHARS = 800;
const DEFAULT_PARK_TTL_MS = 1_800_000;
const DEFAULT_PARK_MAX_BYTES = 8_388_608;

type QuarantineRawConfig = {
  enabled?: unknown;
  snippetChars?: unknown;
  parkTtlMs?: unknown;
  parkMaxBytes?: unknown;
};

function readQuarantineRawConfig(
  config?: OpenClawConfig,
): QuarantineRawConfig | undefined {
  const web = (
    config as { tools?: { web?: { quarantine?: QuarantineRawConfig } } } | undefined
  )?.tools?.web;
  const raw = web?.quarantine;
  return raw && typeof raw === "object" ? raw : undefined;
}

/** OFF (absent or not enabled) resolves to null; numeric fields clamp at min 1. */
export function resolveQuarantineConfig(config?: OpenClawConfig): QuarantineConfig | null {
  const raw = readQuarantineRawConfig(config);
  if (!raw || raw.enabled !== true) {
    return null;
  }
  return {
    enabled: true,
    snippetChars: resolveIntegerOption(raw.snippetChars, DEFAULT_SNIPPET_CHARS, { min: 1 }),
    parkTtlMs: resolveIntegerOption(raw.parkTtlMs, DEFAULT_PARK_TTL_MS, { min: 1 }),
    parkMaxBytes: resolveIntegerOption(raw.parkMaxBytes, DEFAULT_PARK_MAX_BYTES, { min: 1 }),
  };
}

/**
 * Fixed-shape digest over an untrusted payload. The raw text is reduced to:
 * suspicious-pattern flags + a sanitized, truncated, boundary-wrapped snippet.
 * Everything else is protocol metadata. The parked id references the parked
 * raw text (never inline).
 */
export function buildQuarantineDigest(params: {
  rawText: string;
  url: string;
  finalUrl?: string;
  title?: string;
  status?: number;
  contentType?: string;
  length?: number;
  rawLength?: number;
  truncated?: boolean;
  extractMode?: string;
  extractor?: string;
  fetchedAt?: string;
  tookMs?: number;
  config: QuarantineConfig;
  parkedId?: string;
}): Record<string, unknown> {
  const suspiciousPatterns = detectSuspiciousPatterns(params.rawText);
  const bounded = truncateSanitizedExternalContent(
    sanitizeModelSpecialTokens(params.rawText),
    params.config.snippetChars,
  );
  const snippet = wrapExternalContent(bounded.text, {
    source: "web_fetch",
    includeWarning: false,
  });
  return {
    url: params.url,
    ...(params.finalUrl !== undefined ? { finalUrl: params.finalUrl } : {}),
    ...(params.contentType !== undefined ? { contentType: params.contentType } : {}),
    ...(params.status !== undefined ? { status: params.status } : {}),
    ...(params.title !== undefined ? { title: params.title } : {}),
    ...(params.extractMode !== undefined ? { extractMode: params.extractMode } : {}),
    ...(params.extractor !== undefined ? { extractor: params.extractor } : {}),
    externalContent: {
      untrusted: true,
      source: "web_fetch_quarantine",
      wrapped: true,
    },
    ...(params.truncated !== undefined ? { truncated: params.truncated } : {}),
    ...(params.length !== undefined ? { length: params.length } : {}),
    ...(params.rawLength !== undefined ? { rawLength: params.rawLength } : {}),
    suspiciousPatterns,
    snippet,
    ...(params.parkedId !== undefined ? { parkedId: params.parkedId } : {}),
    ...(params.fetchedAt !== undefined ? { fetchedAt: params.fetchedAt } : {}),
    ...(params.tookMs !== undefined ? { tookMs: params.tookMs } : {}),
    notice:
      "web_fetch quarantine is active: raw content was parked, not returned. Use web_fetch_release with parkedId to retrieve the parked raw text when needed.",
  };
}

type ParkedEntry = {
  text: string;
  url: string;
  at: number;
};

/** Module-level park store — process lifetime, bounded by TTL + LRU sweep. */
const parkedContent = new Map<string, ParkedEntry>();

function entryBytes(entry: ParkedEntry): number {
  // byteLength is the allocation-relevant size; url is tiny and bounded by the
  // same request validation that produced it.
  return entry.text.length + entry.url.length;
}

/** TTL expiry + parkMaxBytes LRU eviction (least-recent `at` first). */
export function sweepPark(now: number, config: QuarantineConfig): void {
  for (const [id, entry] of parkedContent) {
    if (now - entry.at >= config.parkTtlMs) {
      parkedContent.delete(id);
    }
  }
  let totalBytes = 0;
  for (const entry of parkedContent.values()) {
    totalBytes += entryBytes(entry);
  }
  if (totalBytes <= config.parkMaxBytes) {
    return;
  }
  const byAge = [...parkedContent.entries()].sort((a, b) => a[1].at - b[1].at);
  for (const [id, entry] of byAge) {
    if (totalBytes <= config.parkMaxBytes) {
      break;
    }
    totalBytes -= entryBytes(entry);
    parkedContent.delete(id);
  }
}

/** Parks raw text; returns undefined when the item alone exceeds the budget. */
export function parkContent(
  text: string,
  url: string,
  config: QuarantineConfig,
  now: number,
): string | undefined {
  sweepPark(now, config);
  if (text.length + url.length > config.parkMaxBytes) {
    // Degrade, never crash: the digest is still returned without a parkedId.
    return undefined;
  }
  const parkedId = randomBytes(16).toString("hex");
  parkedContent.set(parkedId, { text, url, at: now });
  return parkedId;
}

/** Releases parked raw text; expired or evicted entries miss cleanly. */
export function releaseParkedContent(
  parkedId: string,
  now: number,
  config: QuarantineConfig,
): { text: string; url: string } | undefined {
  // No sweep here: sweeping could evict the very entry this explicit release
  // is requesting. Budget enforcement happens on park; expiry is checked below.
  const entry = parkedContent.get(parkedId);
  if (!entry) {
    return undefined;
  }
  if (now - entry.at >= config.parkTtlMs) {
    parkedContent.delete(parkedId);
    return undefined;
  }
  parkedContent.delete(parkedId);
  return { text: entry.text, url: entry.url };
}

/** Park telemetry for tests + audit logging. */
export function parkStats(): { entries: number; bytes: number } {
  let bytes = 0;
  for (const entry of parkedContent.values()) {
    bytes += entryBytes(entry);
  }
  return { entries: parkedContent.size, bytes };
}

/** Test hook: reset the module-level store. */
export function resetParkForTests(): void {
  parkedContent.clear();
}
