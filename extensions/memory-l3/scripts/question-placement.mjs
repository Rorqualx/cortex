// Question-placement arm for the LongMemEval real-engine harness (QW-2, 2026-12-18).
//
// Paper motivation: PLACE — position-prior-free sparse prefill selection
// (arXiv:2612.28503, Nguyen et al., 2026-12-17): leading sparse-attention
// prefilling methods are tuned to the question-at-the-end layout (some rules
// exist only in released code, not papers) and lose accuracy as soon as text
// follows the question. Our harness always asked the question AFTER the memory
// packet — exactly that layout — so a reader with a recency position prior
// scores "layout luck", not memory quality. This module assembles the answer
// prompt with the question placed at start / middle / end of the packet so a
// run's score is placement-robust (or the delta is measured, not hidden).
//
// Pure helpers only (no side effects, no imports) — same convention as
// compaction-proxy-metrics.mjs: imported by run-longmemeval-engine.ts and
// unit-tested directly. The memory packet itself is NEVER mutated: only prompt
// ordering changes, so packet-level diagnostics (answer_in_context, slate
// completeness) stay comparable across arms.

export const QUESTION_PLACEMENTS = ["start", "middle", "end"];

/** Validates a placement value; throws on anything outside the enum. */
export function parseQuestionPlacement(value) {
  if (value === null || value === undefined || value === "") {
    return "end";
  }
  const normalized = String(value).trim().toLowerCase();
  if (!QUESTION_PLACEMENTS.includes(normalized)) {
    throw new Error(`Invalid question placement: ${value} (use start | middle | end)`);
  }
  return normalized;
}

/**
 * Split a memory section into head/tail halves at the line boundary closest to
 * the character midpoint, so "middle" means "half the evidence before the
 * question, half after" — the layout PLACE showed position-prior methods fail
 * on. Deterministic; an empty tail means the section cannot be split.
 */
export function splitMemorySectionForMiddle(memorySection) {
  const section = String(memorySection ?? "");
  const lines = section.split("\n");
  if (lines.length <= 1) {
    return { head: section, tail: "" };
  }
  const half = section.length / 2;
  let cumulative = 0;
  let splitAt = 1;
  for (let i = 0; i < lines.length - 1; i += 1) {
    cumulative += (lines[i]?.length ?? 0) + 1;
    if (cumulative >= half) {
      splitAt = i + 1;
      break;
    }
  }
  return {
    head: lines.slice(0, splitAt).join("\n"),
    tail: lines.slice(splitAt).join("\n"),
  };
}

/**
 * Assemble the answer userPrompt with the question at the requested position
 * relative to the memory packet. placement "end" reproduces the pre-QW-2
 * layout byte-for-byte (no behavior change for existing runs/arms).
 */
export function assemblePlacedQuestionPrompt(params) {
  const placement = params.placement ?? "end";
  const section = params.memorySection || "(no facts retrieved)";
  const question = `Question: ${params.question}`;
  if (placement === "start") {
    return `${question}\n\n<memory>\n${section}\n</memory>`;
  }
  if (placement === "middle") {
    const { head, tail } = splitMemorySectionForMiddle(params.memorySection);
    if (!tail) {
      // Nothing to split (single line or empty section): the "middle" of one
      // block is its end — keep the legacy layout rather than emitting a
      // degenerate empty tail block.
      return `<memory>\n${section}\n</memory>\n\n${question}`;
    }
    return `<memory>\n${head}\n</memory>\n\n${question}\n\n<memory>\n${tail}\n</memory>`;
  }
  return `<memory>\n${section}\n</memory>\n\n${question}`;
}
