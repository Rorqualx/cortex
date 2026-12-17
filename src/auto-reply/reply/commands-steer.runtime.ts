// Runtime barrel for embedded-agent steering helpers used by auto-reply commands.
import { resolveActiveSessionRunId } from "../../sessions/session-controller.queries.js";

export {
  isEmbeddedAgentRunActive,
  resolveActiveEmbeddedRunSessionId,
} from "../../agents/embedded-agent-runner/active-run-projections.js";
export {
  formatEmbeddedAgentQueueFailureSummary,
  queueEmbeddedAgentMessageWithOutcomeAsync,
} from "../../agents/embedded-agent-runner/queue-message-outcome.js";
export { isEmbeddedAgentRunHandleActive } from "../../agents/embedded-agent-runner/runs.js";

/** Resolves the live run's current session id for a logical session key. */
export function resolveActiveEmbeddedRunHandleSessionId(sessionKey: string): string | undefined {
  return resolveActiveSessionRunId(sessionKey.trim());
}
