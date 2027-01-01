// OpenAI Jan-2027 deprecation readiness dry-run (QW-A, 2027-01-01).
//
// Simulates the post-removal OpenAI served list (gpt-4o-family API lane removed
// 2027-01-14, realtime lane 2027-01-20, TTS 2027-01-06; successors land in the
// gpt-6-luna family) and runs the pure reassignment chain over it:
// buildReplacementDecisions -> planReassignments, plus the doctor-side
// modality-drop note for swaps that cannot preserve capabilities.
//
// Served-list fixtures are synthetic (the removal lanes from the research
// report, not live /models output) — this file locks the planner's behavior for
// that shape so the January removals plan correctly when discovery flags the
// real ids:
//   1. realtime/audio pins must be rewritten onto an audio-capable survivor
//      (the gpt-6-luna realtime family), never onto a text-only model that
//      merely wins the legacy reasoning/context/cost scoring;
//   2. vision pins must land on a vision-capable survivor when one exists;
//   3. when no compatible survivor exists (or capability metadata is missing),
//      the doctor modality-drop note must arm as the operator safety net.
import { describe, expect, it } from "vitest";
import { modalityDropNote } from "../flows/doctor-model-deprecation-check.js";
import {
  buildReplacementDecisions,
  planReassignments,
  type DeprecatedReplacement,
  type ModelBinding,
} from "./reassign-plan.js";
import type { ReplacementCandidate } from "./reconcile.js";

/** Simulated post-2027-01-20 OpenAI served list (gpt-4o family gone). */
const postJan2027OpenAi: ReplacementCandidate[] = [
  // Text lanes.
  {
    provider: "openai",
    id: "gpt-5.4",
    reasoning: true,
    contextWindow: 400_000,
    costInput: 1.25,
    input: new Set(["text"]),
  },
  {
    provider: "openai",
    id: "gpt-5.4-nano",
    reasoning: false,
    contextWindow: 128_000,
    costInput: 0.1,
    input: new Set(["text"]),
  },
  // Vision lanes (gpt-6-luna family successors).
  {
    provider: "openai",
    id: "gpt-6-luna",
    reasoning: true,
    contextWindow: 200_000,
    costInput: 5,
    input: new Set(["text", "image"]),
  },
  {
    provider: "openai",
    id: "gpt-6-luna-mini",
    reasoning: true,
    contextWindow: 200_000,
    costInput: 0.4,
    input: new Set(["text", "image"]),
  },
  // Realtime/audio lanes (post 2027-01-20 successors).
  {
    provider: "openai",
    id: "gpt-6-luna-realtime",
    reasoning: false,
    contextWindow: 128_000,
    costInput: 0.7,
    input: new Set(["text", "audio"]),
  },
  {
    provider: "openai",
    id: "gpt-6-luna-audio",
    reasoning: false,
    contextWindow: 128_000,
    costInput: 0.35,
    input: new Set(["audio"]),
  },
];

/**
 * Capability metadata the runtime still records for the removed ids (catalog
 * rows before the deprecated filter, or provider-index preview entries).
 */
const jan2027DeprecatedMeta = new Map<string, ReplacementCandidate>([
  [
    "openai/gpt-4o",
    {
      provider: "openai",
      id: "gpt-4o",
      reasoning: false,
      contextWindow: 128_000,
      costInput: 2.5,
      input: new Set(["text", "image"]),
    },
  ],
  [
    "openai/gpt-4o-realtime-preview",
    {
      provider: "openai",
      id: "gpt-4o-realtime-preview",
      reasoning: false,
      contextWindow: 128_000,
      costInput: 0.7,
      input: new Set(["text", "audio"]),
    },
  ],
  [
    "openai/gpt-4o-audio-preview",
    {
      provider: "openai",
      id: "gpt-4o-audio-preview",
      reasoning: false,
      contextWindow: 128_000,
      costInput: 0.6,
      input: new Set(["text", "audio"]),
    },
  ],
]);

const jan2027Deprecated = [
  { provider: "openai", modelId: "gpt-4o" },
  { provider: "openai", modelId: "gpt-4o-realtime-preview" },
  { provider: "openai", modelId: "gpt-4o-audio-preview" },
];

function jan2027Decisions(): DeprecatedReplacement[] {
  return buildReplacementDecisions({
    deprecated: jan2027Deprecated,
    candidates: postJan2027OpenAi,
    deprecatedMeta: jan2027DeprecatedMeta,
  });
}

describe("OpenAI Jan-2027 removal dry-run: replacement decisions", () => {
  it("rewrites the realtime pin (Jan-20 lane) onto an audio-capable survivor", () => {
    const decisions = jan2027Decisions();
    const realtime = decisions.find((d) => d.deprecatedModelId === "gpt-4o-realtime-preview");
    expect(realtime?.replacementModelId).toBe("gpt-6-luna-realtime");
    // The audio input modality is preserved on the survivor.
    const survivor = postJan2027OpenAi.find((c) => c.id === realtime?.replacementModelId);
    expect(survivor?.input?.has("audio")).toBe(true);
  });

  it("never lets a text-only model win the realtime lane on legacy scoring axes", () => {
    // gpt-5.4-nano beats every audio-capable survivor on reasoning parity,
    // context closeness AND cost — only modality parity protects the lane.
    const decisions = jan2027Decisions();
    const realtime = decisions.find((d) => d.deprecatedModelId === "gpt-4o-realtime-preview");
    expect(realtime?.replacementModelId).not.toBe("gpt-5.4-nano");
    expect(realtime?.replacementModelId).not.toBe("gpt-5.4");
  });

  it("rewrites the audio-preview pin (Jan-14 lane) onto an audio-capable survivor", () => {
    const decisions = jan2027Decisions();
    const audio = decisions.find((d) => d.deprecatedModelId === "gpt-4o-audio-preview");
    expect(audio?.replacementModelId).toBe("gpt-6-luna-realtime");
    const survivor = postJan2027OpenAi.find((c) => c.id === audio?.replacementModelId);
    expect(survivor?.input?.has("audio")).toBe(true);
  });

  it("rewrites the vision-capable gpt-4o pin onto a vision-capable survivor", () => {
    const decisions = jan2027Decisions();
    const vision = decisions.find((d) => d.deprecatedModelId === "gpt-4o");
    // Modality parity outranks reasoning parity: the vision-capable
    // gpt-6-luna-mini wins even though text-only gpt-5.4-nano matches the
    // deprecated reasoning/context/cost profile exactly.
    expect(vision?.replacementModelId).toBe("gpt-6-luna-mini");
    const survivor = postJan2027OpenAi.find((c) => c.id === vision?.replacementModelId);
    expect(survivor?.input?.has("image")).toBe(true);
  });

  it("falls back to the provider default when capability metadata is missing (legacy path)", () => {
    const decisions = buildReplacementDecisions({
      deprecated: [{ provider: "openai", modelId: "gpt-4o-realtime-preview" }],
      candidates: postJan2027OpenAi,
      defaultModelByProvider: new Map([["openai", "gpt-5.4"]]),
    });
    // Documented legacy behavior: no meta -> provider default, which is
    // text-only. The doctor modality-drop note is the safety net for this path.
    expect(decisions[0]?.replacementModelId).toBe("gpt-5.4");
  });
});

describe("OpenAI Jan-2027 removal dry-run: binding plan", () => {
  const bindings: ModelBinding[] = [
    {
      kind: "cron-model",
      jobId: "j-nightly-research",
      ref: { provider: "openai", modelId: "gpt-4o-realtime-preview" },
    },
    {
      kind: "cron-fallback",
      jobId: "j-nightly-research",
      index: 0,
      ref: { provider: "openai", modelId: "gpt-4o-audio-preview" },
    },
    {
      kind: "agent-model",
      agentId: "main",
      sessionKey: "default",
      ref: { provider: "openai", modelId: "gpt-4o" },
    },
    { kind: "alias", alias: "Fast", ref: { provider: "openai", modelId: "gpt-5.4-nano" } },
  ];

  it("plans rewrites for every deprecated pin and leaves fresh pins alone", () => {
    const plan = planReassignments({ bindings, replacements: jan2027Decisions() });
    expect(plan.actions).toEqual([
      {
        binding: bindings[0],
        outcome: "rewrite",
        replacementModelId: "gpt-6-luna-realtime",
      },
      {
        binding: bindings[1],
        outcome: "rewrite",
        replacementModelId: "gpt-6-luna-realtime",
      },
      {
        binding: bindings[2],
        outcome: "rewrite",
        replacementModelId: "gpt-6-luna-mini",
      },
    ]);
    expect(plan.unresolved).toEqual([]);
  });

  it("prefers a provider-announced replacedBy successor over scored decisions", () => {
    // OpenAI pre-announces gpt-4o -> gpt-6-luna; the runtime merges such rows
    // with priority over buildReplacementDecisions output, so the plan must
    // carry the provider's choice, not the scored one.
    const providerAnnounced: DeprecatedReplacement[] = [
      {
        provider: "openai",
        deprecatedModelId: "gpt-4o",
        replacementModelId: "gpt-6-luna",
      },
    ];
    const plan = planReassignments({
      bindings: [bindings[2]!],
      replacements: providerAnnounced,
    });
    expect(plan.actions).toEqual([
      { binding: bindings[2], outcome: "rewrite", replacementModelId: "gpt-6-luna" },
    ]);
  });
});

describe("OpenAI Jan-2027 removal dry-run: doctor safety net", () => {
  const caps = new Map<string, ReadonlySet<string>>([
    ["openai/gpt-4o", new Set(["text", "image"])],
    ["openai/gpt-4o-realtime-preview", new Set(["text", "audio"])],
    ["openai/gpt-6-luna-realtime", new Set(["text", "audio"])],
    ["openai/gpt-6-luna-mini", new Set(["text", "image"])],
    ["openai/gpt-5.4", new Set(["text"])],
  ]);

  function rewrite(provider: string, from: string, to: string) {
    return {
      binding: { kind: "cron-model", jobId: "j", ref: { provider, modelId: from } },
      outcome: "rewrite" as const,
      replacementModelId: to,
    };
  }

  it("stays silent for the planned realtime and vision rewrites (modalities kept)", () => {
    expect(
      modalityDropNote(rewrite("openai", "gpt-4o-realtime-preview", "gpt-6-luna-realtime"), caps),
    ).toBeNull();
    expect(modalityDropNote(rewrite("openai", "gpt-4o", "gpt-6-luna-mini"), caps)).toBeNull();
  });

  it("arms when the default-fallback path swaps an audio pin onto a text-only model", () => {
    const note = modalityDropNote(rewrite("openai", "gpt-4o-realtime-preview", "gpt-5.4"), caps);
    expect(note).toContain("gpt-4o-realtime-preview");
    expect(note).toContain("audio input");
  });

  it("arms when a vision pin is forced onto a text-only survivor", () => {
    const note = modalityDropNote(rewrite("openai", "gpt-4o", "gpt-5.4"), caps);
    expect(note).toContain("drops vision capability");
  });
});
