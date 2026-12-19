import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";

export const deliveredMessageTextKey = Symbol.for("openclaw.messageDelivery.deliveredText");
export const progressPostKey = Symbol.for("openclaw.messageDelivery.progressPost");
const progressSendKey = Symbol.for("openclaw.messageDelivery.progressSend");
export type ProgressPost = {
  text: string;
  normalized: string;
  channel: string;
  accountId?: string;
  channelId?: string;
  teamId?: string;
  messageIds: readonly string[];
};
export function visibleMessageText(text: string) {
  return { text, normalized: normalizeTextForComparison(text) };
}

export type MessagingToolEvidence = {
  [deliveredMessageTextKey]?: string;
  [progressPostKey]?: ProgressPost;
  [progressSendKey]?: true;
};

export type MessagingToolText = MessagingToolEvidence & { text?: string };

export function currentMessagingToolText(target: MessagingToolText): string | undefined {
  return target[progressPostKey]?.text ?? target[deliveredMessageTextKey] ?? target.text;
}

export function getProgressPost(owner?: object & MessagingToolEvidence) {
  return owner?.[progressPostKey];
}

export function isProgressSend(send: object & MessagingToolEvidence) {
  return send[progressSendKey] === true;
}

export function progressSendMark(toolName: string, args: Record<string, unknown>) {
  return toolName === "message" && args.final === false ? { [progressSendKey]: true as const } : {};
}

export function projectMessagingToolText(
  requested?: string,
  delivered?: string,
): MessagingToolText {
  if (delivered !== undefined && delivered !== requested) {
    return { [deliveredMessageTextKey]: delivered };
  }
  return requested ? { text: requested } : {};
}

export function normalizeTextForComparison(text: string): string {
  return normalizeLowercaseStringOrEmpty(text)
    .replace(/\p{Emoji_Presentation}|\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveCurrentSourceMessagingToolPartial(
  state: {
    currentSourceMessagingToolHeldPartial?: string;
    currentSourceMessagingToolSentTexts: Array<{ text: string; normalized: string }>;
  },
  params: {
    evtType: "text_delta" | "text_start" | "text_end";
    text: string;
    visibleDelta: string;
  },
): { hold: boolean; text: string } {
  const held = state.currentSourceMessagingToolHeldPartial;
  const text =
    held && params.evtType === "text_delta" && !params.text.startsWith(held)
      ? `${held}${params.visibleDelta || params.text}`
      : params.text;
  const normalized = state.currentSourceMessagingToolSentTexts.length
    ? normalizeTextForComparison(text)
    : "";
  const hold =
    Boolean(normalized) &&
    state.currentSourceMessagingToolSentTexts.some(
      (sent) => sent.normalized === normalized || sent.normalized.startsWith(normalized),
    );
  state.currentSourceMessagingToolHeldPartial = hold ? text : undefined;
  return { hold, text };
}

const MIN_DUPLICATE_TEXT_LENGTH = 10;

const MIN_SUBSTRING_DUPLICATE_RATIO = 0.5;

export function isMessagingToolDuplicateNormalized(
  normalized: string,
  normalizedSentTexts: string[],
): boolean {
  if (normalizedSentTexts.length === 0) {
    return false;
  }
  if (!normalized || normalized.length < MIN_DUPLICATE_TEXT_LENGTH) {
    return false;
  }
  return normalizedSentTexts.some((normalizedSent) => {
    if (!normalizedSent || normalizedSent.length < MIN_DUPLICATE_TEXT_LENGTH) {
      return false;
    }
    if (normalized.includes(normalizedSent)) {
      return normalizedSent.length >= normalized.length * MIN_SUBSTRING_DUPLICATE_RATIO;
    }
    return (
      normalizedSent.includes(normalized) &&
      normalized.length >= normalizedSent.length * MIN_SUBSTRING_DUPLICATE_RATIO
    );
  });
}

export function isMessagingToolDuplicate(text: string, sentTexts: string[]): boolean {
  if (sentTexts.length === 0) {
    return false;
  }
  const normalized = normalizeTextForComparison(text);
  if (!normalized || normalized.length < MIN_DUPLICATE_TEXT_LENGTH) {
    return false;
  }
  return sentTexts.some((sentText) =>
    isMessagingToolDuplicateNormalized(normalized, [normalizeTextForComparison(sentText)]),
  );
}
