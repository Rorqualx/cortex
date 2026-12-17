import type { ToolCallIdMode } from "./tool-call-id.js";

type TranscriptSanitizeMode = "full" | "images-only";

export type TranscriptPolicy = {
  sanitizeMode: TranscriptSanitizeMode;
  sanitizeToolCallIds: boolean;
  toolCallIdMode?: ToolCallIdMode;
  duplicateToolCallIdStyle?: "openai";
  preserveNativeAnthropicToolUseIds: boolean;
  repairToolUseResultPairing: boolean;
  preserveSignatures: boolean;
  preserveSignedThinkingBeforeCompaction?: boolean;
  supportsTurnInstructionReferences?: boolean;
  sanitizeThoughtSignatures?: {
    allowBase64Only?: boolean;
    includeCamelCase?: boolean;
    keepEncryptedReasoningDetails?: boolean;
  };
  /** Strip unverifiable thinking-block signatures before provider transport (fork policy field; optional — fixtures set it, builders may omit). */
  sanitizeThinkingSignatures?: boolean;
  dropThinkingBlocks: boolean;
  dropReasoningFromHistory?: boolean;
  applyGoogleTurnOrdering: boolean;
  validateGeminiTurns: boolean;
  validateAnthropicTurns: boolean;
  allowSyntheticToolResults: boolean;
  appendOnlyRuntimeContext?: boolean;

  inHistorySystemUpdates?: boolean;
};
