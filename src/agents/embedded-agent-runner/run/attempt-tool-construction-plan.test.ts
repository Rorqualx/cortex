// Coverage for embedded attempt tool construction and runtime allowlists.
import { describe, expect, it } from "vitest";
import { attachToolAllowlistIntersection } from "../../tool-policy.js";
import {
  applyEmbeddedAttemptToolsAllow,
  mergeForcedEmbeddedAttemptToolsAllow,
  resolveEmbeddedAttemptToolConstructionPlan,
  shouldCreateBundleLspRuntimeForAttempt,
  shouldCreateBundleMcpRuntimeForAttempt,
} from "./attempt-tool-construction-plan.js";

type EmbeddedAttemptToolConstructionPlan = ReturnType<
  typeof resolveEmbeddedAttemptToolConstructionPlan
>;

function expectConstructionPlan(
  plan: EmbeddedAttemptToolConstructionPlan,
  expected: {
    constructTools?: boolean;
    includeCoreTools?: boolean;
    runtimeToolAllowlist?: string[];
    coding?: Partial<EmbeddedAttemptToolConstructionPlan["codingToolConstructionPlan"]>;
  },
) {
  const { coding, runtimeToolAllowlist, ...decisions } = expected;
  if ("runtimeToolAllowlist" in expected) {
    expect(plan.runtimeToolAllowlist).toEqual(runtimeToolAllowlist);
  }
  expect(plan).toMatchObject({
    ...decisions,
    ...(coding ? { codingToolConstructionPlan: coding } : {}),
  });
}

function filteredNames(
  tools: { name: string }[],
  allow?: string[],
  options?: Parameters<typeof applyEmbeddedAttemptToolsAllow>[2],
) {
  return applyEmbeddedAttemptToolsAllow(tools, allow, options).map((tool) => tool.name);
}

const namedTools = (...names: string[]) => names.map((name) => ({ name }));
const mcp = (toolsAllow?: string[]) =>
  shouldCreateBundleMcpRuntimeForAttempt({ toolsEnabled: true, toolsAllow });
const lsp = (toolsAllow?: string[]) =>
  shouldCreateBundleLspRuntimeForAttempt({ toolsEnabled: true, toolsAllow });

describe("applyEmbeddedAttemptToolsAllow", () => {
  it("materializes host-required collector output through empty runtime allowlists", () => {
    const tools = namedTools("structured_output", "read");
    const toolsAllow = mergeForcedEmbeddedAttemptToolsAllow([], {
      forceToolNames: ["structured_output"],
    });

    expect(toolsAllow).toEqual(["structured_output"]);
    expect(filteredNames(tools, toolsAllow)).toEqual(["structured_output"]);
    expect(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow })).toMatchObject({
      constructTools: true,
      includeCoreTools: true,
      codingToolConstructionPlan: { includeOpenClawTools: true },
    });
  });

  it("keeps forced tools through preserved hook intersections", () => {
    const tools = namedTools("web_search", "message", "read");
    const toolsAllow = mergeForcedEmbeddedAttemptToolsAllow(
      attachToolAllowlistIntersection([], [["web_*"], ["*_search"]]),
      { forceMessageTool: true },
    );

    expect(filteredNames(tools, toolsAllow)).toEqual(["web_search", "message"]);
  });

  it("honors wildcard and group allowlists in the final filter", () => {
    const tools = namedTools("exec", "read", "message");

    expect(filteredNames(tools, ["*"])).toEqual(["exec", "read", "message"]);
    expect(filteredNames(tools, ["exec*"])).toEqual(["exec"]);
    expect(filteredNames(tools, ["group:fs"])).toEqual(["read"]);
  });

  it("preserves runtime write compatibility in the final filter", () => {
    const tools = namedTools("write", "apply_patch", "exec");

    expect(filteredNames(tools, ["write"])).toEqual(["write", "apply_patch"]);
  });

  it("expands plugin group and plugin-id allowlists before the final filter", () => {
    const tools = namedTools("exec", "memory_search", "memory_get", "browser");
    const toolMeta = (tool: { name: string }) => {
      if (tool.name.startsWith("memory_")) {
        return { pluginId: "active-memory" };
      }
      if (tool.name === "browser") {
        return { pluginId: "browser" };
      }
      return undefined;
    };

    expect(filteredNames(tools, ["group:plugins"], { toolMeta })).toEqual([
      "memory_search",
      "memory_get",
      "browser",
    ]);
    expect(filteredNames(tools, ["active-memory"], { toolMeta })).toEqual([
      "memory_search",
      "memory_get",
    ]);
  });

  it("filters bundled runtime tools by explicit tool name and bundled plugin id", () => {
    // Bundled MCP/LSP tools are plugin-owned tools, so allowlists can target
    // either exact tool names or bundled plugin ids.
    const tools = namedTools(
      "strict__strict_probe",
      "loose__extra_probe",
      "lsp_hover_typescript",
      "lsp_definition_typescript",
    );
    const toolMeta = (tool: { name: string }) => {
      if (tool.name.includes("__")) {
        return { pluginId: "bundle-mcp" };
      }
      if (tool.name.startsWith("lsp_")) {
        return { pluginId: "bundle-lsp" };
      }
      return undefined;
    };

    expect(filteredNames(tools, ["strict__strict_probe"], { toolMeta })).toEqual([
      "strict__strict_probe",
    ]);
    expect(filteredNames(tools, ["lsp_hover_typescript"], { toolMeta })).toEqual([
      "lsp_hover_typescript",
    ]);
    expect(filteredNames(tools, ["bundle-mcp"], { toolMeta })).toEqual([
      "strict__strict_probe",
      "loose__extra_probe",
    ]);
  });

  it("treats an explicit empty toolsAllow as no tools", () => {
    const tools = namedTools("exec", "read", "message");

    expect(filteredNames(tools, [])).toStrictEqual([]);
    expect(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: [] })).toHaveProperty(
      "includeCoreTools",
      false,
    );
  });
});

describe("resolveEmbeddedAttemptToolConstructionPlan", () => {
  it("builds all tool families when no runtime allowlist is present", () => {
    expectConstructionPlan(resolveEmbeddedAttemptToolConstructionPlan({}), {
      constructTools: true,
      includeCoreTools: true,
      coding: {
        includeBaseCodingTools: true,
        includeShellTools: true,
        includeChannelTools: true,
        includeOpenClawTools: true,
        includePluginTools: true,
      },
    });
  });

  it("short-circuits all local tool construction for explicit no-tools runs", () => {
    expectConstructionPlan(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: [] }), {
      constructTools: false,
      includeCoreTools: false,
      coding: {
        includeBaseCodingTools: false,
        includeShellTools: false,
        includeChannelTools: false,
        includeOpenClawTools: false,
        includePluginTools: false,
      },
    });
  });

  it("constructs message tool for forced message delivery on explicit no-tools runs", () => {
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: [], forceMessageTool: true }),
      {
        constructTools: true,
        includeCoreTools: true,
        runtimeToolAllowlist: ["message"],
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeChannelTools: false,
          includeOpenClawTools: true,
          includePluginTools: false,
        },
      },
    );
  });

  it.each([
    "memory_search",
    "strict__strict_probe",
    "mail-connector__send_message",
    "calendar-connector__create_event",
    "plugin__*",
  ])("materializes plugin candidates for the %s allowlist", (toolName) => {
    expectConstructionPlan(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: [toolName] }), {
      constructTools: true,
      includeCoreTools: false,
      runtimeToolAllowlist: [toolName],
      coding: {
        includeBaseCodingTools: false,
        includeShellTools: false,
        includeChannelTools: true,
        includeOpenClawTools: false,
        includePluginTools: true,
      },
    });
  });

  it("materializes OpenClaw tools when a plugin-only allowlist forces message", () => {
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({
        toolsAllow: ["memory_search"],
        forceMessageTool: true,
      }),
      {
        constructTools: true,
        includeCoreTools: true,
        runtimeToolAllowlist: ["memory_search", "message"],
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeChannelTools: true,
          includeOpenClawTools: true,
          includePluginTools: true,
        },
      },
    );
  });

  it("limits known core allowlists to the matching local families", () => {
    expectConstructionPlan(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["read"] }), {
      constructTools: true,
      includeCoreTools: true,
      coding: {
        includeBaseCodingTools: true,
        includeShellTools: false,
        includeChannelTools: false,
        includeOpenClawTools: false,
        includePluginTools: false,
      },
    });
    expectConstructionPlan(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["exec"] }), {
      coding: {
        includeBaseCodingTools: false,
        includeShellTools: true,
        includeChannelTools: false,
        includeOpenClawTools: false,
        includePluginTools: false,
      },
    });
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["session_status"] }),
      {
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeChannelTools: false,
          includeOpenClawTools: true,
          includePluginTools: false,
        },
      },
    );
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["progress_card"] }),
      {
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeChannelTools: false,
          includeOpenClawTools: true,
          includePluginTools: false,
        },
      },
    );
    for (const toolName of ["suggest_task", "dismiss_task", "screen"]) {
      expectConstructionPlan(
        resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: [toolName] }),
        {
          constructTools: true,
          includeCoreTools: true,
          runtimeToolAllowlist: [toolName],
          coding: {
            includeBaseCodingTools: false,
            includeShellTools: false,
            includeChannelTools: false,
            includeOpenClawTools: true,
            includePluginTools: false,
          },
        },
      );
    }
  });

  it("materializes the shell family for matching wildcard allowlists", () => {
    expectConstructionPlan(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["exec*"] }), {
      constructTools: true,
      includeCoreTools: true,
      runtimeToolAllowlist: ["exec*"],
      coding: {
        includeBaseCodingTools: false,
        includeShellTools: true,
        includeOpenClawTools: false,
        includePluginTools: true,
      },
    });

    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["plugin_*"] }),
      {
        includeCoreTools: false,
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeOpenClawTools: false,
          includePluginTools: true,
        },
      },
    );

    const incompatibleIntersection = attachToolAllowlistIntersection(
      ["exec*"],
      [["exec*"], ["read"]],
    );
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: incompatibleIntersection }),
      {
        includeCoreTools: false,
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeOpenClawTools: false,
          includePluginTools: true,
        },
      },
    );
  });

  it.each([
    [["read*"], { includeBaseCodingTools: true, includeShellTools: false }],
    [["web_*"], { includeOpenClawTools: true, includeShellTools: false }],
    [["group:fs"], { includeBaseCodingTools: true, includeShellTools: true }],
    [["apply-patch"], { includeBaseCodingTools: false, includeShellTools: true }],
    [["apply_*"], { includeBaseCodingTools: false, includeShellTools: true }],
    [["group:runtime"], { includePluginTools: true, includeShellTools: true }],
  ])("materializes core families for %s", (toolsAllow, coding) => {
    expectConstructionPlan(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow }), {
      includeCoreTools: true,
      coding,
    });
  });

  it("honors runtime-cap intersections when selecting core families", () => {
    expectConstructionPlan(resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["write"] }), {
      includeCoreTools: true,
      coding: {
        includeBaseCodingTools: true,
        includeShellTools: false,
        includeOpenClawTools: false,
      },
    });

    const narrowedWildcard = attachToolAllowlistIntersection(["*", "write"], [["*"], ["write"]]);
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: narrowedWildcard }),
      {
        includeCoreTools: true,
        coding: {
          includeBaseCodingTools: true,
          includeShellTools: false,
          includeOpenClawTools: false,
        },
      },
    );

    const overlappingGlobs = attachToolAllowlistIntersection([], [["exec*"], ["*xec"]]);
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: overlappingGlobs }),
      {
        includeCoreTools: true,
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: true,
          includeOpenClawTools: false,
        },
      },
    );
  });

  it("materializes computer for an exact core-tool allowlist", () => {
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["skill_forge"] }),
      {
        constructTools: true,
        includeCoreTools: true,
        runtimeToolAllowlist: ["skill_forge"],
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeChannelTools: false,
          includeOpenClawTools: true,
          includePluginTools: false,
        },
      },
    );
  });

  it("keeps plugin-owned catalog tools on the plugin construction path", () => {
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["browser"] }),
      {
        constructTools: true,
        includeCoreTools: false,
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeChannelTools: true,
          includeOpenClawTools: false,
          includePluginTools: true,
        },
      },
    );
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["code_execution"] }),
      {
        constructTools: true,
        includeCoreTools: false,
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeChannelTools: true,
          includeOpenClawTools: false,
          includePluginTools: true,
        },
      },
    );
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["x_search"] }),
      {
        includeCoreTools: false,
        coding: {
          includeChannelTools: true,
          includeOpenClawTools: false,
          includePluginTools: true,
        },
      },
    );
  });

  it("keeps channel tools available for narrow channel-owned allowlists", () => {
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["whatsapp_login"] }),
      {
        constructTools: true,
        includeCoreTools: false,
        coding: {
          includeBaseCodingTools: false,
          includeShellTools: false,
          includeChannelTools: true,
          includeOpenClawTools: false,
          includePluginTools: true,
        },
      },
    );
  });

  it("skips local construction for the bundle-mcp group", () => {
    expectConstructionPlan(
      resolveEmbeddedAttemptToolConstructionPlan({ toolsAllow: ["bundle-mcp"] }),
      {
        constructTools: false,
        includeCoreTools: false,
      },
    );
  });
});

describe("shouldCreateBundleMcpRuntimeForAttempt", () => {
  it("does not treat a generated bash namespace as the core exec alias", () => {
    expect(
      shouldCreateBundleMcpRuntimeForAttempt({
        toolsEnabled: true,
        toolsAllow: ["exec*"],
        resolveConfiguredMcpNamespaces: () => ["bash__"],
      }),
    ).toBe(false);
  });

  it("skips bundle MCP runtime when tools are disabled", () => {
    expect(shouldCreateBundleMcpRuntimeForAttempt({ toolsEnabled: false })).toBe(false);
    expect(shouldCreateBundleMcpRuntimeForAttempt({ toolsEnabled: true, disableTools: true })).toBe(
      false,
    );
  });

  it("creates bundle MCP only when the allowlist can reach bundle MCP tool names", () => {
    expect(mcp()).toBe(true);
    expect(mcp(["*"])).toBe(true);
    expect(mcp([])).toBe(false);
    expect(mcp(["memory_search", "memory_get"])).toBe(false);
    expect(mcp(["group:plugins"])).toBe(true);
    expect(mcp(["bundle-mcp"])).toBe(true);
    expect(mcp(["strict__strict_probe"])).toBe(true);
  });
});

describe("shouldCreateBundleLspRuntimeForAttempt", () => {
  it("skips bundle LSP startup when runtime allowlists cannot reach LSP tools", () => {
    expect(lsp()).toBe(true);
    expect(lsp(["*"])).toBe(true);
    expect(lsp([])).toBe(false);
    expect(lsp(["memory_search"])).toBe(false);
    expect(lsp(["lsp_hover_typescript"])).toBe(true);
  });
});
