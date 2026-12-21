// Fork-ui boundary stub (upstream-merge humpback 2026-12-19).
// test/helpers/gateway/chat-display-replay.ts (upstream, non-ui) dynamically imports
// this module to build a mock chat host. The fork's ui never adopted that graph, so
// this typed stub keeps the helper compiling; runtime use throws.

import type { Mock } from "vitest";
import type { GatewayClientRequestOptions } from "../../../../src/gateway/client.ts";

export type SessionTestCapability = {
  dispose: () => void;
  listBranches: () => Promise<unknown[]>;
  reconcileMutation: () => Promise<{ status: string }>;
  reconcileRunTerminal: () => boolean;
};

export type ChatHost = {
  chatSubmissions: unknown;
  request: Mock<
    (method: string, params: unknown, options?: GatewayClientRequestOptions) => unknown
  >;
  sessions: SessionTestCapability;
};

export function makeChatHost(_init: {
  chatRunId: string;
  connectionEpoch: number;
  hasPendingInitialTurn: () => boolean;
  requestHandlers: Record<string, unknown>;
  sessionKey: string;
}): ChatHost {
  throw new Error("fork ui boundary stub: makeChatHost is not implemented in this fork");
}

export function registerChatHostCleanup(_host: ChatHost, _disposeEffects?: () => void): void {
  throw new Error("fork ui boundary stub: registerChatHostCleanup is not implemented in this fork");
}
