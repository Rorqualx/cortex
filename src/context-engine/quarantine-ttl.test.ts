import { afterEach, describe, expect, it, vi } from "vitest";
import { withStateDirEnv } from "../test-helpers/state-dir-env.js";
import {
  CONTEXT_ENGINE_QUARANTINE_TTL_MS,
  getContextEngineQuarantine,
  logContextEngineQuarantineFallback,
  recordContextEngineQuarantine,
} from "./registry-quarantine.js";
import { resetContextEngineRuntimeQuarantineForTests } from "./registry.test-support.js";

describe("context-engine quarantine TTL", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await resetContextEngineRuntimeQuarantineForTests();
  });

  it("expires a process quarantine after the TTL so the engine is retried", async () => {
    await withStateDirEnv("openclaw-quarantine-ttl-", async () => {
      await resetContextEngineRuntimeQuarantineForTests();
      const engineId = "memory-l3-ttl-test";
      await recordContextEngineQuarantine({
        engineId,
        operation: "compact",
        error: new Error("structural failure"),
        defaultEngineId: "legacy",
      });
      expect(getContextEngineQuarantine(engineId)).toBeDefined();

      const afterTtl = Date.now() + CONTEXT_ENGINE_QUARANTINE_TTL_MS + 1;
      expect(getContextEngineQuarantine(engineId, afterTtl)).toBeUndefined();
      expect(getContextEngineQuarantine(engineId)).toBeUndefined();

      // A failing retry re-latches with a fresh TTL.
      await recordContextEngineQuarantine({
        engineId,
        operation: "compact",
        error: new Error("still broken"),
        defaultEngineId: "legacy",
      });
      expect(getContextEngineQuarantine(engineId)).toBeDefined();
    });
  });

  it("rate-limits repeated fallback notices per engine", async () => {
    await withStateDirEnv("openclaw-quarantine-notice-", async () => {
      await resetContextEngineRuntimeQuarantineForTests();
      const engineId = "memory-l3-notice-test";
      await recordContextEngineQuarantine({
        engineId,
        operation: "compact",
        error: new Error("structural failure"),
        defaultEngineId: "legacy",
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      logContextEngineQuarantineFallback({
        engineId,
        operation: "afterTurn",
        defaultEngineId: "legacy",
      });
      logContextEngineQuarantineFallback({
        engineId,
        operation: "afterTurn",
        defaultEngineId: "legacy",
      });
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});
