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

export type ModelProviderAuthMode = NonNullable<ModelProviderSchemaInput["auth"]>;

export type ModelProviderIconConfig = NonNullable<ModelProviderSchemaInput["icon"]>;

export type ModelProviderLocalServiceConfig = NonNullable<ModelProviderSchemaInput["localService"]>;

export type ModelDefinitionConfig = Omit<
  ModelDefinitionSchemaInput,
  "reasoning" | "input" | "cost" | "maxTokens" | "agentRuntime" | "mediaInput" | "compat"
> & {
  inference?: ModelInferenceCapabilities;
  parameterCount?: number;
  family?: string;
  reasoning: boolean;
  input: NonNullable<ModelDefinitionSchemaInput["input"]>;
  cost: RawModelCostConfig;
  maxTokens: number;
  agentRuntime?: AgentRuntimePolicyConfig;
  compat?: ModelCompatConfig;
  mediaInput?: ModelMediaInputConfig;
  /**
   * Internal provenance: reasoning effort metadata (compat effort fields and
   * thinkingLevelMap) was copied from the provider's live model catalog rather
   * than authored in operator config. Runtime-refreshed provider capabilities
   * may replace those fields. Never parsed from user config; never projected
   * to clients.
   */
  catalogReasoningEfforts?: boolean;
};

export type ModelProviderConfig = Omit<
  ModelProviderSchemaInput,
  "baseUrl" | "models" | "apiKey" | "headers" | "request" | "agentRuntime"
> & {
  baseUrl: string;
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
  headers?: Record<string, SecretInput>;
  request?: ConfiguredModelProviderRequest;
  agentRuntime?: AgentRuntimePolicyConfig;
  models: ModelDefinitionConfig[];
};

export type ModelProviderDeclarationConfig = ModelProviderConfig;

export type ModelProviderConfigInput = Partial<ModelProviderConfig>;

export type BedrockDiscoveryConfig = {
  enabled?: boolean;
  region?: string;
  providerFilter?: string[];
  refreshInterval?: number;
  defaultContextWindow?: number;
  defaultMaxTokens?: number;
};

export type ModelCatalogRefreshConfig = NonNullable<ModelsSchemaInput["catalogRefresh"]>;

export type ModelsConfig = Omit<ModelsSchemaInput, "providers"> & {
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

export type ModelsConfigInput = Omit<ModelsConfig, "providers"> & {
  providers?: Record<string, ModelProviderConfigInput>;
};
