// Fork-ui boundary stub (upstream-merge humpback 2026-12-19).
// test/helpers/gateway/chat-display-replay.ts (upstream, non-ui) dynamically imports
// this module for the chat history load-state contract. The fork's ui never adopted
// that graph, so this typed stub keeps the helper compiling; runtime use throws.

import type { ChatPageState } from "./chat-state-page.ts";

export type ChatHistoryLoadState =
  | { phase: "failed"; message: string }
  | { phase: "idle" }
  | { phase: "in-flight"; promise: Promise<unknown> }
  | { phase: "ready" };

export function getChatHistoryLoadState(_state: ChatPageState): ChatHistoryLoadState {
  throw new Error("fork ui boundary stub: getChatHistoryLoadState is not implemented in this fork");
}

export function retireChatHistoryRead(_state: ChatPageState, _resume = false): void {
  throw new Error("fork ui boundary stub: retireChatHistoryRead is not implemented in this fork");
}
