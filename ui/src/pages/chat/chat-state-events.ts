// Fork-ui boundary stub (upstream-merge humpback 2026-12-19; arity widened 2026-12-21
// after the 03:44Z proof round 3).
// test/helpers/gateway/chat-display-replay.ts (upstream, non-ui) dynamically imports
// this module to build a mock chat host, and the fork's chat-state test supports wrap
// it with `Parameters<typeof handlePageGatewayEvent>`. The fork's ui never adopted
// upstream's chat-state-events graph, so this typed stub keeps those imports
// compiling; runtime use throws. Deliberately self-contained (see chat-state-page.ts
// note). Fork call sites pass 2, 3 or 4 arguments, so the trailing parameters are
// variadic while parameter 1 (the gateway event) stays typed for the
// `Parameters<typeof handlePageGatewayEvent>[1]` reflections.

import type { ChatPageState } from "./chat-state-page.ts";

export function handlePageGatewayEvent(
  _state: ChatPageState,
  _event: { event: string; payload: unknown; type: string },
  ..._rest: any[]
): void {
  throw new Error("fork ui boundary stub: handlePageGatewayEvent is not implemented in this fork");
}
