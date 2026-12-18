// Control UI module implements background process polling behavior.
import {
  normalizeChatBackgroundProcesses,
  runningChatBackgroundProcesses,
  type ChatBackgroundProcess,
} from "../chat/background-processes.ts";
import { isGatewayMethodAdvertised } from "../gateway-methods.ts";
import type { GatewayHelloOk } from "../gateway.ts";

const CHAT_BACKGROUND_PROCESS_METHOD = "sessions.processes.list";
// While at least one process runs, poll fast enough for the pill's count and
// tooltip ages to feel live; idle sessions relax to a heartbeat.
const CHAT_BACKGROUND_PROCESS_ACTIVE_POLL_MS = 4000;
const CHAT_BACKGROUND_PROCESS_IDLE_POLL_MS = 12_000;
// Session events (chat stream deltas, session.message) schedule a sooner
// refresh so a just-started background process shows up within a couple
// seconds instead of waiting for the next idle heartbeat.
const CHAT_BACKGROUND_PROCESS_EVENT_DEBOUNCE_MS = 2000;
const CHAT_BACKGROUND_PROCESS_MIN_REFRESH_INTERVAL_MS = 4000;

export type BackgroundProcessesHost = {
  sessionKey: string;
  connected: boolean;
  tab: string;
  hello: GatewayHelloOk | null;
  client: {
    request<T = unknown>(method: string, params: Record<string, unknown>): Promise<T>;
  } | null;
  chatBackgroundProcesses: ChatBackgroundProcess[] | null;
  chatBackgroundProcessPollTimer: number | null;
  chatBackgroundProcessRefreshTimer: number | null;
  chatBackgroundProcessRefreshInFlight: boolean;
  chatBackgroundProcessLastRefreshAt: number;
  requestUpdate?: () => void;
};

function requestUpdateFor(host: BackgroundProcessesHost) {
  (host as { requestUpdate?: () => void }).requestUpdate?.();
}

export async function refreshChatBackgroundProcesses(host: BackgroundProcessesHost): Promise<void> {
  if (host.chatBackgroundProcessRefreshInFlight) {
    return;
  }
  if (!host.client || !host.connected) {
    return;
  }
  // null means the hello payload does not advertise a methods list (older
  // gateway); only an explicit false opts out.
  if (isGatewayMethodAdvertised(host, CHAT_BACKGROUND_PROCESS_METHOD) === false) {
    return;
  }
  const sessionKey = host.sessionKey;
  host.chatBackgroundProcessRefreshInFlight = true;
  host.chatBackgroundProcessLastRefreshAt = Date.now();
  try {
    const result = await host.client.request(CHAT_BACKGROUND_PROCESS_METHOD, {
      key: sessionKey,
    });
    // A session switch while the request was in flight must not paint the
    // outgoing session's processes onto the newly selected one.
    if (host.sessionKey !== sessionKey) {
      return;
    }
    host.chatBackgroundProcesses = normalizeChatBackgroundProcesses(result);
  } catch {
    // Keep the last snapshot; the poll keeps retrying and the disconnect
    // path clears the indicator. A failed read must not blank a live pill.
  } finally {
    host.chatBackgroundProcessRefreshInFlight = false;
    requestUpdateFor(host);
  }
}

export function scheduleChatBackgroundProcessRefresh(host: BackgroundProcessesHost) {
  if (host.chatBackgroundProcessRefreshTimer != null) {
    return;
  }
  host.chatBackgroundProcessRefreshTimer = window.setTimeout(() => {
    host.chatBackgroundProcessRefreshTimer = null;
    if (
      Date.now() - host.chatBackgroundProcessLastRefreshAt <
      CHAT_BACKGROUND_PROCESS_MIN_REFRESH_INTERVAL_MS
    ) {
      // Recently refreshed; the regular poll covers the rest.
      return;
    }
    void refreshChatBackgroundProcesses(host);
  }, CHAT_BACKGROUND_PROCESS_EVENT_DEBOUNCE_MS);
}

function scheduleChatBackgroundProcessPoll(host: BackgroundProcessesHost) {
  if (host.chatBackgroundProcessPollTimer != null) {
    return;
  }
  const runningCount = runningChatBackgroundProcesses(host.chatBackgroundProcesses).length;
  const delay =
    runningCount > 0
      ? CHAT_BACKGROUND_PROCESS_ACTIVE_POLL_MS
      : CHAT_BACKGROUND_PROCESS_IDLE_POLL_MS;
  host.chatBackgroundProcessPollTimer = window.setTimeout(() => {
    host.chatBackgroundProcessPollTimer = null;
    if (
      host.tab === "chat" &&
      host.connected &&
      host.client != null &&
      !document.hidden &&
      !host.chatBackgroundProcessRefreshInFlight
    ) {
      void refreshChatBackgroundProcesses(host);
    }
    // The chain survives disconnects/reconnects; ticks simply skip requests
    // until the client is usable again.
    scheduleChatBackgroundProcessPoll(host);
  }, delay);
}

export function startChatBackgroundProcessPolling(host: BackgroundProcessesHost) {
  if (host.chatBackgroundProcessPollTimer != null) {
    return;
  }
  if (host.connected && host.client != null) {
    void refreshChatBackgroundProcesses(host);
  }
  scheduleChatBackgroundProcessPoll(host);
}

export function stopChatBackgroundProcessPolling(host: BackgroundProcessesHost) {
  if (host.chatBackgroundProcessPollTimer != null) {
    window.clearTimeout(host.chatBackgroundProcessPollTimer);
    host.chatBackgroundProcessPollTimer = null;
  }
  if (host.chatBackgroundProcessRefreshTimer != null) {
    window.clearTimeout(host.chatBackgroundProcessRefreshTimer);
    host.chatBackgroundProcessRefreshTimer = null;
  }
  host.chatBackgroundProcessRefreshInFlight = false;
  host.chatBackgroundProcessLastRefreshAt = 0;
  if (host.chatBackgroundProcesses !== null) {
    host.chatBackgroundProcesses = null;
  }
}
