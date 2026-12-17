// Active-run views over the session controller, which owns every run's lifecycle.
import {
  getActiveSessionRunCount,
  isSessionRunActive,
  listActiveSessionRunIds,
  listActiveSessionRunKeys,
  resolveActiveSessionRunId,
} from "../../sessions/session-controller.queries.js";
import { waitForReplyRunEndBySessionId } from "../../sessions/session-controller.settlement.js";

export function isEmbeddedAgentRunActive(sessionId: string): boolean {
  return isSessionRunActive(sessionId);
}

/** Counts active runs for every session the controller currently owns. */
export function getActiveEmbeddedRunCount(): number {
  return getActiveSessionRunCount();
}

/** Lists active run session keys. */
export function listActiveEmbeddedRunSessionKeys(): string[] {
  return listActiveSessionRunKeys();
}

/** Lists active run session ids. */
export function listActiveEmbeddedRunSessionIds(): string[] {
  return listActiveSessionRunIds();
}

/** Resolves the current session id for an active run after resets or compaction. */
export function resolveActiveEmbeddedRunSessionId(sessionKey: string): string | undefined {
  const normalizedSessionKey = sessionKey.trim();
  return normalizedSessionKey ? resolveActiveSessionRunId(normalizedSessionKey) : undefined;
}

export async function waitForEmbeddedAgentRunEnd(
  sessionId: string,
  timeoutMs: number | null = 15_000,
): Promise<boolean> {
  if (!sessionId) {
    return true;
  }
  return waitForReplyRunEndBySessionId(sessionId, timeoutMs);
}
