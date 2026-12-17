import { isMessageActionTurnCurrent } from "../message-action-turn-capability.js";
import type { GatewayClient } from "./types.js";
import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import { composeSessionSourceAssertion } from "../../config/sessions/session-source-authority.js";

/**
 * The caller's message-action turn, checked where its effects happen. Run authority is
 * checked once at request start (authorizeGatewayRequestPreDispatch); the turn-capability
 * re-check is a separate check-once chain.
 */
export function captureAgentRuntimeTurnAssertion(
  client: GatewayClient | null | undefined,
): (() => void) | undefined {
  const identity = client?.internal?.agentRuntimeIdentity;
  if (!identity?.messageActionContext) {
    return undefined;
  }
  return () => {
    if (!isMessageActionTurnCurrent(identity)) {
      throw new TypeError("The message turn has ended. Start a new turn to retry.");
    }
  };
}


// --- symbols restored (sandbox v5) ---

export function createAgentRuntimeAuthorityGuard(
  client: GatewayClient | null,
  context: GatewayRequestContext,
  respond: RespondFn,
  assertCallerCurrent?: () => void,
) {
  const hasActive = () => hasActiveAgentRuntimeAuthority(client, context, assertCallerCurrent);
  return {
    commitGuard:
      assertCallerCurrent ||
      (client?.internal?.agentRuntimeIdentity && context.validateAgentRuntimeApprovalAuthority)
        ? composeSessionSourceAssertion([assertCallerCurrent], (assertCaller) =>
            assertActiveAgentRuntimeAuthority(client, context, assertCaller),
          )
        : undefined,
    ensureActive() {
      if (hasActive()) {
        return true;
      }
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "agent runtime authority is no longer active"),
      );
      return false;
    },
    handleClosedError(error: unknown): undefined {
      if (error instanceof TypeError && !hasActive()) {
        respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, error.message));
        return undefined;
      }
      throw error;
    },
    hasActive,
  };
}
