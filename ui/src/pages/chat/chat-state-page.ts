// Fork-ui boundary stub (upstream-merge humpback 2026-12-19).
// test/helpers/gateway/chat-display-replay.ts (upstream, non-ui) dynamically imports
// this module to create the chat page state it drives. The fork's ui never adopted
// that graph, so this typed stub keeps the helper compiling; runtime use throws.
// Deliberately self-contained: importing fork ui modules here would pull their
// unresolved import chains into the strict tsgo programs as new errors.

export type ChatPageState = {
  chatMessages: unknown[];
  chatRunId: string | null;
  chatStream: unknown;
  chatStreamSegments: unknown[];
  connected: boolean;
  connectionEpoch: number;
};

export function createPageState(
  _context: Record<string, unknown>,
  _renderLifecycle: { afterCommit: () => () => void },
  _page: { dispatchEvent: (event: unknown) => boolean; sessionKey?: string },
): ChatPageState {
  throw new Error("fork ui boundary stub: createPageState is not implemented in this fork");
}
