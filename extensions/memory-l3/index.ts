import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { createHierarchicalL3Engine } from "./src/engine.js";
import { createForgettingCandidatesTool, createMemoryInsightsTool } from "./src/insights.js";
import { createMemoryGrepTool } from "./src/memory-grep.js";

export default definePluginEntry({
  id: "memory-l3",
  name: "Hierarchical Memory (L1/L2/L3)",
  description:
    'Layered memory: sliding-window L1, chunk fact-list L2, epoch digest L3. Opt-in via plugins.slots.contextEngine: "memory-l3".',
  kind: "context-engine",
  register(api) {
    // Engine registration MUST go through the plugin api: the registrar routes
    // it into the registry under assembly with owner "plugin:memory-l3" and
    // reports failures loudly. The previous module-level SDK call
    // (registerContextEngine from openclaw/plugin-sdk/memory-core-engine-runtime)
    // resolved requireActivePluginRegistry() at call time, which landed the
    // engine in a registry the turn resolver never read — silent "not
    // registered" quarantine and legacy fallback from 2026-10-01 through
    // 2026-12-12. Do not reintroduce it.
    api.registerContextEngine("memory-l3", (ctx) => createHierarchicalL3Engine(ctx));
    api.registerTool((ctx) => createMemoryInsightsTool(ctx));
    // memory_forgetting is allowlisted in the copilot replay shim and
    // SAFE_READ_ONLY_TOOLS; without this the tool never exists and both entries
    // are dead.
    api.registerTool((ctx) => createForgettingCandidatesTool(ctx));
    // memory_grep is the GrepMem-style lossless recall fallback (read-only,
    // bounded regex over l1_archive + memory/*.md) — also allowlisted in
    // SAFE_READ_ONLY_TOOLS alongside its siblings.
    api.registerTool((ctx) => createMemoryGrepTool(ctx));
  },
});
