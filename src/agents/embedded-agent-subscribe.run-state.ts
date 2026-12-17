import type { AgentRunTimeoutPhase } from "@openclaw/normalization-core/agent-run-terminal-outcome";
import type { InlineCodeState } from "../../packages/markdown-core/src/code-spans.js";
import type { FenceScanState } from "../../packages/markdown-core/src/fences.js";
import type { ReplyMediaAttachment } from "../auto-reply/reply-payload.js";
import type { ReplyDirectiveParseResult } from "../auto-reply/reply/reply-directives.js";
import type { ReasoningLevel } from "../auto-reply/thinking.js";
import type { AgentItemEventData } from "../infra/agent-activity-events.js";
import type { AssistantHistoryMessage } from "../llm/types.js";
import type { AcceptedSessionSpawn } from "./accepted-session-spawn.js";
import type { LiveEditDiffProgressState } from "./embedded-agent-live-edit-diff.js";
import type {
  MessagingToolSend,
  MessagingToolSourceReplyPayload,
} from "./embedded-agent-messaging.types.js";
import type { BlockReplyPayload } from "./embedded-agent-payloads.js";
import { createEmbeddedRunReplayState } from "./embedded-agent-runner/replay-state.js";
import type { EmbeddedRunAttemptResult } from "./embedded-agent-runner/run/types.js";
import type { EmbeddedRunLivenessState } from "./embedded-agent-runner/types.js";
import type { SubscribeEmbeddedAgentSessionParams } from "./embedded-agent-subscribe.types.js";
import {
  createAssistantStreamBlockState,
  createThinkingTagStreamState,
  type createAssistantVisibleStreamText,
} from "./embedded-agent-utils.js";
import { collectAgentInternalEventMedia } from "./internal-events.js";
import type { McpConnectAction } from "./mcp-connect-action.js";
import type { McpAppChannelView } from "./mcp-ui-resource.js";
import type { ReplyDeliveryState } from "./reply-completion.js";
import { ToolActivityPresentation } from "./tool-activity-presentation.js";
import type { ToolErrorSummary } from "./tool-error-summary.js";

export function createEmbeddedAgentSubscribeState(
  params: Pick<
    SubscribeEmbeddedAgentSessionParams,
    | "reasoningMode"
    | "thinkingLevel"
    | "internalEvents"
    | "blockReplyBreak"
    | "onBlockReply"
    | "streamReasoningInNonStreamModes"
    | "onReasoningStream"
    | "onBeforeTerminalDelivery"
    | "deferTerminalDelivery"
    | "initialReplayState"
  >,
): EmbeddedAgentSubscribeState {
  const reasoningMode = params.reasoningMode ?? "off";
  const canShowReasoning = params.thinkingLevel !== "off";
  const initialPendingToolMedia = collectAgentInternalEventMedia(params.internalEvents);
  return {
    assistantTexts: [],
    answerSegments: [],
    toolMetas: [],
    acceptedSessionSpawns: [],
    toolMetaById: new Map(),
    toolSummaryById: new Set(),
    liveEditDiffStateById: new Map(),
    itemActiveIds: new Set(),
    itemStartedCount: 0,
    itemCompletedCount: 0,
    assistantTurnCount: 0,
    lastToolError: undefined,
    lastToolRecovery: undefined,
    blockReplyBreak: params.blockReplyBreak ?? "text_end",
    reasoningMode,
    includeReasoning: reasoningMode === "on" && canShowReasoning,
    shouldEmitPartialReplies: !(reasoningMode === "on" && !params.onBlockReply),
    streamReasoning:
      (params.streamReasoningInNonStreamModes === true
        ? reasoningMode !== "on"
        : reasoningMode === "stream") &&
      canShowReasoning &&
      typeof params.onReasoningStream === "function",
    deltaBuffer: "",
    streamBlockText: "",
    streamBlockOffset: 0,
    streamBlockFinal: false,
    blockReplyScopeStart: undefined,
    thinkingTagStream: createThinkingTagStreamState(),
    pendingAssistantUsage: undefined,
    assistantUsageCommitted: false,
    retryUsage: undefined,
    blockBuffer: "",
    // Track if a streamed chunk opened a <think> block (stateful across chunks).
    blockState: createAssistantStreamBlockState(),
    partialBlockState: createAssistantStreamBlockState(),
    lastAssistantAudioDirectiveCount: 0,
    assistantStream: undefined,
    lastStreamedAssistant: undefined,
    lastStreamedAssistantCleaned: undefined,
    emittedAssistantUpdate: false,
    lastStreamedReasoning: undefined,
    lastBlockReplyText: undefined,
    lastDeliveredBlockReplyText: undefined,
    deferBlockReplyDelivery:
      typeof params.onBeforeTerminalDelivery === "function" &&
      params.deferTerminalDelivery !== false,
    deferredBlockReplies: [],
    toolExecutionSinceLastBlockReply: false,
    reasoningStreamOpen: false,
    assistantMessageIndex: 0,
    assistantMessageStartIndex: 0,
    lastAssistantStreamContentIndex: undefined,
    lastAssistantStreamItemId: undefined,
    lastAssistantTextMessageIndex: -1,
    lastAssistantTextContentIndex: undefined,
    lastAssistantTextItemId: undefined,
    lastAssistantTextNormalized: undefined,
    lastAssistantTextTrimmed: undefined,
    assistantTextBaseline: 0,
    suppressBlockChunks: false, // Avoid late chunk inserts after final text merge.
    lastReasoningSent: undefined,
    compactionInFlight: false,
    lastCompactionTokensAfter: undefined,
    pendingCompactionRetry: 0,
    unsubscribed: false,
    replayState: createEmbeddedRunReplayState(params.initialReplayState),
    livenessState: "working",
    hadDeterministicSideEffect: false,
    pendingEventChain: null,
    messagingToolSentTexts: [],
    messagingToolSentTextsNormalized: [],
    currentSourceMessagingToolSentTextsNormalized: [],
    currentSourceMessagingToolHeldPartial: undefined,
    messagingToolSentTargets: [],
    heartbeatToolResponse: undefined,
    messagingToolSentMediaUrls: [],
    messagingToolSourceReplyPayloads: [],
    messageToolOnlySourceReplyDelivered: false,
    pendingMessagingTexts: new Map(),
    pendingMessagingTargets: new Map(),
    sourceReplyDeliveryState: "missing",
    successfulCronAdds: 0,
    pendingMessagingMediaUrls: new Map(),
    pendingToolMediaUrls: initialPendingToolMedia.mediaUrls,
    pendingToolMediaAttachments: initialPendingToolMedia.attachments,
    pendingToolMediaTrustByUrl: initialPendingToolMedia.trustByUrl,
    toolAutoDeliveryMediaUrls: new Set(),
    pendingToolAudioAsVoice: false,
    pendingToolMediaDeliveryFailed: false,
    hasToolMediaBlockReply: false,
    visibleBlockReplyCount: 0,
    pendingAssistantReplyDirectives: undefined,
    deterministicApprovalPromptPending: false,
    deterministicApprovalPromptSent: false,
  };
}
