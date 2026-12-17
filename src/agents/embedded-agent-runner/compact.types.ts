import type { Model } from "openclaw/plugin-sdk/llm";
/**
 * Shared parameter and metric types for embedded-agent compaction.
 */
import type { ChatType } from "../../channels/chat-type.js";
import type { CliSessionBinding, SessionEntry } from "../../config/sessions.js";
import type { GroupToolPolicyConfig } from "../../config/types.tools.js";
import type { ContextEngine, ContextEngineRuntimeContext } from "../../context-engine/types.js";
import type { RuntimePluginToolGrant } from "../../plugins/runtime/tool-grant.js";
import type { InputProvenance } from "../../sessions/input-provenance.js";
import type { ExecToolDefaults } from "../bash-tools.exec-types.js";
import type { AgentRunSessionTarget } from "../run-session-target.types.js";
import type { ModelCallUrgency } from "../run-trigger.js";
import type { AgentRuntimeAuthPlan, AgentRuntimePlan } from "../runtime-plan/types.js";
import type { ScheduledToolPolicyContext } from "../scheduled-tool-policy.js";
import type { TrustedSubagentCompletionHandoff } from "../subagents/announce/subagent-announce-handoff.js";
import type { SessionSourceAssertion } from "../../config/sessions/session-source-authority.js";
import type { ReplyOperation, SessionControllerSourceAdapter } from "../../sessions/session-controller.contracts.js";
import type { AgentHarnessCompactionSourceAuthority } from "../harness/host-source-authority.js";
import type { CompactionRequestConstraints } from "../sessions/compaction/preparation.types.js";
import type { CompactionAppendPersistenceAsync } from "../sessions/session-compaction-persistence.js";
import type { AcceptedCompactionSuccessor } from "./compaction-successor.js";
import type { PreparedCompactionSession } from "./run/compaction-accounting-bridge.js";

export type CompactEmbeddedAgentSessionParams = Pick<
  import("./run/params.js").RunEmbeddedAgentParams,
  | "requireWorkspaceOnly"
  | "sessionTarget"
  | "sessionId"
  | "sessionKey"
  | "agentId"
  | "sandboxSessionKey"
  | "sandboxAgentId"
  | "messageChannel"
  | "messageProvider"
  | "clientCaps"
  | "pinnedWidgetAuthoring"
  | "chatType"
  | "agentAccountId"
  | "conversationRoutePeerId"
  | "conversationToolPolicy"
  | "currentChannelId"
  | "currentThreadTs"
  | "currentMessageId"
  | "authProfileId"
  | "authProfileIdSource"
  | "groupId"
  | "groupChannel"
  | "groupSpace"
  | "memberRoleIds"
  | "spawnedBy"
  | "inputProvenance"
  | "trustedInternalHandoff"
  | "toolsAllow"
  | "disableTools"
  | "runtimePluginToolGrant"
  | "scheduledToolPolicy"
  | "workspaceDir"
  | "bootstrapWorkspaceDir"
  | "cwd"
  | "permissionMode"
  | "sessionRoot"
  | "agentDir"
  | "config"
  | "toolOverrides"
  | "skillsSnapshot"
  | "senderIsOwner"
  | "provider"
  | "model"
  | "modelFallbacksOverride"
  | "contextTokenBudget"
  | "agentHarnessId"
  | "modelSelectionLocked"
  | "thinkLevel"
  | "reasoningLevel"
  | "bashElevated"
  | "lane"
  | "enqueue"
  | "extraSystemPrompt"
  | "sourceReplyDeliveryMode"
  | "ownerNumbers"
  | "abortSignal"
  | "allowGatewaySubagentBinding"
  | "oneShotCliRun"
> & {
  /** Explicit session owner captured before fallback agent resolution. */
  contextEngineAgentId?: string;
  runId?: string;
  sessionKey?: string;
  /** Storage-neutral transcript/session target. Defaults to sessionId/sessionKey/agentId. */
  sessionTarget?: AgentRunSessionTarget;
  /** Caller-resolved owner agent for global session aliases. */
  agentId?: string;
  /** Session key used only for runtime policy/sandbox resolution. Defaults to sessionKey. */
  sandboxSessionKey?: string;
  /** Owner captured with the sandbox policy before execution identity changes. */
  sandboxAgentId?: string;
  messageChannel?: string;
  messageProvider?: string;
  /** Capabilities declared by the gateway client that originated this run. */
  clientCaps?: string[];
  /** Dashboard authoring retained only within the admitted recovery run. */
  pinnedWidgetAuthoring?: boolean;
  chatType?: ChatType;
  agentAccountId?: string;
  /** Raw peer observed by the inbound routing owner, before identity linking. */
  conversationRoutePeerId?: string;
  currentChannelId?: string;
  currentThreadTs?: string;
  currentMessageId?: string | number;
  /** Host-resolved memory partition inherited from the compacted session. */
  memoryAudience?: import("../../plugins/memory-provider-types.js").MemoryAudience;
  /** Host-resolved sandbox fact paired with the compacted session authority. */
  memorySandboxed?: boolean;
  /** Trusted sender id from inbound context for scoped message-tool discovery. */
  senderId?: string;
  senderName?: string;
  senderUsername?: string;
  senderE164?: string;
  /** Host-resolved provider credential for native harness compaction. */
  resolvedApiKey?: string;
  /** Group id for channel-level tool policy resolution. */
  groupId?: string | null;
  /** Group channel label (e.g. #general) for channel-level tool policy resolution. */
  groupChannel?: string | null;
  /** Group space label (e.g. guild/team id) for channel-level tool policy resolution. */
  groupSpace?: string | null;
  memberRoleIds?: string[];
  conversationToolPolicy?: GroupToolPolicyConfig;
  /** Parent session key for subagent policy inheritance. */
  spawnedBy?: string | null;
  inputProvenance?: InputProvenance;
  /** Consumed in-process subagent-completion capability; never derived from public input. */
  trustedInternalHandoff?: TrustedSubagentCompletionHandoff;
  toolsAllow?: string[];
  disableTools?: boolean;
  runtimePluginToolGrant?: RuntimePluginToolGrant;
  scheduledToolPolicy?: ScheduledToolPolicyContext;
  /** Host-resolved ambient native-tool boundary for this compaction operation. */
  nativeToolSurface?: "unrestricted" | "host-isolated";
  sessionFile: string;
  /** Optional caller-observed live prompt tokens used for compaction diagnostics. */
  currentTokenCount?: number;
  /** Caller-resolved model/provider shape used by native harness compactors. */
  runtimeModel?: Model;
  /** Optional caller-resolved context engine for harness-owned compaction. */
  contextEngine?: ContextEngine;
  /** Optional caller-resolved runtime context for harness-owned context-engine compaction. */
  contextEngineRuntimeContext?: ContextEngineRuntimeContext;
  /** Resumable native CLI session targeted by an explicit manual compaction. */
  cliSessionId?: string;
  /** Complete persisted CLI binding targeted by an explicit manual compaction. */
  cliSessionBinding?: CliSessionBinding;
  /** Owning session facts required for placement and runtime preparation. */
  sessionEntry?: SessionEntry;
  /** OpenClaw-owned runtime policy prepared for this compaction path. */
  runtimePlan?: AgentRuntimePlan;
  /** Host-prepared route and credential selection for native harness compaction. */
  runtimeAuthPlan?: AgentRuntimeAuthPlan;
  execOverrides?: Pick<ExecToolDefaults, "host" | "mode" | "security" | "ask" | "node" | "nodeCwd">;
  customInstructions?: string;
  tokenBudget?: number;
  force?: boolean;
  /** Force compaction because the caller already determined this turn must compact before prompt submission. */
  forcePreflight?: boolean;
  /** Alias for forcePreflight used by preflight budget gates. */
  preflightRequired?: boolean;
  /** Diagnostic trigger that made preflight compaction mandatory. */
  preflightCompactionTrigger?: "tokens" | "transcript_bytes";
  trigger?: "budget" | "overflow" | "manual";
  /** Source-turn urgency survives replacing its trigger with a compaction reason. */
  modelCallUrgency?: ModelCallUrgency;
  /**
   * Preflight callers can allow native/current-session harness compaction but
   * move plugin-owned budget compaction onto background turn maintenance.
   */
  deferOwningContextEngineCompaction?: boolean;
  diagId?: string;
  attempt?: number;
  maxAttempts?: number;
  /** @internal Refreshes the host watchdog when delegated native compaction makes progress. */
  compactionTimeoutReset?: () => void;
  /** @internal Host watchdog ceiling (epoch ms); the summary request ends one window before it. */
  compactionDeadlineAt?: number;
  onCompactionHookMessages?: (payload: {
    phase: "before" | "after";
    messages: string[];
    sessionId: string;
    sessionKey: string;
  }) => void | Promise<void>;
  /** Allow runtime plugins for this compaction to late-bind the gateway subagent. */
  allowGatewaySubagentBinding?: boolean;
  /** Mark explicit one-shot local CLI runs so plugin tools can release resources promptly. */
  oneShotCliRun?: boolean;
  /** W3C trace context for distributed tracing correlation. */
  traceContext?: import("../../infra/agent-execution-events.js").W3CTraceContext;
};

export type CompactEmbeddedAgentSessionRuntimeParams = Omit<
  CompactEmbeddedAgentSessionParams,
  "sessionFile"
> & {
  /** Deprecated file-backed artifact target. Prefer sessionTarget for new callers. */
  sessionFile?: string;
};

// --- Ported from upstream (sandbox experiment) ---
export type QueuedCompactionHostOptions = CompactionRequestConstraints & {
  /** Exact in-band turn, never forwarded as plugin authority. */
  replyOperation?: ReplyOperation;
  sourceAuthority: AgentHarnessCompactionSourceAuthority;
  /** The connection that asked for this compaction; Stop authorizes other devices against it. */
  requester?: SessionControllerSourceAdapter["requester"];
  assertActive?: SessionSourceAssertion;
  preparedSession?: PreparedCompactionSession;
  withCompactionPersistenceAsync?: CompactionAppendPersistenceAsync;
  onCommitted?: (accepted: AcceptedCompactionSuccessor) => void;
  /** The transcript commit itself, on every path; a later Stop must not undo or relabel it. */
  onTranscriptCommitted?: () => void;
  onHostCompactionCommitted?: (commit: QueuedCompactionHostCommit) => Promise<void> | void;
};
