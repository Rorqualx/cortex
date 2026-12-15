// Classifies thrown context-engine failures that describe the current request
// (rate limits, quota exhaustion, upstream timeouts) rather than engine
// instability. Transient failures must never latch a process-lifetime
// quarantine: one GLM 429 used to disable a custom engine until restart.
const TRANSIENT_ERROR_PATTERNS: readonly RegExp[] = [
  /\b(?:408|429|502|503|504)\b/,
  /rate[\s_-]?limit/i,
  /usage limit/i,
  /weekly\/monthly limit/i,
  /quota/i,
  /"code"\s*:\s*"(?:1308|1309|1310|1311)"/,
  /\bcode[=:\s]+(?:1308|1309|1310|1311)\b/i,
  /ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|EAI_AGAIN|ENOTFOUND|socket hang up|timed? ?out/i,
];

function collectErrorText(error: unknown, depth = 0): string {
  if (error === null || error === undefined || depth > 4) {
    return "";
  }
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    const code =
      typeof (error as { code?: unknown }).code === "string" ||
      typeof (error as { code?: unknown }).code === "number"
        ? ` code=${String((error as { code?: unknown }).code)}`
        : "";
    return `${error.name}: ${error.message}${code} ${collectErrorText((error as { cause?: unknown }).cause, depth + 1)}`;
  }
  if (typeof error === "object") {
    const record = error as { message?: unknown; code?: unknown; cause?: unknown; error?: unknown };
    const parts = [
      typeof record.message === "string" ? record.message : "",
      typeof record.code === "string" || typeof record.code === "number" ? String(record.code) : "",
      collectErrorText(record.cause, depth + 1),
      collectErrorText(record.error, depth + 1),
    ];
    return parts.filter(Boolean).join(" ");
  }
  return String(error);
}

export function isTransientContextEngineError(error: unknown): boolean {
  const text = collectErrorText(error);
  if (!text) {
    return false;
  }
  return TRANSIENT_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}
