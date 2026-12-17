import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import {
  isEmbeddedAgentRunActive,
  waitForEmbeddedAgentRunEnd,
} from "../../agents/embedded-agent-runner/active-run-projections.js";
import { abortEmbeddedAgentRun } from "../../agents/embedded-agent-runner/runs.js";
import type {
  GatewayClient,
  GatewayRequestContext,
  GatewayRequestHandlerOptions,
} from "./types.js";

/**
 * Hard-stop an embedded run for lifecycle mutation callers that have already fenced admission
 * (`interruptSessionWorkAdmissions` aborts controller-owned work before this runs).
 */
export async function interruptSessionRunIfActive(params: {
  req: GatewayRequestHandlerOptions["req"];
  context: GatewayRequestContext;
  client: GatewayClient | null;
  isWebchatConnect: GatewayRequestHandlerOptions["isWebchatConnect"];
  requestedKey: string;
  canonicalKey: string;
  agentId?: string;
  sessionId?: string;
  excludeRunIds?: ReadonlySet<string>;
}): Promise<{ interrupted: boolean; error?: ReturnType<typeof errorShape> }> {
  if (!params.sessionId || !isEmbeddedAgentRunActive(params.sessionId)) {
    return { interrupted: false };
  }
  abortEmbeddedAgentRun(params.sessionId);
  const ended = await waitForEmbeddedAgentRunEnd(params.sessionId, 15_000);
  if (!ended) {
    return {
      interrupted: true,
      error: errorShape(
        ErrorCodes.UNAVAILABLE,
        `Session ${params.requestedKey} is still active; try again in a moment.`,
      ),
    };
  }
  return { interrupted: true };
}
