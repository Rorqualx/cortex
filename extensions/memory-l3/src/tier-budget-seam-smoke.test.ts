// ---------------------------------------------------------------------------
// ARCH-2 (0f708fae) probe seam smoke (throwaway): ON-path through the real
// retrieveTopK selection seam — config arm + env arm. Verifies the tier mix
// shifts exactly as splitCounts+spill predict on a deterministic store.
// ---------------------------------------------------------------------------
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { retrieveTopK } from "./retrieval.js";
import { Storage } from "./storage.js";
import type { TypedFact } from "./types.js";

let tmpRoot: string;
let storage: Storage;
const NOW = Date.UTC(2026, 4, 6, 12, 0, 0);

beforeEach(() => {
  tmpRoot = mkdtempSync(path.join(os.tmpdir(), "memory-l3-tierbudget-"));
  storage = new Storage(path.join(tmpRoot, ".openclaw", "l3"));
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
  delete process.env.OPENCLAW_MEMORY_L3_TIER_BUDGET;
});

const BASE_CONFIG = {
  useEpochFirst: false,
  epochExpandTopN: 3,
  useSubmodularSelect: false,
  submodularDiversityWeight: 0.3,
  submodularCoverageWeight: 0.3,
  submodularTokenBudget: null,
  mode: "blended",
} as const;

async function seedStore(): Promise<void> {
  // 8 episodic (l2) facts, all lexically anchored to the query
  for (let i = 0; i < 8; i++) {
    await storage.writeL2Chunk(
      {
        id: `chunk-e${i}`,
        agentId: "j-rorqual",
        startTurnIndex: 0,
        endTurnIndex: 1,
        createdAt: NOW,
        facts: [
          {
            id: `f-e${i}`,
            text: `project status update ${i} is on track and progressing well`,
            importance: 0.8,
            createdAt: NOW,
            dedupKey: `status:${i}`,
          },
        ],
        typedFacts: [],
        dedupKeys: [`status:${i}`],
      },
      "",
    );
  }
  // 4 longterm-typed facts, lexically anchored to the query
  const typed: TypedFact[] = [];
  for (let i = 0; i < 4; i++) {
    typed.push({
      id: `ltt-${i}`,
      slot: `project:status_report${i}`,
      value: "delivered",
      unit: null,
      confidence: 0.9,
      firstSeenAt: NOW - 5 * 86400000,
      lastConfirmedAt: NOW,
      recallCount: 1,
      sourceChunkIds: [`chunk-e${i}`],
      history: [],
      validFrom: NOW,
      validUntil: null,
      supersededBy: null,
      archived: false,
      archivedAt: null,
      lastAccessedAt: NOW,
    } as TypedFact);
  }
  await storage.writeLongTermTyped(
    { version: 1, agentId: "j-rorqual", lastConsolidatedAt: NOW, facts: typed },
    "",
  );
}

describe("tier-budget seam smoke (probe)", () => {
  it("config arm ON shifts the mix exactly as split+spill predict; OFF is unchanged", async () => {
    await seedStore();
    // Same 0.35/0.65 split for every intent so the assertion is
    // classifier-independent.
    const split = { episodicShare: 0.35, longtermShare: 0.65, episodicFloor: 2, longtermFloor: 1 };
    const presets = { factual: split, multihop: split, synthesis: split };

    const off = await retrieveTopK({
      query: "project status",
      storage,
      topK: 8,
      now: NOW,
      retrievalConfig: { ...BASE_CONFIG },
    });
    const on = await retrieveTopK({
      query: "project status",
      storage,
      topK: 8,
      now: NOW,
      retrievalConfig: { ...BASE_CONFIG, tierBudgetAllocation: true, tierBudgetPresets: presets },
    });

    const mixOf = (facts: Array<{ tier: string }>) => ({
      episodic: facts.filter((f) => f.tier === "l2").length,
      longterm: facts.filter((f) => f.tier === "longterm-typed").length,
    });
    // topK=8, split 0.35/0.65 → counts e=3, l=5; longterm pool has 4 →
    // lSel=4, spill 1 → episodic=4, longterm=4, total=8.
    expect(on.facts).toHaveLength(8);
    expect(mixOf(on.facts)).toEqual({ episodic: 4, longterm: 4 });
    // OFF: no tier constraint — every returned fact is a legit top-8 entry,
    // and the ON longterm count is at least the OFF one (mix shifted).
    expect(off.facts).toHaveLength(8);
    expect(mixOf(on.facts).longterm).toBeGreaterThanOrEqual(mixOf(off.facts).longterm);
  });

  it("env arm OPENCLAW_MEMORY_L3_TIER_BUDGET=1 arms the lane when config is absent", async () => {
    await seedStore();
    process.env.OPENCLAW_MEMORY_L3_TIER_BUDGET = "1";
    const split = { episodicShare: 0.35, longtermShare: 0.65, episodicFloor: 2, longtermFloor: 1 };
    const on = await retrieveTopK({
      query: "project status",
      storage,
      topK: 8,
      now: NOW,
      retrievalConfig: {
        ...BASE_CONFIG,
        tierBudgetPresets: { factual: split, multihop: split, synthesis: split },
      },
    });
    const longtermCount = on.facts.filter((f) => f.tier === "longterm-typed").length;
    expect(on.facts).toHaveLength(8);
    expect(longtermCount).toBe(4);
  });
});
