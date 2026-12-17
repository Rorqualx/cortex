import {
  resolveActiveReplyOperationForSessionId,
} from "../../sessions/session-controller.queries.js";
import { steerSessionControllerOperation } from "../../sessions/session-controller.steer.js";

type SteerParams = Parameters<typeof steerSessionControllerOperation>[0];

export type EmbeddedAgentQueueMessageOutcome =
  | {
      queued: true;
      sessionId: string;
      runId?: string;
      target: "embedded_run" | "reply_run";
      gatewayHealth: "live";
      /** Input is non-replayable, but its delivery or commitment could not be confirmed. */
      transcriptCommit?: "unconfirmed";
      errorMessage?: string;
    }
  | {
      queued: false;
      sessionId: string;
      reason: string;
      gatewayHealth: "live";
      errorMessage?: string;
    };

export function formatEmbeddedAgentQueueFailureSummary(
  outcome: EmbeddedAgentQueueMessageOutcome,
): string | undefined {
  if (outcome.queued) {
    return undefined;
  }
  const errorPart = outcome.errorMessage ? ` error=${outcome.errorMessage}` : "";
  return `queue_message_failed reason=${outcome.reason} sessionId=${outcome.sessionId} gatewayHealth=${outcome.gatewayHealth}${errorPart}`;
}

/** Steers text into the session's active run through the session controller. */
export async function queueEmbeddedAgentMessageWithOutcomeAsync(
  sessionId: string,
  text: string,
  options: SteerParams["options"],
): Promise<EmbeddedAgentQueueMessageOutcome> {
  const operation = resolveActiveReplyOperationForSessionId(sessionId);
  const result = await steerSessionControllerOperation({ operation, text, options });
  if (result.status === "accepted") {
    return {
      queued: true,
      sessionId,
      ...(result.targetRunId ? { runId: result.targetRunId } : {}),
      target: "embedded_run",
      gatewayHealth: "live",
    };
  }
  if (result.status === "indeterminate") {
    return {
      queued: true,
      sessionId,
      ...(result.targetRunId ? { runId: result.targetRunId } : {}),
      target: "embedded_run",
      gatewayHealth: "live",
      transcriptCommit: "unconfirmed",
      errorMessage: result.errorMessage,
    };
  }
  return {
    queued: false,
    sessionId,
    reason: result.runtimeReason ?? result.reason,
    gatewayHealth: "live",
    ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
  };
}
