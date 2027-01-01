// Type declarations for store-invariants.mjs (L3 store-invariant health
// checks, QW-B 2027-01-01). The .mjs intentionally stays untyped JS; these
// signatures mirror its exports so TS import sites type-check.

export type StoreInvariantFinding = {
  check: string;
  severity: "ok" | "warn" | "fail";
  message: string;
};

export type StoreInvariantReport = {
  findings: StoreInvariantFinding[];
  summary: { ok: number; warn: number; fail: number };
};

export declare const MAX_EXAMPLES: number;
export declare const SEVERITIES: string[];

export declare function parseArgs(argv: readonly string[]): Record<string, string | true>;

export declare function parseTypedBlob(raw: string): {
  facts: Array<Record<string, unknown>>;
  problems: string[];
};

export declare function parseProseBlob(raw: string): {
  facts: Array<Record<string, unknown>>;
  problems: string[];
};

export declare function checkTypedFacts(
  facts: ReadonlyArray<Record<string, unknown> | null | undefined>,
): StoreInvariantFinding[];

export declare function checkChunkReferences(
  facts: ReadonlyArray<Record<string, unknown> | null | undefined>,
  knownChunkIds: readonly string[],
): StoreInvariantFinding[];

export declare function checkSupersession(
  facts: ReadonlyArray<Record<string, unknown> | null | undefined>,
): StoreInvariantFinding[];

export declare function checkEdges(
  edgeRows: readonly string[],
  knownIds: readonly string[],
): StoreInvariantFinding[];

export declare function checkFacets(
  facetFactIds: readonly string[],
  factIds: readonly string[],
): StoreInvariantFinding[];

export declare function checkSharedIdentity(
  sharedKvRows: ReadonlyArray<readonly [string, string]>,
): StoreInvariantFinding[];

export declare function checkExportFile(
  exportPath: string,
  exportStats: { exists: boolean; size: number } | null,
): StoreInvariantFinding[];

export declare function checkSharedLongterm(
  rows: ReadonlyArray<{
    factId: string | null;
    sourceAgentId: string | null;
    dedupKey: string | null;
    payload: string;
  }>,
): StoreInvariantFinding[];

export declare function collectStoreInvariants(input: {
  typedRaw?: string;
  proseRaw?: string;
  knownChunkIds?: readonly string[];
  edgeRows?: readonly string[];
  facetFactIds?: readonly string[];
  exportPath?: string;
  exportStats?: { exists: boolean; size: number } | null;
  sharedKvRows?: ReadonlyArray<readonly [string, string]>;
  sharedLongtermRows?: ReadonlyArray<{
    factId: string | null;
    sourceAgentId: string | null;
    dedupKey: string | null;
    payload: string;
  }>;
}): StoreInvariantReport;

export declare function renderReport(
  report: StoreInvariantReport,
  dbPath: string,
  sharedDbPath: string | null,
): string;
