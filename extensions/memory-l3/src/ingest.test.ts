import { describe, expect, it } from "vitest";
import { IngestBuffer, detectIntentShift, isIncognitoSessionId } from "./ingest.js";

const userMsg = (content: string) => ({ role: "user", content }) as never;

describe("IngestBuffer", () => {
  it("starts empty", () => {
    const buffer = new IngestBuffer();
    expect(buffer.size("s1")).toBe(0);
    expect(buffer.tokens("s1")).toBe(0);
    expect(buffer.totalTokens()).toBe(0);
    expect(buffer.sessionIds()).toEqual([]);
  });

  it("push tracks messages and tokens per session", () => {
    const buffer = new IngestBuffer();
    buffer.push("s1", userMsg("alpha"));
    buffer.push("s1", userMsg("beta"));
    buffer.push("s2", userMsg("gamma"));
    expect(buffer.size("s1")).toBe(2);
    expect(buffer.size("s2")).toBe(1);
    expect(buffer.tokens("s1")).toBeGreaterThan(0);
    expect(buffer.tokens("s2")).toBeGreaterThan(0);
    expect(buffer.totalTokens()).toBe(buffer.tokens("s1") + buffer.tokens("s2"));
    expect(buffer.sessionIds().toSorted()).toEqual(["s1", "s2"]);
  });

  it("pushBatch returns ingested count and accumulates tokens", () => {
    const buffer = new IngestBuffer();
    const count = buffer.pushBatch("s1", [userMsg("a"), userMsg("b"), userMsg("c")]);
    expect(count).toBe(3);
    expect(buffer.size("s1")).toBe(3);
  });

  it("peek returns a snapshot of buffered messages without draining", () => {
    const buffer = new IngestBuffer();
    buffer.push("s1", userMsg("a"));
    buffer.push("s1", userMsg("b"));
    const snapshot = buffer.peek("s1");
    expect(snapshot).toHaveLength(2);
    expect(buffer.size("s1")).toBe(2);
  });

  it("drain returns and clears messages for that session only", () => {
    const buffer = new IngestBuffer();
    buffer.push("s1", userMsg("a"));
    buffer.push("s1", userMsg("b"));
    buffer.push("s2", userMsg("c"));
    const drained = buffer.drain("s1");
    expect(drained).toHaveLength(2);
    expect(buffer.size("s1")).toBe(0);
    expect(buffer.tokens("s1")).toBe(0);
    expect(buffer.size("s2")).toBe(1);
  });

  it("stats reports messages and tokens together", () => {
    const buffer = new IngestBuffer();
    buffer.push("s1", userMsg("hello world"));
    const stats = buffer.stats("s1");
    expect(stats.messages).toBe(1);
    expect(stats.tokens).toBeGreaterThan(0);
  });
});

describe("detectIntentShift", () => {
  it("detects 'actually' as intent shift", () => {
    expect(detectIntentShift(userMsg("actually, let's use Postgres instead"))).toBe(true);
  });

  it("detects 'no wait' as intent shift", () => {
    expect(detectIntentShift(userMsg("no wait, that won't work"))).toBe(true);
  });

  it("detects 'scratch that' as intent shift", () => {
    expect(detectIntentShift(userMsg("scratch that, I meant the other file"))).toBe(true);
  });

  it("detects 'different approach' as intent shift", () => {
    expect(detectIntentShift(userMsg("let's try a different approach here"))).toBe(true);
  });

  it("detects 'on second thought' as intent shift", () => {
    expect(detectIntentShift(userMsg("on second thought, maybe not"))).toBe(true);
  });

  it("does not flag normal messages", () => {
    expect(detectIntentShift(userMsg("can you help me with the database?"))).toBe(false);
    expect(detectIntentShift(userMsg("that looks great, ship it"))).toBe(false);
  });

  it("handles array content blocks", () => {
    const msg = {
      role: "user",
      content: [{ type: "text", text: "actually, use the other method" }],
    } as never;
    expect(detectIntentShift(msg)).toBe(true);
  });

  it("returns false for empty content", () => {
    expect(detectIntentShift(userMsg(""))).toBe(false);
  });
});

describe("IngestBuffer intent-shift tracking", () => {
  it("tracks intent-shift messages", () => {
    const buffer = new IngestBuffer();
    buffer.push("s1", userMsg("let's use Redis"));
    buffer.push("s1", userMsg("actually, let's use Postgres instead"));
    expect(buffer.hasIntentShift("s1")).toBe(true);
  });

  it("reports false when no shifts occurred", () => {
    const buffer = new IngestBuffer();
    buffer.push("s1", userMsg("build the API endpoint"));
    buffer.push("s1", userMsg("add tests for it"));
    expect(buffer.hasIntentShift("s1")).toBe(false);
  });

  it("clears intent-shift tracking on drain", () => {
    const buffer = new IngestBuffer();
    buffer.push("s1", userMsg("actually, do it differently"));
    expect(buffer.hasIntentShift("s1")).toBe(true);
    buffer.drain("s1");
    expect(buffer.hasIntentShift("s1")).toBe(false);
  });

  it("tracks per session independently", () => {
    const buffer = new IngestBuffer();
    buffer.push("s1", userMsg("normal message"));
    buffer.push("s2", userMsg("scratch that, redo it"));
    expect(buffer.hasIntentShift("s1")).toBe(false);
    expect(buffer.hasIntentShift("s2")).toBe(true);
  });
});

// QW-1 (MemCtrl, 2026-12-11): incognito sessions never reach L3 — the buffer
// gate fires before any L1 archive write or L2 chunk persistence.

describe("isIncognitoSessionId", () => {
  it("recognizes incognito agent session keys (case-insensitive)", () => {
    expect(isIncognitoSessionId("agent:main:dashboard:incognito-abc123")).toBe(true);
    expect(isIncognitoSessionId("agent:main:subagent:incognito-xyz")).toBe(true);
    expect(isIncognitoSessionId("agent:main:internal-session-effects:incognito-1")).toBe(true);
    expect(isIncognitoSessionId("AGENT:MAIN:DASHBOARD:INCOGNITO-ABC")).toBe(true);
    expect(isIncognitoSessionId("  agent:main:dashboard:incognito-abc  ")).toBe(true);
  });

  it("rejects normal session ids", () => {
    expect(isIncognitoSessionId("agent:main:main")).toBe(false);
    expect(isIncognitoSessionId("agent:main:telegram-12345")).toBe(false);
    expect(isIncognitoSessionId("session-1")).toBe(false);
    expect(isIncognitoSessionId("")).toBe(false);
    // Near-miss: incognito marker outside the allowed scope segments.
    expect(isIncognitoSessionId("agent:main:telegram-12345:incognito-abc")).toBe(false);
  });
});

describe("IngestBuffer incognito gate (QW-1)", () => {
  it("never buffers incognito session messages via push or pushBatch", () => {
    const buffer = new IngestBuffer();
    buffer.push("agent:main:dashboard:incognito-abc123", userMsg("secret"));
    expect(buffer.size("agent:main:dashboard:incognito-abc123")).toBe(0);
    expect(buffer.tokens("agent:main:dashboard:incognito-abc123")).toBe(0);

    buffer.pushBatch("agent:main:subagent:incognito-xyz", [userMsg("a"), userMsg("b")]);
    expect(buffer.sessionIds()).toEqual([]);
    expect(buffer.totalTokens()).toBe(0);
  });

  it("drain of an incognito session returns nothing and normal sessions are unaffected", () => {
    const buffer = new IngestBuffer();
    buffer.push("agent:main:main", userMsg("keep me"));
    buffer.push("agent:main:dashboard:incognito-abc123", userMsg("secret"));
    expect(buffer.drain("agent:main:dashboard:incognito-abc123")).toEqual([]);
    expect(buffer.size("agent:main:main")).toBe(1);
    expect(buffer.sessionIds()).toEqual(["agent:main:main"]);
  });
});
