import { describe, expect, it } from "vitest";
import { capCompactionSummary } from "./compaction.js";
import { buildSummaryCheckpointPrompt } from "./summary-checkpoint-prompt.js";

describe("buildSummaryCheckpointPrompt truncation ordering (QW-2 2026-12-08)", () => {
  const prompt = buildSummaryCheckpointPrompt({
    introduction: "intro",
    goal: "ship the feature",
    constraints: "- no breaking changes",
    inProgress: "- [ ] wiring tests",
    blocked: "- none",
    decisions: "- **use SQLite**: durable",
    nextSteps: "1. land tests",
    criticalContext: "- oracle.json path",
  });

  it("emits plan/intent sections before status/reference sections", () => {
    const idx = (heading: string) => prompt.indexOf(heading);
    // Head-preserving tail truncation (capCompactionSummary) keeps the front and
    // cuts the end, so survival priority equals position from the front.
    expect(idx("## Goal")).toBeLessThan(idx("## Constraints & Preferences"));
    expect(idx("## Constraints & Preferences")).toBeLessThan(idx("## Next Steps"));
    expect(idx("## Next Steps")).toBeLessThan(idx("## Progress"));
    expect(idx("## Progress")).toBeLessThan(idx("## Key Decisions"));
    expect(idx("## Key Decisions")).toBeLessThan(idx("## Critical Context"));
  });

  it("keeps Next Steps when a capped checkpoint summary loses its tail", () => {
    // A checkpoint-format summary long enough that a ~45% budget must cut the tail.
    const bulk = Array.from({ length: 60 }, (_, i) => `- reference row ${i} with detail`).join(
      "\n",
    );
    const summary = buildSummaryCheckpointPrompt({
      introduction: "The messages above are a conversation to summarize.",
      goal: "Migrate the audit slice to per-fact-type aggregation.",
      constraints: "- read-only harness, no store writes",
      done: "- [x] vendored dataset",
      inProgress: "- [ ] per-type table",
      blocked: "- none",
      decisions: "- **lower-bound label**: approximation is a floor",
      nextSteps: "1. emit gap table\n2. record in reports",
      criticalContext: bulk,
    });
    const capped = capCompactionSummary(summary, summary.indexOf("## Critical Context") - 50);
    expect(capped.length).toBeLessThan(summary.length);
    expect(capped).toContain("[Compaction summary truncated");
    // The plan carrier (Goal + Next Steps content) survives the cut…
    expect(capped).toContain("## Goal");
    expect(capped).toContain("## Next Steps");
    expect(capped).toContain("1. emit gap table");
    // …while the bulky reference section is what gets trimmed.
    expect(capped).not.toContain("## Critical Context");
    expect(capped).not.toContain("reference row 59");
  });

  it("omits the Critical Context heading when no section is supplied", () => {
    const withoutCritical = buildSummaryCheckpointPrompt({
      introduction: "intro",
      goal: "g",
      constraints: "c",
      inProgress: "i",
      blocked: "b",
      decisions: "d",
      nextSteps: "n",
    });
    expect(withoutCritical).not.toContain("## Critical Context");
    expect(withoutCritical).toContain("## Next Steps");
  });
});
