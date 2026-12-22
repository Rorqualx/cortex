// Fork-ui boundary stub (upstream-merge humpback 2026-12-19; surface widened 2026-12-21
// after the 03:44Z proof round 3 and the full pre-fix lane diff).
// Upstream's non-ui code AND the fork's own ui tests (chat-avatar, chat-auth-readiness,
// chat-state, chat-outbox, chat-send, chat-goal test families) import this module, but
// the fork's ui never adopted upstream's chat/context graph (ui/ is fork-owned and the
// upstream delta was dropped by policy). This stub keeps those imports resolving under
// the strict tsgo suites. The surface is the union of the fork's observed usages:
// named members mirror what fork tests read/mutate (object spreads drop index
// signatures, so accessed members must be named to survive the spread), the index
// signature resolves every other member to any, and the variadic any-in/any-out
// helpers mirror upstream's chat-host test helper names. Runtime use throws so a
// fork test that reaches it fails with a named boundary instead of a resolution
// error. Do not build fork features on this module.

import type { Mock } from "vitest";
import type { GatewayClientRequestOptions } from "../../../../src/gateway/client.ts";

export type SessionTestCapability = {
  dispose: () => void;
  listBranches: () => Promise<unknown[]>;
  refresh: () => Promise<void>;
  reconcileMutation: () => Promise<{ status: string }>;
  reconcileRunTerminal: () => boolean;
  [key: string]: any;
};

export type ChatHost = {
  chatSubmissions: unknown;
  request: Mock<
    (method: string, params: unknown, options?: GatewayClientRequestOptions) => unknown
  >;
  sessions: SessionTestCapability;
  // Named (not just index) members: object spreads in the fork's chat tests drop
  // index signatures, so the members those spread-extended hosts read or mutate
  // must exist as named properties to survive the spread. Typed `any` keeps every
  // fork usage compiling without freezing a fork surface we do not own.
  agentsList: any;
  assistantAgentId: any;
  cacheChatAvatarSource: any;
  chatAttachments: any;
  chatAvatarReason: any;
  chatAvatarUrl: any;
  chatError: any;
  chatFollowLocked: any;
  chatIsMaintenanceScroll: any;
  chatIsProgrammaticScroll: any;
  chatLastScrollTop: any;
  chatMessages: any;
  chatMessagesBySession: any;
  chatModelCatalog: any;
  chatModelSwitchPromises: any;
  chatPendingInputs: any;
  chatQueue: any;
  chatReadingHistory: any;
  chatRunId: any;
  chatRunStartup: any;
  chatRunStatus: any;
  chatScrollElement: any;
  chatSending: any;
  chatSessionMessageSubscription: any;
  chatStream: any;
  chatStreamSegments: any;
  chatToolMessages: any;
  currentSessionId: any;
  hello: any;
  inlineCommandPresentation: any;
  isRouteSessionPending: any;
  lastError: any;
  outboxRecovery: any;
  senderAgentAvatars: any;
  sessionKey: any;
  sessionsResult: any;
  settings: any;
  client: any;
  connected: any;
  connectionEpoch: any;
  [key: string]: any;
};

export function makeChatHost(_init?: Record<string, any>): ChatHost {
  throw new Error("fork ui boundary stub: makeChatHost is not implemented in this fork");
}

export function makeRequestMock(..._args: any[]): any {
  throw new Error("fork ui boundary stub: makeRequestMock is not implemented in this fork");
}

// Param widened to any: chat-page-state.test-support passes its ChatPageState & T
// composite, which is structurally a host subset rather than a full ChatHost (the
// round-3 widening made ChatHost's named members required). The stub throws at
// runtime regardless, so no surface is lost.
export function registerChatHostCleanup(_host: any, _disposeEffects?: () => void): void {
  throw new Error("fork ui boundary stub: registerChatHostCleanup is not implemented in this fork");
}

// Upstream chat-host test helper surface the fork's chat test families import.
// Permissive variadic forms; runtime use throws at the named boundary.

export const historyBudget = (..._args: any[]): any => {
  throw new Error("fork ui boundary stub: historyBudget is not implemented in this fork");
};

export function requestCalls(..._args: any[]): any {
  throw new Error("fork ui boundary stub: requestCalls is not implemented in this fork");
}

export function requireRecord(..._args: any[]): any {
  throw new Error("fork ui boundary stub: requireRecord is not implemented in this fork");
}

export function expectRpc(..._args: any[]): void {
  throw new Error("fork ui boundary stub: expectRpc is not implemented in this fork");
}

export function expectNoRpc(..._args: any[]): void {
  throw new Error("fork ui boundary stub: expectNoRpc is not implemented in this fork");
}

export function expectRequestCounts(..._args: any[]): void {
  throw new Error("fork ui boundary stub: expectRequestCounts is not implemented in this fork");
}

export function findChatSendPayload(..._args: any[]): any {
  throw new Error("fork ui boundary stub: findChatSendPayload is not implemented in this fork");
}

export function findRequestPayload(..._args: any[]): any {
  throw new Error("fork ui boundary stub: findRequestPayload is not implemented in this fork");
}

export function createBrowserAnnotationAttachment(..._args: any[]): any {
  throw new Error(
    "fork ui boundary stub: createBrowserAnnotationAttachment is not implemented in this fork",
  );
}
