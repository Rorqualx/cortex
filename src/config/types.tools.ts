import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import type { z } from "zod";
import type { DoomLoopGuardConfig } from "../agents/doom-loop-guard.types.js";
import type { SafeBinProfileFixture } from "../infra/exec-safe-bin-policy.js";
import type { AgentElevatedAllowFromConfig } from "./types.base.js";
import type { ConfiguredProviderRequest } from "./types.provider-request.js";
import type {
  AgentEntrySchema,
  ToolsSchema,
  ToolPolicySchema,
} from "./zod-schema.agent-runtime.js";
type SchemaAgentToolsConfig = NonNullable<z.input<typeof AgentEntrySchema>["tools"]>;
type SchemaToolsConfig = NonNullable<z.input<typeof ToolsSchema>>;
type ParsedToolsConfig = NonNullable<z.output<typeof ToolsSchema>>;
type SchemaMediaConfig = NonNullable<SchemaToolsConfig["media"]>;
type SchemaAudioConfig = NonNullable<SchemaMediaConfig["audio"]>;

export type { MemorySearchConfig } from "./types.memory.js";

export type MediaUnderstandingScopeConfig = NonNullable<SchemaAudioConfig["scope"]>;

export type MediaUnderstandingCapability = "image" | "audio" | "video";

export type MediaUnderstandingAttachmentsConfig = NonNullable<SchemaAudioConfig["attachments"]>;

export type MediaUnderstandingModelConfig = Omit<
  NonNullable<NonNullable<SchemaMediaConfig["models"]>[number]>,
  "request"
> & { request?: ConfiguredProviderRequest };

export type MediaUnderstandingConfig = Omit<SchemaAudioConfig, "scope" | "request"> & {
  scope?: MediaUnderstandingScopeConfig;
  request?: ConfiguredProviderRequest;
  models?: MediaUnderstandingModelConfig[];
};

export type MediaUnderstandingCapabilityConfig = Omit<MediaUnderstandingConfig, "models">;

export type LinkModelConfig = NonNullable<
  NonNullable<NonNullable<SchemaToolsConfig["links"]>["models"]>[number]
>;

export type LinkToolsConfig = Omit<NonNullable<SchemaToolsConfig["links"]>, "scope"> & {
  scope?: MediaUnderstandingScopeConfig;
};

export type MediaToolsConfig = {
  models?: MediaUnderstandingModelConfig[];
  concurrency?: number;
  asyncCompletion?: {
    /**
     * Deprecated compatibility flag. Async media generation completions stay
     * requester-session mediated so source delivery policy remains agent-owned.
     */
    directSend?: boolean;
  };
  image?: MediaUnderstandingCapabilityConfig;
  audio?: MediaUnderstandingCapabilityConfig;
  video?: MediaUnderstandingCapabilityConfig;
};

export type ToolProfileId = NonNullable<SchemaToolsConfig["profile"]>;

export type ToolLoopDetectionDetectorConfig = {
  /** Enable warning/blocking for repeated identical calls to the same tool/params. */
  genericRepeat?: boolean;
  /** Enable warning/blocking for known no-progress polling loops. */
  knownPollNoProgress?: boolean;
  /** Enable warning/blocking for no-progress ping-pong alternating patterns. */
  pingPong?: boolean;
};

export type ToolLoopPostCompactionGuardConfig = {
  /** How many attempts post-compaction the guard remains armed (default: 3). */
  windowSize?: number;
};

export type ToolLoopDetectionConfig = {
  /** Enable tool-loop protection (default: false). */
  enabled?: boolean;
  /** Maximum tool call history entries retained for loop detection (default: 30). */
  historySize?: number;
  /** Warning threshold before a warning-only loop classification (default: 10). */
  warningThreshold?: number;
  /** Block repeated calls to the same unavailable tool after this many misses (default: 10). */
  unknownToolThreshold?: number;
  /** Critical threshold for blocking repetitive loops (default: 20). */
  criticalThreshold?: number;
  /** Global no-progress breaker threshold (default: 30). */
  globalCircuitBreakerThreshold?: number;
  /** Detector toggles. */
  detectors?: ToolLoopDetectionDetectorConfig;
  /** Post-compaction loop guard: aborts when the agent repeats the same (tool, args, result) immediately after auto-compaction-retry. */
  postCompactionGuard?: ToolLoopPostCompactionGuardConfig;
  /** Doom loop guard: aborts when consecutive LLM/tool/network failures reach threshold. */
  doomLoopGuard?: DoomLoopGuardConfig;
};

export type ToolSearchConfig = NonNullable<SchemaToolsConfig["toolSearch"]>;
export type ToolSearchSelector = NonNullable<Exclude<ToolSearchConfig, boolean>["include"]>[number];

export type CodeModeConfig = NonNullable<SchemaToolsConfig["codeMode"]>;

export type ToolAllowDenyPolicyConfig = NonNullable<z.input<typeof ToolPolicySchema>>;

export type ToolPolicyConfig = ToolAllowDenyPolicyConfig & {
  profile?: ToolProfileId;
  exec?: { mode?: ExecToolConfig["mode"] };
};

export type GroupToolPolicyConfig = ToolAllowDenyPolicyConfig;

export const TOOLS_BY_SENDER_KEY_TYPES = ["channel", "id", "e164", "username", "name"] as const;
export type ToolsBySenderKeyType = (typeof TOOLS_BY_SENDER_KEY_TYPES)[number];

export function parseToolsBySenderTypedKey(
  rawKey: string,
): { type: ToolsBySenderKeyType; value: string } | undefined {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    return undefined;
  }
  const lowered = normalizeLowercaseStringOrEmpty(trimmed);
  for (const type of TOOLS_BY_SENDER_KEY_TYPES) {
    const prefix = `${type}:`;
    if (!lowered.startsWith(prefix)) {
      continue;
    }
    return {
      type,
      value: trimmed.slice(prefix.length),
    };
  }
  return undefined;
}

export type GroupToolPolicyBySenderConfig = Record<string, GroupToolPolicyConfig>;

type WithExecProfiles<T> = Omit<NonNullable<T>, "safeBinProfiles"> & {
  safeBinProfiles?: Record<string, SafeBinProfileFixture>;
};

export type ExecToolConfig = WithExecProfiles<SchemaToolsConfig["exec"]>;

export type GitHubToolIdentityConfig = NonNullable<SchemaToolsConfig["github"]>;

export type AgentToolsConfig = Omit<
  SchemaAgentToolsConfig,
  "toolsBySender" | "exec" | "elevated" | "loopDetection"
> & {
  toolsBySender?: GroupToolPolicyBySenderConfig;
  exec?: WithExecProfiles<SchemaAgentToolsConfig["exec"]>;
  elevated?: {
    enabled?: boolean;
    allowFrom?: AgentElevatedAllowFromConfig;
  };
  /** Runtime loop detection for repetitive/stuck tool-call patterns. */
  loopDetection?: ToolLoopDetectionConfig;
};

/**
 * Bash-command discipline rules (all on by default). Each `false` disables one
 * rule; `enabled: false` disables the whole guard. See bash-command-discipline.ts.
 */
export type BashDisciplineConfig = {
  enabled?: boolean;
  /** Block recursive/codebase grep|rg (redirect to ast-grep). */
  astGrep?: boolean;
  /** Block foreground dev/serve/watch/follow/large-sleep (require background). */
  background?: boolean;
  /** Block bare cat/sed/head/tail file reads (redirect to the read tool). */
  preferRead?: boolean;
  /** Block force-push, reset --hard, clean -fd. */
  git?: boolean;
};

export type ToolsConfig = Omit<
  SchemaToolsConfig,
  "toolsBySender" | "media" | "web" | "exec" | "elevated" | "links" | "loopDetection"
> & {
  toolsBySender?: GroupToolPolicyBySenderConfig;
  media?: MediaToolsConfig;
  exec?: ExecToolConfig;
  elevated?: AgentToolsConfig["elevated"];
  links?: LinkToolsConfig;
  web?: NonNullable<ParsedToolsConfig["web"]>;
  /** Bash-command discipline guard (ast-grep/background/read/git rules). On by default. */
  bashDiscipline?: BashDisciplineConfig;
  /** Runtime loop detection for repetitive/stuck tool-call patterns. */
  loopDetection?: ToolLoopDetectionConfig;
};

export type MessageToolsConfig = NonNullable<SchemaToolsConfig["message"]>;

export type GatewayToolPolicyConfig = NonNullable<SchemaToolsConfig["gatewayPolicy"]>;
