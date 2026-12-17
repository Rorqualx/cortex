import type { ErrorShape } from "../../../packages/gateway-protocol/src/index.js";
import type { ChatAbortControllerEntry, ChatAbortOps } from "../chat-abort.js";
import type { ChatAbortRequester } from "./chat-abort-authorization.js";
import type { abortControlledSubagents } from "./chat-abort-descendants.js";
import type { ChatAbortOrigin, ChatAbortSessionSnapshot } from "./chat-aborted-partial.js";
import type { GatewayRequestContext } from "./types.js";
import type { ChatAbortDiagnosticReason } from "../../agents/run-termination.js";
import type { SessionStopHookContext } from "../../sessions/session-controller.stop.js";
import type { SessionTarget } from "../../sessions/session-controller.lifecycle.js";
import type { SessionStopSource } from "../../sessions/session-controller.stop.js";

export type ChatSessionEmbeddedAbortOutcome = {
  capturedRunId?: string;
  controller?: ChatAbortControllerEntry;
  wasActive: boolean;
  aborted: boolean;
};

export type ChatAbortLifecycle = {
  onAuthorizedBeforeEmbeddedAbort?: () => boolean;
  onAuthorizedAfterQueuedAbort?: (embedded: ChatSessionEmbeddedAbortOutcome) => boolean;
  onDescendantsCancelled?: (
    result: NonNullable<Awaited<ReturnType<typeof abortControlledSubagents>>>,
  ) => void;
  excludeRunIds?: ReadonlySet<string>;
  cascadeDescendants?: true;
  yieldedRequesterRunId?: string;
  hookContext?: SessionStopHookContext;

  keepQueued?: true;

  /** Internal composition may advance only after this exact run was cancelled. */
  onExactRunAborted?: (runId: string) => void;
};

export type ChatSessionAbortParams = {
  context: GatewayRequestContext;
  ops: ChatAbortOps;
  sessionKey: string;
  sessionKeyAliases?: string[];
  agentId?: string;
  sessionId?: string;
  runId?: string;
  /** Supplied only by narrow admission, from its original materialized target. */
  requiredSessionId?: string;
  session?: ChatAbortSessionSnapshot;
  defaultAgentId?: string;
  abortOrigin: ChatAbortOrigin;
  stopReason?: string;
  requester: ChatAbortRequester;
  assertCurrent?: () => void;
  /** Prepare persisted request facts immediately before the synchronous cancellation effects. */
  beforeAbort?: () => Promise<void>;
  /**
   * Session Stop owners also stop admitted or embedded controller-less producers
   * and record their cancellation. They must supply their live authority as assertCurrent.
   */
  stopEmbeddedRun?: true;
  preserveSideRuns?: boolean;
  cascadeDescendants?: true;
  /** Exact lifecycle owners may include hidden and side runs for this one session. */
  includeProtectedRuns?: boolean;
  /** Captures exact registrations before cancellation can remove them. */
  onControllerTargets?: (
    targets: Array<{ runId: string; entry: ChatAbortControllerEntry }>,
  ) => void;
  /** Clear lifecycle queues before signaling the embedded producer. */
  onAuthorizedBeforeEmbeddedAbort?: () => boolean;
  /** Internal session-wide cleanup consumes the shared producer's Stop outcome. */
  onAuthorizedAfterQueuedAbort?: (embedded: ChatSessionEmbeddedAbortOutcome) => boolean;
  /** Runs after authorized synchronous abort, before terminal/partial persistence can yield. */
  onCancellationStarted?: () => void;
  diagnosticReason: ChatAbortDiagnosticReason;
  /**
   * Explicit user Stop: announce the stopped runs through `notifySessionRunStopped`, and
   * cancel each stopped run's descendants when no whole-session cascade runs.
   */
  announceRunStopped?: true;

  controllerTargets?: readonly SessionTarget[];

  hookContext?: SessionStopHookContext;

  /** Key-only sessions.abort without clearQueued: Stop ends the turn and waiting inputs run next. */
  keepQueued?: true;

  stopSource: SessionStopSource;

  /** Current session lifecycle owner; reporting only, never descendant selection. */
  yieldedRequesterRunId?: string;
};

export type ChatSessionAbortResult = {
  aborted: boolean;
  runIds: string[];
  unauthorized: boolean;
  error?: ErrorShape;
  warning?: string;
  descendants?: Awaited<ReturnType<typeof abortControlledSubagents>>;
};
