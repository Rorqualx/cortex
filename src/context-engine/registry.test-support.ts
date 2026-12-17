import { vi } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import * as pluginStateWorker from "../plugin-state/plugin-state-worker-client.js";
import { requireActivePluginRegistry } from "../plugins/runtime.js";
import { createDeferredCore } from "../shared/deferred.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import {
  clearPersistedContextEngineQuarantineForProcess,
  recordPersistedContextEngineQuarantine,
} from "./quarantine-health.js";

type ContextEngineRuntimeQuarantineForTests = {
  engineId: string;
  owner?: string;
  operation: string;
  reason: string;
  failedAt: Date;
};

type ContextEngineRegistryStateForTests = {
  quarantinedEngines: Map<string, ContextEngineRuntimeQuarantineForTests>;
  quarantineExpiresAtMs?: Map<string, number>;
  quarantineFallbackNoticeAtMs?: Map<string, number>;
};

const CONTEXT_ENGINE_REGISTRY_STATE = Symbol.for("openclaw.contextEngineRegistryState");

function getContextEngineRegistryStateForTests(): ContextEngineRegistryStateForTests {
  return resolveGlobalSingleton<ContextEngineRegistryStateForTests>(
    CONTEXT_ENGINE_REGISTRY_STATE,
    () => ({ quarantinedEngines: new Map() }),
  );
}

export function captureContextEngineRegistryStateForTests(): () => Promise<void> {
  const state = getContextEngineRegistryStateForTests();
  const registry = requireActivePluginRegistry();
  const engines = new Map(registry.contextEngines);
  const quarantinedEngines = new Map(state.quarantinedEngines);
  const quarantineExpiresAtMs = new Map(state.quarantineExpiresAtMs ?? []);
  const quarantineFallbackNoticeAtMs = new Map(state.quarantineFallbackNoticeAtMs ?? []);

  return async () => {
    registry.contextEngines.clear();
    for (const [engineId, registration] of engines) {
      registry.contextEngines.set(engineId, registration as never);
    }

    state.quarantinedEngines.clear();
    state.quarantineExpiresAtMs?.clear();
    state.quarantineFallbackNoticeAtMs?.clear();
    await clearPersistedContextEngineQuarantineForProcess(undefined, process.pid);
    for (const [engineId, quarantine] of quarantinedEngines) {
      state.quarantinedEngines.set(engineId, quarantine);
      await recordPersistedContextEngineQuarantine(quarantine);
    }
    for (const [engineId, expiresAtMs] of quarantineExpiresAtMs) {
      state.quarantineExpiresAtMs?.set(engineId, expiresAtMs);
    }
    for (const [engineId, noticedAtMs] of quarantineFallbackNoticeAtMs) {
      state.quarantineFallbackNoticeAtMs?.set(engineId, noticedAtMs);
    }
  };
}

export async function resetContextEngineRuntimeQuarantineForTests(): Promise<void> {
  const state = getContextEngineRegistryStateForTests();
  state.quarantinedEngines.clear();
  state.quarantineExpiresAtMs?.clear();
  state.quarantineFallbackNoticeAtMs?.clear();
  await clearPersistedContextEngineQuarantineForProcess(undefined, process.pid);
}

export function gateContextEngineHealthCleanupForTest() {
  const reached = createDeferredCore();
  const release = createDeferredCore();
  const clear = pluginStateWorker.clearRuntimeHealthInWorker;
  const observer = vi
    .spyOn(pluginStateWorker, "clearRuntimeHealthInWorker")
    .mockImplementation(async (params) => {
      reached.resolve();
      await release.promise;
      await clear(params);
    });
  return { reached, release, observer };
}

/** Selects a test engine with independent approval for its registered plugin owner. */
export function contextEngineConfig(engineId: string, owner: string): OpenClawConfig {
  return { plugins: { allow: [owner], slots: { contextEngine: engineId } } };
}
