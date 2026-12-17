/**
 * Shared session-tool data shapes and classification helpers.
 *
 * Keeps list/send/status tools aligned on rows, visibility context, and compact kind/channel labels.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { Type, type Static } from "typebox";
import type { SessionRunStatus } from "../../../packages/gateway-protocol/src/schema/sessions-row.js";
import { parseRawSessionConversationRef } from "../../sessions/session-key-utils.js";

export type { SessionRunStatus };
import {
  SessionCreatedActorSchema,
  SessionRowSchema,
} from "../../../packages/gateway-protocol/src/schema/sessions-row.js";
import { getRuntimeConfig } from "../../config/config.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import type { GatewaySessionRow } from "../../gateway/session-utils.types.js";
import { stringEnum } from "../schema/typebox.js";
import {
  createAgentToAgentPolicy,
  resolveEffectiveSessionToolsVisibility,
  resolveSandboxedSessionToolContext,
} from "./sessions-access.js";
export {
  createAgentToAgentPolicy,
  createSessionVisibilityRowChecker,
  formatSessionToolAccessDenial,
  recordSessionToolActionFact,
  resolveEffectiveSessionToolsVisibility,
  resolveSandboxedSessionToolContext,
  resolveSessionToolAccess,
} from "./sessions-access.js";
export {
  isExpectedSessionLookupMiss,
  resolveCurrentSessionClientAlias,
  resolveDisplaySessionKey,
  resolveInternalSessionKey,
  resolveMainSessionAlias,
  resolveSessionReference,
  resolveVisibleSessionReference,
  isSessionToolMainAlias,
  shouldResolveSessionIdInput,
} from "./sessions-resolution.js";
export {
  extractStoredAssistantText as extractAssistantText,
  sanitizeTextContent,
  stripToolMessages,
} from "./chat-history-text.js";
import { GATEWAY_OWNER_PROFILE_ID } from "../../../packages/gateway-protocol/src/schema/user-profile-constants.js";
import type { SessionActivityFields } from "../../gateway/session-utils-core.js";
import { isPrivateSessionAudience, SessionCreatorReads } from "../../plugin-sdk/session-visibility-internal.js";
import { resolveSessionToolsVisibility } from "../../plugin-sdk/session-visibility.js";
import { resolveGatewayToolOperatorSelection } from "./gateway-caller-context.js";
import { callAgentToolGatewayRequest, AgentToolGatewayRequestCaller } from "./in-process-gateway.js";

/** Coarse session category used by session list/status tools. */
export const SESSION_LIST_KINDS = ["main", "group", "cron", "hook", "node", "other"] as const;
export type SessionKind = (typeof SESSION_LIST_KINDS)[number];

// Upstream projects the Gateway's authoritative `classification` field into the
// coarse kinds via this map. The fork's live path is the key-based
// classifySessionKind below (six callers depend on it); this map and the
// classification-based helpers exist to preserve upstream's exported module
// contract for adopted importers until the sessions-tool cluster is ported.
const SESSION_KIND_BY_CLASSIFICATION: Readonly<Record<string, SessionKind>> = {
  main: "main",
  global: "main",
  group: "group",
  channel: "group",
  cron: "cron",
  hook: "hook",
  node: "node",
};

/** Delivery target metadata attached to session rows. */
export type SessionListDeliveryContext = {
  channel?: string;
  to?: string;
  accountId?: string;
  threadId?: string | number;
};

const SessionInventoryActorSchema = Type.Omit(SessionCreatedActorSchema, ["avatarUrl"]);

/**
 * Upstream's schema-derived model-facing row contract. The fork's live row is the
 * inline `SessionListRow` below; this schema preserves upstream's exported module
 * surface (see SESSION_KIND_BY_CLASSIFICATION note) for adopted importers.
 */
export const SessionListRowSchema = Type.Object(
  {
    ...Type.Pick(SessionRowSchema, [
      "key",
      "sessionId",
      "label",
      "worktree",
      "repositoryWorkspaceId",
      "repository",
      "execCwd",
      "spawnedCwd",
      "spawnedWorkspaceDir",
      "projectId",
      "workspaceDir",
      "displayName",
      "derivedTitle",
      "lastMessagePreview",
      "parentSessionKey",
      "sidebarRoot",
      "model",
      "contextTokens",
      "totalTokens",
      "status",
      "childSessions",
    ]).properties,
    agentId: Type.String(),
    kind: stringEnum(SESSION_LIST_KINDS),
    channel: Type.String(),
    archived: Type.Boolean(),
    pinned: Type.Boolean(),
    createdActor: Type.Optional(SessionInventoryActorSchema),
    owner: Type.Optional(
      Type.Object({ actor: SessionInventoryActorSchema }, { additionalProperties: false }),
    ),
    group: Type.Optional(
      Type.String({
        description: 'Custom sidebar group membership; unrelated to kind "group" (group chats).',
      }),
    ),
    updatedAt: Type.Optional(Type.Number()),
    stateVersion: Type.Optional(Type.Number()),
    abortedLastRun: Type.Optional(Type.Boolean()),
    messages: Type.Optional(Type.Array(Type.Unknown())),
  },
  { additionalProperties: false },
);

export type GatewaySessionListRow = Omit<
  GatewaySessionRow,
  "classification" | "contextTokens" | "totalTokens" | "updatedAt"
> & {
  classification: NonNullable<GatewaySessionRow["classification"]>;
  contextTokens?: number | null;
  totalTokens?: number | null;
  updatedAt?: number;
};

export type SessionListRow = Static<typeof SessionListRowSchema>;

export function resolveSessionToolContext(opts?: {
  agentSessionKey?: string;
  sandboxed?: boolean;
  config?: OpenClawConfig;
}) {
  const cfg = opts?.config ?? getRuntimeConfig();
  return {
    cfg,
    a2aPolicy: createAgentToAgentPolicy(cfg, { sandboxed: opts?.sandboxed }),
    sessionVisibility: resolveEffectiveSessionToolsVisibility({
      cfg,
      sandboxed: opts?.sandboxed === true,
    }),
    ...resolveSandboxedSessionToolContext({
      cfg,
      agentSessionKey: opts?.agentSessionKey,
      sandboxed: opts?.sandboxed,
    }),
  };
}

/**
 * Upstream's classification-based projection into the coarse kinds. Preserved for
 * upstream's exported module contract; the fork's live path is classifySessionKind.
 */
export function classifySessionListKind(params: {
  classification: NonNullable<GatewaySessionListRow["classification"]>;
  peerKind?: GatewaySessionListRow["peerKind"];
}): SessionKind {
  if (params.classification === "thread") {
    return params.peerKind === "group" || params.peerKind === "channel" ? "group" : "other";
  }
  return SESSION_KIND_BY_CLASSIFICATION[params.classification] ?? "other";
}

/** Classifies a session key/gateway kind into the row category used by tools. */
export function classifySessionKind(params: {
  key: string;
  gatewayKind?: string | null;
  alias: string;
  mainKey: string;
}): SessionKind {
  const key = params.key;
  if (key === params.alias || key === params.mainKey) {
    return "main";
  }
  if (key.startsWith("cron:")) {
    return "cron";
  }
  if (key.startsWith("hook:")) {
    return "hook";
  }
  if (key.startsWith("node-") || key.startsWith("node:")) {
    return "node";
  }
  if (params.gatewayKind === "group") {
    return "group";
  }
  if (key.includes(":group:") || key.includes(":channel:")) {
    // Gateway-less archived rows still encode group/channel shape in the session key.
    return "group";
  }
  return "other";
}

/** Derives the best channel label for a session row. */
export function deriveChannel(params: {
  key: string;
  kind: SessionKind;
  channel?: string | null;
  lastChannel?: string | null;
}): string {
  if (params.kind === "cron" || params.kind === "hook" || params.kind === "node") {
    return "internal";
  }
  return (
    normalizeOptionalString(params.channel) ??
    normalizeOptionalString(params.lastChannel) ??
    parseRawSessionConversationRef(params.key)?.channel ??
    "unknown"
  );
}


// --- symbol restored (sandbox r149) ---
export async function resolveSessionReadToolContext(
  opts: Parameters<typeof resolveSessionToolContext>[0],
  callGateway: AgentToolGatewayRequestCaller = callAgentToolGatewayRequest,
) {
  const context = resolveSessionToolContext(opts);
  let creatorReads: SessionCreatorReads | undefined;
  const profileId = resolveGatewayToolOperatorSelection().operatorAuthority?.profileId;
  // The Gateway owner is owner-equivalent on every session, so its sharing role names no creator.
  if (
    context.restrictToSpawned &&
    !opts?.sessionReadScopeKey &&
    profileId &&
    profileId !== GATEWAY_OWNER_PROFILE_ID
  ) {
    const current = await callGateway<{ session?: { visibility?: string; chatType?: string } }>({
      method: "sessions.describe",
      params: { key: context.effectiveRequesterKey },
    }).catch(() => undefined);
    creatorReads = {
      visibility: resolveSessionToolsVisibility(context.cfg),
      privateAudience: isPrivateSessionAudience(current?.session ?? {}),
      config: context.cfg,
    };
  }
  // Creator rows are outside the spawn tree; discovery must not pre-drop them.
  return {
    ...context,
    restrictToSpawned: context.restrictToSpawned && !creatorReads,
    creatorReads,
  };
}


// --- symbol restored (sandbox r149) ---
export function sessionToolActivity(row: SessionActivityFields): SessionActivityFields {
  return {
    ...(row.backgroundProcessCount !== undefined
      ? { backgroundProcessCount: row.backgroundProcessCount }
      : {}),
    ...(row.waitingForBackgroundProcess !== undefined
      ? { waitingForBackgroundProcess: row.waitingForBackgroundProcess }
      : {}),
    ...(row.yieldWaitReasons !== undefined ? { yieldWaitReasons: row.yieldWaitReasons } : {}),
  };
}
