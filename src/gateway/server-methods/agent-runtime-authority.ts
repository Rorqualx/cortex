import { isMessageActionTurnCurrent } from "../message-action-turn-capability.js";
import type { GatewayClient } from "./types.js";
import type { GatewayRequestContext, RespondFn } from "./types.js";
import { composeSessionSourceAssertion } from "../../config/sessions/session-source-authority.js";
import { errorShape, ErrorCodes } from "../../../packages/gateway-protocol/src/index.js";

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

export function hasActiveAgentRuntimeAuthority(
  client: GatewayClient | null,
  context: Pick<GatewayRequestContext, "validateAgentRuntimeApprovalAuthority">,
  assertCallerCurrent?: () => void,
): boolean {
  try {
    assertCallerCurrent?.();
  } catch {
    return false;
  }
  const identity = client?.internal?.agentRuntimeIdentity;
  const validate = context.validateAgentRuntimeApprovalAuthority;
  // Production dispatch always supplies the validator. Lightweight direct-handler
  // contexts have no live authority owner and therefore no identity to invalidate.
  return !identity || !validate || validate(identity);
}

export function assertActiveAgentRuntimeAuthority(
  client: GatewayClient | null,
  context: Pick<GatewayRequestContext, "validateAgentRuntimeApprovalAuthority">,
  assertCallerCurrent?: () => void,
): void {
  if (!hasActiveAgentRuntimeAuthority(client, context, assertCallerCurrent)) {
    throw new TypeError("agent runtime authority is no longer active");
  }
}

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
