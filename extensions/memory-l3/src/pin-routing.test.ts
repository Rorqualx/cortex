import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CONSEQUENCE_WEIGHTS,
  PIN_MIN_CONFIDENCE,
  PIN_MIN_CONSEQUENCE,
  PIN_MIN_EPISODES,
  PERSISTENT_ROUTING_ENV,
  PINNED_BLOCK_MAX_CHARS,
  composePinnedBlock,
  consequenceWeight,
  evaluatePin,
  readPersistentRoutingConfig,
} from "./pin-routing.js";
import type { LongTermTypedFact } from "./types.js";

function makeFact(overrides: Partial<LongTermTypedFact> = {}): LongTermTypedFact {
  return {
    id: "fact-1",
    slot: "infra:primary-host",
    value: "huey at 192.168.50.111",
    unit: null,
    confidence: 0.9,
    firstSeenAt: 1_000,
    lastConfirmedAt: 2_000,
    recallCount: 4,
    sourceChunkIds: ["c1", "c2", "c3", "c4"],
    history: [],
    validFrom: 1_000,
    validUntil: null,
    supersededBy: null,
    archived: false,
    archivedAt: null,
    ...overrides,
  };
}

describe("pin-routing (deep-lab 8511189e, Edits 1+2 spike)", () => {
  beforeEach(() => {
    process.env[PERSISTENT_ROUTING_ENV] = "1";
  });
  afterEach(() => {
    delete process.env[PERSISTENT_ROUTING_ENV];
  });

  describe("readPersistentRoutingConfig", () => {
    it("is OFF by default (structural default-off)", () => {
      delete process.env[PERSISTENT_ROUTING_ENV];
      expect(readPersistentRoutingConfig()).toBe(false);
    });
    it("is ON only for the exact value \"1\"", () => {
      expect(readPersistentRoutingConfig()).toBe(true);
      process.env[PERSISTENT_ROUTING_ENV] = "0";
      expect(readPersistentRoutingConfig()).toBe(false);
      process.env[PERSISTENT_ROUTING_ENV] = "true";
      expect(readPersistentRoutingConfig()).toBe(false);
    });
  });

  describe("consequenceWeight — category table", () => {
    it("diagnosis = 1.0", () => {
      expect(consequenceWeight({ slot: "diag:root-cause", value: "i2c overlay misconfigured" })).toBe(1.0);
    });
    it("infra = 1.0", () => {
      expect(consequenceWeight({ slot: "infra:primary-host", value: "huey" })).toBe(1.0);
    });
    it("task = 0.7", () => {
      expect(consequenceWeight({ slot: "task:ship-v4", value: "pending" })).toBe(0.7);
    });
    it("subgoal = 0.7", () => {
      expect(consequenceWeight({ slot: "subgoal:fix-cache", value: "open" })).toBe(0.7);
    });
    it("project = 0.7", () => {
      expect(consequenceWeight({ slot: "project:repo-path", value: "~/claudy/openclaw" })).toBe(0.7);
    });
    it("person = 0.4", () => {
      expect(consequenceWeight({ slot: "person:owner", value: "joe" })).toBe(0.4);
    });
    it("environment = 0.4", () => {
      expect(consequenceWeight({ slot: "env:os", value: "macos 27" })).toBe(0.4);
    });
    it("attempt = 0.4", () => {
      expect(consequenceWeight({ slot: "attempt:cache-fix", value: "failed once" })).toBe(0.4);
    });
    it("preference = 0.2", () => {
      expect(consequenceWeight({ slot: "preference:editor", value: "neovim" })).toBe(0.2);
    });
    it("uncategorized slot falls back to 0.2", () => {
      expect(consequenceWeight({ slot: "mystery-slot", value: "x" })).toBe(0.2);
    });
    it("explicit category wins over slot inference", () => {
      expect(consequenceWeight({ slot: "mystery-slot", value: "x", category: "diagnosis" })).toBe(1.0);
    });
    it("table covers exactly the 9 canonical categories", () => {
      expect(Object.keys(CONSEQUENCE_WEIGHTS).sort()).toEqual(
        ["attempt", "diagnosis", "environment", "infra", "person", "preference", "project", "subgoal", "task"],
      );
    });
  });

  describe("consequenceWeight — high-stakes lift", () => {
    it("lifts a preference-category medical fact to 1.0", () => {
      expect(consequenceWeight({ slot: "preference:note", value: "penicillin allergy" })).toBe(1.0);
    });
    it("lifts an uncategorized safety fact via slot text", () => {
      expect(consequenceWeight({ slot: "emergency-contact", value: "303-555-0100" })).toBe(1.0);
    });
  });

  describe("evaluatePin — threshold gates", () => {
    it("confidence below 0.8 fails", () => {
      expect(evaluatePin(makeFact({ confidence: 0.79 }))).toBe(false);
    });
    it("confidence at 0.8 passes (with support + consequence)", () => {
      expect(evaluatePin(makeFact({ confidence: PIN_MIN_CONFIDENCE }))).toBe(true);
    });
    it("episode support 2 fails", () => {
      expect(evaluatePin(makeFact({ sourceChunkIds: ["c1", "c2"] }))).toBe(false);
    });
    it("episode support 3 passes", () => {
      expect(evaluatePin(makeFact({ sourceChunkIds: ["c1", "c2", "c3"] }))).toBe(true);
    });
    it("consequence below threshold fails (person 0.4)", () => {
      const personFact = makeFact({ slot: "person:owner", value: "joe" });
      expect(consequenceWeight(personFact)).toBeLessThan(PIN_MIN_CONSEQUENCE);
      expect(evaluatePin(personFact)).toBe(false);
    });
    it("consequence at threshold passes (task 0.7)", () => {
      const taskFact = makeFact({ slot: "task:ship", value: "pending" });
      expect(consequenceWeight(taskFact)).toBeGreaterThanOrEqual(PIN_MIN_CONSEQUENCE);
      expect(evaluatePin(taskFact)).toBe(true);
    });
  });

  describe("composePinnedBlock", () => {
    it("gate OFF ⇒ undefined (byte-identity contract)", () => {
      delete process.env[PERSISTENT_ROUTING_ENV];
      expect(composePinnedBlock([makeFact()], 0)).toBeUndefined();
    });
    it("no pinned facts ⇒ undefined even when gate is ON", () => {
      expect(composePinnedBlock([], 0)).toBeUndefined();
    });
    it("slot-ascending lines under the pinned header", () => {
      const block = composePinnedBlock(
        [
          makeFact({ id: "b", slot: "infra:zeta-host", value: "z" }),
          makeFact({ id: "a", slot: "infra:alpha-host", value: "a" }),
        ],
        0,
      );
      expect(block).toBe("## Always-known facts\n- infra:alpha-host: a\n- infra:zeta-host: z");
    });
    it("token pressure drops lowest-consequence entries first, floor of one", () => {
      const low = makeFact({ id: "low", slot: "a-low", value: "low", confidence: 0.9, sourceChunkIds: ["c1", "c2", "c3"] });
      const task = makeFact({ id: "task", slot: "task:ship", value: "open", confidence: 0.9, sourceChunkIds: ["c1", "c2", "c3"] });
      const high = makeFact({ id: "high", slot: "diag:root", value: "bad-irq", confidence: 0.9, sourceChunkIds: ["c1", "c2", "c3"] });
      // 3 facts, full pressure ⇒ keepCount 1: only the highest-consequence fact.
      const block = composePinnedBlock([low, task, high], 1);
      expect(block).toBe("## Always-known facts\n- diag:root: bad-irq");
      // Mid pressure (2/3) on 3 facts ⇒ keepCount 2: the lowest is dropped first.
      const mid = composePinnedBlock([low, task, high], 2 / 3);
      expect(mid).toBe("## Always-known facts\n- diag:root: bad-irq\n- task:ship: open");
      // Zero pressure keeps all three.
      expect(composePinnedBlock([low, task, high], 0)?.split("\n").length).toBe(4);
    });
    it("hard char cap: oversized entries are dropped until the block fits", () => {
      const big = makeFact({ slot: "infra:blob", value: "x".repeat(PINNED_BLOCK_MAX_CHARS) });
      const small = makeFact({ slot: "infra:key", value: "k" });
      const block = composePinnedBlock([big, small], 0);
      expect(block).toBeDefined();
      expect(block!.length).toBeLessThanOrEqual(PINNED_BLOCK_MAX_CHARS);
      expect(block).toContain("- infra:key: k");
      expect(block).not.toContain("xxx");
    });
    it("floor: when nothing fits, the first entry is truncated into the cap", () => {
      const big = makeFact({ slot: "infra:blob", value: "y".repeat(PINNED_BLOCK_MAX_CHARS) });
      const block = composePinnedBlock([big], 0);
      expect(block).toBeDefined();
      expect(block!.length).toBeLessThanOrEqual(PINNED_BLOCK_MAX_CHARS);
      expect(block!.startsWith("## Always-known facts")).toBe(true);
    });
  });
});
