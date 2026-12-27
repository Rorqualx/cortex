// Type declarations for claim-status-survival-audit.mjs. The .mjs intentionally
// stays untyped JS (standalone CLI over node:sqlite); these signatures mirror
// its exported pure helpers so TS import sites type-check. Mirrors the
// temporal-survival-audit.d.mts sibling pattern.
export declare function claimTerms(text: string): Set<string>;

export declare function parseJudgeClaims(
  raw: string,
): Array<{ text: string; status: string }> | null;

export declare function claimJaccard(aText: string, bText: string): number;

export declare function matchClaimPairs(
  preClaims: Array<{ text: string; status: string }>,
  postClaims: Array<{ text: string; status: string }>,
  threshold?: number,
): {
  matched: Array<{
    pre: { text: string; status: string };
    post: { text: string; status: string };
    overlap: number;
  }>;
  unmatchedPre: string[];
  unmatchedPost: string[];
};

export declare function computeShifts(
  matches: Array<{
    pre: { text: string; status: string };
    post: { text: string; status: string };
    overlap: number;
  }>,
): Array<{
  preStatus: string;
  postStatus: string;
  shifted: boolean;
  text: string;
  overlap: number;
}>;

export declare function summarizeShifts(
  shiftRows: Array<{
    preStatus: string;
    postStatus: string;
    shifted: boolean;
    text: string;
    overlap: number;
  }>,
): {
  matched: number;
  shifted: number;
  rate: number | null;
  transitions: Array<[string, number]>;
};

export declare function formatTransitions(summary: {
  matched: number;
  shifted: number;
  rate: number | null;
  transitions: Array<[string, number]>;
}): string;

export declare function messageText(record: unknown): string;

export declare function postHaystack(frontmatterJson: string, body: string): string;
