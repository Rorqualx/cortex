import { describe, expect, it } from "vitest";
import {
  DEFAULT_FIVE_W_WEIGHT,
  extractFiveWTags,
  extractWhenTags,
  extractWhereTags,
  extractWhoTags,
  fiveWTagBoost,
  fiveWTagOverlap,
} from "./five-w-tags.js";

describe("extractWhenTags", () => {
  it("captures years, ISO dates, month names, and relative phrases", () => {
    expect(extractWhenTags("the 2026-03-15 meeting")).toContain("2026-03-15");
    expect(extractWhenTags("deployed in 2025")).toContain("2025");
    expect(extractWhenTags("plans from March 2026")).toContain("march");
    expect(extractWhenTags("what happened last week")).toContain("last week");
  });

  it("returns empty for time-free text", () => {
    expect(extractWhenTags("the pi-hole IP is 192.168.50.128")).toEqual([]);
  });
});

describe("extractWhereTags", () => {
  it("captures location phrases after a preposition", () => {
    expect(extractWhereTags("building a greenhouse in Denver")).toContain("denver");
    expect(extractWhereTags("traveled to Japan")).toContain("japan");
  });

  it("returns empty when no prepositional location is present", () => {
    expect(extractWhereTags("the balance is 750.00")).toEqual([]);
  });
});

describe("extractWhoTags", () => {
  it("captures pronouns and title-case proper nouns", () => {
    const tags = extractWhoTags("Joe asked the assistant to check the greenhouse");
    expect(tags).toContain("joe");
    expect(tags).toContain("assistant");
  });

  it("excludes question words", () => {
    const tags = extractWhoTags("what did Joe say");
    expect(tags).not.toContain("what");
    expect(tags).toContain("joe");
  });
});

describe("extractFiveWTags", () => {
  it("separates who/what/when/where dimensions", () => {
    const tags = extractFiveWTags("Joe traveled to Japan in 2025");
    expect(tags.who).toContain("joe");
    expect(tags.where).toContain("japan");
    expect(tags.when).toContain("2025");
    expect(tags.what).toContain("traveled");
  });
});

describe("fiveWTagOverlap", () => {
  it("scores matching context high and mismatched context low", () => {
    const query = extractFiveWTags("what did Joe do in Denver in 2025");
    const matching = extractFiveWTags("Joe built a greenhouse in Denver in 2025");
    const mismatch = extractFiveWTags("the assistant deployed to Tokyo in 2023");

    expect(fiveWTagOverlap(query, matching)).toBeGreaterThan(fiveWTagOverlap(query, mismatch));
  });

  it("returns 0 for two context-empty texts", () => {
    expect(fiveWTagOverlap(extractFiveWTags("hello"), extractFiveWTags("world"))).toBe(0);
  });

  it("is bounded to [0, 1]", () => {
    const a = extractFiveWTags("Joe in Denver in 2025");
    const b = extractFiveWTags("Joe in Denver in 2025");
    const score = fiveWTagOverlap(a, b);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
    expect(score).toBeCloseTo(1, 5);
  });
});

describe("fiveWTagBoost", () => {
  it("scales overlap by weight and returns 0 when disabled", () => {
    const query = extractFiveWTags("Joe in Denver");
    const fact = "Joe lives in Denver";
    const boost = fiveWTagBoost(query, fact, DEFAULT_FIVE_W_WEIGHT);
    expect(boost).toBeGreaterThan(0);
    expect(boost).toBeLessThanOrEqual(DEFAULT_FIVE_W_WEIGHT);
    expect(fiveWTagBoost(null, fact, DEFAULT_FIVE_W_WEIGHT)).toBe(0);
    expect(fiveWTagBoost(query, fact, 0)).toBe(0);
  });
});
