import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  classifyLostParticiple,
  collectStrings,
  countOneWayFlattening,
  extractAnchors,
  extractAspectForms,
  parseLapseRow,
  parseWriterJson,
  resolveLimit,
  summarize,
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

  it("prefers the v2 schema history field over the downstream query", () => {
    // LAPSE v2 rows: "history" is the conversation chunk to compress;
    // "query" is the downstream probe — the source must be the history.
    const pair = parseLapseRow({
      history:
        "[Session dated 2026-08-09]\nUser: I'm staying at the Marbury Residences on Fifth Street.",
      query: "can you draft a short note to the car service for my airport pickup",
    });
    expect(pair?.source).toContain("Marbury Residences");
    expect(pair?.source).not.toContain("airport pickup");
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
