/** Token that marks a heartbeat response as an acknowledgement with no user notification. */
export const HEARTBEAT_TOKEN = "HEARTBEAT_OK";
/** Token that marks an auto-reply response as intentionally silent. */
export const SILENT_REPLY_TOKEN = "NO_REPLY";

const HARMONY_CHANNEL_MARKER_RE = /^\s*(?:set-thought\s+)?<[\w]*\|[^>]*>\s*$/;
const BOX_DRAWING_HR_ONLY_RE = /^\s*─{3,}\s*$/;

export function isInternalFormattingArtifact(text: string | undefined): boolean {
  if (!text) {
    return false;
  }
  return HARMONY_CHANNEL_MARKER_RE.test(text) || BOX_DRAWING_HR_ONLY_RE.test(text);
}

/** Returns true only for the exact, case-insensitive whole-reply control token. */
export function isSilentReplyText(text?: string): boolean {
  const trimmed = text?.trim();
  return (
    trimmed?.length === SILENT_REPLY_TOKEN.length && trimmed.toUpperCase() === SILENT_REPLY_TOKEN
  );
}


// --- symbols restored (sandbox v5) ---

export function startsWithSilentToken(
  text: string | undefined,
  token: string = SILENT_REPLY_TOKEN,
): boolean {
  if (!text) {
    return false;
  }
  if (getSilentLeadingAttachedRegex(token).test(text)) {
    return true;
  }
  const leading = getSilentLeadingRegex(token).exec(text);
  // Only the separator after the final sentinel establishes a boundary; a
  // leading blank line must not turn same-line token mentions into controls.
  if (!leading || !/[\r\n]/.test(leading[2] ?? "")) {
    return false;
  }
  return text.slice(leading[0].length).trimStart().length > 0;
}


// --- symbols restored (sandbox v5) ---

export function stripLeadingSilentToken(text: string, token: string = SILENT_REPLY_TOKEN): string {
  return text.replace(getSilentLeadingRegex(token), "").trim();
}


// --- symbol restored (sandbox r118) ---
export function isSilentReplyPrefixText(
  text: string | undefined,
  token: string = SILENT_REPLY_TOKEN,
): boolean {
  if (!text) {
    return false;
  }
  const tokenUpper = token.toUpperCase();
  const trimmed = text.trimStart();
  // Uppercasing never shortens text, so overlong candidates cannot match.
  // Reject before scanning each streamed reply's growing buffer.
  if (!trimmed || trimmed.length > tokenUpper.length) {
    return false;
  }
  const normalized = trimmed.toUpperCase();
  // Guard against suppressing natural-language "No..." text while still
  // catching uppercase lead fragments like "NO" from streamed NO_REPLY.
  if (trimmed !== normalized || normalized.length < 2 || !tokenUpper.startsWith(normalized)) {
    return false;
  }
  // Full-token match is safe for any token.
  if (normalized.includes("_") || normalized === tokenUpper) {
    return true;
  }
  // For custom tokens containing non-letter characters (digits, hyphens),
  // only match if the prefix includes at least one non-letter character
  // from the token. Otherwise, a pure-letter prefix like "HE" for "HELP-QUIET"
  // would suppress natural language that happens to share that prefix (#100007).
  if (/[^A-Z_]/.test(tokenUpper)) {
    return /[^A-Z_]/.test(normalized);
  }
  return tokenUpper === SILENT_REPLY_TOKEN && normalized === "NO";
}


// --- symbol restored (sandbox r121, depth-walker) ---
export function isSilentReplyPayloadText(
  text: string | undefined,
  token: string = SILENT_REPLY_TOKEN,
): boolean {
  const trimmed = text?.trim();
  return (
    isSilentReplyText(text, token) ||
    // Final fragments need the underscore; a complete answer of "NO" is legitimate text.
    (token === SILENT_REPLY_TOKEN &&
      trimmed?.startsWith("NO_") === true &&
      isSilentReplyPrefixText(trimmed, token)) ||
    isSilentReplyJsonText(text, token) ||
    isReasoningPrefixedSilentReplyText(text, token)
  );
}


// --- symbol restored (sandbox auto-final2) ---
export function stripSilentToken(text: string, token: string = SILENT_REPLY_TOKEN): string {
  const tail = getSilentTrailingRegex(token).exec(text)?.[1]?.length ?? 0;
  return text.slice(0, text.length - tail).trim();
}
