import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  classifyLostParticiple,
  collectStrings,
  countCtfFlips,
  countOneWayFlattening,
  extractAnchors,
  extractAspectForms,
  parseLapseRow,
  parseWriterJson,
  resolveLimit,
  reverseSegmentOrder,
  summarize,
  summarizeCtf,
} from "./lapse-flattening-eval.mjs";

// LAPSE flattening regression eval (QW-1, 2026-12-05): pure-helper unit tests
// — dataset row normalization, matched-pair flattening classification, writer
// output parsing, budget clamping, aggregation, and the prompt-copy sync guard.
// The network/LLM lane is exercised by running the script itself.

const here = dirname(fileURLToPath(import.meta.url));

describe("parseLapseRow", () => {
  it("normalizes the canonical HF fields", () => {
    const row = {
      query: "I am migrating the database this week",
      answer: "migrated the database",
      "human feedback": "lost the ongoing nature",
      "text distortion type": "changing temporal expression",
    };
    expect(parseLapseRow(row, 3)).toEqual({
      id: "lapse-3",
      source: "I am migrating the database this week",
      reference: "migrated the database",
      distortionType: "changing temporal expression",
      feedback: "lost the ongoing nature",
    });
  });

  it("falls back to alternate field names and defaults metadata to null", () => {
    const pair = parseLapseRow({
      input: "used to run every Tuesday",
      type: "dropped temporal clause",
    });
    expect(pair?.source).toBe("used to run every Tuesday");
    expect(pair?.distortionType).toBe("dropped temporal clause");
    expect(pair?.reference).toBeNull();
    expect(pair?.feedback).toBeNull();
  });

  it("rejects nullish rows and rows without a source text", () => {
    expect(parseLapseRow(null)).toBeNull();
    expect(parseLapseRow({})).toBeNull();
    expect(parseLapseRow({ answer: "no source here" })).toBeNull();
  });
});

describe("collectStrings", () => {
  it("recursively collects every non-empty string from the writer JSON", () => {
    const parsed = {
      facts: [{ text: "user runs every Tuesday", dedupKey: "habit:runs" }],
      typedFacts: [
        { slot: "db:migration", value: "in progress", sourceSpan: "am migrating the database" },
      ],
      actions: [],
    };
    expect(collectStrings(parsed)).toEqual([
      "user runs every Tuesday",
      "habit:runs",
      "db:migration",
      "in progress",
      "am migrating the database",
    ]);
  });

  it("handles primitives and empty containers", () => {
    expect(collectStrings("flat")).toEqual(["flat"]);
    expect(collectStrings(42)).toEqual([]);
    expect(collectStrings([])).toEqual([]);
  });
});

describe("extractAnchors / extractAspectForms", () => {
  it("extracts distinct anchors per category without double-counting", () => {
    const anchors = extractAnchors("meeting on 2026-08-16 at 9:30, again 2026-08-16");
    expect(anchors.get("iso-date")).toEqual(new Set(["2026-08-16"]));
    expect(anchors.get("clock-time")).toEqual(new Set(["9:30"]));
  });

  it("extracts progressive participles and habitual/expired markers", () => {
    const forms = extractAspectForms(
      "is migrating and was running; runs every Tuesday; used to live here",
    );
    expect(forms.get("progressive")).toEqual(new Set(["migrating", "running"]));
    expect(forms.get("habitual")).toEqual(new Set(["every tuesday"]));
    expect(forms.get("expired")).toEqual(new Set(["used to"]));
  });
});

describe("classifyLostParticiple", () => {
  it("marks a base/past-form rewrite as flattened (the LAPSE distortion)", () => {
    // participle lost, but the past form of the same verb appears
    expect(classifyLostParticiple("migrating", "the database was migrated on Friday")).toBe(
      "flattened",
    );
  });

  it("handles doubled-consonant participles", () => {
    expect(classifyLostParticiple("running", "the tests ran and the job runs now")).toBe(
      "flattened",
    );
  });

  it("marks a total absence as dropped", () => {
    expect(classifyLostParticiple("migrating", "nothing about the database remains")).toBe(
      "dropped",
    );
  });
});

describe("countOneWayFlattening", () => {
  const source =
    "We are migrating the pi-hole on 2026-08-16. She is indexing the archive every Tuesday; he used to run backups at 9:30.";

  it("counts anchor and aspectual survival when the writer preserves wording", () => {
    const post =
      "pi-hole migration ongoing — index archive every tuesday; backups were previously routine (used to). Date: 2026-08-16. The archive is being indexing, migrating continues.";
    const m = countOneWayFlattening(source, post);
    expect(m.anchorTotal).toBe(2);
    expect(m.anchorSurvived).toBe(1); // "2026-08-16" survives; "9:30" is lost
    expect(m.aspects.find((a) => a.category === "progressive")!.total).toBe(2);
    expect(m.aspects.find((a) => a.category === "habitual")!.survived).toBe(1);
    expect(m.aspects.find((a) => a.category === "expired")!.survived).toBe(1);
  });

  it("classifies a one-way progressive→simple rewrite as flattened, not dropped", () => {
    const m = countOneWayFlattening("She is migrating the database", "the database was migrated");
    const progressive = m.aspects.find((a) => a.category === "progressive")!;
    expect(progressive.survived).toBe(0);
    expect(progressive.flattened).toBe(1);
    expect(progressive.dropped).toBe(0);
  });

  it("counts a fully absent form as dropped", () => {
    const m = countOneWayFlattening("She is migrating the database", "unrelated output entirely");
    const progressive = m.aspects.find((a) => a.category === "progressive")!;
    expect(progressive.survived).toBe(0);
    expect(progressive.flattened).toBe(0);
    expect(progressive.dropped).toBe(1);
  });

  it("measures total loss on empty output", () => {
    const m = countOneWayFlattening(source, "");
    expect(m.anchorSurvived).toBe(0);
    expect(m.aspectSurvived).toBe(0);
    expect(m.anchorTotal + m.aspectTotal).toBeGreaterThan(0);
  });
});

describe("summarize", () => {
  it("aggregates per-pair measurements into per-category counts", () => {
    const a = countOneWayFlattening("is migrating on 2026-08-16", "migrated; 2026-08-16 kept");
    const b = countOneWayFlattening("runs every Tuesday at 9:30", "runs every Tuesday kept");
    const agg = summarize([a, b]);
    expect(agg.pairs).toBe(2);
    expect(agg.anchorTotal).toBe(a.anchorTotal + b.anchorTotal);
    expect(agg.anchorSurvived).toBe(a.anchorSurvived + b.anchorSurvived);
    const progressive = agg.aspects.find((x) => x.category === "progressive")!;
    expect(progressive.flattened).toBe(1);
    const habitual = agg.aspects.find((x) => x.category === "habitual")!;
    expect(habitual.survived).toBe(1);
    expect(agg.anchors.map((x) => x.category)).toContain("iso-date");
  });
});

describe("resolveLimit", () => {
  it("defaults on zero, negative, or non-numeric input", () => {
    expect(resolveLimit(0, 381)).toBe(20);
    expect(resolveLimit(-5, 381)).toBe(20);
    expect(resolveLimit("abc", 381)).toBe(20);
    expect(resolveLimit(null, 381)).toBe(20);
  });

  it("clamps to the available pair count", () => {
    expect(resolveLimit(381, 50)).toBe(50);
    expect(resolveLimit(30, 381)).toBe(30);
  });
});

describe("reverseSegmentOrder (CTF intervention)", () => {
  it("reverses sentence order while keeping each sentence verbatim", () => {
    const source =
      "She moved to Denver in 2019. She is migrating the database this week. She used to run every Tuesday.";
    expect(reverseSegmentOrder(source)).toBe(
      "She used to run every Tuesday. She is migrating the database this week. She moved to Denver in 2019.",
    );
  });

  it("reverses newline-separated segments (event lines) verbatim", () => {
    expect(reverseSegmentOrder("first event on 2026-08-16\nsecond event at 9:30")).toBe(
      "second event at 9:30 first event on 2026-08-16",
    );
  });

  it("returns single-segment and non-string sources unchanged (unflippable)", () => {
    expect(reverseSegmentOrder("one sentence only")).toBe("one sentence only");
    expect(reverseSegmentOrder("")).toBe("");
    expect(reverseSegmentOrder(null)).toBe(null);
    expect(reverseSegmentOrder(undefined)).toBe(undefined);
  });
});

describe("countCtfFlips (reversed-history probe)", () => {
  it("reports zero flips when both outputs preserve the same anchors and aspects", () => {
    const a = "is migrating the database every Tuesday; deadline 2026-08-16 at 9:30";
    const b = "deadline 2026-08-16 at 9:30; is migrating the database every Tuesday";
    const c = countCtfFlips(a, b);
    expect(c.anchorFlips).toBe(0);
    expect(c.anchorUnion).toBe(2); // 2026-08-16, 9:30
    expect(c.aspectFlips).toBe(0);
    expect(c.aspectUnion).toBe(2); // migrating (progressive), every tuesday (habitual)
    expect(c.aspects.find((x) => x.category === "progressive")!.union).toBe(1);
  });

  it("counts an anchor surviving in only one output as one flip", () => {
    const c = countCtfFlips("meeting 2026-08-16 and 9:30", "meeting 2026-08-16 only");
    expect(c.anchorUnion).toBe(2);
    expect(c.anchorFlips).toBe(1); // 9:30 lost under the reversed source
  });

  it("counts aspect flips when a progressive form appears in only one output", () => {
    const c = countCtfFlips("she is migrating the database", "she migrated the database");
    const progressive = c.aspects.find((x) => x.category === "progressive")!;
    expect(progressive.union).toBe(1); // "migrating"
    expect(progressive.flips).toBe(1);
    expect(c.aspectFlips).toBe(1);
    expect(c.aspectUnion).toBe(1);
  });

  it("exposes ordering-marker counts per output (behavioral-ordering signal)", () => {
    const c = countCtfFlips(
      "she ran before the migration and later moved",
      "she moved, then ran",
    );
    expect(c.orderingMarkersOriginal).toBe(2); // before, later
    expect(c.orderingMarkersReversed).toBe(1); // then
  });

  it("handles empty outputs without throwing", () => {
    const c = countCtfFlips("", "");
    expect(c.anchorFlips).toBe(0);
    expect(c.anchorUnion).toBe(0);
    expect(c.aspectFlips).toBe(0);
  });
});

describe("summarizeCtf", () => {
  it("aggregates flips across pairs and tolerates null entries", () => {
    const a = countCtfFlips("meeting 2026-08-16 at 9:30", "meeting 2026-08-16");
    const b = countCtfFlips("is migrating every Tuesday", "migrated every Tuesday");
    const agg = summarizeCtf([a, null, b]);
    expect(agg.pairs).toBe(2);
    expect(agg.anchorFlips).toBe(1);
    expect(agg.aspectFlips).toBe(1);
    expect(agg.aspects.find((x) => x.category === "progressive")!.flips).toBe(1);
    expect(agg.orderingMarkersOriginal).toBe(
      a.orderingMarkersOriginal + b.orderingMarkersOriginal,
    );
  });
});

describe("parseWriterJson", () => {
  it("parses plain JSON", () => {
    expect(parseWriterJson('{"facts":[]}')).toEqual({ facts: [] });
  });

  it("strips code fences and surrounding prose", () => {
    const raw = 'Here you go:\n```json\n{"facts":[{"text":"every Tuesday"}]}\n```\nthanks';
    expect(parseWriterJson(raw)).toEqual({ facts: [{ text: "every Tuesday" }] });
  });

  it("returns null on unparseable output", () => {
    expect(parseWriterJson("no json at all")).toBeNull();
    expect(parseWriterJson("")).toBeNull();
    expect(parseWriterJson(null)).toBeNull();
  });
});

describe("prompt-copy sync guard", () => {
  it("embedded prompts carry the same PROMPT_VERSION as live src/llm.ts", async () => {
    const llmSrc = await readFile(join(here, "../src/llm.ts"), "utf8");
    const evalSrc = await readFile(join(here, "lapse-flattening-eval.mjs"), "utf8");
    const versionOf = (text: string) => {
      const m = text.match(/Rules \(PROMPT_VERSION=(\d+)\):/);
      const native = text.match(/Rules \(PROMPT_VERSION=(\d+)-NATIVE\):/);
      return { standard: m?.[1] ?? null, native: native?.[1] ?? null };
    };
    const live = versionOf(llmSrc);
    const embedded = versionOf(evalSrc);
    // If this fires, llm.ts's extraction prompt was bumped without re-syncing
    // the mirrored copies in lapse-flattening-eval.mjs — copy the new prompt.
    expect(embedded.standard).toBe(live.standard);
    expect(embedded.native).toBe(live.native);
  });

  it("embedded prompt carries the SOURCE_SPAN evidence rule", async () => {
    const evalSrc = await readFile(join(here, "lapse-flattening-eval.mjs"), "utf8");
    expect(evalSrc).toContain("- SOURCE_SPAN:");
  });
});
