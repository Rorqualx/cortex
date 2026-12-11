// Type declarations for score-longmemeval.mjs (plain-JS LongMemEval scoring
// script). The .mjs intentionally stays untyped JS; these signatures mirror
// its exports so TS test/import sites type-check against it.
export declare function extractTemporalExpressions(text: string | null | undefined): string[];
export declare function countTemporalPreserved(
  answer: string | null | undefined,
  response: string | null | undefined,
): { total: number; preserved: number };
export declare function parseDimensionScores(raw: string): {
  faithfulness: number;
  completeness: number;
  factualConsistency: number;
  clarity: number;
} | null;
export declare function computeWeightedComposite(scores: Record<string, number>): number;
export declare function pickStabilitySample<T>(
  items: readonly T[],
  size: number,
  seed: number,
): T[];
export declare function summarizeStabilityRuns(verdicts: Array<boolean | null>): {
  repeats: number;
  distinctVerdicts: number;
  flipped: boolean;
  unparseable: number;
};
export declare function varianceRunSeeds(n: number, base?: number): number[];
export declare function summarizeVarianceRuns(accuracies: number[]): {
  runs: number;
  mean: number | null;
  std: number | null;
  min: number | null;
  max: number | null;
};
export declare function computeVarianceRuns(
  tasks: Array<{ hyp: { question_id: string } }>,
  verdictByQuestionId: Map<string, boolean | null | undefined>,
  params: { runs: number; sampleSize: number; baseSeed: number },
): {
  rows: Array<{
    seed: number;
    sampled: number;
    hits: number;
    accuracy: number;
    question_ids: string[];
  }>;
  summary: ReturnType<typeof summarizeVarianceRuns>;
};
export declare function buildAttributionPrompt(
  question: string,
  answer: string,
  packet: string,
): string;
export declare function parseAttribution(
  raw: string | null | undefined,
): "retrieval-miss" | "reader-miss" | null;
