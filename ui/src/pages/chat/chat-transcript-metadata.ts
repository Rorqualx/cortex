import type {
  ChatHistoryDeltaResult,
  ChatPendingInputsPage,
} from "../../../../packages/gateway-protocol/src/schema/logs-chat.js";
import type { ChatMetadataResult } from "../../../../src/gateway/server-methods/chat-metadata-contract.js";
import type { GatewaySessionRow } from "../../../../src/gateway/session-utils.types.js";

export type ChatHistoryState = {
  stateRevision: NonNullable<ChatHistoryDeltaResult["stateRevision"]>;
  pendingInputs?: ChatPendingInputsPage;
  sessionInfo?: GatewaySessionRow;
  commands?: ChatMetadataResult["commands"];
};

export const CHAT_TRANSCRIPT_METADATA_KEYS = [
  "key",
  "kind",
  "label",
  "displayName",
  "derivedTitle",
  "classification",
  "participants",
  "expandedParticipants",
  "owner",
  "lastRunId",
  "status",
  "runtimeMs",
  "abortedLastRun",
  "contextTokens",
  "sessionId",
  "archived",
  "archivedAt",
  "archivedBy",
  "archiveReason",
] as const;
export type ChatTranscriptMetadata = Pick<
  GatewaySessionRow,
  (typeof CHAT_TRANSCRIPT_METADATA_KEYS)[number]
>;
