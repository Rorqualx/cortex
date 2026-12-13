// Minimax tests cover model definitions plugin behavior.
import { describe, expect, it } from "vitest";
import { buildMinimaxApiModelDefinition } from "./model-definitions.js";
import { MINIMAX_TEXT_MODEL_ORDER, isMiniMaxModernModelId } from "./provider-models.js";

describe("minimax model definitions", () => {
  it("M2.5 model remains text-only", () => {
    const model = buildMinimaxApiModelDefinition("MiniMax-M2.5");
    expect(model.input).toEqual(["text"]);
    expect(model.cost).toEqual({ input: 0.3, output: 1.2, cacheRead: 0.03, cacheWrite: 0.375 });
  });

  it("M2.5-highspeed keeps the M2.5 cache-read pricing", () => {
    const model = buildMinimaxApiModelDefinition("MiniMax-M2.5-highspeed");
    expect(model.cost).toEqual({ input: 0.6, output: 2.4, cacheRead: 0.03, cacheWrite: 0.375 });
  });

  it("M4 and M4-highspeed build as live multimodal models (QW-5 2026-12-07, QW-4 2026-12-13)", () => {
    for (const id of ["MiniMax-M4", "MiniMax-M4-highspeed"]) {
      const model = buildMinimaxApiModelDefinition(id);
      expect(model.name).toBe(id === "MiniMax-M4" ? "MiniMax M4" : "MiniMax M4 Highspeed");
      // QW-4 (2026-12-13): M4 generation is live and natively multimodal —
      // image input confirmed on the shipped generation (2.74T/66B, 1M ctx).
      expect(model.input).toEqual(["text", "image"]);
      expect(model.reasoning).toBe(true);
      expect(model.contextWindow).toBe(1_000_000);
      // Pricing published 2026-12-08 (QW-1): $0.80/M in, $3.10/M out, $0.05/M
      // cached input; cacheWrite unpublished → 0 (MINIMAX_API_COST precedent).
      expect(model.cost).toEqual({ input: 0.8, output: 3.1, cacheRead: 0.05, cacheWrite: 0 });
    }
  });

  it("M4 ids are discovery probe candidates and modern model ids (QW-5 2026-12-07)", () => {
    // MINIMAX_TEXT_MODEL_ORDER feeds the provider's curated model config —
    // collectProbeCandidateIds' "curated config catalog ids" source.
    expect(MINIMAX_TEXT_MODEL_ORDER).toContain("MiniMax-M4");
    expect(MINIMAX_TEXT_MODEL_ORDER).toContain("MiniMax-M4-highspeed");
    expect(isMiniMaxModernModelId("MiniMax-M4")).toBe(true);
    expect(isMiniMaxModernModelId("MiniMax-M4-highspeed")).toBe(true);
  });
});
