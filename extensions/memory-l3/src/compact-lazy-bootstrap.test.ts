import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HierarchicalL3Engine, isTransientCompactionFailure } from "./engine.js";
import { Storage } from "./storage.js";

describe("memory-l3 compact lazy bootstrap", () => {
  let tmpRoot: string | undefined;

  afterEach(() => {
    if (tmpRoot) {
      rmSync(tmpRoot, { recursive: true, force: true });
      tmpRoot = undefined;
    }
  });

  it("bootstraps a fresh engine instance instead of returning engine not bootstrapped", async () => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "memory-l3-compact-lazy-"));
    const storage = new Storage(path.join(tmpRoot, ".openclaw", "l3"));
    const engine = new HierarchicalL3Engine(storage);
    const result = await engine.compact({ sessionId: "lazy-bootstrap-session" });
    expect(result.reason).not.toBe("engine not bootstrapped");
  });
});

describe("isTransientCompactionFailure", () => {
  it.each([
    'GLM call failed: 429 {"error":{"code":"1310","message":"Weekly/Monthly Limit Exhausted"}}',
    'GLM call failed: 429 {"error":{"code":"1308","message":"Usage limit reached for 5 hour"}}',
    "fetch failed: ETIMEDOUT",
    "upstream returned 503",
  ])("matches transient failure: %s", (message) => {
    expect(isTransientCompactionFailure(message)).toBe(true);
  });

  it.each([
    "engine not bootstrapped",
    "no buffered messages to compact",
    "chunk frontmatter write failed",
  ])("does not match non-transient failure: %s", (message) => {
    expect(isTransientCompactionFailure(message)).toBe(false);
  });
});
