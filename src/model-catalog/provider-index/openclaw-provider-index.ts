// Bundled OpenClaw provider index advertises pre-install provider metadata for model picker discovery.
import type { OpenClawProviderIndex } from "./types.js";

// OpenClaw-owned preview metadata for providers whose plugins may not be
// installed yet. Installed plugin manifests remain authoritative; this index is
// a fallback for installable-provider and pre-install model picker surfaces.
// Preview catalogs use the shared model catalog type, but intentionally keep to
// stable display fields unless runtime adapter metadata is kept in sync with
// the installed plugin manifest.
// When a bundled provider moves to an external package, keep its provider id
// here and add plugin package metadata so pre-install surfaces do not disappear
// before the user installs the new package.
export const OPENCLAW_PROVIDER_INDEX = {
  version: 1,
  providers: {
    moonshot: {
      id: "moonshot",
      name: "Moonshot AI",
      plugin: {
        id: "moonshot",
      },
      docs: "/providers/moonshot",
      categories: ["cloud", "llm"],
      previewCatalog: {
        models: [
          {
            id: "kimi-k2.6",
            name: "Kimi K2.6",
            input: ["text", "image"],
            contextWindow: 262144,
          },
          {
            id: "kimi-k3",
            name: "Kimi K3",
            reasoning: true,
            input: ["text", "image"],
            contextWindow: 1048576,
          },
          {
            id: "kimi-k2.7-code",
            name: "Kimi K2.7 Code",
            reasoning: true,
            input: ["text", "image"],
            contextWindow: 262144,
          },
          {
            id: "kimi-k2.7-code-highspeed",
            name: "Kimi K2.7 Code HighSpeed",
            reasoning: true,
            input: ["text", "image"],
            contextWindow: 262144,
          },
        ],
      },
    },
    deepseek: {
      id: "deepseek",
      name: "DeepSeek",
      plugin: {
        id: "deepseek",
      },
      docs: "/providers/deepseek",
      categories: ["cloud", "llm"],
      previewCatalog: {
        models: [
          {
            // 2026-09 DeepSeek alias consolidation: deepseek-v4-flash (and the
            // experimental vision variant) were folded into `deepseek-flash`.
            // Pins on the retired ids are repointed here by doctor --fix.
            // 2026-10-09: aligned with the plugin manifest — V4.1 Flash is the
            // current served generation and accepts image input.
            // 2026-11-08: verified on api-docs.deepseek.com that both retired
            // ids now silently serve the snapshot DeepSeek-V4.1-Flash-1017 at
            // Flash pricing. Discovery stamps alias→snapshot upgrade links so
            // doctor --fix can distinguish future silent re-points.
            id: "deepseek-flash",
            name: "DeepSeek V4.1 Flash",
            input: ["text", "image"],
            reasoning: true,
            contextWindow: 1000000,
            // 2026-10-13: surface reasoning_effort as a DeepSeek capability
            // pre-install (aligns with the plugin manifest compat tier). The
            // deepseek thinkingFormat dialect emits `thinking: { type }` plus
            // top-level `reasoning_effort` (extra-params.ts DeepSeek V4 wrapper).
            compat: {
              thinkingFormat: "deepseek",
              supportsReasoningEffort: true,
            },
          },
          {
            id: "deepseek-v4-flash",
            name: "DeepSeek V4 Flash",
            input: ["text"],
            reasoning: true,
            contextWindow: 1000000,
            status: "deprecated",
            statusReason: "Consolidated into deepseek-flash by DeepSeek's 2026-09 alias rename.",
            replacedBy: "deepseek-flash",
          },
          {
            // Experimental vision-input variant of V4 Flash. Capability-flagged
            // only — deliberately NOT added to delegation router defaults or
            // priority chains, so nothing auto-routes to an exp model.
            id: "deepseek-v4-flash-vision-exp",
            name: "DeepSeek V4 Flash Vision (Experimental)",
            input: ["text", "image"],
            reasoning: true,
            contextWindow: 1000000,
            status: "deprecated",
            statusReason:
              "Retired by the deepseek-flash consolidation. V4.1 Flash accepts image input, so repointing preserves modality.",
            replacedBy: "deepseek-flash",
          },
          {
            id: "deepseek-v4-pro",
            name: "DeepSeek V4 Pro",
            input: ["text"],
            reasoning: true,
            contextWindow: 1000000,
            compat: {
              thinkingFormat: "deepseek",
              supportsReasoningEffort: true,
            },
          },
          {
            id: "deepseek-chat",
            name: "DeepSeek Chat",
            input: ["text"],
            contextWindow: 1000000,
            status: "deprecated",
            replacedBy: "deepseek-flash",
          },
          {
            id: "deepseek-reasoner",
            name: "DeepSeek Reasoner",
            input: ["text"],
            reasoning: true,
            contextWindow: 1000000,
            status: "deprecated",
            // DeepSeek's deprecation notice maps reasoner → flash (thinking
            // mode). Flash already carries reasoning: true.
            replacedBy: "deepseek-flash",
          },
        ],
      },
    },
    minimax: {
      id: "minimax",
      name: "MiniMax",
      plugin: {
        id: "minimax",
      },
      docs: "/providers/minimax",
      categories: ["cloud", "llm"],
      previewCatalog: {
        models: [
          {
            // QW-5 (2026-12-07): M4 probe candidates (MSA2 sparse-attention
            // generation) — conservative display shape; the served-model probe
            // verifies availability after the /models reconcile.
            id: "MiniMax-M4",
            name: "MiniMax M4",
            input: ["text"],
            reasoning: true,
            contextWindow: 1000000,
          },
          {
            id: "MiniMax-M4-highspeed",
            name: "MiniMax M4 Highspeed",
            input: ["text"],
            reasoning: true,
            contextWindow: 1000000,
          },
          {
            id: "MiniMax-M3",
            name: "MiniMax M3",
            input: ["text"],
            reasoning: true,
            contextWindow: 1000000,
          },
        ],
      },
    },
    zai: {
      id: "zai",
      name: "Z.AI",
      plugin: {
        id: "zai",
      },
      docs: "/providers/zai",
      categories: ["cloud", "llm"],
      previewCatalog: {
        models: [
          {
            // QW-5 (2026-12-11): GLM-5.3 probe candidate — appears in production
            // serving traces (GC-ECO, arXiv:2612.16465) and the Coding Plan
            // default (plugin manifest / detect.ts). Shape mirrors the manifest:
            // newest generation first, 1M context, text-only until the
            // served-model probe verifies the modality matrix.
            id: "glm-5.3",
            name: "GLM-5.3",
            input: ["text"],
            reasoning: true,
            contextWindow: 1048576,
            compat: {
              codeMode: "preferred",
            },
          },
          {
            id: "glm-5.3-flash",
            name: "GLM-5.3-Flash",
            input: ["text", "image"],
            reasoning: true,
            contextWindow: 1048576,
            compat: {
              codeMode: "preferred",
            },
          },
          {
            id: "glm-5.2",
            name: "GLM-5.2",
            input: ["text"],
            reasoning: true,
            contextWindow: 1000000,
            compat: {
              codeMode: "preferred",
            },
          },
          {
            id: "glm-5.1",
            name: "GLM-5.1",
            input: ["text"],
            reasoning: true,
            contextWindow: 200000,
            compat: {
              codeMode: "preferred",
            },
          },
          {
            id: "glm-5-turbo",
            name: "GLM-5-Turbo",
            input: ["text"],
            reasoning: true,
            contextWindow: 200000,
          },
          {
            id: "glm-5v-turbo",
            name: "GLM-5V-Turbo",
            input: ["text", "image"],
            reasoning: true,
            contextWindow: 200000,
          },
        ],
      },
    },
    openrouter: {
      id: "openrouter",
      name: "OpenRouter",
      plugin: {
        id: "openrouter",
      },
      docs: "/providers/openrouter",
      categories: ["cloud", "llm"],
      previewCatalog: {
        models: [
          {
            // QW-3 (2026-12-28): Nemotron Cascade-3-30B-A3B probe candidate —
            // NVIDIA's hybrid-SSM model (ReSink hybrid-KV eviction), not yet
            // listed on OpenRouter. Preview entry + landscape watchlist mean
            // the served-model probe recognizes it the moment it lands; probe
            // candidates are never advertised as served until probed (QW-5
            // MiniMax precedent). Vendor-reported benchmarks (Terminal Bench
            // 85.3 / SWE-bench 75.7) are NVIDIA-reported, unverified. The id
            // follows OpenRouter's vendor-prefixed convention and is a
            // reconstruction until the listing lands.
            id: "nvidia/nemotron-cascade-3-30b-a3b",
            name: "Nemotron Cascade-3 30B A3B",
            input: ["text"],
            reasoning: true,
            contextWindow: 1000000,
            // QW-2 (2026-12-28): curated architecture class — trace-soundness
            // consumers key off this.
            architecture: "hybrid-ssm",
          },
          {
            // QW-2 (2026-12-28): NemoChonk hybrid-SSM tiers, served via
            // OpenRouter and auto-listed by the /models lane — curated
            // architecture metadata so the catalog row carries the class
            // even before the live listing enriches it. Minimal display
            // shape: unverified fields stay unset.
            id: "mistralai/nemochonk-nano-95b-a7b-preview",
            name: "NemoChonk Nano 95B A7B",
            architecture: "hybrid-ssm",
          },
          {
            id: "mistralai/nemochonk-flash-422b-a24b-preview",
            name: "NemoChonk Flash 422B A24B",
            architecture: "hybrid-ssm",
          },
        ],
      },
    },
  },
} satisfies OpenClawProviderIndex;
