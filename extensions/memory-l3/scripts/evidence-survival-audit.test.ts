import { describe, expect, it } from "vitest";
import {
  answerCriticalTerms,
  buildSurvivalRows,
  evidenceTerms,
  formatSurvivalRows,
  measureSurvival,
  poolTexts,
} from "./evidence-survival-audit.mjs";

// Answer-critical-evidence preservation scorer (QW-5, 2026-12-08, UniCoRn
// adapted): pure-helper unit tests — strict term extraction, answer-critical
// union over oracle answers + evidence fields, word-boundary survival over
// fact-pool snapshots, per-pass rows + table formatting. No LLM, no network.

describe("evidenceTerms", () => {
  it("normalizes, drops stopwords and single characters, keeps numbers verbatim", () => {
    const terms = evidenceTerms("The user moved to Denver in 2019 and works at Acme Corp.");
    expect(terms.has("denver")).toBe(true);
    expect(terms.has("2019")).toBe(true);
    expect(terms.has("acme")).toBe(true);
    expect(terms.has("corp")).toBe(true);
    expect(terms.has("the")).toBe(false);
    expect(terms.has("to")).toBe(false);
    expect(terms.has("and")).toBe(false);
    expect(terms.has("a")).toBe(false);
  });

  it("keeps dotted tokens like IPs and versions intact", () => {
    const terms = evidenceTerms("router 192.168.50.128 runs v1.2.3");
    expect(terms.has("192.168.50.128")).toBe(true);
    expect(terms.has("v1.2.3")).toBe(true);
  });

  it("tolerates non-string input", () => {
    expect(evidenceTerms(undefined).size).toBe(0);
    expect(evidenceTerms(null).size).toBe(0);
  });
});

describe("answerCriticalTerms", () => {
  it("unions answer terms with duck-typed evidence fields", () => {
    const terms = answerCriticalTerms({
      answer: "Glass Menagerie",
      answer_evidence: ["community theater", "Amanda"],
    });
    expect(terms.has("glass")).toBe(true);
    expect(terms.has("menagerie")).toBe(true);
    expect(terms.has("community")).toBe(true);
    expect(terms.has("theater")).toBe(true);
    expect(terms.has("amanda")).toBe(true);
  });

  it("ignores non-string and array-of-non-string evidence entries", () => {
    const terms = answerCriticalTerms({ answer: "Denver", evidence: [42, null, "Boulder"] });
    expect(terms.has("denver")).toBe(true);
    expect(terms.has("boulder")).toBe(true);
    expect(terms.size).toBe(2);
  });
});

describe("measureSurvival", () => {
  it("matches whole words case-insensitively across pool texts", () => {
    const r = measureSurvival(new Set(["denver", "2019", "missing"]), [
      "User lives in Denver since 2019",
      " unrelated fact ",
    ]);
    expect(r.survived).toEqual(expect.arrayContaining(["denver", "2019"]));
    expect(r.lost).toEqual(["missing"]);
    expect(r.fraction).toBeCloseTo(2 / 3);
  });

  it("is strict: variants and substrings count as lost (lower-bound contract)", () => {
    const r = measureSurvival(new Set(["menagerie"]), ["attended the menageries performance"]);
    expect(r.survived).toEqual([]);
    expect(r.lost).toEqual(["menagerie"]);
    const r2 = measureSurvival(new Set(["cat"]), ["concatenate the strings"]);
    expect(r2.survived).toEqual([]);
  });

  it("matches dotted terms like IPs on word boundaries", () => {
    const r = measureSurvival(new Set(["192.168.50.128"]), ["pi-hole at 192.168.50.128"]);
    expect(r.survived).toEqual(["192.168.50.128"]);
    const r2 = measureSurvival(new Set(["192.168.50.128"]), ["gateway 192.168.50.1280"]);
    expect(r2.survived).toEqual([]);
  });

  it("returns null fraction for empty term sets", () => {
    expect(measureSurvival(new Set(), ["x"]).fraction).toBeNull();
  });
});

describe("poolTexts", () => {
  it("collects fact texts plus typed slots and values", () => {
    const texts = poolTexts({
      factPool: ["prose fact one", 42, null, "prose fact two"],
      typedPool: [{ slot: "user:degree", value: "Business Administration" }, "bare-string"],
    });
    expect(texts).toEqual(
      expect.arrayContaining([
        "prose fact one",
        "prose fact two",
        "user:degree",
        "Business Administration",
        "bare-string",
      ]),
    );
    expect(texts).toHaveLength(5);
  });

  it("tolerates missing pools and non-object entries", () => {
    expect(poolTexts(undefined)).toEqual([]);
    expect(poolTexts({})).toEqual([]);
    expect(poolTexts({ factPool: null, typedPool: [null] })).toEqual([]);
  });
});

describe("buildSurvivalRows + formatSurvivalRows", () => {
  const results = [
    {
      pass: 1,
      factCount: 12,
      typedCount: 4,
      factPool: ["User lives in Denver", "Works at Acme Corp since 2019"],
      typedPool: [{ slot: "user:city", value: "Denver" }],
    },
    {
      pass: 3,
      factCount: 6,
      typedCount: 2,
      factPool: ["User lives in Denver"],
      typedPool: [],
    },
    {
      pass: 5,
      factCount: 2,
      typedCount: 0,
      factPool: ["User enjoys hiking"],
      typedPool: [],
    },
  ];
  const terms = new Set(["denver", "acme", "2019"]);

  it("computes per-pass survival with delta against the pass-1 baseline", () => {
    const rows = buildSurvivalRows(results, terms);
    expect(rows).toHaveLength(3);
    expect(rows[0].survived).toBe(3);
    expect(rows[0].pct).toBeCloseTo(100);
    expect(rows[0].deltaPct).toBeCloseTo(0);
    expect(rows[1].survived).toBe(1);
    expect(rows[1].pct).toBeCloseTo(100 / 3, 1);
    expect(rows[2].survived).toBe(0);
    expect(rows[2].pct).toBeCloseTo(0);
  });

  it("formats a readable table with header row", () => {
    const table = formatSurvivalRows(buildSurvivalRows(results, terms));
    expect(table.split("\n")[0]).toContain("survival");
    expect(table).toContain("100.0%");
    expect(table).toContain("0.0%");
  });

  it("handles empty results without throwing", () => {
    expect(buildSurvivalRows([], terms)).toEqual([]);
    expect(formatSurvivalRows([])).toContain("survival");
  });
});
