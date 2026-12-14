/**
 * Rendering helpers for exec output/status updates.
 * Keeps no-output placeholders and warning placement consistent across exec
 * progress, polling, and completion surfaces.
 */
import { sliceUtf16Safe, truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { compressLogOutput } from "../compression/log-compressor.js";
import type { CompressorOutput } from "../compression/types.js";
import type { TerminationReason } from "../process/supervisor/types.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { isOneShotRunSessionKey } from "../sessions/session-key-utils.js";
import type { ExecProcessFailureKind } from "./bash-tools.exec-runtime.js";
import type { ExecTarget, ExecMode, ExecSecurity, ExecAsk } from "../infra/exec-approvals-core.js";
import type { SafeBinProfileFixture } from "../infra/exec-safe-bin-policy.js";
import type { ExecReviewerConfig } from "./exec-auto-reviewer.js";
import type { PreparedGitHubToolEnvironment } from "./github-tool-identity.types.js";
import type { SecretStoreExecEnvironment } from "../secrets/store/secret-store.js";
import type { ExecAutoReviewer, ExecAutoReviewTranscript } from "../infra/exec-auto-review.js";
import type { ExecApprovalFollowupFactory, ExecElevatedDefaults } from "./bash-tools.exec-types.js";
import type { BashSandboxConfig } from "./bash-tools.shared.js";
import type { EventSessionRoutingPolicy } from "../infra/event-session-routing.js";
import type { PluginHookChannelContext } from "../plugins/hook-channel-context.types.js";
import { formatFullOutputFooter } from "./sessions/tools/tool-contracts.js";
import type { PrivateTempFileStream } from "./sessions/tools/private-temp-file.js";
import type { RunExit } from "../process/supervisor/types.js";
import type { OperationalRunInstanceRef } from "./operational-run-instance.js";

export const EXEC_NO_OUTPUT_PLACEHOLDER = "(no output)";
// Keep launch and later process observations consistent without naming an aliased tool.
export const EXEC_MANUAL_COLLECTION_FOLLOW_UP =
  "Automatic completion wake is disabled for this command. If the task needs this result, use poll with a timeout to collect it before ending the turn, unless another continuation is already arranged.";
export const EXEC_TIMEOUT_RETRY_GUIDANCE =
  "The command was terminated, but external side effects may already have completed. Verify the resulting state before retrying. Do not automatically rerun commands unless repeating them is safe. Use a higher timeout only when the command is known to be safe to retry.";

// Irreversible loss leads model-visible output so later head-preserving caps retain it.
export const EXEC_RETENTION_CAP_NOTE =
  "[earlier output was discarded at the retention cap and cannot be recovered]\n\n";

/** Conservative model-visible budget (chars) for completed exec output. */
export const DEFAULT_EXEC_OUTPUT_BUDGET = 12_000;

/** Resolve the exec output containment budget, honouring the env override. */
export function resolveExecOutputBudget(): number {
  const raw = Number.parseInt(process.env.OPENCLAW_EXEC_OUTPUT_BUDGET_CHARS ?? "", 10);
  if (!Number.isFinite(raw)) {
    return DEFAULT_EXEC_OUTPUT_BUDGET;
  }
  return Math.min(200_000, Math.max(2_000, raw));
}

function containmentNote(before: number, after: number, how: string): string {
  return `[exec output contained — ${how} ${before.toLocaleString("en-US")} → ${after.toLocaleString("en-US")} chars; the full text is preserved in this tool result's details]\n`;
}

/**
 * Contain verbose completed-exec output before it enters L1. Log-like output
 * gets a content-aware digest (errors/warnings/stacks always kept, via the
 * shared log-compressor); anything else gets a head/tail excerpt with an
 * omission marker. Output at or under budget passes through untouched. Never
 * throws — containment is best-effort and must not break a completed exec.
 */
export function containExecOutputForModel(
  text: string,
  budget: number = resolveExecOutputBudget(),
): string {
  if (text.length <= budget) {
    return text;
  }
  const targetRatio = Math.min(0.5, Math.max(0.02, budget / text.length));
  let digest: CompressorOutput | null = null;
  try {
    digest = compressLogOutput(text, targetRatio);
  } catch {
    digest = null;
  }
  if (digest?.compressed && digest.content.length <= budget) {
    return containmentNote(text.length, digest.content.length, "log digest,") + digest.content;
  }
  const headBudget = Math.floor(budget * 0.6);
  const tailBudget = Math.max(0, budget - headBudget);
  const head = truncateUtf16Safe(text, headBudget);
  const tail = tailBudget > 0 ? sliceUtf16Safe(text, text.length - tailBudget) : "";
  const omitted = Math.max(0, text.length - head.length - tail.length);
  const body = tail
    ? `${head}\n[… ${omitted.toLocaleString("en-US")} chars omitted …]\n${tail}`
    : head;
  return containmentNote(text.length, body.length, "head/tail excerpt,") + body;
}

/** Render command output with a stable placeholder for empty output. */
export function renderExecOutputText(value: string | undefined): string {
  return value || EXEC_NO_OUTPUT_PLACEHOLDER;
}

/** Render the authoritative process exit without inventing a successful code. */
export function renderExecExitLabel(exit: {
  exitCode?: number | null;
  exitSignal?: NodeJS.Signals | number | null;
}): string {
  if (exit.exitSignal != null) {
    return `signal ${exit.exitSignal}`;
  }
  return typeof exit.exitCode === "number" ? `code ${exit.exitCode}` : "unknown exit code";
}

/** Render the text shown in exec progress updates, including warnings first. */
export function renderExecUpdateText(params: { tailText?: string; warnings: string[] }): string {
  const warningText = params.warnings.length ? `${params.warnings.join("\n")}\n\n` : "";
  return warningText + renderExecOutputText(params.tailText);
}

/** Add retry-safety guidance only for supervisor timeout exits. */
export function appendExecTimeoutRetryGuidance(
  text: string,
  exitReason: TerminationReason | undefined,
): string {
  if (exitReason !== "overall-timeout" && exitReason !== "no-output-timeout") {
    return text;
  }
  return `${text}\n\n${EXEC_TIMEOUT_RETRY_GUIDANCE}`;
}

const DEFAULT_NOTIFY_SNIPPET_CHARS = 180;

/** Normalizes notification snippets to a compact single-line form. */
export function normalizeNotifyOutput(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export function compactNotifyOutput(value: string, maxChars = DEFAULT_NOTIFY_SNIPPET_CHARS) {
  const normalized = normalizeNotifyOutput(value);
  if (!normalized) {
    return "";
  }
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const safe = Math.max(1, maxChars - 1);
  return `${truncateUtf16Safe(normalized, safe)}…`;
}


// --- upstream symbols restored into fork file (sandbox union) ---

type ExitWakeFacts = {
  notifyOnExit?: boolean;
  notifyOnExitEmptySuccess?: boolean;
  notifySessionTarget?: object;
  sessionKey?: string;
  exitWakeAfterYield?: true;
  processActivity?: { deadlineAtMs?: number };
};

type ExecExitFailureKind = Exclude<ExecProcessFailureKind, "runtime-error">;

export const EXEC_OUTPUT_FILE_MAX_BYTES = 64 * 1024 * 1024;

export type ExecDroppedOutputFacts = {
  totalOutputChars: number;
  output: { length: number };
  outputFile?: PrivateTempFileStream;
  logPath?: string;
};

export function hasExitWake(session: ExitWakeFacts): boolean {
  return (
    session.notifyOnExit === true &&
    // An explicit tools.exec.notifyOnExitEmptySuccess=false opt-out leaves silent success unannounced.
    session.notifyOnExitEmptySuccess === true &&
    session.notifySessionTarget !== undefined &&
    (session.exitWakeAfterYield === true
      ? session.processActivity?.deadlineAtMs !== undefined
      : // A one-shot run's exit resumes it only through sessions_yield.
        !isOneShotRunSessionKey(session.sessionKey))
  );
}


// --- symbol restored (sandbox v5, home: src/agents/bash-tools.exec-runtime.ts) ---
export function buildExecRuntimeErrorOutcome(params: {
  error: unknown;
  aggregated: string;
  durationMs: number;
}): ExecProcessOutcome {
  return {
    status: "failed",
    exitCode: null,
    exitSignal: null,
    durationMs: params.durationMs,
    aggregated: params.aggregated,
    timedOut: false,
    failureKind: "runtime-error",
    reason: joinExecFailureOutput(params.aggregated, String(params.error)),
  };
}


// --- symbol restored (sandbox v5, home: src/agents/bash-tools.exec-types.ts) ---
export type ExecProcessOutcome =
  | {
      status: "completed";
      exitCode: number;
      exitSignal: NodeJS.Signals | number | null;
      exitReason?: TerminationReason;
      durationMs: number;
      aggregated: string;
      timedOut: false;
      noOutputTimedOut?: boolean;
    }
  | {
      status: "failed";
      exitCode: number | null;
      exitSignal: NodeJS.Signals | number | null;
      exitReason?: TerminationReason;
      durationMs: number;
      aggregated: string;
      timedOut: boolean;
      noOutputTimedOut?: boolean;
      failureKind: ExecProcessFailureKind;
      oomScoreWrapperSelected?: boolean;
      reason: string;
    };

/** Runtime defaults passed into exec/process tool factories. */
export type ExecToolDefaults = {
  hasCronTool?: boolean;
  host?: ExecTarget;
  mode?: ExecMode;
  bypassHostApprovalFloors?: boolean;
  security?: ExecSecurity;
  ask?: ExecAsk;
  trigger?: string;
  continuesConversation?: boolean;
  node?: string;
  /** Default working directory for node-host execution only. */
  nodeCwd?: string;
  pathPrepend?: string[];
  safeBins?: string[];
  strictInlineEval?: boolean;
  commandHighlighting?: boolean;
  safeBinTrustedDirs?: string[];
  safeBinProfiles?: Record<string, SafeBinProfileFixture>;
  reviewer?: ExecReviewerConfig;
  config?: OpenClawConfig;
  /** Host-prepared non-secret environment and store projection exclusions. */
  preparedRunEnvironment?: PreparedGitHubToolEnvironment;
  /** An explicit snapshot, including an empty one, replaces local store access. */
  preparedStoreEnvironment?: Readonly<SecretStoreExecEnvironment>;
  autoReviewer?: ExecAutoReviewer;
  /** Reads current attempt context only when a command needs review. */
  reviewTranscript?: () => ExecAutoReviewTranscript | undefined;
  agentId?: string;
  backgroundMs?: number;
  cleanupMs?: number;
  timeoutSec?: number;
  approvalWarningText?: string;
  approvalFollowupText?: string;
  approvalFollowup?: ExecApprovalFollowupFactory;
  approvalFollowupMode?: "agent" | "direct";
  approvalRunningNoticeMs?: number;
  sandbox?: BashSandboxConfig;
  /** Immutable session policy that forbids execution outside its provisioned sandbox. */
  sandboxRequired?: boolean;
  elevated?: ExecElevatedDefaults;
  allowBackground?: boolean;
  /** Final run-local availability of the process continuation tool. */
  processToolAvailabilityRef?: { value?: boolean };
  scopeKey?: string;
  sessionKey?: string;
  /** Executing session when tool policy is borrowed from a different session. */
  runSessionKey?: string;
  /** Stable agent run that owns any approval created by this tool. */
  runId?: string;
  /** Exact admitted execution instance that owns secret-egress proxy access. */
  operationalRunInstance?: OperationalRunInstanceRef;
  /** Durable session that receives detached exec completion events and approval followups. */
  notifySessionKey?: string;
  /** Ephemeral session UUID active when this exec tool was built. Regenerated
   *  on `/new` and `/reset`, so it pins exec-approval followups to the original
   *  session instance and lets stale followups drop after a session rebind. */
  sessionId?: string;
  /** `session.store` template from the runtime config. Lets the direct/denied
   *  exec approval followup path resolve the session key's current sessionId and
   *  drop the followup when the key was rebound by `/new` or `/reset`. */
  sessionStore?: string;
  /** @deprecated SDK declaration compatibility; coding-tool routing comes from config. */
  mainKey?: string;
  /** @deprecated SDK declaration compatibility; coding-tool routing comes from config. */
  sessionScope?: "per-sender" | "global";
  /** Start-time routing policy for detached exec system events. */
  eventRouting?: EventSessionRoutingPolicy;
  messageProvider?: string;
  currentChannelId?: string;
  currentThreadTs?: string;
  /** Channel-owned sender/chat metadata. Exec subprocesses receive only sender/chat IDs. */
  channelContext?: PluginHookChannelContext;
  accountId?: string;
  approvalReviewerDeviceId?: string;
  /** Deny approval-requiring commands without creating operator approval events. */
  nonInteractiveApproval?: boolean;
  notifyOnExit?: boolean;
  notifyOnExitEmptySuccess?: boolean;
  cwd?: string;
}


// --- symbol restored (sandbox auto-final2) ---
export const EXEC_WAIT_RECIPE =
  "To wait for a condition or a time, run one command that loops until it holds, exits non-zero on failure states and prints the result. To wait on a change you caused, pin the expected state: for example, wait for the exact commit you pushed and exit non-zero if it moved.";


// --- symbol restored (sandbox r130) ---
export function renderExecDroppedOutputNote(session: ExecDroppedOutputFacts): string {
  if (session.totalOutputChars <= session.output.length) {
    return "";
  }
  const file = session.outputFile
    ? renderExecOutputFile(session.outputFile)
    : session.logPath && formatFullOutputFooter(session.logPath);
  return file ? `[earlier output omitted here; ${file}]\n\n` : EXEC_RETENTION_CAP_NOTE;
}


// --- symbol restored (sandbox r137) ---
export function describeExitWake(session: ExitWakeFacts): string | undefined {
  if (!hasExitWake(session)) {
    return undefined;
  }
  return session.exitWakeAfterYield
    ? "This run resumes with its result when it exits, silent success included, if you call sessions_yield. If only waiting remains, call sessions_yield"
    : "Its exit wakes this conversation with the result, silent success included. If only waiting remains, end this turn";
}


// --- symbol restored (sandbox r151) ---
export function renderExecOutputFile(file: PrivateTempFileStream): string {
  const limit = file.limitReached
    ? `; output after the ${EXEC_OUTPUT_FILE_MAX_BYTES}-byte file limit was discarded`
    : "";
  return `${formatFullOutputFooter(file.path)} (${file.bytes} bytes${limit})`;
}


// --- symbol restored (sandbox r177) ---
export function buildExecExitOutcome(params: {
  exit: RunExit;
  aggregated: string;
  durationMs: number;
  timeoutSec: number | null | undefined;
  processContinuationAvailable: boolean;
}): ExecProcessOutcome {
  const exitCode = params.exit.exitCode ?? 0;
  const isNormalExit = params.exit.reason === "exit";
  const isShellFailure = exitCode === 126 || exitCode === 127;
  const status: ExecProcessOutcome["status"] =
    isNormalExit && !isShellFailure ? "completed" : "failed";
  if (status === "completed") {
    const exitMsg = exitCode !== 0 ? `\n\n(Command exited with code ${exitCode})` : "";
    return {
      status: "completed",
      exitCode,
      exitSignal: params.exit.exitSignal,
      exitReason: params.exit.reason,
      durationMs: params.durationMs,
      aggregated: (exitMsg ? renderExecOutputText(params.aggregated) : params.aggregated) + exitMsg,
      timedOut: false,
      noOutputTimedOut: params.exit.noOutputTimedOut,
    };
  }
  const failureKind: ExecExitFailureKind =
    params.exit.reason === "memory-limit"
      ? "memory-limit"
      : isShellFailure
        ? exitCode === 127
          ? "shell-command-not-found"
          : "shell-not-executable"
        : params.exit.reason === "overall-timeout"
          ? "overall-timeout"
          : params.exit.reason === "no-output-timeout"
            ? "no-output-timeout"
            : params.exit.exitSignal != null
              ? "signal"
              : "aborted";
  let reason: string;
  switch (failureKind) {
    case "memory-limit":
      reason =
        "Command killed for exceeding its host memory bound. Reduce concurrency or input size, or split the work.";
      break;
    case "shell-command-not-found":
      reason = "Command not found";
      break;
    case "shell-not-executable":
      reason = "Command not executable (permission denied)";
      break;
    case "overall-timeout": {
      const timeoutText =
        typeof params.timeoutSec === "number" && params.timeoutSec > 0
          ? `Command timed out after ${params.timeoutSec} seconds.`
          : "Command timed out.";
      const retryGuidance = appendExecTimeoutRetryGuidance(timeoutText, failureKind);
      reason = params.processContinuationAvailable
        ? `${retryGuidance}\n\nIf it should keep running, start it with exec background=true or yieldMs so OpenClaw can register a pollable process session. Do not rely on shell backgrounding with a trailing &.`
        : retryGuidance;
      break;
    }
    case "no-output-timeout":
      reason = appendExecTimeoutRetryGuidance("Command timed out waiting for output.", failureKind);
      break;
    case "signal":
      reason = `Command aborted by signal ${params.exit.exitSignal}`;
      break;
    case "aborted":
      reason = "Command aborted before exit code was captured";
      break;
    default:
      throw new Error("Unsupported exec failure kind");
  }
  return {
    status: "failed",
    exitCode: params.exit.exitCode,
    exitSignal: params.exit.exitSignal,
    exitReason: params.exit.reason,
    durationMs: params.durationMs,
    aggregated: params.aggregated,
    timedOut: params.exit.timedOut,
    noOutputTimedOut: params.exit.noOutputTimedOut,
    failureKind,
    oomScoreWrapperSelected: params.exit.oomScoreWrapperSelected,
    message: reason,
    reason: joinExecFailureOutput(params.aggregated, reason),
  };
}


// --- symbol restored (sandbox r181) ---
export function joinExecFailureOutput(aggregated: string, reason: string) {
  return aggregated ? `${aggregated}\n\n${reason}` : reason;
}
