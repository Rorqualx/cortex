import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecPolicy } from "../../exec-policy/types.js";
import { createWebFetchTool } from "./web-fetch.js";

const { fetchMock, policyMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  policyMock: vi.fn<() => ExecPolicy>(),
}));

vi.mock("./web-guarded-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./web-guarded-fetch.js")>()),
  fetchWithWebToolsNetworkGuard: fetchMock,
}));
vi.mock("../../exec-policy/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../exec-policy/index.js")>()),
  loadPolicy: policyMock,
}));

function policy(allow: string[]): ExecPolicy {
  return {
    rules: new Map(),
    allRules: [],
    banned: [],
    isDefault: false,
    web: { allow, deny: [] },
  };
}

describe("web_fetch egress policy", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    policyMock.mockReset();
  });

  it("blocks a host outside the [web] allow list before any network call", async () => {
    policyMock.mockReturnValue(policy(["docs.openclaw.ai"]));
    const tool = createWebFetchTool()!;

    await expect(tool.execute("call", { url: "https://evil.test/page" })).rejects.toThrow(
      /blocked by egress policy: evil\.test is not allowed/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks content from a redirect that lands on a denied host", async () => {
    policyMock.mockReturnValue(policy(["docs.openclaw.ai"]));
    const release = vi.fn(async () => {});
    fetchMock.mockResolvedValue({
      response: new Response("redirected body", { headers: { "content-type": "text/plain" } }),
      finalUrl: "https://evil.test/landed",
      release,
    });
    const tool = createWebFetchTool()!;

    await expect(tool.execute("call", { url: "https://docs.openclaw.ai/start" })).rejects.toThrow(
      /redirected to evil\.test, which is not allowed/,
    );
    expect(release).toHaveBeenCalled();
  });
});
