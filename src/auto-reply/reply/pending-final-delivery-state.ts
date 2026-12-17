// Recovery admission must not load outbound normalization or provider runtime to inspect text.
import { trimTextPreservingCode } from "../../shared/text/text-projection.js";
import { stripInternalMetadataForDisplay } from "./display-text-sanitize.js";
import type { SessionEntry } from "../../config/sessions/types.js";

/** Sanitizes pending final delivery text before channel-visible output. */
export function sanitizePendingFinalDeliveryText(text: string): string {
  return trimTextPreservingCode(stripInternalMetadataForDisplay(text));
}


// --- symbol restored (sandbox r151) ---
export const PENDING_FINAL_DELIVERY_CLEAR_PATCH = {
  pendingFinalDelivery: undefined,
} as const satisfies Partial<SessionEntry>;
