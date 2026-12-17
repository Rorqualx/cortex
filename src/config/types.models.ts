import type { ModelInferenceCapabilities } from "@openclaw/model-catalog-core/model-catalog-types";
import type { z } from "zod";
import type { ModelDataMediaInputConfig } from "../../packages/llm-core/src/model-data.js";
import type { OpenAICompletionsCompat, RawModelCostConfig } from "../llm/types.js";
import type { ModelApi } from "./model-config-vocabulary.js";
import type { AgentRuntimePolicyConfig } from "./types.agents-shared.js";
import type { ConfiguredModelProviderRequest } from "./types.provider-request.js";
import type { SecretInput } from "./types.secrets.js";
import type { ModelsConfigSchema } from "./zod-schema.core.js";
import type { ModelCompatConfig } from "./zod-schema.model-compat.js";

export type { ModelCompatConfig } from "./zod-schema.model-compat.js";

export {
  MODEL_APIS,
  MODEL_THINKING_FORMATS,
  isModelThinkingFormat,
  type ModelApi,
  type SupportedThinkingFormat,
} from "./model-config-vocabulary.js";

type ModelsSchemaInput = NonNullable<z.input<typeof ModelsConfigSchema>>;

type ModelProviderSchemaInput = NonNullable<ModelsSchemaInput["providers"]>[string];

type ModelDefinitionSchemaInput = NonNullable<ModelProviderSchemaInput["models"]>[number];

export type ModelMediaInputConfig = ModelDataMediaInputConfig;

/** Authentication mode expected by a configured model provider. */
export type ModelProviderAuthMode = NonNullable<ModelProviderSchemaInput["auth"]>;

/** Display-only provider artwork, resolved by the Gateway asset owner. */
export type ModelProviderIconConfig = NonNullable<ModelProviderSchemaInput["icon"]>;

export type ModelProviderLocalServiceConfig = NonNullable<ModelProviderSchemaInput["localService"]>;

export type ModelDefinitionConfig = Omit<
  ModelDefinitionSchemaInput,
  "reasoning" | "input" | "cost" | "maxTokens" | "agentRuntime" | "mediaInput" | "compat"
> & {
  /** Route-bound discovery capabilities; not a user config option. */
  inference?: ModelInferenceCapabilities;
  /** Internal discovery metadata; not a user config option. */
  parameterCount?: number;
  /** Provider/catalog-declared canonical family; internal metadata, not a user config option. */
  family?: string;
  /** Whether the model supports reasoning/thinking controls. */
  reasoning: boolean;
  /** Supported input modalities for routing and media-tool selection. */
  input: NonNullable<ModelDefinitionSchemaInput["input"]>;
  /** Token pricing in USD per million tokens. */
  cost: RawModelCostConfig;
  /** Maximum completion/output token budget. */
  maxTokens: number;
  /** Optional agent execution runtime override for this provider/model pair. */
  agentRuntime?: AgentRuntimePolicyConfig;
  /** Provider compatibility flags for payload shaping and feature gating. */
  compat?: ModelCompatConfig;
  /** Media input limits used by routing and preflight compression. */
  mediaInput?: ModelMediaInputConfig;
};

export type ModelProviderConfig = Omit<
  ModelProviderSchemaInput,
  "baseUrl" | "models" | "apiKey" | "headers" | "request" | "agentRuntime"
> & {
  baseUrl: string;
  /** API key or secret reference for this provider. */
  apiKey?: SecretInput;
  /** Authentication mode used when resolving credentials for this provider. */
  auth?: ModelProviderAuthMode;
  /** Default API adapter for models under this provider. */
  api?: ModelApi;
  /**
   * Live model-list discovery lifecycle. "refreshable" opts this provider into
   * periodic /models polling that auto-populates new models and flags vanished
   * ones deprecated; defaults to "static" (no polling). See src/model-catalog.
   */
  discovery?: "static" | "refreshable";
  /** Provider-level default context window. */
  contextWindow?: number;
  /** Provider-level effective runtime context cap. */
  contextTokens?: number;
  /** Provider-level default max output tokens. */
  maxTokens?: number;
  /** Provider request timeout in seconds. */
  timeoutSeconds?: number;
  /** Optional provider deployment/API region used by provider plugins that expose regional endpoints. */
  region?: string;
  injectNumCtxForOpenAICompat?: boolean;
  /** Provider-specific runtime parameters interpreted by provider plugins. */
  params?: Record<string, unknown>;
  /** Optional local service to start before calling this provider. */
  localService?: ModelProviderLocalServiceConfig;
  /** Secret-bearing headers merged into provider requests. */
  headers?: Record<string, SecretInput>;
  /** Provider request transport/retry overrides. */
  request?: ConfiguredModelProviderRequest;
  /** Optional default agent execution runtime for models under this provider. */
  agentRuntime?: AgentRuntimePolicyConfig;
  /** Model catalog entries exposed by this provider. */
  models: ModelDefinitionConfig[];
};

/** Fully materialized provider declaration emitted by provider catalog plugins. */
export type ModelProviderDeclarationConfig = ModelProviderConfig;

/** User config input shape before provider defaults/models are materialized. */
export type ModelProviderConfigInput = Partial<ModelProviderConfig>;

export type BedrockDiscoveryConfig = {
  enabled?: boolean;
  region?: string;
  providerFilter?: string[];
  /** Discovery cache refresh interval in seconds. */
  refreshInterval?: number;
  /** Context window applied when discovery cannot infer one. */
  defaultContextWindow?: number;
  /** Max output tokens applied when discovery cannot infer one. */
  defaultMaxTokens?: number;
};

export type ModelCatalogRefreshConfig = NonNullable<ModelsSchemaInput["catalogRefresh"]>;

export type ModelsConfig = Omit<ModelsSchemaInput, "providers"> & {
  /** Configured provider catalog keyed by provider id. */
  providers?: Record<string, ModelProviderConfig>;
  /** Hosted model catalog refresh settings. */
  catalogRefresh?: ModelCatalogRefreshConfig;
  /**
   * Cadence (hours) of the gateway background refresh that discovers live models
   * for `discovery: "refreshable"` providers and reassigns deprecated pins.
   * Default 24; 0 disables the periodic task (manual `openclaw models refresh`
   * and `openclaw doctor --fix` still work).
   */
  refreshIntervalHours?: number;
};

/** Top-level models config input before provider entries are normalized. */
export type ModelsConfigInput = Omit<ModelsConfig, "providers"> & {
  providers?: Record<string, ModelProviderConfigInput>;
};
