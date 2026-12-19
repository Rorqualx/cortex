import { describe, expect, it } from "vitest";
import {
  CORE_WORKER_LAUNCH_TOOL_NAMES,
  isKnownCoreToolId,
  resolveCoreToolExecutionLocation,
  resolveCoreToolFacts,
} from "./core-tool-facts.js";
import {
  listCoreToolSections,
  resolveCoreToolProfilePolicy,
  resolveCoreToolProfiles,
} from "./tool-catalog.js";
import { filterToolsByPolicy } from "./tool-operation-policy.js";
import { isToolAllowedByPolicies, isToolAllowedByPolicyName } from "./tool-policy-match.js";

function expectAccess(
  tool: string,
  policies: Parameters<typeof isToolAllowedByPolicies>[1],
  allowed = true,
) {
  expect(isToolAllowedByPolicies(tool, policies), tool).toBe(allowed);
}

function requireCoreToolProfilePolicy(profile: Parameters<typeof resolveCoreToolProfilePolicy>[0]) {
  const policy = resolveCoreToolProfilePolicy(profile);
  if (!policy) {
    throw new Error(`expected ${profile} tool profile policy`);
  }
  return policy;
}
function requirePolicyAllow(profile: Parameters<typeof resolveCoreToolProfilePolicy>[0]) {
  const allow = requireCoreToolProfilePolicy(profile).allow;
  if (!allow) {
    throw new Error(`expected ${profile} tool profile allow list`);
  }
  return allow;
}

describe("tool-catalog", () => {
  it("keeps exact catalog membership separate from runtime-only facts", () => {
    for (const id of [
      "search",
      "find",
      "grep",
      "glob",
      "tool_search",
      "tool_describe",
      "structured_output",
    ]) {
      expect(resolveCoreToolFacts(id)).toBeDefined();
      expect(isKnownCoreToolId(id)).toBe(false);
    }
    for (const id of [
      "cron",
      "Browser",
      " browser",
      "browser ",
      "mcp__notes__browser",
      "toString",
      "__proto__",
      "constructor",
    ]) {
      expect(isKnownCoreToolId(id), id).toBe(false);
    }
    for (const id of ["browser", "canvas", "agents_wait", "personal_instructions"]) {
      expect(isKnownCoreToolId(id), id).toBe(true);
    }
  });

  it("preserves explicit execution and factory facts without applying lookup defaults", () => {
    expect(CORE_WORKER_LAUNCH_TOOL_NAMES).toContain("sessions_send");
    expect(CORE_WORKER_LAUNCH_TOOL_NAMES).not.toContain("gateway");
    expect(resolveCoreToolExecutionLocation("gateway")).toBe("gateway");
    expect(resolveCoreToolExecutionLocation("unknown")).toBe("gateway");
    expect(resolveCoreToolFacts("browser")?.factoryFamily).toBeUndefined();
    expect(resolveCoreToolFacts("canvas")?.factoryFamily).toBeUndefined();
    expect(resolveCoreToolFacts("pdf")?.replay).toBe("recorded");
    expect(resolveCoreToolFacts("skills_search")?.replay).toBe("blind");
    const policy = resolveCoreToolProfilePolicy("coding");
    const profiles = resolveCoreToolProfiles("read");
    policy?.allow?.push("test-only");
    profiles.push("full");
    expect(resolveCoreToolProfilePolicy("coding")?.allow).not.toContain("test-only");
    expect(resolveCoreToolProfiles("read")).toEqual(["coding"]);
  });

  it.each([
    ["personal_instructions", { personalInstructionsEnabled: true }],
    ["agents_wait", { swarmEnabled: true }],
  ] as const)("lists %s only with its capability enabled", (id, config) => {
    const ids = (options?: Parameters<typeof listCoreToolSections>[0]) =>
      listCoreToolSections(options).flatMap((section) => section.tools.map((tool) => tool.id));
    expect(ids()).not.toContain(id);
    expect(ids({ personalInstructionsEnabled: false })).not.toContain(id);
    expect(ids(config)).toContain(id);
  });

  it.each(["group:automation", "group:openclaw"])("respects %s helper policy", (group) => {
    expect(
      [
        { allow: [group] },
        { allow: [group], deny: ["openclaw"] },
        { allow: ["openclaw"], deny: [group] },
      ].map((policy) => isToolAllowedByPolicyName("openclaw", policy)),
    ).toEqual([true, false, false]);
    for (const profile of [undefined, "full"]) {
      const policy = resolveCoreToolProfilePolicy(profile);
      expectAccess("openclaw", [policy]);
      expectAccess("message", [policy]);
      expectAccess("openclaw", [policy, { deny: [group] }], false);
      expectAccess("exec", [policy, { deny: ["exec"] }], false);
    }
  });

  it("removes only GitHub tools by group:github and keeps group:sessions policies' meaning", () => {
    const coding = resolveCoreToolProfilePolicy("coding");
    for (const tool of ["github_publish", "github_identity_status"]) {
      expectAccess(tool, [coding, { deny: ["group:sessions"] }], false);
      expectAccess(tool, [coding, { deny: ["group:github"] }], false);
      expectAccess(tool, [{ allow: ["group:sessions"] }]);
    }
    expectAccess("sessions_spawn", [coding, { deny: ["group:github"] }]);
  });

  it("lets operators configure run-dependent tools without granting restricted profiles", () => {
    const ids = listCoreToolSections().flatMap((section) => section.tools.map((tool) => tool.id));
    expect(ids).toEqual(
      expect.arrayContaining(["github_publish", "github_identity_status", "transcripts"]),
    );
    expect(resolveCoreToolProfiles("transcripts")).toEqual([]);
  });

  it.each(["group:media", "group:openclaw"])("preserves saved %s transcript policy", (group) => {
    const transcript = { name: "transcripts" },
      pdf = { name: "pdf" };
    const tools = [{ ...transcript }, { ...pdf }];
    expect(filterToolsByPolicy(tools, { allow: [group] })).toEqual([pdf]);
    for (const allow of [["*"], ["transcripts"]]) {
      expect(filterToolsByPolicy(tools, { allow, deny: [group] })).toEqual([transcript]);
    }
    expect(filterToolsByPolicy(tools, { allow: ["*"], deny: ["transcripts"] })).toEqual([pdf]);
  });

  it("includes code execution, web tools, and progress_card in the coding profile policy", () => {
    const policy = requireCoreToolProfilePolicy("coding");
    expect(policy.allow).toEqual([
      "decision_evaluate",
      "ls",
      "read",
      "write",
      "edit",
      "apply_patch",
      "exec",
      "process",
      "code_execution",
      "secrets",
      "web_search",
      "web_fetch",
      "x_search",
      "memory_search",
      "memory_get",
      "memory_reports",
      "personal_instructions",
      "presence",
      "sessions",
      "sessions_create",
      "sessions_list",
      "sessions_history",
      "sessions_search",
      "conversations_list",
      "conversations_send",
      "conversations_turn",
      "sessions_send",
      "sessions_spawn",
      "session_project",
      "agents_wait",
      "sessions_yield",
      "subagents",
      "session_status",
      "suggest_task",
      "dismiss_task",
      "session_awareness",
      "github_identity_status",
      "github_publish",
      "screen",
      "theme",
      "dashboard",
      "terminal",
      "portal",
      "automations",
      "workboard_list",
      "workboard_read",
      "workboard_specify",
      "workboard_decompose",
      "workboard_heartbeat",
      "workboard_complete",
      "workboard_block",
      "workboard_research_sync",
      "workboard_research_stage",
      "gateway",
      "plugins",
      "get_goal",
      "create_goal",
      "update_goal",
      "progress_card",
      "ask_user",
      "skill_workshop",
      "skill_forge",
      "skill_library",
      "skills_search",
      "skills_read",
      "view_image",
      "image_generate",
      "music_generate",
      "video_generate",
      "delegate_code",
      "delegate_review",
      "delegate_research",
      "delegate_generic",
      "delegate_plan",
      "delegate_vision",
      "delegate_explore",
      "delegate_swarm",
      "delegate_academic",
      "bundle-mcp",
    ]);
  });

  it("includes bundle MCP tools in coding and messaging profile policies", () => {
    expect(requirePolicyAllow("coding").at(-1)).toBe("bundle-mcp");
    expect(requirePolicyAllow("messaging")).toEqual([
      "decision_evaluate",
      "secrets",
      "personal_instructions",
      "presence",
      "sessions",
      "sessions_create",
      "sessions_list",
      "sessions_history",
      "sessions_search",
      "conversations_list",
      "conversations_send",
      "conversations_turn",
      "sessions_send",
      "sessions_spawn",
      "session_project",
      "sessions_yield",
      "subagents",
      "session_status",
      "theme",
      "message",
      "workboard_list",
      "workboard_read",
      "workboard_specify",
      "workboard_decompose",
      "workboard_heartbeat",
      "workboard_complete",
      "workboard_block",
      "gateway",
      "ask_user",
      "bundle-mcp",
    ]);
    expect(requirePolicyAllow("minimal")).toEqual(["presence", "session_status", "gateway"]);
  });

  it("treats pdf as a known media core tool, not a plugin id", () => {
    const mediaIds = listCoreToolSections()
      .find((section) => section.id === "media")
      ?.tools.map((tool) => tool.id);
    expect(mediaIds).toContain("pdf");
    expect(mediaIds).toContain("tts");
  });

  it.each([
    ["minimal", ["presence", "session_status", "gateway"], ["exec", "message", "sessions_create"]],
    ["coding", ["read", "exec", "bundle-mcp", "sessions_create"], ["browser", "message"]],
    ["messaging", ["message", "bundle-mcp", "sessions_create"], ["exec", "process", "write"]],
  ] as const)("keeps the %s capability boundary", (profile, allowed, denied) => {
    const policy = resolveCoreToolProfilePolicy(profile);
    if (profile === "minimal") {
      expect(policy?.allow).toEqual(["presence", "session_status", "gateway"]);
    }
    for (const tool of allowed) {
      expectAccess(tool, [policy]);
    }
    for (const tool of [...denied, "tts", "openclaw"]) {
      expectAccess(tool, [policy], false);
    }
  });

  it("full profile uses wildcard to grant all tools (#76507)", () => {
    expect(resolveCoreToolProfilePolicy("full")?.allow).toEqual(["*"]);
  });
});
