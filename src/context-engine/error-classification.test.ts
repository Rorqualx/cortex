import { describe, expect, it } from "vitest";
import { isTransientContextEngineError } from "./error-classification.js";

describe("isTransientContextEngineError", () => {
  it.each([
    new Error(
      'GLM call failed: 429 {"error":{"code":"1310","message":"Weekly/Monthly Limit Exhausted"}}',
    ),
    new Error(
      'GLM call failed: 429 {"error":{"code":"1308","message":"Usage limit reached for 5 hour"}}',
    ),
    new Error("upstream returned 503 Service Unavailable"),
    new Error("rate limit exceeded"),
    new Error("request ETIMEDOUT after 30000ms"),
  ])("treats upstream failure as transient: %s", (error) => {
    expect(isTransientContextEngineError(error)).toBe(true);
  });

  it("inspects error causes", () => {
    const error = new Error("wrap");
    (error as Error & { cause?: unknown }).cause = new Error("quota exhausted");
    expect(isTransientContextEngineError(error)).toBe(true);
  });

  it.each([
    new Error("engine not bootstrapped"),
    new Error('Context engine "memory-l3" is not registered'),
    new Error("engine contract violation: info.id mismatch"),
    new Error("compaction failed: invalid chunk frontmatter"),
  ])("does not treat engine contract failures as transient: %s", (error) => {
    expect(isTransientContextEngineError(error)).toBe(false);
  });

  it("handles non-Error values", () => {
    expect(isTransientContextEngineError("429 Too Many Requests")).toBe(true);
    expect(isTransientContextEngineError(null)).toBe(false);
    expect(isTransientContextEngineError({ message: "timeout" })).toBe(true);
  });
});
