import { matchesExactOrPrefix } from "openclaw/plugin-sdk/provider-model-shared";
import { MINIMAX_M31_MODEL_ID } from "./thinking.js";

export const MINIMAX_DEFAULT_MODEL_ID = "MiniMax-M3";
export const MINIMAX_DEFAULT_MODEL_REF = `minimax/${MINIMAX_DEFAULT_MODEL_ID}`;

export const MINIMAX_TEXT_MODEL_ORDER = [
  // QW-5 (2026-12-07): M4 + serving-tier highspeed variant as discovery
  // probe candidates — newest generation first, availability verified by the
  // 1-token served-model probe (never advertised as served until probed).
  // QW-4 (2026-12-13): the M4 generation is live (natively multimodal, 1M
  // context); the ids stay in the probe feed so the gateway's next discovery
  // pass stamps them active.
  "MiniMax-M4",
  "MiniMax-M4-highspeed",
  "MiniMax-M3",
  MINIMAX_M31_MODEL_ID,
  "MiniMax-M2.7",
  "MiniMax-M2.7-highspeed",
] as const;

export const MINIMAX_TEXT_MODEL_CATALOG = {
  "MiniMax-M4": {
    name: "MiniMax M4",
    reasoning: true,
    // QW-4 (2026-12-13): M4 is live — natively multimodal (2.74T/66B MoE,
    // 1M context); image input confirmed on the shipped generation.
    input: ["text", "image"],
    contextWindow: 1_000_000,
  },
  "MiniMax-M4-highspeed": {
    name: "MiniMax M4 Highspeed",
    reasoning: true,
    // Serving-tier variant of the live M4 generation — inherits the
    // native multimodal modality matrix.
    input: ["text", "image"],
    contextWindow: 1_000_000,
  },
  [MINIMAX_M31_MODEL_ID]: {
    name: "MiniMax M3.1 Flash Preview",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 1_000_000,
    compat: { codeMode: "preferred" },
  },
  "MiniMax-M3": {
    name: "MiniMax M3",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 1_000_000,
    compat: { codeMode: "preferred" },
  },
  "MiniMax-M2.7": {
    name: "MiniMax M2.7",
    reasoning: true,
    input: ["text"],
    contextWindow: 204800,
  },
  "MiniMax-M2.7-highspeed": {
    name: "MiniMax M2.7 Highspeed",
    reasoning: true,
    input: ["text"],
    contextWindow: 204800,
  },
} as const;

export const MINIMAX_TEXT_MODEL_REFS = MINIMAX_TEXT_MODEL_ORDER.map(
  (modelId) => `minimax/${modelId}`,
);

const MINIMAX_MODERN_MODEL_MATCHERS = ["minimax-m4", "minimax-m3", "minimax-m2.7"] as const;

export function isMiniMaxModernModelId(modelId: string): boolean {
  return matchesExactOrPrefix(modelId, MINIMAX_MODERN_MODEL_MATCHERS);
}
