// THROWAWAY probe spike for card 91cf4066 (Typed Revision Contracts) — NOT for landing.
// Exercises the three v0 behaviors end-to-end through the RPC handlers:
//   P1  probe-gate arming (params merge before the gate; fields persist)
//   P2  armed regression walk-back (Δ0 < threshold → design)
//   P3  complete gate (implement+ready requires landingCommit / force)
// Harness mirrors api.research-stage.test.ts (in-memory KeyedStore).
import { describe, expect, it } from "vitest";
import { createWorkboardGatewayHandlers } from "./api.js";
import type { WorkboardKeyedStore } from "./persistence-types.js";
import { WorkboardStore } from "./store.js";

function memoryStore<T>(): WorkboardKeyedStore<T> {
  const entries = new Map<string, T>();
  return {
    async register(key, value) {
      entries.set(key, value);
    },
    async lookup(key) {
      return entries.get(key);
    },
    async delete(key) {
      return entries.delete(key);
    },
    async entries() {
      return [...entries].flatMap(([key, value]) => (value ? [{ key, value }] : []));
    },
  };
}

function openHandlers() {
  const store = new WorkboardStore(memoryStore(), {
    boards: memoryStore(),
    subscriptions: memoryStore(),
    attachments: memoryStore(),
  });
  return { store, handlers: createWorkboardGatewayHandlers(store), close: () => {} };
}

async function makeCard(
  store: WorkboardStore,
  stage?: string,
  status = "backlog",
  category: "architecture" | "quick-win" = "architecture",
) {
  return store.create({
    title: `spike ${stage ?? "stageless"} ${category}`,
    status,
    metadata: {
      research: {
        cycleDate: "2026-07-01",
        itemId: "X-1",
        category,
        ...(stage ? { stage } : {}),
      },
    },
  });
}

type ResearchShape = {
  card: {
    id: string;
    status: string;
    metadata?: {
      research?: {
        stage?: string;
        stageLog?: Array<{ stage: string; note?: string }>;
        probeBaseline?: number;
        probeResult?: number;
        landingCommit?: string;
        landingVerifiedAt?: number;
      };
    };
  };
};

async function callStage(
  handlers: ReturnType<typeof createWorkboardGatewayHandlers>,
  p: Record<string, unknown>,
): Promise<ResearchShape> {
  return (await handlers["workboard.research.stage"]!(p as never)) as ResearchShape;
}

describe("91cf4066 probe spike: probe-gate arming (E1+E2)", () => {
  it("P1a arms the dormant gate in-call and advances on improvement", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, "probe");
      const res = await callStage(handlers, {
        id: card.id,
        stage: "test",
        note: "spike probe held",
        probeBaseline: 92,
        probeResult: 109,
      });
      expect(res.card.metadata?.research?.stage).toBe("test");
      expect(res.card.metadata?.research?.probeBaseline).toBe(92);
      expect(res.card.metadata?.research?.probeResult).toBe(109);
      // persisted through the normalizer on a fresh read
      const reread = (await handlers["workboard.cards.read"]!({ id: card.id } as never)) as
        | ResearchShape
        | undefined;
      if (reread) {
        expect(reread.card.metadata?.research?.probeBaseline).toBe(92);
      }
    } finally {
      close();
    }
  });

  it("P1b armed regression (Δ0) walks the card back to design with a gate note", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, "probe");
      const res = await callStage(handlers, {
        id: card.id,
        stage: "test",
        probeBaseline: 92,
        probeResult: 92,
      });
      expect(res.card.metadata?.research?.stage).toBe("design");
      const log = res.card.metadata?.research?.stageLog ?? [];
      expect(log.at(-1)?.note).toMatch(/probe gate: Δ=0 < threshold=/);
    } finally {
      close();
    }
  });

  it("P1c non-finite params are rejected, not silently stripped", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, "probe");
      await expect(
        callStage(handlers, { id: card.id, stage: "test", probeBaseline: "abc" as never }),
      ).rejects.toThrow(/probeBaseline must be a finite number/);
      // card untouched
      const res = await callStage(handlers, { id: card.id, stage: "test" });
      expect(res.card.metadata?.research?.stage).toBe("test");
      expect(res.card.metadata?.research?.probeBaseline).toBeUndefined();
    } finally {
      close();
    }
  });

  it("P1d unset fields keep the gate dormant (normal advance)", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, "probe");
      const res = await callStage(handlers, { id: card.id, stage: "test", note: "hold spike" });
      expect(res.card.metadata?.research?.stage).toBe("test");
    } finally {
      close();
    }
  });
});

describe("91cf4066 probe spike: grounded completion gate (E4)", () => {
  async function complete(
    handlers: ReturnType<typeof createWorkboardGatewayHandlers>,
    p: Record<string, unknown>,
  ) {
    return (await handlers["workboard.cards.complete"]!(p as never)) as ResearchShape;
  }

  it("P3a implement+ready without receipt is rejected", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, "implement", "ready");
      await expect(complete(handlers, { id: card.id })).rejects.toThrow(
        /requires landingCommit/,
      );
      const still = (await store.get(card.id))!;
      expect(still.status).toBe("ready");
    } finally {
      close();
    }
  });

  it("P3b valid sha completes and stamps the receipt", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, "implement", "ready");
      const res = await complete(handlers, {
        id: card.id,
        landingCommit: "818b996c57e",
        summary: "spike landed",
      });
      expect(res.card.status).toBe("done");
      expect(res.card.metadata?.research?.landingCommit).toBe("818b996c57e");
      expect(typeof res.card.metadata?.research?.landingVerifiedAt).toBe("number");
    } finally {
      close();
    }
  });

  it("P3c force bypasses the gate without writing a receipt", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, "implement", "ready");
      const res = await complete(handlers, { id: card.id, force: true, summary: "operator" });
      expect(res.card.status).toBe("done");
      expect(res.card.metadata?.research?.landingCommit).toBeUndefined();
    } finally {
      close();
    }
  });

  it("P3d malformed sha is rejected", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, "implement", "ready");
      await expect(
        complete(handlers, { id: card.id, landingCommit: "not-a-sha!!" }),
      ).rejects.toThrow(/hex sha/);
    } finally {
      close();
    }
  });

  it("P3e stageless/quick-win cards complete without the gate (no-op)", async () => {
    const { store, handlers, close } = openHandlers();
    try {
      const card = await makeCard(store, undefined, "ready", "quick-win");
      const res = await complete(handlers, { id: card.id, summary: "plain quick-win" });
      expect(res.card.status).toBe("done");
    } finally {
      close();
    }
  });
});
