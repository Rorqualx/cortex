import { describe, expect, it } from "vitest";
import {
  applyModelAvailabilityOrdering,
  clearModelAvailabilityStateForTests,
  extractModelResetTimestamp,
  hydrateModelAvailabilityFromAuthStore,
  noteModelAvailabilityReset,
  orderModelFallbackCandidatesByAvailability,
} from "./model-availability.js";

const NOW = Math.floor(Date.now() / 1000) * 1000;

function utcText(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
}

describe("extractModelResetTimestamp", () => {
  it("parses the z.ai weekly/monthly reset sentence", () => {
    const target = NOW + 5 * 60 * 60 * 1000;
    const reset = extractModelResetTimestamp(
      new Error(
        `GLM call failed: 429 {"error":{"code":"1310","message":"Weekly/Monthly Limit Exhausted. Your limit will reset at ${utcText(target)}"}}`,
      ),
      NOW,
    );
    expect(reset).toMatchObject({
      untilMs: target,
      source: "provider_error_reset",
      tzAssumed: "UTC",
    });
  });

  it("parses the 5-hour usage limit sentence", () => {
    const target = NOW + 2 * 60 * 60 * 1000;
    const reset = extractModelResetTimestamp(
      new Error(
        `GLM call failed: 429 {"error":{"code":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at ${utcText(target)}"}}`,
      ),
      NOW,
    );
    expect(reset?.untilMs).toBe(target);
  });

  it("honors explicit zone offsets", () => {
    const target = NOW + 3 * 60 * 60 * 1000;
    const zoned = `${new Date(target + 8 * 60 * 60 * 1000).toISOString().slice(0, 19)}+08:00`;
    const reset = extractModelResetTimestamp(`Upstream limit; resets at ${zoned}`, NOW);
    expect(reset?.untilMs).toBe(target);
  });

  it("parses retry-after durations", () => {
    const reset = extractModelResetTimestamp("rate limited, retry after 5 minutes", NOW);
    expect(reset?.untilMs).toBe(NOW + 5 * 60_000);
  });

  it("keeps stale reset messages on a short retry bench with tz uncertainty", () => {
    const past = NOW - 2 * 60 * 60 * 1000;
    const reset = extractModelResetTimestamp(`limit will reset at ${utcText(past)}`, NOW);
    expect(reset).toMatchObject({ tzUncertain: true });
    expect(reset?.untilMs).toBe(NOW + 15 * 60_000);
  });

  it("ignores old-past, absurdly far, and non-reset errors", () => {
    expect(
      extractModelResetTimestamp(`limit will reset at ${utcText(NOW - 48 * 60 * 60 * 1000)}`, NOW),
    ).toBeUndefined();
    expect(
      extractModelResetTimestamp(
        `limit will reset at ${utcText(NOW + 40 * 24 * 60 * 60 * 1000)}`,
        NOW,
      ),
    ).toBeUndefined();
    expect(extractModelResetTimestamp("engine not bootstrapped", NOW)).toBeUndefined();
    expect(extractModelResetTimestamp(new Error("context overflow"), NOW)).toBeUndefined();
  });

  it("reads nested causes", () => {
    const target = NOW + 90 * 60 * 1000;
    const outer = new Error("provider failed");
    (outer as Error & { cause?: unknown }).cause = new Error(
      `weekly limit exhausted; resets at ${utcText(target)}`,
    );
    expect(extractModelResetTimestamp(outer, NOW)?.untilMs).toBe(target);
  });
});

describe("orderModelFallbackCandidatesByAvailability", () => {
  const chain = [
    { provider: "zai", model: "glm-5.2", routeOrigin: "requested" },
    { provider: "moonshot", model: "kimi-k2.6", routeOrigin: "configured-fallback" },
    { provider: "deepseek", model: "deepseek-v4-pro", routeOrigin: "configured-fallback" },
  ];

  it("promotes available candidates and benches unavailable ones", () => {
    const order = orderModelFallbackCandidatesByAvailability(chain, {
      now: NOW,
      unavailableUntil: (candidate) => {
        if (candidate.model === "glm-5.2") return NOW + 10_000;
        if (candidate.model === "kimi-k2.6") return NOW + 5_000;
        return undefined;
      },
    });
    expect(order.map((candidate) => candidate.model)).toEqual([
      "deepseek-v4-pro",
      "kimi-k2.6",
      "glm-5.2",
    ]);
    expect(order[0]).toBe(chain[2]);
    expect(order[2]).toBe(chain[0]);
    expect(order[2]?.routeOrigin).toBe("requested");
  });

  it("expires benches by clock and restores canonical order", () => {
    const withExpired = orderModelFallbackCandidatesByAvailability(chain, {
      now: NOW + 20_000,
      unavailableUntil: (candidate) => (candidate.model === "glm-5.2" ? NOW + 10_000 : undefined),
    });
    expect(withExpired.map((candidate) => candidate.model)).toEqual([
      "glm-5.2",
      "kimi-k2.6",
      "deepseek-v4-pro",
    ]);

    const restored = orderModelFallbackCandidatesByAvailability(chain, {
      now: NOW + 20_000,
      unavailableUntil: () => undefined,
    });
    expect(restored.map((candidate) => candidate.model)).toEqual([
      "glm-5.2",
      "kimi-k2.6",
      "deepseek-v4-pro",
    ]);
  });

  it("keeps unknown-expiry benched candidates last and stable", () => {
    const order = orderModelFallbackCandidatesByAvailability(chain, {
      now: NOW,
      unavailableUntil: (candidate) => (candidate.model === "glm-5.2" ? null : undefined),
    });
    expect(order.map((candidate) => candidate.model)).toEqual([
      "kimi-k2.6",
      "deepseek-v4-pro",
      "glm-5.2",
    ]);
  });
});

describe("model availability ledger", () => {
  it("orders chains from recorded reset benches and restores after expiry", () => {
    clearModelAvailabilityStateForTests();
    const chain = [
      { provider: "zai", model: "glm-5.2" },
      { provider: "moonshot", model: "kimi-k2.6" },
      { provider: "deepseek", model: "deepseek-v4-pro" },
    ];
    noteModelAvailabilityReset({ provider: "zai", untilMs: NOW + 60_000 });
    expect(applyModelAvailabilityOrdering(chain, NOW).map((c) => c.provider)).toEqual([
      "moonshot",
      "deepseek",
      "zai",
    ]);
    expect(applyModelAvailabilityOrdering(chain, NOW + 61_000).map((c) => c.provider)).toEqual([
      "zai",
      "moonshot",
      "deepseek",
    ]);
    clearModelAvailabilityStateForTests();
  });

  it("hydrates provider-wide and model-scoped blocks from auth usage stats", () => {
    clearModelAvailabilityStateForTests();
    hydrateModelAvailabilityFromAuthStore(
      {
        profiles: {
          "zai:default": { provider: "zai" },
          "moonshot:default": { provider: "moonshot" },
        },
        usageStats: {
          "zai:default": {
            blockedUntil: NOW + 30_000,
            blockedSource: "provider_reset",
          },
          "moonshot:default": {
            blockedUntil: NOW + 30_000,
            blockedSource: "provider_reset",
            blockedModel: "kimi-k2.6",
          },
        },
      },
      NOW,
    );
    const chain = [
      { provider: "zai", model: "glm-5.2" },
      { provider: "moonshot", model: "kimi-k2.6" },
      { provider: "deepseek", model: "deepseek-v4-pro" },
    ];
    expect(applyModelAvailabilityOrdering(chain, NOW).map((c) => c.provider)).toEqual([
      "deepseek",
      "zai",
      "moonshot",
    ]);
    clearModelAvailabilityStateForTests();
  });

  it("does not widen a single-profile provider block when another profile is free", () => {
    clearModelAvailabilityStateForTests();
    hydrateModelAvailabilityFromAuthStore(
      {
        profiles: {
          "zai:one": { provider: "zai" },
          "zai:two": { provider: "zai" },
        },
        usageStats: {
          "zai:one": { blockedUntil: NOW + 30_000, blockedSource: "provider_reset" },
        },
      },
      NOW,
    );
    const chain = [
      { provider: "zai", model: "glm-5.2" },
      { provider: "deepseek", model: "deepseek-v4-pro" },
    ];
    expect(applyModelAvailabilityOrdering(chain, NOW).map((c) => c.provider)).toEqual([
      "zai",
      "deepseek",
    ]);
    clearModelAvailabilityStateForTests();
  });
});
