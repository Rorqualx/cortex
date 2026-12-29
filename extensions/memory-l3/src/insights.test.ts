// Insights aggregation tests: window membership, archived/superseded filtering,
// and recall ranking over a seeded Storage root.
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeSharedFacts } from "./cross-context.js";
import { collectMemoryInsights } from "./insights.js";
import { Storage } from "./storage.js";
import type { LongTermFact, LongTermTypedFact } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-06-12T12:00:00Z");

function fact(overrides: Partial<LongTermFact> & { id: string }): LongTermFact {
  return {
    text: `fact ${overrides.id}`,
    dedupKey: `dedup-${overrides.id}`,
    importance: 0.7,
    firstSeenAt: NOW - 30 * DAY_MS,
    lastConfirmedAt: NOW - DAY_MS,
    recallCount: 2,
    sourceChunkIds: [],
    archived: false,
    archivedAt: null,
    ...overrides,
  };
}

function typedFact(overrides: Partial<LongTermTypedFact> & { id: string }): LongTermTypedFact {
  return {
    slot: `slot-${overrides.id}`,
    value: `value-${overrides.id}`,
    unit: null,
    confidence: 0.9,
    firstSeenAt: NOW - 30 * DAY_MS,
    lastConfirmedAt: NOW - DAY_MS,
    recallCount: 2,
    sourceChunkIds: [],
    history: [],
    validFrom: NOW - 30 * DAY_MS,
    validUntil: null,
    supersededBy: null,
    archived: false,
    archivedAt: null,
    ...overrides,
  };
}

describe("collectMemoryInsights", () => {
  let root: string;
  let storage: Storage;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "memory-l3-insights-"));
    storage = new Storage(root);
    await storage.ensureLayout();
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  it("returns empty insights for a fresh store", async () => {
    const insights = await collectMemoryInsights({ storage, now: NOW });
    expect(insights.totals).toEqual({ longTermFacts: 0, typedSlots: 0, epochs: 0, l2Chunks: 0 });
    expect(insights.window.factsPromoted).toEqual([]);
    expect(insights.topRecalled).toEqual([]);
  });

  it("separates window promotions from totals and ranks top recalled facts", async () => {
    await storage.writeLongTerm(
      {
        version: 1,
        agentId: null,
        lastConsolidatedAt: NOW,
        facts: [
          fact({
            id: "old",
            firstSeenAt: NOW - 20 * DAY_MS,
            recallCount: 9,
            sourceChunkIds: ["chunk-a"],
          }),
          fact({
            id: "new",
            firstSeenAt: NOW - 2 * DAY_MS,
            recallCount: 3,
            sourceChunkIds: ["chunk-b", "chunk-c"],
          }),
          fact({ id: "archived", firstSeenAt: NOW - DAY_MS, archived: true, archivedAt: NOW }),
          fact({ id: "superseded", firstSeenAt: NOW - DAY_MS, supersededBy: "slot-x" }),
        ],
      },
      "body",
    );

    const insights = await collectMemoryInsights({ storage, days: 7, now: NOW });
    expect(insights.totals.longTermFacts).toBe(2);
    expect(insights.window.factsPromoted.map((entry) => entry.text)).toEqual(["fact new"]);
    expect(insights.topRecalled.map((entry) => entry.recallCount)).toEqual([9, 3]);
    // QW-2: provenance via sourceChunkIds is surfaced for traceability
    expect(insights.window.factsPromoted[0]?.sourceChunkIds).toEqual(["chunk-b", "chunk-c"]);
    expect(insights.topRecalled[0]?.sourceChunkIds).toEqual(["chunk-a"]);
  });

  it("reports typed slot changes within the window with history counts", async () => {
    await storage.writeLongTermTyped(
      {
        version: 1,
        agentId: null,
        lastConsolidatedAt: NOW,
        facts: [
          typedFact({
            id: "hot",
            slot: "infra:gateway-port",
            value: "4317",
            lastConfirmedAt: NOW - DAY_MS,
            history: [{ value: "4316", supersededAt: NOW - 3 * DAY_MS }],
          }),
          typedFact({ id: "stale", lastConfirmedAt: NOW - 20 * DAY_MS }),
        ],
      },
      "body",
    );

    const insights = await collectMemoryInsights({ storage, days: 7, now: NOW });
    expect(insights.totals.typedSlots).toBe(2);
    expect(insights.window.typedSlotsChanged).toEqual([
      {
        slot: "infra:gateway-port",
        value: "4317",
        lastConfirmedAt: NOW - DAY_MS,
        changes: 1,
      },
    ]);
  });

  it("surfaces shared-store needs-review facts when sharedDir is provided (QW-3, 2026-12-29)", async () => {
    const sharedDir = await fsp.mkdtemp(path.join(os.tmpdir(), "memory-l3-insights-shared-"));
    await writeSharedFacts(
      [
        { ...fact({ id: "flagged-shared", needsReview: true }), sourceAgentId: "agent-a" },
        {
          ...fact({ id: "archived-shared", needsReview: true, archived: true, archivedAt: NOW }),
          sourceAgentId: "agent-b",
        },
        { ...fact({ id: "clean-shared" }), sourceAgentId: "agent-c" },
      ],
      sharedDir,
    );
    try {
      const insights = await collectMemoryInsights({ storage, now: NOW, sharedDir });
      expect(insights.sharedNeedsReview).toEqual([
        {
          text: "fact flagged-shared",
          dedupKey: "dedup-flagged-shared",
          sourceAgentId: "agent-a",
          archived: false,
        },
        {
          text: "fact archived-shared",
          dedupKey: "dedup-archived-shared",
          sourceAgentId: "agent-b",
          archived: true,
        },
      ]);
    } finally {
      await fsp.rm(sharedDir, { recursive: true, force: true });
    }
  });

  it("omits the shared needs-review section when no sharedDir is given", async () => {
    const insights = await collectMemoryInsights({ storage, now: NOW });
    expect(insights.sharedNeedsReview).toBeUndefined();
  });

  it("surfaces needsReview advisory flags (QW-1 support-asymmetry guard, 2026-12-29)", async () => {
    await storage.writeLongTerm(
      {
        version: 1,
        agentId: null,
        lastConsolidatedAt: NOW,
        facts: [
          fact({ id: "flagged", firstSeenAt: NOW - 2 * DAY_MS, needsReview: true }),
          fact({ id: "plain", firstSeenAt: NOW - 2 * DAY_MS }),
        ],
      },
      "body",
    );
    await storage.writeLongTermTyped(
      {
        version: 1,
        agentId: null,
        lastConsolidatedAt: NOW,
        facts: [
          typedFact({
            id: "review",
            slot: "user:phone",
            value: "555-9999",
            lastConfirmedAt: NOW - DAY_MS,
            needsReview: true,
          }),
          typedFact({
            id: "clean",
            slot: "user:zip",
            value: "80202",
            lastConfirmedAt: NOW - DAY_MS,
          }),
        ],
      },
      "body",
    );

    const insights = await collectMemoryInsights({ storage, days: 7, now: NOW });
    expect(insights.window.factsPromoted.find((e) => e.text === "fact flagged")?.needsReview).toBe(
      true,
    );
    expect(
      insights.window.factsPromoted.find((e) => e.text === "fact plain")?.needsReview,
    ).toBeUndefined();
    expect(
      insights.window.typedSlotsChanged.find((e) => e.slot === "user:phone")?.needsReview,
    ).toBe(true);
    expect(
      insights.window.typedSlotsChanged.find((e) => e.slot === "user:zip")?.needsReview,
    ).toBeUndefined();
  });

  it("surfaces conflictWith and mergedWith provenance on typed slot changes", async () => {
    await storage.writeLongTermTyped(
      {
        version: 1,
        agentId: null,
        lastConsolidatedAt: NOW,
        facts: [
          typedFact({
            id: "ltt-merged",
            slot: "infra:pi_hole_ip",
            value: "192.168.50.128",
            lastConfirmedAt: NOW - DAY_MS,
            conflictWith: "ltt-prior",
            mergedWith: ["tf-merge-a", "tf-merge-b"],
            eventTime: NOW - 2 * DAY_MS,
            participants: ["user", "assistant"],
            mentionTime: NOW - DAY_MS,
          }),
        ],
      },
      "body",
    );

    const insights = await collectMemoryInsights({ storage, days: 7, now: NOW });
    expect(insights.window.typedSlotsChanged).toHaveLength(1);
    expect(insights.window.typedSlotsChanged[0]?.conflictWith).toBe("ltt-prior");
    expect(insights.window.typedSlotsChanged[0]?.mergedWith).toEqual(["tf-merge-a", "tf-merge-b"]);
    // Verification sliver (2026-10-08): episodic attribution is surfaced for
    // speaker/date-aware memory inspection.
    expect(insights.window.typedSlotsChanged[0]?.eventTime).toBe(NOW - 2 * DAY_MS);
    expect(insights.window.typedSlotsChanged[0]?.participants).toEqual(["user", "assistant"]);
    expect(insights.window.typedSlotsChanged[0]?.mentionTime).toBe(NOW - DAY_MS);
  });

  it("counts epochs and L2 chunks inside the window", async () => {
    await storage.writeL3Epoch(
      {
        id: "epoch-recent",
        agentId: null,
        startChunkId: "c1",
        endChunkId: "c2",
        createdAt: NOW - DAY_MS,
        representativeFacts: [
          {
            id: "f1",
            text: "fact",
            importance: 0.8,
            createdAt: NOW - DAY_MS,
            dedupKey: "f1",
          },
        ],
      },
      "digest",
    );
    await storage.writeL3Epoch(
      {
        id: "epoch-old",
        agentId: null,
        startChunkId: "c0",
        endChunkId: "c1",
        createdAt: NOW - 30 * DAY_MS,
        representativeFacts: [],
      },
      "digest",
    );
    await storage.writeL2Chunk(
      {
        id: "chunk-recent",
        agentId: null,
        startTurnIndex: 0,
        endTurnIndex: 1,
        createdAt: NOW - DAY_MS,
        facts: [],
        dedupKeys: [],
      },
      "summary",
    );
    await storage.writeL2Chunk(
      {
        id: "chunk-old",
        agentId: null,
        startTurnIndex: 0,
        endTurnIndex: 1,
        createdAt: NOW - 30 * DAY_MS,
        facts: [],
        dedupKeys: [],
      },
      "summary",
    );

    const insights = await collectMemoryInsights({ storage, days: 7, now: NOW });
    expect(insights.totals.epochs).toBe(2);
    expect(insights.totals.l2Chunks).toBe(2);
    expect(insights.window.epochsCreated).toEqual([
      { id: "epoch-recent", createdAt: NOW - DAY_MS, representativeFactCount: 1 },
    ]);
    expect(insights.window.l2Chunks).toBe(1);
  });

  it("clips long fact text and honors the limit", async () => {
    await storage.writeLongTerm(
      {
        version: 1,
        agentId: null,
        lastConsolidatedAt: NOW,
        facts: [
          fact({ id: "long", text: "x".repeat(300), recallCount: 5 }),
          fact({ id: "a", recallCount: 4 }),
          fact({ id: "b", recallCount: 3 }),
        ],
      },
      "body",
    );

    const insights = await collectMemoryInsights({ storage, limit: 2, now: NOW });
    expect(insights.topRecalled).toHaveLength(2);
    const [topRecalled] = insights.topRecalled;
    if (!topRecalled) throw new Error("expected top recalled insight");
    expect(topRecalled.text.length).toBeLessThanOrEqual(201);
    expect(topRecalled.text.endsWith("…")).toBe(true);
  });
});
