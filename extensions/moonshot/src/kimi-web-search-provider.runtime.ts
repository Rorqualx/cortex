import { sha256Hex } from "openclaw/plugin-sdk/node-crypto-runtime";
import {
  createProviderHttpError,
  normalizeBaseUrl,
  readProviderJsonObjectResponse,
} from "openclaw/plugin-sdk/provider-http";
import type { OpenClawConfig } from "openclaw/plugin-sdk/provider-onboard";
import {
  externalContentStamp,
  buildSearchCacheKey,
  buildUnsupportedSearchFilterResponse,
  DEFAULT_SEARCH_COUNT,
  mergeScopedSearchConfig,
  readCachedSearchPayload,
  readWebSearchApiKey,
  readWebSearchQueryAndCount,
  resolveProviderWebSearchPluginConfig,
  resolveSearchCacheTtlMs,
  resolveSearchCount,
  resolveSearchTimeoutSeconds,
  resolveSiteName,
  setProviderWebSearchPluginConfigValue,
  type SearchConfigRecord,
  type WebSearchProviderSetupContext,
  withTrustedWebSearchEndpoint,
  wrapWebContent,
  writeCachedSearchPayload,
} from "openclaw/plugin-sdk/provider-web-search";
import {
  asNonArrayRecord,
  isRecord,
  normalizeOptionalString,
} from "openclaw/plugin-sdk/string-coerce-runtime";
import {
  isNativeMoonshotBaseUrl,
  MOONSHOT_BASE_URL,
  MOONSHOT_CN_BASE_URL,
} from "../provider-catalog.js";

const DEFAULT_KIMI_BASE_URL = MOONSHOT_BASE_URL;

// Kimi Code (api.kimi.com) exposes an Anthropic-compatible messages endpoint
// with a server-side web_search tool instead of the Moonshot search API.
const KIMI_CODE_WEB_SEARCH_TOOL = {
  type: "web_search_20250305",
  name: "web_search",
} as const;

const KIMI_CODE_ANTHROPIC_VERSION = "2023-06-01";
const KIMI_CODE_DEFAULT_MODEL = "kimi-for-coding";
const KIMI_CODE_MAX_TOKENS = 2048;

type KimiConfig = {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
};

function isKimiCodingBaseUrl(baseUrl: string): boolean {
  return /(^|[./])api\.kimi\.com(\/|$)/i.test(baseUrl.trim());
}

function buildKimiCodeMessagesEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return /\/v1$/.test(trimmed) ? trimmed + "/messages" : trimmed + "/v1/messages";
}

type KimiSearchResult = {
  content: string;
  citations: string[];
  grounded: boolean;
};

function throwMalformedKimiResponse(): never {
  throw new Error("Kimi API error: malformed JSON response");
}

function resolveKimiBaseUrl(kimi?: KimiConfig, openClawConfig?: OpenClawConfig): string {
  const explicitBaseUrl = normalizeOptionalString(kimi?.baseUrl);
  if (explicitBaseUrl) {
    return normalizeBaseUrl(explicitBaseUrl) || DEFAULT_KIMI_BASE_URL;
  }

  const moonshotBaseUrl = openClawConfig?.models?.providers?.moonshot?.baseUrl;
  if (typeof moonshotBaseUrl === "string") {
    const normalizedMoonshotBaseUrl = normalizeBaseUrl(moonshotBaseUrl);
    if (normalizedMoonshotBaseUrl && isNativeMoonshotBaseUrl(normalizedMoonshotBaseUrl)) {
      return normalizedMoonshotBaseUrl;
    }
  }

  return DEFAULT_KIMI_BASE_URL;
}

async function runKimiCodeSearch(params: {
  query: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutSeconds: number;
  signal?: AbortSignal;
}): Promise<KimiSearchResult> {
  const endpoint = buildKimiCodeMessagesEndpoint(params.baseUrl);
  const collectedCitations = new Set<string>();
  return withTrustedWebSearchEndpoint(
    {
      url: endpoint,
      timeoutSeconds: params.timeoutSeconds,
      signal: params.signal,
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + params.apiKey,
          "anthropic-version": KIMI_CODE_ANTHROPIC_VERSION,
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: KIMI_CODE_MAX_TOKENS,
          messages: [{ role: "user", content: params.query }],
          tools: [KIMI_CODE_WEB_SEARCH_TOOL],
        }),
      },
    },
    async (res): Promise<KimiSearchResult> => {
      if (!res.ok) {
        throw await createProviderHttpError(res, "Kimi API error");
      }
      const data = (await readProviderJsonObjectResponse(res, "Kimi API error")) as Record<
        string,
        unknown
      >;
      if (data.type === "error") {
        throw new Error(
          "Kimi API error: " + JSON.stringify(data.error ?? "unknown error").slice(0, 400),
        );
      }
      const content = data.content;
      if (!Array.isArray(content)) {
        throwMalformedKimiResponse();
      }
      const texts: string[] = [];
      let grounded = false;
      for (const block of content) {
        if (!isRecord(block)) {
          continue;
        }
        const blockType = normalizeOptionalString(block.type);
        if (blockType === "text") {
          const text = normalizeOptionalString(block.text);
          if (text) {
            texts.push(text);
          }
          continue;
        }
        if (blockType === "web_search_tool_result") {
          const results = Array.isArray(block.content) ? block.content : [];
          for (const entry of results) {
            if (!isRecord(entry)) {
              continue;
            }
            const url = normalizeOptionalString(entry.url);
            if (url) {
              collectedCitations.add(url);
              grounded = true;
            }
          }
        }
      }
      const text = texts.join("\n").trim();
      if (!text) {
        throwMalformedKimiResponse();
      }
      return {
        content: text,
        citations: [...collectedCitations],
        grounded: grounded || collectedCitations.size > 0,
      };
    },
  );
}

export async function executeKimiWebSearchProviderTool(
  ctx: { config?: OpenClawConfig; searchConfig?: SearchConfigRecord },
  args: Record<string, unknown>,
  opts?: { signal?: AbortSignal },
): Promise<Record<string, unknown>> {
  opts?.signal?.throwIfAborted();
  const searchConfig = mergeScopedSearchConfig(
    ctx.searchConfig,
    "kimi",
    resolveProviderWebSearchPluginConfig(ctx.config, "moonshot"),
  );
  const unsupportedResponse = buildUnsupportedSearchFilterResponse(args, "kimi");
  if (unsupportedResponse) {
    return unsupportedResponse;
  }

  const kimiConfig: KimiConfig = asNonArrayRecord(searchConfig?.kimi);
  const apiKey = readWebSearchApiKey(
    kimiConfig.apiKey,
    "plugins.entries.moonshot.config.webSearch.apiKey",
    ["KIMI_API_KEY", "MOONSHOT_API_KEY"],
  );
  if (!apiKey) {
    return {
      error: "missing_kimi_api_key",
      message:
        "web_search (kimi) needs a Moonshot API key. Set KIMI_API_KEY or MOONSHOT_API_KEY in the Gateway environment, or configure plugins.entries.moonshot.config.webSearch.apiKey. If you do not want to configure a search API key, use web_fetch for a specific URL or the browser tool for interactive pages.",
      docs: "https://docs.openclaw.ai/tools/web",
    };
  }

  const { query, count: requestedCount } = readWebSearchQueryAndCount(args, searchConfig);
  const count = resolveSearchCount(requestedCount, DEFAULT_SEARCH_COUNT);
  const baseUrl = resolveKimiBaseUrl(kimiConfig, ctx.config);
  const isKimiCode = isKimiCodingBaseUrl(baseUrl);
  const model = normalizeOptionalString(kimiConfig.model) ?? KIMI_CODE_DEFAULT_MODEL;
  const cacheKey = buildSearchCacheKey(
    isKimiCode
      ? ["kimi", sha256Hex(apiKey), query, baseUrl, count, model]
      : ["kimi", sha256Hex(apiKey), query, baseUrl, count],
  );
  const cacheTtlMs = resolveSearchCacheTtlMs(searchConfig);
  const cached = readCachedSearchPayload(cacheKey, cacheTtlMs);
  if (cached) {
    return cached;
  }

  const start = Date.now();
  const timeoutSeconds = resolveSearchTimeoutSeconds(searchConfig);
  const signal = opts?.signal;
  if (isKimiCode) {
    const result = await runKimiCodeSearch({
      query,
      apiKey,
      baseUrl,
      model,
      timeoutSeconds,
      signal,
    });
    opts?.signal?.throwIfAborted();
    if (!result.grounded) {
      return {
        error: "kimi_web_search_ungrounded",
        message:
          "Kimi returned a chat completion without native web-search grounding. Retry the query, switch to a structured provider such as Brave, or use web_fetch/browser for a specific URL.",
        query,
        provider: "kimi",
        model,
        docs: "https://docs.openclaw.ai/tools/kimi-search",
        tookMs: Date.now() - start,
      };
    }
    const codePayload = {
      query,
      provider: "kimi",
      model,
      tookMs: Date.now() - start,
      externalContent: externalContentStamp("kimi"),
      content: wrapWebContent(result.content),
      citations: result.citations,
    };
    writeCachedSearchPayload(cacheKey, codePayload, cacheTtlMs);
    return codePayload;
  }
  const results = await withTrustedWebSearchEndpoint(
    {
      url: `${baseUrl}/tools/search`,
      timeoutSeconds,
      signal,
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ text_query: query, limit: count }),
      },
    },
    async (res) => {
      if (!res.ok) {
        throw await createProviderHttpError(res, "Kimi API error");
      }

      const data = await readProviderJsonObjectResponse(res, "Kimi API error");
      if (!Array.isArray(data.search_results)) {
        throw new Error("Kimi API error: malformed JSON response");
      }
      return data.search_results.slice(0, count).map((entry) => {
        const result = asNonArrayRecord(entry);
        const title = normalizeOptionalString(result.title);
        const url = normalizeOptionalString(result.url) ?? "";
        const description = normalizeOptionalString(result.snippet);
        const date = normalizeOptionalString(result.date);
        return {
          title: title ? wrapWebContent(title, "web_search") : "",
          url,
          description: description ? wrapWebContent(description, "web_search") : "",
          // Provider metadata is page-controlled text; keep only values that cannot carry prose.
          published: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
          siteName: resolveSiteName(url) || undefined,
        };
      });
    },
  );
  opts?.signal?.throwIfAborted();
  const payload = {
    query,
    provider: "kimi",
    count: results.length,
    tookMs: Date.now() - start,
    externalContent: externalContentStamp("kimi"),
    results,
  };
  writeCachedSearchPayload(cacheKey, payload, cacheTtlMs);
  return payload;
}

export async function runKimiSearchProviderSetup(
  ctx: WebSearchProviderSetupContext,
): Promise<WebSearchProviderSetupContext["config"]> {
  const existingPluginConfig = resolveProviderWebSearchPluginConfig(ctx.config, "moonshot");
  // Normalize trailing slashes so initialValue matches canonical option values.
  const normalizedBaseUrl = normalizeBaseUrl(
    normalizeOptionalString(existingPluginConfig?.baseUrl),
  );

  const isCustomBaseUrl = normalizedBaseUrl && !isNativeMoonshotBaseUrl(normalizedBaseUrl);
  const regionOptions: Array<{ value: string; label: string; hint?: string }> = [];
  if (isCustomBaseUrl) {
    regionOptions.push({
      value: normalizedBaseUrl,
      label: `Keep current (${normalizedBaseUrl})`,
      hint: "custom endpoint",
    });
  }
  regionOptions.push(
    {
      value: MOONSHOT_BASE_URL,
      label: "Moonshot API key (.ai)",
      hint: "api.moonshot.ai",
    },
    {
      value: MOONSHOT_CN_BASE_URL,
      label: "Moonshot API key (.cn)",
      hint: "api.moonshot.cn",
    },
  );

  const baseUrl = await ctx.prompter.select<string>({
    message: "Kimi API region",
    options: regionOptions,
    initialValue: normalizedBaseUrl || MOONSHOT_BASE_URL,
  });

  const next = { ...ctx.config };
  setProviderWebSearchPluginConfigValue(next, "moonshot", "baseUrl", baseUrl);
  return next;
}
