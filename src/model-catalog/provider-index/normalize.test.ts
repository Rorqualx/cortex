// Provider-index normalization tests cover preview catalogs, install metadata, auth choices, and malformed input.
import { describe, expect, it } from "vitest";
import { loadOpenClawProviderIndex } from "./index.js";
import { normalizeOpenClawProviderIndex } from "./normalize.js";

describe("OpenClaw provider index", () => {
  it("normalizes provider preview catalog rows through model catalog validation", () => {
    const index = normalizeOpenClawProviderIndex({
      version: 1,
      providers: {
        Moonshot: {
          id: "moonshot",
          name: "Moonshot AI",
          plugin: {
            id: "moonshot",
            package: " @openclaw/plugin-moonshot ",
            install: {
              clawhubSpec: " clawhub:openclaw/moonshot@2026.5.2 ",
              npmSpec: " @openclaw/plugin-moonshot@1.2.3 ",
              defaultChoice: "clawhub",
              expectedIntegrity: " sha512-moonshot ",
            },
          },
          docs: "/providers/moonshot",
          categories: ["cloud", "llm"],
          authChoices: [
            {
              method: " api-key ",
              choiceId: " moonshot-api-key ",
              choiceLabel: " Moonshot API key ",
              groupLabel: " Moonshot AI ",
              assistantPriority: -1,
              assistantVisibility: "visible",
              onboardingScopes: ["text-inference", "bad-scope"],
            },
            {
              method: "__proto__",
              choiceId: "bad",
              choiceLabel: "Bad",
            },
          ],
          previewCatalog: {
            api: "openai-responses",
            baseUrl: "https://api.moonshot.ai/v1",
            models: [
              {
                id: "kimi-k2.6",
                name: "Kimi K2.6",
                input: ["text", "image", "audio"],
                contextWindow: 262144,
              },
              { id: "" },
            ],
          },
        },
      },
    });

    expect(index).toEqual({
      version: 1,
      providers: {
        moonshot: {
          id: "moonshot",
          name: "Moonshot AI",
          plugin: {
            id: "moonshot",
            package: "@openclaw/plugin-moonshot",
            install: {
              clawhubSpec: "clawhub:openclaw/moonshot@2026.5.2",
              npmSpec: "@openclaw/plugin-moonshot@1.2.3",
              defaultChoice: "clawhub",
              expectedIntegrity: "sha512-moonshot",
            },
          },
          docs: "/providers/moonshot",
          categories: ["cloud", "llm"],
          authChoices: [
            {
              method: "api-key",
              choiceId: "moonshot-api-key",
              choiceLabel: "Moonshot API key",
              assistantPriority: -1,
              assistantVisibility: "visible",
              groupId: "moonshot",
              groupLabel: "Moonshot AI",
              onboardingScopes: ["text-inference"],
            },
          ],
          previewCatalog: {
            api: "openai-responses",
            baseUrl: "https://api.moonshot.ai/v1",
            models: [
              {
                id: "kimi-k2.6",
                name: "Kimi K2.6",
                input: ["text", "image"],
                contextWindow: 262144,
                status: "preview",
              },
            ],
          },
        },
      },
    });
  });

  it("normalizes curated architecture classes and drops unknown values (QW-2)", () => {
    const index = normalizeOpenClawProviderIndex({
      version: 1,
      providers: {
        zai: {
          id: "zai",
          name: "Z.AI",
          plugin: { id: "zai" },
          previewCatalog: {
            models: [
              { id: "glm-5.4", architecture: "looped" },
              { id: "glm-5.3", architecture: "mamba" },
              { id: "glm-5.2" },
            ],
          },
        },
      },
    });
    const models = index?.providers.zai?.previewCatalog?.models ?? [];
    expect(models.find((m) => m.id === "glm-5.4")?.architecture).toBe("looped");
    expect(models.find((m) => m.id === "glm-5.3")?.architecture).toBeUndefined();
    expect(models.find((m) => m.id === "glm-5.2")?.architecture).toBeUndefined();
  });

  it("drops unsafe providers and malformed preview catalog rows", () => {
    const index = normalizeOpenClawProviderIndex({
      version: 1,
      providers: {
        ["__proto__"]: {
          id: "__proto__",
          name: "Bad",
          plugin: { id: "bad" },
        },
        mismatch: {
          id: "other",
          name: "Mismatch",
          plugin: { id: "mismatch" },
        },
        valid: {
          id: "valid",
          name: "Valid",
          plugin: { id: "valid" },
          previewCatalog: {
            models: [{ name: "missing id" }],
          },
        },
      },
    });

    expect(index).toEqual({
      version: 1,
      providers: {
        valid: {
          id: "valid",
          name: "Valid",
          plugin: { id: "valid" },
        },
      },
    });
  });

  it("loads the bundled provider index without runtime plugin loading", () => {
    const index = loadOpenClawProviderIndex();

    expect(index.providers.moonshot?.previewCatalog).not.toHaveProperty("api");
    expect(index.providers.moonshot?.previewCatalog).not.toHaveProperty("baseUrl");
    const kimi = index.providers.moonshot?.previewCatalog?.models.find(
      (model) => model.id === "kimi-k2.6",
    );
    expect(kimi?.status).toBe("preview");
    const kimiK3 = index.providers.moonshot?.previewCatalog?.models.find(
      (model) => model.id === "kimi-k3",
    );
    expect(kimiK3).toMatchObject({
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1048576,
      status: "preview",
    });
    const kimiCode = index.providers.moonshot?.previewCatalog?.models.find(
      (model) => model.id === "kimi-k2.7-code",
    );
    expect(kimiCode).toMatchObject({
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 262144,
      status: "preview",
    });
    const kimiCodeHighSpeed = index.providers.moonshot?.previewCatalog?.models.find(
      (model) => model.id === "kimi-k2.7-code-highspeed",
    );
    expect(kimiCodeHighSpeed).toMatchObject({
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 262144,
      status: "preview",
    });
    expect(index.providers.deepseek?.plugin.id).toBe("deepseek");
    expect(
      index.providers.deepseek?.previewCatalog?.models.map(({ id, reasoning, contextWindow }) => ({
        id,
        reasoning,
        contextWindow,
      })),
    ).toEqual([
      { id: "deepseek-flash", reasoning: true, contextWindow: 1000000 },
      { id: "deepseek-v4-flash", reasoning: true, contextWindow: 1000000 },
      { id: "deepseek-v4-flash-vision-exp", reasoning: true, contextWindow: 1000000 },
      { id: "deepseek-v4-pro", reasoning: true, contextWindow: 1000000 },
      { id: "deepseek-chat", reasoning: undefined, contextWindow: 1000000 },
      { id: "deepseek-reasoner", reasoning: true, contextWindow: 1000000 },
    ]);
    // 2026-09 consolidation: v4-flash (and its experimental vision variant) are
    // deprecated with a forward map to the renamed deepseek-flash survivor.
    const v4Flash = index.providers.deepseek?.previewCatalog?.models.find(
      (model) => model.id === "deepseek-v4-flash",
    );
    expect(v4Flash).toMatchObject({
      status: "deprecated",
      replacedBy: "deepseek-flash",
    });
    // Retired vision variant: capability-flagged (image input), deliberately
    // absent from any default routing chain, and deprecated onto deepseek-flash.
    // Since the 2026-10-09 index alignment, the survivor (V4.1 Flash) also
    // accepts image input — the repoint preserves modality (QW-A 2026-11-10).
    const visionExp = index.providers.deepseek?.previewCatalog?.models.find(
      (model) => model.id === "deepseek-v4-flash-vision-exp",
    );
    expect(visionExp).toMatchObject({
      input: ["text", "image"],
      status: "deprecated",
      replacedBy: "deepseek-flash",
    });
    // 2026-10-13: active entries surface the reasoning_effort capability
    // (deepseek thinkingFormat dialect) in the pre-install preview catalog,
    // matching the plugin manifest compat tier.
    const deepSeekFlash = index.providers.deepseek?.previewCatalog?.models.find(
      (model) => model.id === "deepseek-flash",
    );
    expect(deepSeekFlash?.compat).toMatchObject({
      thinkingFormat: "deepseek",
      supportsReasoningEffort: true,
    });
    const deepSeekV4Pro = index.providers.deepseek?.previewCatalog?.models.find(
      (model) => model.id === "deepseek-v4-pro",
    );
    expect(deepSeekV4Pro?.compat).toMatchObject({
      thinkingFormat: "deepseek",
      supportsReasoningEffort: true,
    });
    // QW-5 (2026-12-11): zai preview catalog — GLM-5.3 probe-candidate entry
    // mirrors the installed plugin manifest (newest generation first).
    expect(
      index.providers.zai?.previewCatalog?.models.map(({ id, reasoning, contextWindow }) => ({
        id,
        reasoning,
        contextWindow,
      })),
    ).toEqual([
      { id: "glm-5.3", reasoning: true, contextWindow: 1048576 },
      { id: "glm-5.3-flash", reasoning: true, contextWindow: 1048576 },
      { id: "glm-5.2", reasoning: true, contextWindow: 1000000 },
      { id: "glm-5.1", reasoning: true, contextWindow: 200000 },
      { id: "glm-5-turbo", reasoning: true, contextWindow: 200000 },
      { id: "glm-5v-turbo", reasoning: true, contextWindow: 200000 },
    ]);
    const glm53 = index.providers.zai?.previewCatalog?.models.find(
      (model) => model.id === "glm-5.3",
    );
    expect(glm53).toMatchObject({
      name: "GLM-5.3",
      input: ["text"],
      status: "preview",
    });
    // Manifest-synced compat tier: code-mode preferred for the current GLM
    // generations (legacy turbo tiers stay unflagged, matching the manifest).
    expect(glm53?.compat).toMatchObject({ codeMode: "preferred" });
    const glm53Flash = index.providers.zai?.previewCatalog?.models.find(
      (model) => model.id === "glm-5.3-flash",
    );
    expect(glm53Flash?.input).toEqual(["text", "image"]);
    // QW-2/QW-3 (2026-12-28): openrouter preview catalog — Nemotron
    // Cascade-3 probe candidate (hybrid-ssm) plus curated NemoChonk
    // architecture rows; the normalizer stamps preview status so probe
    // candidates are never advertised as served until the probe sees them.
    expect(index.providers.openrouter?.plugin.id).toBe("openrouter");
    const cascade = index.providers.openrouter?.previewCatalog?.models.find(
      (model) => model.id === "nvidia/nemotron-cascade-3-30b-a3b",
    );
    expect(cascade).toMatchObject({
      name: "Nemotron Cascade-3 30B A3B",
      input: ["text"],
      reasoning: true,
      contextWindow: 1000000,
      architecture: "hybrid-ssm",
      status: "preview",
    });
    const nemochonkNano = index.providers.openrouter?.previewCatalog?.models.find(
      (model) => model.id === "mistralai/nemochonk-nano-95b-a7b-preview",
    );
    expect(nemochonkNano).toMatchObject({
      architecture: "hybrid-ssm",
      status: "preview",
    });
    const nemochonkFlash = index.providers.openrouter?.previewCatalog?.models.find(
      (model) => model.id === "mistralai/nemochonk-flash-422b-a24b-preview",
    );
    expect(nemochonkFlash?.architecture).toBe("hybrid-ssm");
    // Older deprecations forward-map straight to the consolidation survivor,
    // never onto another deprecated model.
    const chat = index.providers.deepseek?.previewCatalog?.models.find(
      (model) => model.id === "deepseek-chat",
    );
    expect(chat?.replacedBy).toBe("deepseek-flash");
  });
});
