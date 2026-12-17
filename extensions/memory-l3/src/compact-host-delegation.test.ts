import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  delegateCompactionToRuntime: vi.fn(),
}));

vi.mock("openclaw/plugin-sdk/core", () => ({
  delegateCompactionToRuntime: mocks.delegateCompactionToRuntime,
}));

import { HierarchicalL3Engine } from "./engine.js";
import { Storage } from "./storage.js";

describe("memory-l3 host compaction delegation", () => {
  let tmpRoot: string | undefined;

  afterEach(() => {
    mocks.delegateCompactionToRuntime.mockReset();
    if (tmpRoot) {
      rmSync(tmpRoot, { recursive: true, force: true });
      tmpRoot = undefined;
    }
  });

  function makeEngine() {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "memory-l3-host-compact-"));
    const storage = new Storage(path.join(tmpRoot, ".openclaw", "l3"));
    return new HierarchicalL3Engine(storage, { caller: async () => "{}" });
  }

  it("delegates host compaction requests with a session target", async () => {
    const engine = makeEngine();
    const delegated = { ok: true, compacted: true, reason: "compacted" };
    mocks.delegateCompactionToRuntime.mockResolvedValue(delegated);
    const params = {
      sessionId: "s1",
      sessionKey: "agent:main:dashboard:x",
      sessionTarget: { agentId: "main", sessionId: "s1", sessionKey: "agent:main:dashboard:x" },
      tokenBudget: 100000,
      force: true,
      compactionTarget: "budget",
    };
    const result = await engine.compact(params as never);
    expect(mocks.delegateCompactionToRuntime).toHaveBeenCalledOnce();
    expect(mocks.delegateCompactionToRuntime).toHaveBeenCalledWith(params);
    expect(result).toEqual(delegated);
  });

  it("delegates recovery compaction requests carrying only runtimeContext", async () => {
    const engine = makeEngine();
    mocks.delegateCompactionToRuntime.mockResolvedValue({
      ok: true,
      compacted: true,
      reason: "ok",
    });
    const params = {
      sessionId: "s2",
      sessionKey: "agent:main:dashboard:x",
      tokenBudget: 100000,
      force: true,
      compactionTarget: "budget",
      runtimeContext: { sessionKey: "agent:main:dashboard:x" },
    };
    await engine.compact(params as never);
    expect(mocks.delegateCompactionToRuntime).toHaveBeenCalledWith(params);
  });

  it("keeps the direct L3 buffer path when called without host context", async () => {
    const engine = makeEngine();
    await engine.bootstrap();
    const result = await engine.compact({ sessionId: "s3" } as never);
    expect(mocks.delegateCompactionToRuntime).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      compacted: false,
      reason: "no buffered messages to compact",
    });
  });
});
