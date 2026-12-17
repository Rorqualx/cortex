import { sanitizeForLog } from "../../../packages/terminal-core/src/ansi.js";
import {
  classifyOAuthRefreshFailure,
  classifyOAuthRefreshFailureError,
} from "../../agents/auth-profiles/oauth-refresh-failure.js";
import {
  isCompactionFailureError,
  isLikelyContextOverflowError,
  isTransientHttpError,
} from "../../agents/embedded-agent-helpers.js";
import { findCliTimeoutError, isFailoverError } from "../../agents/failover-error.js";
import { isCliPartialOutputRejected } from "../../agents/failover/error.js";
import { resolveReplyFailoverFacts } from "../../agents/failover/request-error-facts.js";
import { GENERIC_EXTERNAL_RUN_FAILURE_TEXT, renderControlUiAgentFailureCopy, renderFailoverCodeUserCopy } from "../../agents/failover/user-copy.js";
import { HEARTBEAT_EXTERNAL_RUN_FAILURE_TEXT } from "./agent-runner-failure-copy.js";
import { isAgentHarnessPreflightError } from "../../agents/harness/errors.js";
import { LiveSessionModelSwitchError } from "../../agents/live-model-switch-error.js";
import { resolveReplyExpectation } from "../../agents/reply-completion.js";
import { logVerbose } from "../../globals.js";
import { sleepWithAbort } from "../../infra/backoff.js";
import { formatErrorMessage, readErrorName } from "../../infra/errors.js";
import { CommandLaneClearedError, GatewayDrainingError } from "../../process/command-queue.js";
import { defaultRuntime } from "../../runtime.js";
import { markReplyPayloadForSourceSuppressionDelivery } from "../reply-payload.js";
import { SILENT_REPLY_TOKEN } from "../tokens.js";
import type { ReplyPayload } from "../types.js";
import { createAgentLifecycleTerminalBackstop } from "./agent-lifecycle-terminal.js";
import { buildContextOverflowRecoveryText } from "./agent-runner-context-recovery.js";
import type { AgentTurnInternalResult, AgentTurnParams } from "./agent-runner-execution.types.js";
import {
  buildAuthProfileFailoverFailureText,
  buildExternalRunFailureReply,
  isNonDirectConversationContext,
  isVerboseFailureDetailEnabled,
  markAgentRunFailureReplyPayload,
  resolveAgentRunFailureText,
  resolveReplyFailureSummary,
} from "./agent-runner-failure-reply.js";
import type { AgentFallbackCycleState } from "./agent-runner-fallback-cycle.types.js";
import type { AgentTurnTimingTracker } from "./agent-runner-turn-timing.js";
import {
  buildRestartLifecycleReplyText,
  resolveReplyOperationAbortReason,
  resolveReplyOperationTerminationFields,
  resolveRestartLifecycleError,
} from "./reply-operation-abort.js";
import { hasReplyOperationExecutionStarted } from "./reply-run-registry.state.js";

export const MAX_LIVE_SWITCH_RETRIES = 2;
const TRANSIENT_HTTP_RETRY_DELAY_MS = 2_500;
// Overload recovery stays inside one turn: bounded backoff absorbs short provider incidents,
// while the delayed notice prevents a long silent wait without becoming assistant content.
// This whole-turn bound multiplies the 32..160 per-run budget in
// agents/embedded-agent-runner/run/helpers.ts; keep their product test aligned.
const MAX_OVERLOAD_RETRIES = 10;
const OVERLOAD_RETRY_BASE_DELAY_MS = 2_500;
const OVERLOAD_RETRY_MAX_DELAY_MS = 30_000;
const OVERLOAD_RETRY_NOTICE_AFTER_MS = 30_000;
const OVERLOAD_RETRY_NOTICE_DELIVERY_TIMEOUT_MS = 5_000;
const OVERLOAD_RETRY_NOTICE_TEXT =
  "The AI service is temporarily overloaded. I’m still retrying; this may take a few minutes.";

export type OverloadRetryState = {
  retryCount: number;
  turnStartedAtMs: number;
  unsafeToReplay: boolean;
  noticeSent: boolean;
  noticeTimer?: ReturnType<typeof setTimeout>;
  noticeDelivery?: Promise<void>;
  noticeAbortController?: AbortController;
  noticeAbortCleanup?: () => void;
  completed: boolean;
};

function stopOverloadRetryNotice(state: OverloadRetryState, reason: Error) {
  if (state.noticeTimer) {
    clearTimeout(state.noticeTimer);
    state.noticeTimer = undefined;
  }
  state.noticeAbortCleanup?.();
  state.noticeAbortCleanup = undefined;
  state.noticeAbortController?.abort(reason);
}

/** Prevents a full-turn replay or stale retry notice after observable work begins. */
export function markOverloadRetryUnsafeToReplay(state: OverloadRetryState): void {
  state.unsafeToReplay = true;
  stopOverloadRetryNotice(state, new Error("overload retry became unsafe to replay"));
}

/** Stops the turn-owned overload notice once no retry can still be running. */
export async function cancelOverloadRetryNotice(state: OverloadRetryState): Promise<void> {
  state.completed = true;
  stopOverloadRetryNotice(state, new Error("overload retry finished"));
  await state.noticeDelivery;
}

type ErrorAction =
  | { kind: "retry"; liveModelSwitchError?: LiveSessionModelSwitchError }
  | Extract<AgentTurnInternalResult, { kind: "final" | "aborted" }>;

// The old SQLite session-write lease was removed upstream in favor of an
// in-process transcript writer-claim fence (see transcript-write-context.ts);
// a replaced/rebound claim now throws SessionTranscriptWriterClaimReboundError
// instead of the old lease-lost lock error, so restart recovery keys off that
// error name instead of isSessionWriteLockLeaseLostError.
function isSessionLeaseLoss(error: unknown): boolean {
  const pending = [error];
  const seen = new Set<unknown>();
  for (const candidate of pending) {
    if (!candidate || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    if (readErrorName(candidate) === "SessionTranscriptWriterClaimReboundError") {
      return true;
    }
    // Walk cause AND the wrapper shapes failover errors use (.reason/.error), so a
    // rebound error nested under any of them is still classified as a lease loss —
    // keep in lockstep with hasSessionTranscriptWriterClaimRebound in failover-error.
    if (candidate instanceof Error && "cause" in candidate && candidate.cause !== undefined) {
      pending.push(candidate.cause);
    }
    if (typeof candidate === "object" && candidate !== null) {
      const wrapper = candidate as { reason?: unknown; error?: unknown };
      if (wrapper.reason !== undefined) {
        pending.push(wrapper.reason);
      }
      if (wrapper.error !== undefined) {
        pending.push(wrapper.error);
      }
    }
  }
  return false;
}

export async function handleAgentExecutionError(params: {
  turn: AgentTurnParams;
  error: unknown;
  runtimeConfig: AgentTurnParams["followupRun"]["run"]["config"];
  runId: string;
  state: AgentFallbackCycleState;
  liveModelSwitchRetries: number;
  shouldSurfaceToControlUi: boolean;
  timing: AgentTurnTimingTracker;
  overloadRetryState: OverloadRetryState;
  consumeTransientHttpRetry: () => boolean;
  resolveVisibleReplyDelivery: () => Promise<boolean>;
  modelPatch: { fail: (error: unknown) => Promise<void> };
}): Promise<ErrorAction> {
  const turn = params.turn;
  const err = params.error;
  const useHeartbeatFailureCopy = turn.opts?.useHeartbeatFailureCopy;
  // A failed candidate leaves its backstop pending; settlement takes it before later work.
  // This keeps session-override failures from being mislabeled as model failures.
  const postCompactionModelFailure =
    params.state.postCompactionModelAttempted && params.state.pendingLifecycleTerminal
      ? true
      : undefined;
  const takePendingLifecycleTerminal = () => {
    const terminal =
      params.state.pendingLifecycleTerminal?.backstop ??
      createAgentLifecycleTerminalBackstop({
        runId: params.runId,
        sessionKey: turn.sessionKey,
        startedAt: params.overloadRetryState.turnStartedAtMs,
        getLifecycleGeneration: () => params.state.lifecycleGeneration,
        resolveTerminationFields: (error) =>
          resolveReplyOperationTerminationFields(
            error,
            turn.replyOperation?.abortSignal ?? turn.opts?.abortSignal,
            turn.replyOperation,
          ),
      });
    params.state.pendingLifecycleTerminal = undefined;
    return terminal;
  };
  const settleFailure = async (
    payload: ReplyPayload & { text: string },
    isGenericRunnerFailure = false,
  ): Promise<Extract<AgentTurnInternalResult, { kind: "final" }>> => {
    takePendingLifecycleTerminal().emit("error", err);
    turn.replyOperation?.fail("run_failed", err);
    await params.modelPatch.fail(err);
    const replyExpectation = resolveReplyExpectation(turn.followupRun.run);
    payload.text = resolveAgentRunFailureText({
      text: payload.text,
      replyExpectation,
      isGenericRunnerFailure,
      visibleReplyDelivered:
        replyExpectation === "optional" && isGenericRunnerFailure
          ? await params.resolveVisibleReplyDelivery()
          : false,
    });
    return {
      kind: "final",
      payload: markAgentRunFailureReplyPayload(payload),
      postCompactionModelFailure,
    };
  };
  const resolveReplyOperationAbortAction = (abortError: unknown): ErrorAction | undefined => {
    const reason = resolveReplyOperationAbortReason(
      turn.replyOperation,
      abortError,
      turn.replyOperation?.abortSignal ?? turn.opts?.abortSignal,
    );
    if (!reason) {
      return undefined;
    }
    if (reason === "restart") {
      // Backend-owned drain aborts must retain reply recovery custody through cleanup.
      turn.replyOperation?.abortForRestart();
    }
    if (isCliPartialOutputRejected(abortError)) {
      turn.replyOperation?.fail("run_failed", abortError);
    }
    // Preserve signal-owned timeout attribution; only normalized restart/supersession need metadata.
    const terminalMetadata = {
      ...(reason === "user" ? {} : { aborted: true, stopReason: reason }),
      ...(turn.replyOperation && !hasReplyOperationExecutionStarted(turn.replyOperation)
        ? { executionStarted: false, providerStarted: false }
        : {}),
    };
    takePendingLifecycleTerminal().emit(
      reason === "restart" ? "end" : "error",
      abortError,
      terminalMetadata,
    );
    return { kind: "aborted", reason };
  };
  const waitForRetryBackoff = async (delayMs: number, abortSignal?: AbortSignal) => {
    try {
      await sleepWithAbort(delayMs, abortSignal);
    } catch (error) {
      const abortAction = resolveReplyOperationAbortAction(error);
      if (!abortAction) {
        throw error;
      }
      return abortAction;
    }
    return undefined;
  };
  const finalFailure = (text: string) => ({
    kind: "final" as const,
    payload: markAgentRunFailureReplyPayload({ text }),
  });
  const replyOperationAbortAction = resolveReplyOperationAbortAction(err);
  if (replyOperationAbortAction) {
    return replyOperationAbortAction;
  }
  if (err instanceof LiveSessionModelSwitchError) {
    if (params.liveModelSwitchRetries <= MAX_LIVE_SWITCH_RETRIES) {
      params.state.pendingLifecycleTerminal = undefined;
      return { kind: "retry", liveModelSwitchError: err };
    }
    defaultRuntime.error(
      `Live model switch failed after ${MAX_LIVE_SWITCH_RETRIES} retries ` +
        `(${sanitizeForLog(err.provider)}/${sanitizeForLog(err.model)}). The requested model may be unavailable.`,
    );
    takePendingLifecycleTerminal().emit("error", err);
    const switchErrorText = params.shouldSurfaceToControlUi
      ? "⚠️ Couldn't switch models. Choose another model in the Control UI, then try again."
      : isVerboseFailureDetailEnabled(turn.resolvedVerboseLevel)
        ? "⚠️ Agent failed before reply: model switch could not be completed. " +
          "The requested model may be temporarily unavailable. Please try again shortly."
        : "⚠️ Model switch could not be completed. The requested model may be temporarily unavailable. Please try again shortly.";
    turn.replyOperation?.fail("run_failed", err);
    await params.modelPatch.fail(err);
    return finalFailure(switchErrorText);
  }
  const message = formatErrorMessage(err);
  params.timing.logIfSlow({
    runId: params.runId,
    sessionId: turn.followupRun.run.sessionId,
    sessionKey: turn.sessionKey,
    outcome: "error",
    error: message,
  });
  // The exhausted preflight is deliberate, even if its diagnostic cause looks
  // like HTTP/overload. Settle delivery and normal diagnostic policy without replay.
  if (isAgentHarnessPreflightError(err)) {
    const externalReply = buildExternalRunFailureReply(
      { message, error: err },
      {
        includeDetails: isVerboseFailureDetailEnabled(turn.resolvedVerboseLevel),
        isHeartbeat: turn.isHeartbeat,
        useHeartbeatFailureCopy,
      },
    );
    const text =
      params.shouldSurfaceToControlUi && err.userMessage === undefined
        ? renderControlUiAgentFailureCopy()
        : externalReply.text;
    return await settleFailure({ text }, externalReply.isGenericRunnerFailure);
  }
  const failoverFacts = resolveReplyFailoverFacts(err, message);
  const failureSummary = resolveReplyFailureSummary({
    error: err,
    message,
    reason: failoverFacts.reason,
    attempts: isFailoverError(err) ? err.attempts : undefined,
  });
  const failoverReason = failoverFacts.reason;
  const isBilling = failureSummary?.kind === "billing";
  const isOverloaded = failureSummary?.kind === "overloaded";
  const isContextOverflow =
    !isBilling && (failoverReason === "context_overflow" || isLikelyContextOverflowError(message));
  const isCompactionFailure = !isBilling && isCompactionFailureError(message);
  const oauthRefreshFailure =
    classifyOAuthRefreshFailureError(err) ?? classifyOAuthRefreshFailure(message);
  const hasAuthProfileFailoverFailure = buildAuthProfileFailoverFailureText(err) !== null;
  const providerRequestError =
    !isBilling &&
    !oauthRefreshFailure &&
    !hasAuthProfileFailoverFailure &&
    !params.shouldSurfaceToControlUi
      ? failoverFacts.providerRequestError
      : undefined;
  const isTransientHttp =
    isTransientHttpError(message) ||
    (isFailoverError(err) && (err.reason === "timeout" || err.reason === "server_error"));

  // Upstream moved the generic reply-operation abort check earlier (before
  // live-switch/failover classification). The fork's lease-loss restart-recovery
  // block stays HERE by design: it must run after the failover/transient
  // classification so a lease loss wrapped in a failover error still reaches it,
  // and before restart-lifecycle handling.
  if (isSessionLeaseLoss(err) && (await turn.isRestartRecoveryArmed?.()) === true) {
    // The replacement owns recovery only after the latest SQLite row confirms
    // the active claim or its terminal marker. The old owner then exits silently.
    turn.replyOperation?.abortForRestart();
    takePendingLifecycleTerminal()?.emit("end", err);
    return { kind: "final", payload: { text: SILENT_REPLY_TOKEN } };
  }
  const restartLifecycleError = resolveRestartLifecycleError(err);
  if (
    restartLifecycleError instanceof GatewayDrainingError ||
    restartLifecycleError instanceof CommandLaneClearedError
  ) {
    takePendingLifecycleTerminal().emit("error", restartLifecycleError);
    turn.replyOperation?.fail(
      restartLifecycleError instanceof GatewayDrainingError
        ? "gateway_draining"
        : "command_lane_cleared",
      restartLifecycleError,
    );
    return finalFailure(buildRestartLifecycleReplyText());
  }
  if (isCompactionFailure) {
    takePendingLifecycleTerminal().emit("error", err);
    defaultRuntime.error(
      `Auto-compaction failed (${message}). Preserving existing session mapping for ${turn.sessionKey ?? turn.followupRun.run.sessionId}.`,
    );
    turn.replyOperation?.fail("run_failed", err);
    return finalFailure(
      buildContextOverflowRecoveryText({
        cfg: params.runtimeConfig,
        agentId: turn.followupRun.run.agentId,
        primaryProvider: turn.followupRun.run.provider,
        primaryModel: turn.followupRun.run.model,
        runtimeProvider: params.state.attemptedRuntimeProvider,
        runtimeModel: params.state.attemptedRuntimeModel,
        activeSessionEntry: turn.getActiveSessionEntry(),
      }),
    );
  }
  // The CLI boundary records this fact even when phase callbacks do not arrive.
  // Replaying an observed turn may duplicate already-started side effects.
  if (findCliTimeoutError(err)?.cliTimeout.observedActivity === true) {
    markOverloadRetryUnsafeToReplay(params.overloadRetryState);
  }
  if (
    isOverloaded &&
    !params.overloadRetryState.unsafeToReplay &&
    params.overloadRetryState.retryCount < MAX_OVERLOAD_RETRIES
  ) {
    params.overloadRetryState.retryCount += 1;
    const retryCount = params.overloadRetryState.retryCount;
    const retryDelayMs = Math.min(
      OVERLOAD_RETRY_BASE_DELAY_MS * 2 ** (retryCount - 1),
      OVERLOAD_RETRY_MAX_DELAY_MS,
    );
    const retryAbortSignal = turn.replyOperation?.abortSignal ?? turn.opts?.abortSignal;
    const scheduleRetryNotice = () => {
      if (
        params.overloadRetryState.noticeSent ||
        params.overloadRetryState.noticeTimer ||
        params.overloadRetryState.completed ||
        retryAbortSignal?.aborted ||
        turn.isHeartbeat ||
        !turn.opts?.onBlockReply
      ) {
        return;
      }
      const deliver = turn.opts.onBlockReply;
      if (!deliver) {
        return;
      }
      const sendRetryNotice = () => {
        params.overloadRetryState.noticeTimer = undefined;
        if (
          params.overloadRetryState.noticeSent ||
          params.overloadRetryState.completed ||
          params.overloadRetryState.unsafeToReplay ||
          retryAbortSignal?.aborted
        ) {
          return;
        }
        params.overloadRetryState.noticeSent = true;
        turn.replyOperation?.recordActivity();
        const currentMessageId = turn.sessionCtx.MessageSidFull ?? turn.sessionCtx.MessageSid;
        const noticePayload = markReplyPayloadForSourceSuppressionDelivery(
          turn.applyReplyToMode({
            text: OVERLOAD_RETRY_NOTICE_TEXT,
            ...(currentMessageId ? { replyToId: currentMessageId } : {}),
            replyToCurrent: true,
            isStatusNotice: true,
          }),
        );
        const deliveryAbortController = new AbortController();
        params.overloadRetryState.noticeAbortController = deliveryAbortController;
        let deliveryTimeout: ReturnType<typeof setTimeout> | undefined;
        const deliveryAborted = new Promise<void>((resolve) => {
          deliveryAbortController.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        const deliveryTimedOut = new Promise<void>((resolve) => {
          deliveryTimeout = setTimeout(() => {
            deliveryAbortController.abort(new Error("overload retry notice delivery timed out"));
            resolve();
          }, OVERLOAD_RETRY_NOTICE_DELIVERY_TIMEOUT_MS);
        });
        const deliveryAttempt = Promise.resolve()
          .then(async () => {
            if (params.overloadRetryState.completed || deliveryAbortController.signal.aborted) {
              return;
            }
            await deliver(noticePayload, {
              abortSignal: deliveryAbortController.signal,
              timeoutMs: OVERLOAD_RETRY_NOTICE_DELIVERY_TIMEOUT_MS,
            });
          })
          .catch((noticeError: unknown) => {
            logVerbose(`overload retry notice delivery failed (non-fatal): ${String(noticeError)}`);
          });
        params.overloadRetryState.noticeDelivery = Promise.race([
          deliveryAttempt,
          deliveryAborted,
          deliveryTimedOut,
        ]).finally(() => {
          if (deliveryTimeout) {
            clearTimeout(deliveryTimeout);
          }
          if (params.overloadRetryState.noticeAbortController === deliveryAbortController) {
            params.overloadRetryState.noticeAbortController = undefined;
          }
        });
      };
      const noticeDelayMs = Math.max(
        0,
        OVERLOAD_RETRY_NOTICE_AFTER_MS - (Date.now() - params.overloadRetryState.turnStartedAtMs),
      );
      if (retryAbortSignal) {
        const abortNotice = () => {
          if (params.overloadRetryState.noticeTimer) {
            clearTimeout(params.overloadRetryState.noticeTimer);
            params.overloadRetryState.noticeTimer = undefined;
          }
          params.overloadRetryState.noticeAbortController?.abort(
            retryAbortSignal.reason ?? new Error("overload retry aborted"),
          );
        };
        retryAbortSignal.addEventListener("abort", abortNotice, { once: true });
        params.overloadRetryState.noticeAbortCleanup = () => {
          retryAbortSignal.removeEventListener("abort", abortNotice);
        };
      }
      if (noticeDelayMs === 0) {
        sendRetryNotice();
        return;
      }
      params.overloadRetryState.noticeTimer = setTimeout(() => {
        sendRetryNotice();
      }, noticeDelayMs);
    };
    scheduleRetryNotice();
    turn.replyOperation?.recordActivity();
    defaultRuntime.error(
      `Overloaded provider before reply (${sanitizeForLog(message)}). ` +
        `Retrying ${retryCount}/${MAX_OVERLOAD_RETRIES} in ${retryDelayMs}ms.`,
    );
    const abortAction = await waitForRetryBackoff(retryDelayMs, retryAbortSignal);
    if (abortAction) {
      return abortAction;
    }
    params.state.pendingLifecycleTerminal = undefined;
    turn.replyOperation?.recordActivity();
    return { kind: "retry" };
  }
  if (
    isTransientHttp &&
    (!providerRequestError || providerRequestError.allowTransientHttpRetry) &&
    !params.overloadRetryState.unsafeToReplay &&
    params.consumeTransientHttpRetry()
  ) {
    params.state.pendingLifecycleTerminal = undefined;
    defaultRuntime.error(
      `Transient HTTP provider error before reply (${message}). Retrying once in ${TRANSIENT_HTTP_RETRY_DELAY_MS}ms.`,
    );
    const retryAbortSignal = turn.replyOperation?.abortSignal ?? turn.opts?.abortSignal;
    const abortAction = await waitForRetryBackoff(TRANSIENT_HTTP_RETRY_DELAY_MS, retryAbortSignal);
    if (abortAction) {
      return abortAction;
    }
    return { kind: "retry" };
  }
  if (providerRequestError) {
    return await settleFailure({
      // Curated facet copy beats the generic classified summary; see
      // buildExternalRunFailureReply for the same priority.
      text: providerRequestError.userMessage,
    });
  }
  defaultRuntime.error(`Embedded agent failed before reply: ${message}`);
  const externalRunFailureCandidate =
    !failureSummary && !isContextOverflow
      ? buildExternalRunFailureReply(
          { message, error: err },
          {
            includeAuthProfileId: !isNonDirectConversationContext(turn.sessionCtx),
            includeDetails: isVerboseFailureDetailEnabled(turn.resolvedVerboseLevel),
            isHeartbeat: turn.isHeartbeat,
            useHeartbeatFailureCopy,
            replayPrevented: params.overloadRetryState.unsafeToReplay,
            failoverFacts,
          },
        )
      : undefined;
  const externalRunFailureReply =
    !params.shouldSurfaceToControlUi ||
    externalRunFailureCandidate?.isGenericRunnerFailure === false ||
    externalRunFailureCandidate?.presentation ||
    renderFailoverCodeUserCopy(failoverFacts.code)
      ? externalRunFailureCandidate
      : undefined;
  const fallbackText =
    failureSummary?.text ??
    (isContextOverflow
      ? "⚠️ Context overflow — prompt too large for this model. Try a shorter message or a larger-context model."
      : (externalRunFailureReply?.text ??
        (params.shouldSurfaceToControlUi
          ? renderControlUiAgentFailureCopy()
          : (useHeartbeatFailureCopy ?? turn.isHeartbeat)
            ? HEARTBEAT_EXTERNAL_RUN_FAILURE_TEXT
            : GENERIC_EXTERNAL_RUN_FAILURE_TEXT)));
  return await settleFailure(
    {
      text: fallbackText,
      ...(externalRunFailureReply?.presentation
        ? { presentation: externalRunFailureReply.presentation }
        : {}),
    },
    !failureSummary &&
      !isContextOverflow &&
      (externalRunFailureCandidate?.isGenericRunnerFailure ?? !turn.isHeartbeat),
  );
}
