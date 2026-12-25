import { describe, expect, it } from "vitest";
import {
  consentActive,
  consentShareable,
  filterConsentActive,
  filterConsentShareable,
  PRIVATE_CONSENT_SCOPE,
} from "./consent-gate.js";

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

describe("consentActive", () => {
  it("treats absent expiry as active (default-open)", () => {
    expect(consentActive({}, NOW)).toBe(true);
    expect(consentActive({ consentScope: "private" }, NOW)).toBe(true);
  });

  it("holds before the expiry boundary", () => {
    expect(consentActive({ consentExpiresAt: NOW + DAY }, NOW)).toBe(true);
  });

  it("lapses at the expiry boundary exactly (half-open window)", () => {
    expect(consentActive({ consentExpiresAt: NOW }, NOW)).toBe(false);
  });

  it("lapses after the expiry boundary", () => {
    expect(consentActive({ consentExpiresAt: NOW - DAY }, NOW)).toBe(false);
  });
});

describe("consentShareable", () => {
  it("shares facts with no consent metadata (backward compat)", () => {
    expect(consentShareable({}, NOW)).toBe(true);
  });

  it("withholds private facts from the cross-agent boundary", () => {
    expect(consentShareable({ consentScope: PRIVATE_CONSENT_SCOPE }, NOW)).toBe(false);
  });

  it("withholds private facts regardless of case/whitespace in the scope", () => {
    expect(consentShareable({ consentScope: "Private" }, NOW)).toBe(false);
    expect(consentShareable({ consentScope: "  PRIVATE  " }, NOW)).toBe(false);
  });

  it("shares facts under any other free-form scope category", () => {
    expect(consentShareable({ consentScope: "team" }, NOW)).toBe(true);
    expect(consentShareable({ consentScope: "project-omega" }, NOW)).toBe(true);
  });

  it("withholds lapsed consent regardless of scope", () => {
    expect(consentShareable({ consentExpiresAt: NOW - DAY }, NOW)).toBe(false);
    expect(consentShareable({ consentScope: "team", consentExpiresAt: NOW - DAY }, NOW)).toBe(
      false,
    );
  });
});

describe("filterConsentActive", () => {
  it("drops only the lapsed facts and preserves order", () => {
    const facts = [
      { id: "a", consentExpiresAt: NOW + DAY },
      { id: "b", consentExpiresAt: NOW - DAY },
      { id: "c" },
    ];
    expect(filterConsentActive(facts, NOW).map((f) => f.id)).toEqual(["a", "c"]);
  });

  it("keeps everything when no expiry is recorded", () => {
    const facts = [{ id: "a" }, { id: "b" }];
    expect(filterConsentActive(facts, NOW)).toHaveLength(2);
  });

  it("does not mutate the input array", () => {
    const facts = [{ id: "b", consentExpiresAt: NOW - DAY }, { id: "c" }];
    filterConsentActive(facts, NOW);
    expect(facts).toHaveLength(2);
  });
});

describe("filterConsentShareable", () => {
  it("drops private and lapsed facts, keeps the rest", () => {
    const facts = [
      { id: "open", consentScope: "team" },
      { id: "private", consentScope: "private" },
      { id: "lapsed", consentExpiresAt: NOW - DAY },
      { id: "default" },
    ];
    expect(filterConsentShareable(facts, NOW).map((f) => f.id)).toEqual(["open", "default"]);
  });
});
