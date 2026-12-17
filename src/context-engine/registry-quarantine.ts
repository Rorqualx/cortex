// Authoritative process quarantine and its best-effort persistent health mirror.
import { sanitizeForLog } from "../../packages/terminal-core/src/ansi.js";
import { resolveGlobalSingleton } from "../shared/global-singleton.js";
import {
  clearPersistedContextEngineQuarantineForProcess,
  listPersistedContextEngineQuarantines,
  recordPersistedContextEngineQuarantine,
} from "./quarantine-health.js";

const CONTEXT_ENGINE_REGISTRY_STATE = Symbol.for("openclaw.contextEngineRegistryState");

type ContextEngineRuntimeQuarantine = Awaited<
  ReturnType<typeof listPersistedContextEngineQuarantines>
>[number];

type ContextEngineRegistryState = {
  quarantinedEngines: Map<string, ContextEngineRuntimeQuarantine>;
  quarantineExpiresAtMs: Map<string, number>;
  quarantineFallbackNoticeAtMs: Map<string, number>;
};

// A latch protects the process from a broken engine, not from a transient
// upstream error. It expires so a recovered engine (or quota reset) gets
// re-probed without needing a restart.
export const CONTEXT_ENGINE_QUARANTINE_TTL_MS = 5 * 60_000;
const FALLBACK_NOTICE_INTERVAL_MS = 5 * 60_000;

// Keep authoritative process quarantine shared across duplicated dist chunks.
const contextEngineRegistryState = resolveGlobalSingleton<ContextEngineRegistryState>(
  CONTEXT_ENGINE_REGISTRY_STATE,
  () => ({
    quarantinedEngines: new Map(),
    quarantineExpiresAtMs: new Map(),
    quarantineFallbackNoticeAtMs: new Map(),
  }),
);

export async function recordContextEngineQuarantine(params: {
  engineId: string;
  owner?: string;
  operation: string;
  error: unknown;
  defaultEngineId: string;
}): Promise<ContextEngineRuntimeQuarantine> {
  const existing = getContextEngineQuarantine(params.engineId);
  if (existing) {
    // First failure wins so logs and diagnostics point at the root cause, not follow-on fallback use.
    return existing;
  }

  const quarantine: ContextEngineRuntimeQuarantine = {
    engineId: params.engineId,
    operation: params.operation,
    reason: params.error instanceof Error ? params.error.message : String(params.error),
    failedAt: new Date(),
    ...(params.owner ? { owner: params.owner } : {}),
  };
  contextEngineRegistryState.quarantinedEngines.set(params.engineId, quarantine);
  contextEngineRegistryState.quarantineExpiresAtMs.set(
    params.engineId,
    Date.now() + CONTEXT_ENGINE_QUARANTINE_TTL_MS,
  );
  contextEngineRegistryState.quarantineFallbackNoticeAtMs.delete(params.engineId);
  try {
    await recordPersistedContextEngineQuarantine(quarantine, () => {
      if (contextEngineRegistryState.quarantinedEngines.get(quarantine.engineId) !== quarantine) {
        throw new Error("Context engine quarantine was cleared");
      }
    });
  } catch {
    // Quarantine behavior must not depend on the best-effort health mirror.
  }
  const ownerSuffix = params.owner ? ` owner=${sanitizeForLog(params.owner)}` : "";
  console.error(
    `[context-engine] Context engine "${sanitizeForLog(params.engineId)}"${ownerSuffix} failed during ${sanitizeForLog(params.operation)}: ` +
      `${sanitizeForLog(quarantine.reason)}; quarantining it for this process and falling back to default engine "${params.defaultEngineId}".`,
  );
  return quarantine;
}

export function getContextEngineQuarantine(
  engineId: string,
  now = Date.now(),
): ContextEngineRuntimeQuarantine | undefined {
  const state = contextEngineRegistryState;
  const quarantine = state.quarantinedEngines.get(engineId);
  if (!quarantine) {
    return undefined;
  }
  const expiresAtMs = state.quarantineExpiresAtMs.get(engineId);
  if (expiresAtMs !== undefined && expiresAtMs <= now) {
    state.quarantinedEngines.delete(engineId);
    state.quarantineExpiresAtMs.delete(engineId);
    console.warn(
      `[context-engine] Context engine "${sanitizeForLog(engineId)}" quarantine expired after ${Math.round(CONTEXT_ENGINE_QUARANTINE_TTL_MS / 1000)}s; retrying the engine on the next call.`,
    );
    void clearPersistedContextEngineQuarantineForProcess(engineId, process.pid).catch(
      () => undefined,
    );
    return undefined;
  }
  return quarantine;
}

/** Rate-limited notice when a quarantined engine falls back to the default one. */
export function logContextEngineQuarantineFallback(params: {
  engineId: string;
  operation: string;
  defaultEngineId: string;
}): void {
  const state = contextEngineRegistryState;
  const now = Date.now();
  const last = state.quarantineFallbackNoticeAtMs.get(params.engineId) ?? 0;
  if (now - last < FALLBACK_NOTICE_INTERVAL_MS) {
    return;
  }
  state.quarantineFallbackNoticeAtMs.set(params.engineId, now);
  const quarantine = getContextEngineQuarantine(params.engineId, now);
  const detail = quarantine
    ? `operation=${sanitizeForLog(quarantine.operation)} reason=${sanitizeForLog(quarantine.reason)}`
    : "reason=unknown";
  console.warn(
    `[context-engine] Context engine "${sanitizeForLog(params.engineId)}" is quarantined (${detail}); falling back to default engine "${sanitizeForLog(params.defaultEngineId)}" for ${sanitizeForLog(params.operation)}.`,
  );
}

export async function listContextEngineQuarantines(): Promise<ContextEngineRuntimeQuarantine[]> {
  const persisted = await listPersistedContextEngineQuarantines();
  const quarantines: ContextEngineRuntimeQuarantine[] = [];
  for (const engineId of Array.from(contextEngineRegistryState.quarantinedEngines.keys())) {
    const quarantine = getContextEngineQuarantine(engineId);
    if (!quarantine) {
      continue;
    }
    const { failedAt, ...rest } = quarantine;
    quarantines.push({ ...rest, failedAt: new Date(failedAt) });
  }
  const seenEngineIds = new Set(quarantines.map((entry) => entry.engineId));
  return quarantines.concat(persisted.filter(({ engineId }) => !seenEngineIds.has(engineId)));
}

export async function clearContextEngineRuntimeQuarantine(
  engineId: string,
  assertCurrent: () => void,
): Promise<void> {
  const state = contextEngineRegistryState;
  if (state.quarantinedEngines.has(engineId)) {
    console.warn(
      `[context-engine] Context engine "${sanitizeForLog(engineId)}" quarantine cleared by registry activation.`,
    );
  }
  state.quarantinedEngines.delete(engineId);
  state.quarantineExpiresAtMs.delete(engineId);
  state.quarantineFallbackNoticeAtMs.delete(engineId);
  await clearPersistedContextEngineQuarantineForProcess(engineId, process.pid, () => {
    assertCurrent();
    if (contextEngineRegistryState.quarantinedEngines.has(engineId)) {
      throw new Error("Context engine quarantine changed during recovery");
    }
  });
}
