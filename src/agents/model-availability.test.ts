import { describe, expect, it } from "vitest";
import {
  extractModelResetTimestamp,
  orderModelFallbackCandidatesByAvailability,
} from "./model-availability.js";

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

describe("extractModelResetTimestamp", () => {
  it("parses the z.ai weekly/monthly reset sentence", () => {
    const reset = extractModelResetTimestamp(
      new Error(
        'GLM call failed: 429 {"error":{"code":"1310","message":"Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-17 09:15:14"}}',
      ),
      NOW,
    );
    expect(reset).toMatchObject({
      untilMs: Date.parse("2026-12-17T09:15:14Z"),
      source: "provider_error_reset",
      tzAssumed: "UTC",
    });
  });

  it("parses the 5-hour usage limit sentence", () => {
    const reset = extractModelResetTimestamp(
      new Error(
        'GLM call failed: 429 {"error":{"code":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at 2026-12-17 04:00:04"}}',
      ),
      NOW,
    );
    expect(reset?.untilMs).toBe(Date.parse("2026-12-17T04:00:04Z"));
  });

  it("honors explicit zone offsets", () => {
    const reset = extractModelResetTimestamp(
      "Upstream limit; resets at 2026-12-17T09:15:14+08:00",
      NOW,
    );
    expect(reset?.untilMs).toBe(Date.parse("2026-12-17T09:15:14+08:00"));
  });

  it("parses retry-after durations", () => {
    const reset = extractModelResetTimestamp("rate limited, retry after 5 minutes", NOW);
    expect(reset?.untilMs).toBe(NOW + 5 * 60_000);
  });

  it("ignores past, absurdly far, and non-reset errors", () => {
    expect(
      extractModelResetTimestamp("limit will reset at 2026-12-15 09:15:14", NOW),
    ).toBeUndefined();
    expect(
      extractModelResetTimestamp("limit will reset at 2027-06-15 09:15:14", NOW),
    ).toBeUndefined();
    expect(extractModelResetTimestamp("engine not bootstrapped", NOW)).toBeUndefined();
    expect(extractModelResetTimestamp(new Error("context overflow"), NOW)).toBeUndefined();
  });

  it("reads nested causes", () => {
    const outer = new Error("provider failed");
    (outer as Error & { cause?: unknown }).cause = new Error(
      "weekly limit exhausted; resets at 2026-12-17 09:15:14",
    );
    expect(extractModelResetTimestamp(outer, NOW)?.untilMs).toBe(
      Date.parse("2026-12-17T09:15:14Z"),
    );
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
    // Original candidate objects and routeOrigin are preserved.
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
