import { describe, expect, it } from "vitest";
import {
  aggregateByType,
  buildGapTable,
  formatGapTable,
  parseJsonlRows,
  parseKitRow,
  parseVerdictRow,
} from "./run-longmemos-gap.mjs";

// LongMemOS audit-kit gap analysis (QW-4, 2026-12-05): pure-helper unit tests —
// verdict/kit row parsing, per-type aggregation, gap-table construction and
// formatting. The network lane (kit fetch) is exercised by running the script.

describe("parseVerdictRow", () => {
  it("parses our scorer verdict rows", () => {
    const row = parseVerdictRow(
      JSON.stringify({ question_id: "q1", question_type: "multi-session", verdict: true }),
    );
    expect(row).toEqual({ type: "multi-session", verdict: true });
  });

  it("treats unparseable verdicts as null, not misses", () => {
    expect(
      parseVerdictRow(JSON.stringify({ question_type: "multi-session", verdict: null })),
    ).toEqual({ type: "multi-session", verdict: null });
    expect(
      parseVerdictRow(JSON.stringify({ question_type: "multi-session", verdict: "garbage" })),
    ).toEqual({ type: "multi-session", verdict: null });
  });

  it("skips the judgeSpec header row and junk lines", () => {
    expect(
      parseVerdictRow(JSON.stringify({ recordType: "judgeSpec", judge: "glm-5.2" })),
    ).toBeNull();
    expect(parseVerdictRow("not json")).toBeNull();
    expect(parseVerdictRow("")).toBeNull();
    expect(parseVerdictRow(JSON.stringify({ no_type_here: true }))).toBeNull();
  });
});

describe("parseKitRow", () => {
  it("parses a sanitized LongMemOS kit row", () => {
    const row = parseKitRow(
      JSON.stringify({
        item_id: "58bf7951",
        split: "S",
        category: { type: "single-session-user", abstention: "False" },
        prediction: "You attended…",
        judge_score: 1,
        judge_verdict: true,
        judge_model: "gpt-4o-2024-08-06",
      }),
    );
    expect(row).toEqual({ type: "single-session-user", verdict: true, abstention: false });
  });

  it("marks missed judgments and abstention rows", () => {
    expect(
      parseKitRow(
        JSON.stringify({
          category: { type: "multi-session", abstention: "True" },
          judge_score: 0,
          judge_verdict: false,
        }),
      ),
    ).toEqual({ type: "multi-session", verdict: false, abstention: true });
    expect(
      parseKitRow(JSON.stringify({ category: { type: "multi-session" }, judge_score: 0 })),
    ).toEqual({
      type: "multi-session",
      verdict: false,
      abstention: false,
    });
  });

  it("rejects rows without a category type", () => {
    expect(parseKitRow(JSON.stringify({ prediction: "x", judge_verdict: true }))).toBeNull();
    expect(parseKitRow("junk")).toBeNull();
  });
});

describe("aggregateByType", () => {
  it("aggregates hits/total per type plus overall, tracking unjudged", () => {
    const agg = aggregateByType([
      { type: "multi-session", verdict: true },
      { type: "multi-session", verdict: false },
      { type: "multi-session", verdict: true },
      { type: "temporal-reasoning", verdict: true },
      { type: "temporal-reasoning", verdict: null },
      { type: "knowledge-update", verdict: false },
    ]);
    expect(agg.byType.get("multi-session")).toEqual({ hits: 2, total: 3 });
    expect(agg.byType.get("temporal-reasoning")).toEqual({ hits: 1, total: 2 });
    expect(agg.overall).toEqual({ hits: 3, total: 6 });
    expect(agg.unjudged).toBe(1);
  });

  it("handles empty input", () => {
    const agg = aggregateByType([]);
    expect(agg.overall).toEqual({ hits: 0, total: 0 });
    expect(agg.byType.size).toBe(0);
  });
});

describe("buildGapTable", () => {
  const oursAgg = aggregateByType([
    { type: "multi-session", verdict: true },
    { type: "multi-session", verdict: false },
    { type: "single-session-user", verdict: true },
  ]);
  const theirsAgg = aggregateByType([
    { type: "multi-session", verdict: true },
    { type: "multi-session", verdict: true },
    { type: "multi-session", verdict: true },
    { type: "multi-session", verdict: true },
    { type: "single-session-user", verdict: true },
    { type: "temporal-reasoning", verdict: true },
  ]);

  it("computes per-type percentages and deltas in points", () => {
    const table = buildGapTable(oursAgg, theirsAgg);
    const multi = table.rows.find((r) => r.type === "multi-session")!;
    expect(multi.ours?.pct).toBeCloseTo(50);
    expect(multi.theirs?.pct).toBeCloseTo(100);
    expect(multi.deltaPct).toBeCloseTo(-50);
    const ssu = table.rows.find((r) => r.type === "single-session-user")!;
    expect(ssu.deltaPct).toBeCloseTo(0);
  });

  it("keeps one-sided types with null on the missing side", () => {
    const table = buildGapTable(oursAgg, theirsAgg);
    const temporal = table.rows.find((r) => r.type === "temporal-reasoning")!;
    expect(temporal.ours).toBeNull();
    expect(temporal.theirs?.pct).toBeCloseTo(100);
    expect(temporal.deltaPct).toBeNull();
  });

  it("orders known types first and carries an overall row", () => {
    const table = buildGapTable(oursAgg, theirsAgg);
    expect(table.rows.map((r) => r.type)).toEqual([
      "single-session-user",
      "multi-session",
      "temporal-reasoning",
    ]);
    expect(table.overall.type).toBe("OVERALL");
    expect(table.overall.ours.pct).toBeCloseTo((2 / 3) * 100);
    expect(table.overall.theirs.pct).toBeCloseTo(100);
  });
});

describe("formatGapTable", () => {
  it("renders a readable table with n/a for one-sided types", () => {
    const oursAgg = aggregateByType([
      { type: "multi-session", verdict: true },
      { type: "multi-session", verdict: false },
    ]);
    const theirsAgg = aggregateByType([{ type: "multi-session", verdict: true }]);
    const text = formatGapTable(buildGapTable(oursAgg, theirsAgg));
    expect(text).toContain("question type");
    expect(text).toContain("multi-session");
    expect(text).toMatch(/50\.0%/);
    expect(text).toContain("OVERALL");
    // one-sided rows render n/a, never NaN
    const oneSided = formatGapTable(
      buildGapTable(
        aggregateByType([]),
        aggregateByType([{ type: "knowledge-update", verdict: true }]),
      ),
    );
    expect(oneSided).toContain("n/a");
  });
});

describe("parseJsonlRows", () => {
  it("parses and filters null rows in one pass", () => {
    const rows = parseJsonlRows(
      [
        JSON.stringify({ question_type: "multi-session", verdict: true }),
        "junk line",
        JSON.stringify({ question_type: "temporal-reasoning", verdict: false }),
      ].join("\n"),
      parseVerdictRow,
    );
    expect(rows).toEqual([
      { type: "multi-session", verdict: true },
      { type: "temporal-reasoning", verdict: false },
    ]);
  });
});
