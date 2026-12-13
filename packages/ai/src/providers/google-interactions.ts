import { createAssistantOutput } from "../transports/assistant-output.js";
import type { SimpleStreamOptions, StreamFunction } from "../types.js";
import { AssistantMessageEventStream } from "../utils/event-stream.js";
import {
  resolveGoogleInteractionsApiKey,
  runGoogleInteractionsLifecycle,
} from "./google-interactions-shared.js";
import {
  buildGoogleInteractionsSimpleThinking,
  type GoogleProviderOptions,
} from "./google-shared.js";
import { buildBaseOptions } from "./simple-options.js";

let toolCallCounter = 0;

export const streamGoogleInteractions: StreamFunction<
  "google-interactions",
  GoogleProviderOptions
> = (model, context, options) => {
  const stream = new AssistantMessageEventStream();
  const output = createAssistantOutput(model, "google-interactions");

  void runGoogleInteractionsLifecycle({
    stream,
    model,
    output,
    options,
    context,
    nextToolCallId: (name) => `${name}_${Date.now()}_${++toolCallCounter}`,
  });

  return stream;
};

export const streamSimpleGoogleInteractions: StreamFunction<
  "google-interactions",
  SimpleStreamOptions
> = (model, context, options) => {
  const apiKey = resolveGoogleInteractionsApiKey(model, options);
  if (!apiKey) {
    throw new Error(`No API key for provider: ${model.provider}`);
  }

  const base = buildBaseOptions(model, options, apiKey);
  return streamGoogleInteractions(model, context, {
    ...base,
    thinking: buildGoogleInteractionsSimpleThinking(model, options),
  } satisfies GoogleProviderOptions);
};

// --- Quota functions ported from upstream (sandbox experiment; the fork's plugin-sdk
// chain needs them at source — previously satisfied only by stale dist artifacts) ---
type ModelRequestHeaders = Record<string, string | null>;

function asOptionalRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readStringField(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function parseQuotaJson(input: string): unknown {
  return JSON.parse(input);
}

function normalizeGoogleInteractionsBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  return /^https:\/\/generativelanguage\.googleapis\.com$/i.test(normalized)
    ? "https://generativelanguage.googleapis.com/v1beta"
    : normalized;
}

export function buildGooglePerUserQuotaRequest(params: {
  baseUrl: string;
  accessToken: string;
  headers: ModelRequestHeaders;
  userAgent: string | null;
}): { url: string; headers: ModelRequestHeaders } {
  const { headers } = params;
  for (const name of Object.keys(headers)) {
    if (
      [
        "x-goog-api-key",
        "x-goog-user-project",
        "dpop",
        "authorization",
        "content-type",
        "user-agent",
      ].includes(name.toLowerCase())
    ) {
      delete headers[name];
    }
  }
  headers.Authorization = `Bearer ${params.accessToken}`;
  headers["Content-Type"] = "application/json";
  headers["User-Agent"] = params.userAgent;
  return {
    url: `${normalizeGoogleInteractionsBaseUrl(params.baseUrl)}/interactions:createPerUserQuota`,
    headers,
  };
}

export function readGooglePlanErrorCode(
  errorText: string,
  status: number,
  modelId: string,
):
  | "google_plan_not_on_plan"
  | "google_plan_region_unsupported"
  | "google_plan_allowance_exhausted"
  | "google_plan_unavailable"
  | "google_plan_permission_propagating"
  | undefined {
  if (status === 503 || status === 504) {
    return "google_plan_unavailable";
  }
  if (
    status === 403 &&
    /\bpropagation of the new permission may take a few minutes\b/i.test(errorText) &&
    !/ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes|SERVICE_DISABLED|OAuth client is not authorized/i.test(
      errorText,
    )
  ) {
    return "google_plan_permission_propagating";
  }
  if (status !== 400 && status !== 429) {
    return undefined;
  }
  let error: Record<string, unknown> | undefined;
  try {
    const json = errorText.trimStart();
    const parsed = parseQuotaJson(
      json.startsWith("{") || json.startsWith("[")
        ? json
        : (/^data:\s*(.+)$/m.exec(json)?.[1] ?? json),
    );
    const envelope = asOptionalRecord(Array.isArray(parsed) ? parsed[0] : parsed);
    error = asOptionalRecord(envelope?.error) ?? envelope;
  } catch {
    error = undefined;
  }
  if (status === 400) {
    const message = readStringField(error, "message");
    if (
      error?.code === "invalid_request" &&
      message === `Model ${modelId} is not supported for per-user quota requests.`
    ) {
      return "google_plan_not_on_plan";
    }
    if (
      (error?.code === "invalid_request" ||
        error?.code === "failed_precondition" ||
        error?.code === 400) &&
      (message === "User location is not supported" ||
        message === "User location is not supported for the API use.")
    ) {
      return "google_plan_region_unsupported";
    }
    return undefined;
  }
  let minuteQuota = false;
  let monthlyQuota = false;
  let zeroQuota = false;
  for (const value of Array.isArray(error?.details) ? error.details : []) {
    const detail = asOptionalRecord(value);
    let identifiers: unknown[] = [];
    if (detail?.["@type"] === "type.googleapis.com/google.rpc.QuotaFailure") {
      identifiers = (Array.isArray(detail.violations) ? detail.violations : []).flatMap(
        (violation) => {
          const quota = asOptionalRecord(violation);
          zeroQuota ||= quota?.quotaValue === 0 || quota?.quotaValue === "0";
          return [quota?.quotaId, quota?.quotaMetric];
        },
      );
    } else if (detail?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo") {
      const metadata = asOptionalRecord(detail.metadata);
      identifiers = [detail.reason, metadata?.quota_limit, metadata?.quota_metric];
    }
    for (const identifier of identifiers) {
      if (typeof identifier !== "string") {
        continue;
      }
      if (/month|per[_-]?30[_-]?days/i.test(identifier)) {
        monthlyQuota = true;
      }
      minuteQuota ||= /per[_-]?minute/i.test(identifier);
    }
  }
  if (zeroQuota) {
    return "google_plan_not_on_plan";
  }
  return monthlyQuota ||
    (!minuteQuota &&
      /\bmonthly\b.*\b(?:allowance|limit)\b|\b(?:allowance|limit)\b.*\bmonthly\b|\bAI Ultra\b.*\ballowance\b/i.test(
        readStringField(error, "message") ?? errorText,
      ))
    ? "google_plan_allowance_exhausted"
    : undefined;
}
