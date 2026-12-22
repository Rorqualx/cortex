// Fork-ui boundary stub (upstream-merge humpback 2026-12-19; surface widened 2026-12-21
// after the full pre-fix lane diff).
// test/helpers/gateway/chat-display-replay.ts (upstream, non-ui) dynamically imports
// this module for the chat history load-state contract, and the fork's chat pane
// runtime and test files import its helpers. The fork's ui never adopted that graph,
// so this typed stub keeps the imports compiling; runtime use throws. The load-state
// shape is deliberately loose (`phase: string` plus an index signature) because the
// fork's runtime compares phases this union never modeled (e.g. "committed") and
// reads session-scope fields off it. Deliberately self-contained: importing fork ui
// modules here would pull their unresolved import chains into the strict tsgo
// programs as new errors.

export type ChatHistoryLoadState = {
  phase: string;
  [key: string]: any;
};

export function getChatHistoryLoadState(_state: any): ChatHistoryLoadState {
  throw new Error("fork ui boundary stub: getChatHistoryLoadState is not implemented in this fork");
}

export function retireChatHistoryRead(_state: any, _resume = false): void {
  throw new Error("fork ui boundary stub: retireChatHistoryRead is not implemented in this fork");
}

// Chat history helpers the fork's chat pane runtime and tests import. Permissive
// variadic forms; runtime use throws at the named boundary.

export function readChatTranscriptAttachmentSource(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: readChatTranscriptAttachmentSource is not implemented in this fork",
  );
}

export function resetChatHistoryProjection(..._args: any[]): void {
  throw new Error(
    "fork ui boundary stub: resetChatHistoryProjection is not implemented in this fork",
  );
}

export function setChatError(..._args: any[]): void {
  throw new Error("fork ui boundary stub: setChatError is not implemented in this fork");
}

export function chatHistoryRequests(..._args: any[]): any {
  throw new Error("fork ui boundary stub: chatHistoryRequests is not implemented in this fork");
}

export function isInitialChatHistoryUnavailable(..._args: any[]): boolean {
  throw new Error(
    "fork ui boundary stub: isInitialChatHistoryUnavailable is not implemented in this fork",
  );
}

export function getAcceptedChatHistorySession(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: getAcceptedChatHistorySession is not implemented in this fork",
  );
}

export function isChatHistoryLoading(..._args: any[]): boolean {
  throw new Error("fork ui boundary stub: isChatHistoryLoading is not implemented in this fork");
}

export function isChatHistoryRetrying(..._args: any[]): boolean {
  throw new Error("fork ui boundary stub: isChatHistoryRetrying is not implemented in this fork");
}

export function setChatHistoryLoad(..._args: any[]): void {
  throw new Error("fork ui boundary stub: setChatHistoryLoad is not implemented in this fork");
}
