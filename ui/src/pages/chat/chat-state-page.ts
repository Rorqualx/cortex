// Fork-ui boundary stub (upstream-merge humpback 2026-12-19; surface widened 2026-12-21
// after the full pre-fix lane diff).
// test/helpers/gateway/chat-display-replay.ts (upstream, non-ui) dynamically imports
// this module to create the chat page state it drives, and the fork's chat pane
// tests build page states through it. The fork's ui never adopted upstream's
// chat-state-page graph, so this typed stub keeps those imports compiling; runtime
// use throws. The state carries named members for the fields the fork reads plus an
// index signature for everything else, and createPageState accepts any positional
// shape the fork passes (including raw elements as the page). Deliberately
// self-contained: importing fork ui modules here would pull their unresolved import
// chains into the strict tsgo programs as new errors.

export type ChatPageState = {
  chatMessages: unknown[];
  chatRunId: string | null;
  chatStream: unknown;
  chatStreamSegments: unknown[];
  connected: boolean;
  connectionEpoch: number;
  [key: string]: any;
};

export function createPageState(..._args: any[]): ChatPageState {
  throw new Error("fork ui boundary stub: createPageState is not implemented in this fork");
}
