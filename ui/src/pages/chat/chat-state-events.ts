// Fork-ui boundary stub (upstream-merge humpback 2026-12-19).
// ui/src/pages/chat/chat-state-events.test-support.ts (fork, upstream-identical)
// imports this module's synchronous reducer. The fork's ui never adopted upstream's
// chat-state-events graph, so this typed stub keeps that import resolving; runtime
// use throws. Deliberately self-contained (see chat-state-page.ts note).

import type { ChatPageState } from "./chat-state-page.ts";

export function handlePageGatewayEvent(
  _state: ChatPageState,
  _event: { event: string; payload: unknown; type: string },
  _isPresented: () => boolean,
): void {
  throw new Error("fork ui boundary stub: handlePageGatewayEvent is not implemented in this fork");
}
