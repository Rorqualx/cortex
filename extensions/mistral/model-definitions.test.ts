import { describe, expect, it } from "vitest";
import { buildMistralModelDefinition, MISTRAL_DEFAULT_MODEL_ID } from "./model-definitions.js";
import { buildMistralProvider } from "./provider-catalog.js";

describe("mistral model definitions", () => {
  it("uses current OpenClaw pricing for the default model", () => {
    const model = buildMistralModelDefinition();
    expect(model.id).toBe(MISTRAL_DEFAULT_MODEL_ID);
    expect(model.contextWindow).toBe(262144);
    expect(model.maxTokens).toBe(16384);
    expect(model.cost).toEqual({
      input: 0.5,
      output: 1.5,
      cacheRead: 0.05,
      cacheWrite: 0,
    });
  });

  it("prices cached Mistral input tokens at ten percent of standard input tokens", () => {
    for (const model of buildMistralProvider().models) {
      expect(model.cost.cacheRead).toBeCloseTo(model.cost.input * 0.1, 10);
      expect(model.cost.cacheWrite).toBe(0);
    }
  });

  it("Mistral 5 Flash + Nano build as manifest probe candidates (QW-1 2026-12-18)", () => {
    const models = buildMistralProvider().models;
    // Newest generation first — the manifest models array is the curated-config
    // probe feed (collectProbeCandidateIds' config-id source), the Mistral
    // equivalent of MiniMax MINIMAX_TEXT_MODEL_ORDER (a51220fed51 lane).
    expect(models.slice(0, 2).map((model) => model.id)).toEqual([
      "mistral-5-flash",
      "mistral-5-nano",
    ]);
    for (const id of ["mistral-5-flash", "mistral-5-nano"]) {
      const model = models.find((entry) => entry.id === id);
      expect(model?.name).toBe(id === "mistral-5-flash" ? "Mistral 5 Flash" : "Mistral 5 Nano");
      // Listed on OpenRouter 2026-12-17 as multimodal 1M-context (research §11);
      // the 1-token served-model probe verifies direct api.mistral.ai serving.
      // Probe-candidate convention (zai glm-5.4 lane): zero cost until probed,
      // generation-tier maxTokens (16384 = large/small convention), no status.
      expect(model?.input).toEqual(["text", "image"]);
      expect(model?.reasoning).toBe(true);
      expect(model?.contextWindow).toBe(1_000_000);
      // Direct-API pricing unpublished — zero-cost probe-candidate convention
      // (MiniMax-M4 / zai glm-5.4 lanes; OpenRouter route prices unverified).
      expect(model?.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      expect(model?.maxTokens).toBe(16384);
    }
  });

  it("default model stays mistral-large-latest (QW-1 2026-12-18)", () => {
    expect(MISTRAL_DEFAULT_MODEL_ID).toBe("mistral-large-latest");
  });
});
