// Control UI chat module implements the background process indicator behavior.
import { html, nothing } from "lit";
import { icons } from "../icons.ts";

// Mirrors the gateway's SessionProcessSummary (packages/gateway-protocol
// session-processes.ts) trimmed to what the composer indicator needs.
export type ChatBackgroundProcessStatus = "running" | "completed" | "failed" | "killed";

export type ChatBackgroundProcess = {
  processId: string;
  instanceId: string;
  name: string;
  status: ChatBackgroundProcessStatus;
  startedAt: number;
};

const VALID_STATUSES = new Set<ChatBackgroundProcessStatus>([
  "running",
  "completed",
  "failed",
  "killed",
]);

export function normalizeChatBackgroundProcesses(result: unknown): ChatBackgroundProcess[] | null {
  if (!result || typeof result !== "object") {
    return null;
  }
  const processes = (result as { processes?: unknown }).processes;
  if (!Array.isArray(processes)) {
    return null;
  }
  const rows: ChatBackgroundProcess[] = [];
  for (const entry of processes) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const row = entry as Record<string, unknown>;
    const processId = typeof row.processId === "string" ? row.processId : "";
    const instanceId = typeof row.instanceId === "string" ? row.instanceId : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const status = row.status;
    const startedAt =
      typeof row.startedAt === "number" && Number.isFinite(row.startedAt) ? row.startedAt : null;
    if (
      !processId ||
      !instanceId ||
      typeof status !== "string" ||
      !VALID_STATUSES.has(status as ChatBackgroundProcessStatus) ||
      startedAt === null
    ) {
      continue;
    }
    rows.push({
      processId,
      instanceId,
      name,
      status: status as ChatBackgroundProcessStatus,
      startedAt,
    });
  }
  return rows;
}

export function runningChatBackgroundProcesses(
  processes: ChatBackgroundProcess[] | null | undefined,
): ChatBackgroundProcess[] {
  if (!processes) {
    return [];
  }
  return processes.filter((process) => process.status === "running");
}

function formatBackgroundProcessElapsed(startedAt: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const TOOLTIP_PROCESS_LIMIT = 5;

/** Composer-pill indicator for background processes started by this session. */
export function renderChatBackgroundProcessIndicator(
  processes: ChatBackgroundProcess[] | null | undefined,
) {
  const running = runningChatBackgroundProcesses(processes);
  if (running.length === 0) {
    return nothing;
  }
  const heading =
    running.length === 1
      ? "1 background process running"
      : `${running.length} background processes running`;
  const listed = running
    .slice(0, TOOLTIP_PROCESS_LIMIT)
    .map(
      (process) =>
        `${process.name || process.processId} (${formatBackgroundProcessElapsed(process.startedAt)})`,
    );
  const overflow = running.length - TOOLTIP_PROCESS_LIMIT;
  const title = [heading, ...listed, overflow > 0 ? `+${overflow} more` : null]
    .filter((line): line is string => line !== null)
    .join("\n");
  const label = running.length === 1 ? "1 running" : `${running.length} running`;
  return html`
    <span
      class="agent-chat__bg-process"
      role="status"
      aria-live="polite"
      title=${title}
      data-chat-background-processes=${String(running.length)}
    >
      ${icons.terminal}
      <span class="agent-chat__bg-process-dot" aria-hidden="true"></span>
      <span class="agent-chat__bg-process-label">${label}</span>
    </span>
  `;
}
