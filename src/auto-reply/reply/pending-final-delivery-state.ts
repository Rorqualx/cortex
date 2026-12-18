import { trimTextPreservingCode } from "../../shared/text/text-projection.js";
import { stripInternalMetadataForDisplay } from "./display-text-sanitize.js";
import type { SessionEntry } from "../../config/sessions/types.js";

export function sanitizePendingFinalDeliveryText(text: string): string {
  return trimTextPreservingCode(stripInternalMetadataForDisplay(text));
}

export const PENDING_FINAL_DELIVERY_CLEAR_PATCH = {
  pendingFinalDelivery: undefined,
} as const satisfies Partial<SessionEntry>;
