// Type declarations for question-placement.mjs (QW-2, 2026-12-18) — same
// convention as compaction-proxy-metrics.d.mts: the .mjs is the runtime source,
// this file types it for the TS engine import.
export declare const QUESTION_PLACEMENTS: readonly ["start", "middle", "end"];
export declare type QuestionPlacement = (typeof QUESTION_PLACEMENTS)[number];
export declare function parseQuestionPlacement(
  value: string | null | undefined,
): QuestionPlacement;
export declare function splitMemorySectionForMiddle(
  memorySection: string,
): { head: string; tail: string };
export declare function assemblePlacedQuestionPrompt(params: {
  question: string;
  memorySection: string;
  placement?: QuestionPlacement;
}): string;
