import { describe, expect, it } from "vitest";
import {
  assemblePlacedQuestionPrompt,
  parseQuestionPlacement,
  splitMemorySectionForMiddle,
} from "./question-placement.mjs";

// QW-2 (2026-12-18): PLACE question-placement arm (arXiv:2612.28503). The
// real-engine harness historically always asked the question after the memory
// packet — the exact layout position-prior readers (and sparse-attention
// prefill selectors) are tuned to. These tests pin the pure prompt-assembly
// helpers: legacy layout byte-identity, start/middle reorderings, midpoint
// split determinism, degenerate-section fallback, and enum validation.

const SECTION = [
  "fact one: the user lives in Denver",
  "fact two: the greenhouse is underground",
  "fact three: HueyTheDestroyer runs Docker",
  "fact four: Japan trip is planned for spring",
].join("\n");

describe("parseQuestionPlacement", () => {
  it("defaults to end for null/undefined/empty", () => {
    expect(parseQuestionPlacement(null)).toBe("end");
    expect(parseQuestionPlacement(undefined)).toBe("end");
    expect(parseQuestionPlacement("")).toBe("end");
  });

  it("normalizes case and whitespace", () => {
    expect(parseQuestionPlacement(" Start ")).toBe("start");
    expect(parseQuestionPlacement("MIDDLE")).toBe("middle");
    expect(parseQuestionPlacement("end")).toBe("end");
  });

  it("throws on values outside the enum", () => {
    expect(() => parseQuestionPlacement("beginning")).toThrow(/Invalid question placement/);
    expect(() => parseQuestionPlacement("middle-ish")).toThrow(/Invalid question placement/);
  });
});

describe("splitMemorySectionForMiddle", () => {
  it("splits at the line boundary nearest the character midpoint", () => {
    const { head, tail } = splitMemorySectionForMiddle(SECTION);
    // 159 chars total → midpoint 79.5. Cumulative line starts: fact one 0,
    // fact two 34, fact three 74, fact four 116 — the first boundary at or
    // past half is before fact four, so head = 3 lines, tail = 1 line.
    expect(head.split("\n")).toEqual([
      "fact one: the user lives in Denver",
      "fact two: the greenhouse is underground",
      "fact three: HueyTheDestroyer runs Docker",
    ]);
    expect(tail).toBe("fact four: Japan trip is planned for spring");
    // Halves reassemble to the original packet — placement must never drop
    // evidence (answer_in_context / slate diagnostics depend on it).
    expect(`${head}\n${tail}`).toBe(SECTION);
  });

  it("is deterministic", () => {
    expect(splitMemorySectionForMiddle(SECTION)).toEqual(splitMemorySectionForMiddle(SECTION));
  });

  it("cannot split a single-line or empty section (empty tail)", () => {
    expect(splitMemorySectionForMiddle("only one line")).toEqual({
      head: "only one line",
      tail: "",
    });
    expect(splitMemorySectionForMiddle("")).toEqual({ head: "", tail: "" });
  });
});

describe("assemblePlacedQuestionPrompt", () => {
  const question = "Where does the user live?";

  it("end reproduces the pre-QW-2 engine layout byte-for-byte", () => {
    const memorySection = "fact one";
    // This is the exact template run-longmemeval-engine.ts used before QW-2.
    const legacy = `<memory>\n${memorySection || "(no facts retrieved)"}\n</memory>\n\nQuestion: ${question}`;
    expect(assemblePlacedQuestionPrompt({ question, memorySection })).toBe(legacy);
    expect(assemblePlacedQuestionPrompt({ question, memorySection, placement: "end" })).toBe(
      legacy,
    );
  });

  it("empty memory keeps the (no facts retrieved) placeholder on every placement", () => {
    for (const placement of ["start", "middle", "end"] as const) {
      const prompt = assemblePlacedQuestionPrompt({ question, memorySection: "", placement });
      expect(prompt).toContain("(no facts retrieved)");
    }
  });

  it("start asks the question before the memory packet", () => {
    const prompt = assemblePlacedQuestionPrompt({
      question,
      memorySection: SECTION,
      placement: "start",
    });
    expect(prompt.indexOf(question)).toBeLessThan(prompt.indexOf("fact one"));
    expect(prompt.startsWith(`Question: ${question}\n\n<memory>`)).toBe(true);
  });

  it("middle places the question between the two memory halves", () => {
    const prompt = assemblePlacedQuestionPrompt({
      question,
      memorySection: SECTION,
      placement: "middle",
    });
    const { head, tail } = splitMemorySectionForMiddle(SECTION);
    expect(prompt.indexOf(head)).toBeLessThan(prompt.indexOf(`Question: ${question}`));
    expect(prompt.indexOf(`Question: ${question}`)).toBeLessThan(prompt.lastIndexOf(tail));
    // Both halves present — no evidence dropped by reordering.
    expect(prompt).toContain(head);
    expect(prompt).toContain(tail);
    expect(prompt).toBe(
      `<memory>\n${head}\n</memory>\n\nQuestion: ${question}\n\n<memory>\n${tail}\n</memory>`,
    );
  });

  it("middle with an unsplittable section falls back to the legacy layout", () => {
    const prompt = assemblePlacedQuestionPrompt({
      question,
      memorySection: "single fact",
      placement: "middle",
    });
    expect(prompt).toBe(`<memory>\nsingle fact\n</memory>\n\nQuestion: ${question}`);
  });
});
