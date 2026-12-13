// Router tests: config-driven auto-routing, priority tiers (zai/kimi primary,
// deepseek/moonshot fallback), real configured model ids, explicit overrides,
// and dynamic inclusion of newly-configured models.
import { afterEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../../../config/types.openclaw.js";
import {
  recordProviderError,
  recordProviderLatency,
  resetLatencyState,
  resolveRoute,
  ROLE_TIER,
  tierForKind,
} from "./router.js";

// Minimal cfg mirroring the real provider catalog shape.
function cfgWith(providers: Record<string, string[]>): OpenClawConfig {
  return {
    models: {
      providers: Object.fromEntries(
        Object.entries(providers).map(([id, models]) => [
          id,
          {
            baseUrl: `https://example/${id}`,
            api: "openai-completions",
            models: models.map((m) => ({ id: m })),
          },
        ]),
      ),
    },
  } as unknown as OpenClawConfig;
}

const FULL = cfgWith({
  zai: ["glm-5.1", "glm-4.7", "glm-4.6", "glm-4.6v"],
  kimi: ["kimi-for-coding"],
  // deepseek list carries both the canonical `deepseek-flash` and the retired
  // `deepseek-v4-flash` alias — mirrors a real transitioning configured catalog
  // (the alias still serves and resolves via upgradedFrom) and keeps the
  // no-collapse assertions honest.
  deepseek: ["deepseek-v4-pro", "deepseek-flash", "deepseek-v4-flash"],
  moonshot: ["kimi-k2.6"],
});

describe("resolveRoute (config-driven)", () => {
  it("auto-routes to a GLM primary using the per-kind preferred model", () => {
    expect(resolveRoute({ kind: "code", cfg: FULL }).primary).toEqual({
      provider: "zai",
      model: "glm-4.7",
    });
    expect(resolveRoute({ kind: "review", cfg: FULL }).primary).toEqual({
      provider: "zai",
      model: "glm-5.1",
    });
    expect(resolveRoute({ kind: "vision", cfg: FULL }).primary).toEqual({
      provider: "zai",
      model: "glm-4.6v",
    });
  });

  it("orders the fast path by provider priority: zai, kimi, deepseek, moonshot", () => {
    const route = resolveRoute({ kind: "code", cfg: FULL });
    const fastProviders = [route.primary, ...route.fallbacks]
      .filter((c, i, arr) => arr.findIndex((x) => x.provider === c.provider) === i)
      .map((c) => c.provider);
    expect(fastProviders).toEqual(["zai", "kimi", "deepseek", "moonshot"]);
  });

  it("puts kimi-for-coding (subscription) ahead of deepseek/moonshot (pay-as-you-go)", () => {
    const route = resolveRoute({ kind: "code", cfg: FULL });
    const chain = [route.primary, ...route.fallbacks];
    const kimiIdx = chain.findIndex((c) => c.provider === "kimi");
    const deepseekIdx = chain.findIndex((c) => c.provider === "deepseek");
    const moonshotIdx = chain.findIndex((c) => c.provider === "moonshot");
    expect(kimiIdx).toBeGreaterThanOrEqual(0);
    expect(kimiIdx).toBeLessThan(deepseekIdx);
    expect(kimiIdx).toBeLessThan(moonshotIdx);
  });

  it("swarm: glm-4.7 primary, glm-4.6 same-provider retry, THEN cross-provider", () => {
    const route = resolveRoute({ kind: "swarm", cfg: FULL });
    const chain = [route.primary, ...route.fallbacks];
    expect(route.primary).toEqual({ provider: "zai", model: "glm-4.7" });
    // glm-4.6 (secondary) must come right after the primary and before kimi
    const g46 = chain.findIndex((c) => c.provider === "zai" && c.model === "glm-4.6");
    const kimi = chain.findIndex((c) => c.provider === "kimi");
    expect(g46).toBe(1);
    expect(g46).toBeLessThan(kimi);
  });

  it("honors an explicit provider override as primary", () => {
    const route = resolveRoute({ kind: "code", cfg: FULL, provider: "deepseek" });
    expect(route.primary).toEqual({ provider: "deepseek", model: "deepseek-v4-pro" });
  });

  it("honors an explicit model override on the primary provider only", () => {
    const route = resolveRoute({ kind: "code", cfg: FULL, provider: "zai", model: "glm-4.6" });
    expect(route.primary).toEqual({ provider: "zai", model: "glm-4.6" });
    // override does not leak into fallback candidates of other providers
    expect(route.fallbacks.some((c) => c.provider !== "zai" && c.model === "glm-4.6")).toBe(false);
  });

  it("dynamically includes a newly-configured model in the chain", () => {
    const cfg = cfgWith({ zai: ["glm-4.7", "glm-6-experimental"], deepseek: ["deepseek-v4-pro"] });
    const chain = (() => {
      const r = resolveRoute({ kind: "code", cfg });
      return [r.primary, ...r.fallbacks];
    })();
    expect(chain.some((c) => c.provider === "zai" && c.model === "glm-6-experimental")).toBe(true);
  });

  it("skips providers absent from config", () => {
    const cfg = cfgWith({ deepseek: ["deepseek-v4-pro"] });
    const route = resolveRoute({ kind: "code", cfg });
    expect(route.primary.provider).toBe("deepseek");
    expect([route.primary, ...route.fallbacks].every((c) => c.provider === "deepseek")).toBe(true);
  });

  it("falls back to the static catalog when cfg omits model lists", () => {
    const route = resolveRoute({ kind: "code" });
    expect(route.primary.provider).toBe("zai");
    expect(route.primary.model).toBe("glm-4.7");
  });

  it("reorders providers by effective cost within the same tier when cost data is available", () => {
    // DeepSeek is cheaper than Moonshot; both are metered.
    // Without cost data: deepseek → moonshot.
    const baseline = resolveRoute({ kind: "code", cfg: FULL });
    const baselineProviders = [baseline.primary, ...baseline.fallbacks]
      .filter((c, i, arr) => arr.findIndex((x) => x.provider === c.provider) === i)
      .map((c) => c.provider);
    // zai first (subscription), kimi second (subscription), deepseek third, moonshot fourth
    expect(baselineProviders).toEqual(["zai", "kimi", "deepseek", "moonshot"]);

    // With cost data: moonshot cheaper than deepseek → reordered within metered tier.
    const costAware = resolveRoute({
      kind: "code",
      cfg: FULL,
      effectiveCostPerMtok: { deepseek: 1.3, moonshot: 0.5 },
    });
    const costProviders = [costAware.primary, ...costAware.fallbacks]
      .filter((c, i, arr) => arr.findIndex((x) => x.provider === c.provider) === i)
      .map((c) => c.provider);
    expect(costProviders).toEqual(["zai", "kimi", "moonshot", "deepseek"]);
  });

  it("keeps subscription-tier providers ahead of metered regardless of cost", () => {
    // Even if deepseek is artificially cheap, zai/kimi stay ahead.
    const route = resolveRoute({
      kind: "code",
      cfg: FULL,
      effectiveCostPerMtok: { zai: 5.0, kimi: 4.0, deepseek: 0.01, moonshot: 0.02 },
    });
    const providers = [route.primary, ...route.fallbacks]
      .filter((c, i, arr) => arr.findIndex((x) => x.provider === c.provider) === i)
      .map((c) => c.provider);
    // Subscription providers stay first; within subscription tier, kimi is cheaper → before zai.
    expect(providers).toEqual(["kimi", "zai", "deepseek", "moonshot"]);
  });

  it("falls back to static priority when cost data is missing for some providers", () => {
    // Partial cost data: deepseek has a cost, moonshot doesn't.
    // Both are metered tier; with one cost missing, fall back to static priority.
    const route = resolveRoute({
      kind: "code",
      cfg: FULL,
      effectiveCostPerMtok: { deepseek: 1.3 },
    });
    const providers = [route.primary, ...route.fallbacks]
      .filter((c, i, arr) => arr.findIndex((x) => x.provider === c.provider) === i)
      .map((c) => c.provider);
    // Static order preserved for metered tier when cost data is incomplete.
    expect(providers).toEqual(["zai", "kimi", "deepseek", "moonshot"]);
  });

  it("does not change routing when cost data is absent", () => {
    const route = resolveRoute({ kind: "code", cfg: FULL });
    expect(route.primary).toEqual({ provider: "zai", model: "glm-4.7" });
  });
});

describe("role-tier routing", () => {
  it("exports ROLE_TIER with correct backbone/execution classification", () => {
    expect(ROLE_TIER.plan).toBe("backbone");
    expect(ROLE_TIER.research).toBe("backbone");
    expect(ROLE_TIER.academic).toBe("backbone");
    expect(ROLE_TIER.review).toBe("backbone");
    expect(ROLE_TIER.code).toBe("execution");
    expect(ROLE_TIER.explore).toBe("execution");
    expect(ROLE_TIER.vision).toBe("execution");
    expect(ROLE_TIER.swarm).toBe("execution");
    expect(ROLE_TIER.delegate).toBe("execution");
  });

  it("tierForKind returns the tier for each kind", () => {
    expect(tierForKind("plan")).toBe("backbone");
    expect(tierForKind("code")).toBe("execution");
  });

  it("routes backbone kinds to the strongest model (glm-5.1)", () => {
    for (const kind of ["plan", "research", "academic", "review"] as const) {
      const route = resolveRoute({ kind, cfg: FULL });
      expect(route.primary).toEqual({ provider: "zai", model: "glm-5.1" });
    }
  });

  it("routes execution kinds to the fastest/cheaper model (glm-4.7)", () => {
    for (const kind of ["code", "explore", "swarm", "delegate"] as const) {
      const route = resolveRoute({ kind, cfg: FULL });
      expect(route.primary).toEqual({ provider: "zai", model: "glm-4.7" });
    }
  });

  it("vision routes to the vision-capable model regardless of tier", () => {
    const route = resolveRoute({ kind: "vision", cfg: FULL });
    expect(route.primary).toEqual({ provider: "zai", model: "glm-4.6v" });
  });

  it("backbone and execution produce different primaries for the same provider", () => {
    const backbone = resolveRoute({ kind: "plan", cfg: FULL }).primary;
    const execution = resolveRoute({ kind: "code", cfg: FULL }).primary;
    expect(backbone.model).not.toBe(execution.model);
    expect(backbone.model).toBe("glm-5.1");
    expect(execution.model).toBe("glm-4.7");
  });
});

// Latency balancing only reorders providers it has an opinion about. Returning a
// zero penalty for unmeasured providers would rank them ahead of measured healthy
// ones, and would leave an error-only provider looking pristine.
describe("delegation router adaptive latency balancing", () => {
  afterEach(() => {
    resetLatencyState();
  });

  const providerOrder = (kind: "code") =>
    resolveRoute({ kind, cfg: FULL }).fallbacks.map((c) => c.provider);

  it("preserves subscription-before-metered order when nobody has latency data", () => {
    // One preferred model per provider (priority order), then the deep-fallback
    // tail. FULL's deepseek list carries three models (v4-pro, flash, retired
    // alias), so the tail ends with two deepseek entries (no-collapse contract).
    expect(providerOrder("code")).toEqual([
      "zai",
      "kimi",
      "deepseek",
      "moonshot",
      "zai",
      "zai",
      "deepseek",
      "deepseek",
    ]);
  });

  it("floats the faster of two measured providers ahead of the slower", () => {
    for (let i = 0; i < 3; i++) {
      recordProviderLatency("kimi", 15_000);
      recordProviderLatency("moonshot", 200);
    }
    const order = providerOrder("code");
    expect(order.indexOf("moonshot")).toBeLessThan(order.indexOf("kimi"));
  });

  it("reorders measured providers across an unmeasured one and leaves its slot alone", () => {
    // Chain is zai,kimi,deepseek,moonshot,… — measure the outer two and leave
    // deepseek unmeasured between them. A non-transitive comparator would let
    // slow kimi keep its lead here, since each side merely ties with deepseek.
    for (let i = 0; i < 3; i++) {
      recordProviderLatency("kimi", 15_000);
      recordProviderLatency("moonshot", 200);
    }
    const order = providerOrder("code");
    expect(order.indexOf("moonshot")).toBeLessThan(order.indexOf("kimi"));
    // deepseek has no opinion, so it stays in the slot priority order gave it.
    expect(order[2]).toBe("deepseek");
  });

  it("demotes a provider that has only ever errored", () => {
    const baseline = providerOrder("code");
    const [first, second] = baseline;
    for (let i = 0; i < 3; i++) {
      recordProviderLatency(second!, 100);
    }
    recordProviderError(first!);
    recordProviderError(first!);
    const reordered = providerOrder("code");
    expect(reordered.indexOf(second!)).toBeLessThan(reordered.indexOf(first!));
  });

  it("weights error penalties by failure class: silent > persistent > transient", () => {
    const baseline = providerOrder("code");
    const [a, b, c] = baseline;
    // Equal healthy latency baselines so only the error class differs.
    for (const provider of [a, b, c]) {
      for (let i = 0; i < 3; i++) {
        recordProviderLatency(provider!, 100);
      }
    }
    recordProviderError(a!, { failureClass: "silent" }); // 90s
    recordProviderError(b!, { failureClass: "persistent" }); // 60s
    recordProviderError(c!); // transient default 30s
    const order = providerOrder("code");
    expect(order.indexOf(c!)).toBeLessThan(order.indexOf(b!));
    expect(order.indexOf(b!)).toBeLessThan(order.indexOf(a!));
  });
});

// QW-D (2026-10-11): operation-class routing — read/write/synthesize is a
// dimension orthogonal to kind. Read-shaped calls prefer the provider's
// cheap/fast variant; write/synthesize keep the full-strength tier default;
// unconfigured fast variants fall through so unseen configs are unaffected.
describe("operation-class routing (QW-D)", () => {
  const WITH_FAST = cfgWith({
    zai: ["glm-5.1", "glm-5-turbo", "glm-4.7"],
    kimi: ["kimi-for-coding"],
    deepseek: ["deepseek-v4-pro", "deepseek-flash", "deepseek-v4-flash"],
  });

  it("read-shaped backbone calls prefer the cheap/fast variant", () => {
    expect(resolveRoute({ kind: "research", cfg: WITH_FAST, opClass: "read" }).primary).toEqual({
      provider: "zai",
      model: "glm-5-turbo",
    });
  });

  it("write and synthesize keep the full-strength tier default", () => {
    expect(resolveRoute({ kind: "research", cfg: WITH_FAST, opClass: "write" }).primary).toEqual({
      provider: "zai",
      model: "glm-5.1",
    });
    expect(
      resolveRoute({ kind: "research", cfg: WITH_FAST, opClass: "synthesize" }).primary,
    ).toEqual({ provider: "zai", model: "glm-5.1" });
  });

  it("absent opClass is exactly today's kind-only routing", () => {
    expect(resolveRoute({ kind: "research", cfg: WITH_FAST }).primary).toEqual({
      provider: "zai",
      model: "glm-5.1",
    });
  });

  it("unconfigured fast variant falls back to the tier default (EscapeGuard)", () => {
    // FULL has no glm-5-turbo — read must not regress to a weaker choice.
    expect(resolveRoute({ kind: "research", cfg: FULL, opClass: "read" }).primary).toEqual({
      provider: "zai",
      model: "glm-5.1",
    });
  });

  it("explicit per-kind preference beats opClass (vision reads need vision)", () => {
    expect(resolveRoute({ kind: "vision", cfg: FULL, opClass: "read" }).primary).toEqual({
      provider: "zai",
      model: "glm-4.6v",
    });
  });

  it("read preference applies per provider (deepseek flash)", () => {
    expect(
      resolveRoute({ kind: "research", cfg: FULL, provider: "deepseek", opClass: "read" }).primary,
    ).toEqual({ provider: "deepseek", model: "deepseek-flash" });
  });

  it("read routing never collapses the fallback chain", () => {
    const route = resolveRoute({ kind: "research", cfg: WITH_FAST, opClass: "read" });
    const chain = [route.primary, ...route.fallbacks];
    const models = new Set(chain.map((c) => `${c.provider}/${c.model}`));
    // Every configured model stays reachable (no-collapse contract).
    for (const id of [
      "zai/glm-5.1",
      "zai/glm-5-turbo",
      "zai/glm-4.7",
      "deepseek/deepseek-v4-pro",
      "deepseek/deepseek-v4-flash",
    ]) {
      expect(models.has(id)).toBe(true);
    }
  });
});

describe("resolveRoute reasoning-effort lane defaults (QW4)", () => {
  it("cron lane defaults to low effort", () => {
    expect(resolveRoute({ kind: "code", cfg: FULL, lane: "cron" }).reasoningEffort).toBe("low");
  });

  it("session lane defaults to high effort", () => {
    expect(resolveRoute({ kind: "code", cfg: FULL, lane: "session" }).reasoningEffort).toBe("high");
  });

  it("explicit reasoningEffort wins over the lane default", () => {
    expect(
      resolveRoute({ kind: "code", cfg: FULL, lane: "session", reasoningEffort: "low" })
        .reasoningEffort,
    ).toBe("low");
  });

  it("no lane and no override leaves the hint undefined (provider docs default)", () => {
    expect(resolveRoute({ kind: "code", cfg: FULL }).reasoningEffort).toBeUndefined();
  });

  it("lane does not disturb the provider/model chain", () => {
    const withLane = resolveRoute({ kind: "code", cfg: FULL, lane: "cron" });
    const withoutLane = resolveRoute({ kind: "code", cfg: FULL });
    expect(withLane.primary).toEqual(withoutLane.primary);
    expect(withLane.fallbacks).toEqual(withoutLane.fallbacks);
  });
});

describe("resolveRoute complex-run effort defaults (QW-2 2026-12-13)", () => {
  // DeepSeek-only config with a per-model compat map — mirrors a real
  // transitioning catalog and lets the policy's compat plumbing be asserted
  // on the provider that actually consumes the hint.
  const DEEPSEEK_CFG = {
    models: {
      providers: {
        deepseek: {
          baseUrl: "https://example/deepseek",
          api: "openai-completions",
          models: [
            { id: "deepseek-v4-pro", compat: { reasoningEffortMap: { high: "medium" } } },
            { id: "deepseek-flash" },
          ],
        },
      },
    },
  } as unknown as OpenClawConfig;
  const DEEPSEEK_OPTOUT_CFG = {
    models: {
      providers: {
        deepseek: {
          baseUrl: "https://example/deepseek",
          api: "openai-completions",
          models: [{ id: "deepseek-v4-pro", compat: { supportsReasoningEffort: false } }],
        },
      },
    },
  } as unknown as OpenClawConfig;

  it("backbone kinds default to high effort with no lane or override", () => {
    expect(resolveRoute({ kind: "research", cfg: FULL }).reasoningEffort).toBe("high");
    expect(resolveRoute({ kind: "plan", cfg: FULL }).reasoningEffort).toBe("high");
    expect(resolveRoute({ kind: "review", cfg: FULL }).reasoningEffort).toBe("high");
  });

  it("execution kinds and read/write opClasses stay unset", () => {
    expect(resolveRoute({ kind: "code", cfg: FULL }).reasoningEffort).toBeUndefined();
    expect(resolveRoute({ kind: "explore", cfg: FULL }).reasoningEffort).toBeUndefined();
    expect(
      resolveRoute({ kind: "code", cfg: FULL, opClass: "read" }).reasoningEffort,
    ).toBeUndefined();
    expect(
      resolveRoute({ kind: "code", cfg: FULL, opClass: "write" }).reasoningEffort,
    ).toBeUndefined();
  });

  it("opClass synthesize is complex even on an execution kind", () => {
    expect(resolveRoute({ kind: "code", cfg: FULL, opClass: "synthesize" }).reasoningEffort).toBe(
      "high",
    );
  });

  it("explicit reasoningEffort and lane both win over the complex-run default", () => {
    expect(
      resolveRoute({ kind: "research", cfg: FULL, reasoningEffort: "low" }).reasoningEffort,
    ).toBe("low");
    expect(resolveRoute({ kind: "research", cfg: FULL, lane: "cron" }).reasoningEffort).toBe("low");
  });

  it("compat reasoningEffortMap remaps the deepseek-routed complex default", () => {
    const route = resolveRoute({ kind: "research", cfg: DEEPSEEK_CFG });
    expect(route.primary).toEqual({ provider: "deepseek", model: "deepseek-v4-pro" });
    expect(route.reasoningEffort).toBe("medium");
  });

  it("compat supportsReasoningEffort=false opts the model out entirely", () => {
    const route = resolveRoute({ kind: "research", cfg: DEEPSEEK_OPTOUT_CFG });
    expect(route.primary).toEqual({ provider: "deepseek", model: "deepseek-v4-pro" });
    expect(route.reasoningEffort).toBeUndefined();
  });

  it("the policy does not disturb the provider/model chain", () => {
    const withPolicy = resolveRoute({ kind: "research", cfg: FULL });
    const withOverride = resolveRoute({ kind: "research", cfg: FULL, reasoningEffort: "low" });
    expect(withPolicy.primary).toEqual(withOverride.primary);
    expect(withPolicy.fallbacks).toEqual(withOverride.fallbacks);
  });
});
