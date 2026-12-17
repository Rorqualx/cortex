import { describe, expect, it } from "vitest";
import { extractTemporalAnchors, findUnverifiedAnchors } from "./anchor-verifier.js";

describe("extractTemporalAnchors", () => {
  it("finds an ISO date", () => {
    expect(extractTemporalAnchors("migrating on 2026-08-16 to the new host")).toEqual([
      "2026-08-16",
    ]);
  });

  it("finds an ISO datetime with time component", () => {
    expect(extractTemporalAnchors("deploy at 2026-08-16T09:30")).toEqual(["2026-08-16T09:30"]);
  });

  it("finds slash-formatted dates", () => {
    expect(extractTemporalAnchors("shipped 12/05/26 and again 2026/12/06")).toEqual([
      "12/05/26",
      "2026/12/06",
    ]);
  });

  it("finds clock times with am/pm", () => {
    expect(extractTemporalAnchors("standup is 9:00 AM MT sharp")).toEqual(["9:00 AM"]);
  });

  it("finds month-day references in both orders", () => {
    const anchors = extractTemporalAnchors("leaves Aug 12, returns 15 Aug");
    expect(anchors).toContain("Aug 12");
    expect(anchors).toContain("15 Aug");
  });

  it("deduplicates repeated anchors", () => {
    expect(extractTemporalAnchors("2026-08-16 ... 2026-08-16 ... 2026-08-16")).toEqual([
      "2026-08-16",
    ]);
  });

  it("returns empty for anchor-less text", () => {
    expect(extractTemporalAnchors("the pi-hole is at 192.168.50.128")).toEqual([]);
    expect(extractTemporalAnchors("")).toEqual([]);
  });

  it("does not match bare numbers without date shape", () => {
    expect(extractTemporalAnchors("balance 750.00 phone 555-1234")).toEqual([]);
  });
});

describe("findUnverifiedAnchors", () => {
  it("returns empty when every anchor is grounded in a source", () => {
    expect(
      findUnverifiedAnchors({
        factText: "meeting on 2026-08-16",
        sourceTexts: ["the meeting is planned for 2026-08-16 in Denver"],
      }),
    ).toEqual([]);
  });

  it("flags an anchor missing from every source", () => {
    expect(
      findUnverifiedAnchors({
        factText: "meeting on 2026-08-16",
        sourceTexts: ["the meeting is planned for next week"],
      }),
    ).toEqual(["2026-08-16"]);
  });

  it("grounds an anchor present in any one of several sources", () => {
    expect(
      findUnverifiedAnchors({
        factText: "meeting on 2026-08-16 at 9:00 AM",
        sourceTexts: ["unrelated prose", "calendar says 2026-08-16", "alarm set for 9:00 AM"],
      }),
    ).toEqual([]);
  });

  it("reports only the ungrounded anchors when mixed", () => {
    expect(
      findUnverifiedAnchors({
        factText: "meeting on 2026-08-16 at 9:00 AM",
        sourceTexts: ["meeting scheduled 2026-08-16"],
      }),
    ).toEqual(["9:00 AM"]);
  });

  it("returns empty for facts citing no anchors", () => {
    expect(
      findUnverifiedAnchors({
        factText: "pi-hole at 192.168.50.128",
        sourceTexts: ["whatever"],
      }),
    ).toEqual([]);
  });

  it("grounds anchors embedded verbatim inside JSONL archive text", () => {
    const jsonl = '{"role":"user","content":"the migration is planned for 2026-09-01"}';
    expect(
      findUnverifiedAnchors({
        factText: "migration 2026-09-01",
        sourceTexts: [jsonl],
      }),
    ).toEqual([]);
  });

  it("returns empty when no source texts exist at all but the fact cites no anchors", () => {
    expect(findUnverifiedAnchors({ factText: "no dates here", sourceTexts: [] })).toEqual([]);
  });
});
