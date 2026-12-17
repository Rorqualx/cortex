import type { SessionsPatchParams } from "../../packages/gateway-protocol/src/schema/sessions.js";
import type { SessionEntry } from "../config/sessions/types.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { MessageHookMediaFact } from "./message-hook-media.js";
export type InternalHookEventType = "command" | "session" | "agent" | "gateway" | "message";

const KNOWN_INTERNAL_HOOK_EVENT_FAMILIES = [
  "command",
  "session",
  "agent",
  "gateway",
  "message",
] as const satisfies readonly InternalHookEventType[];

/**
 * Event keys emitted by core trigger sites (see docs/automation/hooks.md
 * events table — keep both in sync when adding a trigger). Hooks can also
 * subscribe to a bare family key to receive every action of that family.
 * Plugins can emit additional keys via the deprecated plugin-sdk/hook-runtime
 * barrel, so anything outside this set is flagged as a likely typo
 * (advisory), not rejected.
 */
const KNOWN_INTERNAL_HOOK_EVENT_KEYS = [
  "agent:bootstrap",
  "command:new",
  "command:reset",
  "command:stop",
  "gateway:pre-restart",
  "gateway:shutdown",
  "gateway:startup",
  "message:preprocessed",
  "message:received",
  "message:sent",
  "message:transcribed",
  "session:auto-reset",
  "session:compact:after",
  "session:compact:before",
  "session:patch",
] as const;

export function isKnownInternalHookEventKey(key: string): boolean {
  return (
    (KNOWN_INTERNAL_HOOK_EVENT_KEYS as readonly string[]).includes(key) ||
    (KNOWN_INTERNAL_HOOK_EVENT_FAMILIES as readonly string[]).includes(key)
  );
}

export interface InternalHookEvent {
  type: InternalHookEventType;
  /** The specific action within the type (e.g., 'new', 'reset', 'stop') */
  action: string;
  sessionKey: string;
  context: Record<string, unknown>;
  timestamp: Date;
  /** Messages to send back to the user (hooks can push to this array) */
  messages: string[];
}

export type InternalHookHandler = (event: InternalHookEvent) => Promise<void> | void;

/**
 * Canonical set of internal hook event keys that a dispatch site actually emits.
 * A key is either a bare type (subscribe to every action of that type) or a
 * `type:action` / `type:action:phase` key. The loader uses this to warn when a
 * hook subscribes to an event nothing emits (a HOOK.md typo or stale registry),
 * which would otherwise fail silently — the handler simply never fires.
 *
 * CONTRACT: keep in sync with the `createInternalHookEvent(...)` emission sites.
 * Command actions are the closed set new|reset|stop; compaction emits the
 * two-segment compact:before / compact:after actions under the `session` type.
 */
export const KNOWN_INTERNAL_HOOK_EVENTS: ReadonlySet<string> = new Set([
  // Bare types — a hook may subscribe to every action of a type.
  "command",
  "session",
  "agent",
  "gateway",
  "message",
  // command:<action> — closed set (ResetCommandAction + stop)
  "command:new",
  "command:reset",
  "command:stop",
  // session:<action>
  "session:patch",
  "session:compact:before",
  "session:compact:after",
  // agent:<action>
  "agent:bootstrap",
  // gateway:<action>
  "gateway:startup",
  "gateway:shutdown",
  "gateway:pre-restart",
  // message:<action>
  "message:received",
  "message:transcribed",
  "message:preprocessed",
  "message:sent",
]);

/** True when `event` is a hook event key that some dispatch site emits. */
export function isKnownInternalHookEvent(event: string): boolean {
  return KNOWN_INTERNAL_HOOK_EVENTS.has(event);
}

// --- Ported from upstream (sandbox experiment) ---
export type SessionPatchHookContext = {
  sessionEntry: SessionEntry;
  patch: SessionsPatchParams;
  cfg: OpenClawConfig;
};

export type SessionPatchHookEvent = InternalHookEvent & {
  type: "session";
  action: "patch";
  context: SessionPatchHookContext;
};

export type MessagePreprocessedHookContext = MessageEnrichedBodyHookContext & {
  transcript?: string;
  isGroup?: boolean;
  groupId?: string;
};

export type MessageReceivedHookContext = {
  /** Sender identifier (e.g., phone number, user ID) */
  from: string;
  content: string;
  /** Unix timestamp when the message was received */
  timestamp?: number;
  channelId: string;
  /** Provider account ID for multi-account setups */
  accountId?: string;
  conversationId?: string;
  /** Message ID from the provider */
  messageId?: string;
  /** Staged, locally usable attachments in stable source order. */
  media?: MessageHookMediaFact[];
  /** Original attachment facts when local staging has not completed yet. */
  originalMedia?: MessageHookMediaFact[];
  /** True when originalMedia is present but media is withheld pending staging. */
  mediaStagingPending?: boolean;
  /** Additional provider-specific metadata */
  metadata?: Record<string, unknown>;
};

export type MessageSentHookContext = Pick<
  MessageReceivedHookContext,
  "content" | "channelId" | "accountId" | "conversationId" | "messageId"
> & {
  to: string;
  success: boolean;
  error?: string;
  isGroup?: boolean;
  groupId?: string;
};

export type MessageTranscribedHookContext = MessageEnrichedBodyHookContext & {
  transcript: string;
};


// --- symbol restored (sandbox v5, home: src/hooks/internal-hooks.ts) ---
export function isGatewayStartupEvent(event: InternalHookEvent): event is GatewayStartupHookEvent {
  return hasHookEventContext(event, "gateway", "startup");
}
