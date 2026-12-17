import { describe, expect, it } from "vitest";
import {
  extractRelationalMentions,
  factAnchoring,
  factMentionText,
  factMentionsNoun,
  isDisambiguated,
  messageText,
  recordSpeaker,
  scoreCollisionFacts,
  summarizeDeicticAudit,
} from "./deictic-merge-audit.mjs";

// QW-3 (2026-12-17): regression-lock the deictic-merge-audit's exported pure
// helpers — relational-noun extraction, speaker attribution, and the
// referent-anchor scoring that quantifies the two-speaker merge risk. The
// CLI body is guarded by an isMainModule check, so importing the module must
// not open the store or exit.

describe("extractRelationalMentions", () => {
  it("finds possessive + kinship/role nouns with normalized fields", () => {
    const mentions = extractRelationalMentions("My brother visited; ask YOUR boss tomorrow");
    expect(mentions).toEqual([
      { possessive: "my", noun: "brother", phrase: "my brother" },
      { possessive: "your", noun: "boss", phrase: "your boss" },
    ]);
  });

  it("ignores bare relational nouns without a possessive determiner", () => {
    expect(extractRelationalMentions("brother visited, the boss said hi")).toEqual([]);
  });

  it("ignores possessives attached to non-relational nouns", () => {
    expect(extractRelationalMentions("my laptop, your deadline, our roadmap")).toEqual([]);
  });

  it("returns empty for non-string input", () => {
    expect(extractRelationalMentions(undefined)).toEqual([]);
    expect(extractRelationalMentions("")).toEqual([]);
  });
});

describe("messageText", () => {
  it("flattens role, string content, and text blocks", () => {
    expect(
      messageText({
        role: "user",
        content: [{ type: "text", text: "my sister moved" }, "and my mom called"],
      }),
    ).toBe("user\nmy sister moved\nand my mom called");
  });

  it("flattens plain string content", () => {
    expect(messageText({ role: "assistant", content: "ask my manager" })).toBe(
      "assistant\nask my manager",
    );
  });
});

describe("recordSpeaker", () => {
  it("prefers an explicit actor field over role", () => {
    expect(recordSpeaker({ actor: "Agent-B", role: "assistant" })).toBe("agent-b");
  });

  it("falls back to role, then unknown", () => {
    expect(recordSpeaker({ role: "User" })).toBe("user");
    expect(recordSpeaker({})).toBe("unknown");
  });
});

describe("factMentionText / factMentionsNoun", () => {
  it("concatenates value/subject/slot/sourceSpan and provenance quote", () => {
    const text = factMentionText({
      slot: "family",
      value: "brother lives in Osaka",
      provenance: { quote: "my brother lives in Osaka" },
    });
    expect(text).toContain("brother lives in Osaka");
    expect(text).toContain("my brother lives in Osaka");
    expect(factMentionsNoun({ value: "brother lives in Osaka" }, "brother")).toBe(true);
  });

  it("matches whole words only — 'brothers' is not 'brother'", () => {
    expect(factMentionsNoun({ value: "the brothers Grimm" }, "brother")).toBe(false);
  });

  it("handles non-object facts and missing fields", () => {
    expect(factMentionText(null)).toBe("");
    expect(factMentionsNoun({}, "brother")).toBe(false);
  });
});

describe("factAnchoring / isDisambiguated", () => {
  it("participants array is a strong anchor", () => {
    const fact = { value: "brother visits Sundays", participants: ["user", "assistant"] };
    expect(factAnchoring(fact, "brother")).toMatchObject({
      participants: true,
      quoteDeixis: false,
      session: false,
    });
    expect(isDisambiguated(fact, "brother")).toBe(true);
  });

  it("possessive deixis preserved in the source span is a strong anchor", () => {
    const fact = { value: "brother visits Sundays", sourceSpan: "my brother visits Sundays" };
    expect(factAnchoring(fact, "brother").quoteDeixis).toBe(true);
    expect(isDisambiguated(fact, "brother")).toBe(true);
  });

  it("provenance.quote preserves deixis for L3 facts", () => {
    const fact = { provenance: { quote: "your boss denied it" } };
    expect(factAnchoring(fact, "boss").quoteDeixis).toBe(true);
  });

  it("session id alone is recorded but does NOT disambiguate", () => {
    const fact = { value: "boss denied it", sourceSessionId: "sess-1" };
    const anchor = factAnchoring(fact, "boss");
    expect(anchor.session).toBe(true);
    expect(isDisambiguated(fact, "boss")).toBe(false);
  });

  it("a source span that lost the possessive is not an anchor", () => {
    const fact = { value: "brother visits", sourceSpan: "brother visits" };
    expect(isDisambiguated(fact, "brother")).toBe(false);
  });
});

describe("scoreCollisionFacts / summarizeDeicticAudit", () => {
  const facts = [
    // disambiguated via participants
    { value: "brother lives in Osaka", participants: ["user"] },
    // disambiguated via preserved deixis
    { value: "brother lives in Denver", sourceSpan: "my brother lives in Denver" },
    // ambiguous: neither anchor
    { value: "brother is a chef", sourceSessionId: "sess-2" },
    // different noun — not scored
    { value: "boss is strict", participants: ["assistant"] },
  ];

  it("partitions collision-noun facts into disambiguated / ambiguous", () => {
    const perNoun = scoreCollisionFacts(["brother"], facts);
    const s = perNoun.get("brother");
    expect(s).toMatchObject({ facts: 3, disambiguated: 2, ambiguous: 1, sessions: 1 });
  });

  it("aggregates the overall rate across nouns", () => {
    const perNoun = scoreCollisionFacts(["brother", "boss"], facts);
    const summary = summarizeDeicticAudit(perNoun);
    expect(summary).toMatchObject({
      factTotal: 4,
      disambiguated: 3,
      ambiguous: 1,
    });
    expect(summary.rate).toBeCloseTo(0.75);
  });

  it("reports a null rate when no facts mention the collision nouns", () => {
    const summary = summarizeDeicticAudit(scoreCollisionFacts(["cousin"], facts));
    expect(summary.factTotal).toBe(0);
    expect(summary.rate).toBeNull();
  });
});
