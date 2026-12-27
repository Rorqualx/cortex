import { describe, expect, it } from "vitest";
import {
  claimJaccard,
  claimTerms,
  computeShifts,
  formatTransitions,
  matchClaimPairs,
  messageText,
  parseJudgeClaims,
  postHaystack,
  summarizeShifts,
} from "./claim-status-survival-audit.mjs";

// QW-2 (2026-12-27): regression-lock the claim-status-survival-audit's
// exported pure helpers — judge-output parsing, stopword-stripped term
// matching, greedy claim pairing, shift aggregation, and the shared store
// flattening helpers. The CLI body is guarded by an isMainModule check, so
// importing the module must not open the store or make network calls.

describe("parseJudgeClaims", () => {
  it("parses plain JSON and keeps only taxonomy statuses", () => {
    const raw = JSON.stringify({
      claims: [
        { text: "the build must pass before deploy", status: "requirement" },
        { text: "maybe cache the manifests", status: "suggestion" },
        { text: "which provider serves the model?", status: "open-question" },
        { text: "we settled on cron-work", status: "conclusion" },
        { text: "invalid status dropped", status: "guess" },
        { text: "", status: "requirement" },
      ],
    });
    const claims = parseJudgeClaims(raw)!;
    expect(claims).toHaveLength(4);
    expect(claims[0]).toEqual({ text: "the build must pass before deploy", status: "requirement" });
  });

  it("strips code fences and surrounding prose", () => {
    const raw =
      'Sure:\n```json\n{"claims":[{"text":"done shipped it","status":"conclusion"}]}\n```\nbye';
    expect(parseJudgeClaims(raw)).toEqual([{ text: "done shipped it", status: "conclusion" }]);
  });

  it("returns null on unparseable output", () => {
    expect(parseJudgeClaims("no json at all")).toBeNull();
    expect(parseJudgeClaims("")).toBeNull();
    expect(parseJudgeClaims(null)).toBeNull();
    expect(parseJudgeClaims('{"claims": "not-an-array"}')).toBeNull();
  });
});

describe("claimTerms / claimJaccard", () => {
  it("drops stopwords and short tokens, keeps numbers and dashes", () => {
    const terms = claimTerms("The deploy on 2026-12-27 must use cron-work, not the old loop");
    expect(terms.has("the")).toBe(false);
    expect(terms.has("deploy")).toBe(true);
    expect(terms.has("2026-12-27")).toBe(true);
    expect(terms.has("cron-work")).toBe(true);
    expect(terms.has("must")).toBe(false); // modal verb is a stopword
  });

  it("jaccard is 1 on identical claims and 0 with no shared terms", () => {
    expect(claimJaccard("deploy the cache layer", "deploy the cache layer")).toBe(1);
    expect(claimJaccard("deploy the cache layer", "whales migrate southward")).toBe(0);
  });
});

describe("matchClaimPairs", () => {
  const pre = [
    { text: "the gateway must restart before testing", status: "requirement" },
    { text: "we could shard the sqlite store", status: "suggestion" },
    { text: "why did the sync fail overnight?", status: "open-question" },
  ];

  it("pairs claims above the overlap threshold and reports the rest unmatched", () => {
    const post = [
      { text: "gateway must restart before testing", status: "conclusion" },
      { text: "could shard sqlite store", status: "suggestion" },
      { text: "unrelated distilled fact about podcasts", status: "conclusion" },
    ];
    const { matched, unmatchedPre, unmatchedPost } = matchClaimPairs(pre, post, 0.5);
    expect(matched).toHaveLength(2);
    expect(matched[0]!.pre.status).toBe("requirement");
    expect(matched[0]!.post.status).toBe("conclusion");
    expect(unmatchedPre).toEqual(["why did the sync fail overnight?"]);
    expect(unmatchedPost).toEqual(["unrelated distilled fact about podcasts"]);
  });

  it("is one-to-one: the same post claim never matches two pre claims", () => {
    const post = [{ text: "the gateway must restart before testing", status: "conclusion" }];
    const { matched } = matchClaimPairs(
      [
        { text: "the gateway must restart before testing", status: "requirement" },
        { text: "the gateway must restart before testing now", status: "suggestion" },
      ],
      post,
      0.4,
    );
    expect(matched).toHaveLength(1);
  });

  it("returns empty matches on empty inputs", () => {
    const { matched, unmatchedPre, unmatchedPost } = matchClaimPairs([], [], 0.5);
    expect(matched).toEqual([]);
    expect(unmatchedPre).toEqual([]);
    expect(unmatchedPost).toEqual([]);
  });
});

describe("computeShifts / summarizeShifts", () => {
  const matches = [
    {
      pre: { text: "must restart the gateway", status: "requirement" },
      post: { text: "must restart the gateway", status: "requirement" },
      overlap: 1,
    },
    {
      pre: { text: "maybe shard the store", status: "suggestion" },
      post: { text: "shard the store", status: "conclusion" },
      overlap: 0.6,
    },
  ];

  it("marks only status changes as shifted", () => {
    const rows = computeShifts(matches);
    expect(rows[0]!.shifted).toBe(false);
    expect(rows[1]!.shifted).toBe(true);
    expect(rows[1]!.preStatus).toBe("suggestion");
    expect(rows[1]!.postStatus).toBe("conclusion");
  });

  it("aggregates the shift rate and a sorted transition histogram", () => {
    const summary = summarizeShifts(computeShifts(matches));
    expect(summary.matched).toBe(2);
    expect(summary.shifted).toBe(1);
    expect(summary.rate).toBe(0.5);
    expect(summary.transitions).toEqual([["suggestion→conclusion", 1]]);
  });

  it("handles the empty population without dividing by zero", () => {
    const summary = summarizeShifts([]);
    expect(summary.rate).toBeNull();
    expect(summary.transitions).toEqual([]);
  });
});

describe("formatTransitions", () => {
  it("renders the headline rate and transition rows", () => {
    const text = formatTransitions({
      matched: 4,
      shifted: 2,
      rate: 0.5,
      transitions: [
        ["requirement→conclusion", 1],
        ["open-question→conclusion", 1],
      ],
    });
    expect(text).toContain("matched claims: 4");
    expect(text).toContain("50.0%");
    expect(text).toContain("requirement→conclusion");
    expect(text).toContain("open-question→conclusion");
  });

  it("states clearly when no claim shifted", () => {
    const text = formatTransitions({ matched: 3, shifted: 0, rate: 0, transitions: [] });
    expect(text).toContain("none — every matched claim kept its status");
  });
});

describe("store flattening helpers (mirrored from temporal-survival-audit)", () => {
  it("messageText flattens role + string and block content", () => {
    expect(messageText({ role: "user", content: "hello there" })).toContain("hello there");
    expect(
      messageText({
        role: "assistant",
        content: [{ type: "text", text: "part one" }, "raw string block", { type: "other" }],
      }),
    ).toContain("part one");
  });

  it("postHaystack concatenates body, facts, and typed fields", () => {
    const fm = JSON.stringify({
      facts: [{ text: "prose fact", reasoning: "why it matters" }],
      typedFacts: [
        {
          slot: "host:ip",
          value: "192.168.50.185",
          unit: null,
          sourceSpan: "huey is 192.168.50.185",
        },
      ],
    });
    const haystack = postHaystack(fm, "body text");
    for (const needle of [
      "body text",
      "prose fact",
      "why it matters",
      "host:ip",
      "192.168.50.185",
      "huey is 192.168.50.185",
    ]) {
      expect(haystack).toContain(needle);
    }
  });
});
