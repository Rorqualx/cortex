import { sha256HexPrefixCore } from "@openclaw/normalization-core/node-crypto";
import { normalizeAgentId } from "../../../routing/session-key.js";

export function resolveSessionBoundaryPromptCacheKey(params: {
  api: string;
  agentId: string;
  provider: string;
  modelId: string;
  baseUrl?: string;
  authProfileId?: string;
  promptCacheKey?: string;
}): string | undefined {
  const explicit = params.promptCacheKey?.trim();
  if (explicit) {
    return explicit;
  }
  if (!params.api.includes("openai")) {
    return undefined;
  }
  const scope = JSON.stringify([
    params.agentId,
    params.provider,
    params.api,
    params.baseUrl ?? null,
    params.modelId,
    params.authProfileId ?? null,
  ]);
  return `openclaw-${sha256HexPrefixCore(scope, 32)}`;
}


// --- symbols restored (sandbox v5) ---

export function resolveWebchatPromptCacheKey(params: {
  agentId: string;
  model: string;
  provider: string;
  sessionKey: string;
}): string {
  const digest = sha256HexPrefixCore(
    [
      "v1",
      params.provider.trim().toLowerCase(),
      params.model.trim(),
      normalizeAgentId(params.agentId),
      params.sessionKey,
    ].join("\0"),
    32,
  );
  return `openclaw-webchat-${digest}`;
}
