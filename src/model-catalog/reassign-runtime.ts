/**
 * Runtime wiring for model reassignment: reads the deprecated discovery snapshot,
 * the live catalog, and every model binding (crons, agent sessions, aliases),
 * then produces a plan plus the store deps to apply it. Kept on its own module so
 * the doctor check and gateway task lazy-import it without pulling the state DB,
 * cron store, and session store into light import paths.
 */
import { normalizeModelCatalogProviderId } from "@openclaw/model-catalog-core/model-catalog-refs";
import { listAgentIds } from "../agents/agent-scope-config.js";
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "../agents/defaults.js";
import type { ModelCatalogEntry } from "../agents/model-catalog.types.js";
import {
  buildModelAliasIndex,
  resolveConfiguredModelRef,
  resolveModelRefFromString,
} from "../agents/model-selection-shared.js";
import { readPreparedModelCatalog } from "../agents/prepared-model-catalog.js";
import { resolveDefaultSessionStorePath } from "../config/sessions/paths.js";
import { patchSessionEntryWithKey } from "../config/sessions/session-accessor.entry.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  loadCronJobsStore,
  loadCronJobsStoreSync,
  resolveCronJobsStorePath,
  saveCronJobsStore,
} from "../cron/store.js";
import { listSessionEntries } from "../plugin-sdk/session-store-runtime.js";
import { openOpenClawStateDatabase } from "../state/openclaw-state-db.js";
import { listDiscoveredModels, listSilentUpgrades } from "./discovered-store.js";
import { loadOpenClawProviderIndex } from "./provider-index/index.js";
import type { ReassignApplyDeps } from "./reassign-apply.js";
import {
  collectAgentBindings,
  collectAliasBindings,
  collectCronBindings,
  type ResolveRef,
} from "./reassign-collect.js";
import {
  type DeprecatedReplacement,
  type ModelBinding,
  type ReassignmentPlan,
  buildReplacementDecisions,
  planReassignments,
} from "./reassign-plan.js";
import type { ReplacementCandidate } from "./reconcile.js";

/** Plan plus the counts a caller reports without re-deriving them. */
export type RuntimeReassignmentPlan = {
  plan: ReassignmentPlan;
  deprecatedCount: number;
};

function toCandidate(entry: ModelCatalogEntry): ReplacementCandidate {
  return {
    provider: entry.provider,
    id: entry.id,
    ...(entry.reasoning !== undefined ? { reasoning: entry.reasoning } : {}),
    ...(entry.contextWindow !== undefined ? { contextWindow: entry.contextWindow } : {}),
    ...(entry.input !== undefined ? { input: new Set<string>(entry.input) } : {}),
  };
}

type AliasIndex = ReturnType<typeof buildModelAliasIndex>;

/** Builds the alias-aware ref resolver from a prebuilt alias index. */
function buildResolveRef(cfg: OpenClawConfig, aliasIndex: AliasIndex): ResolveRef {
  return (raw, providerHint) => {
    const resolved = resolveModelRefFromString({
      cfg,
      raw,
      defaultProvider: providerHint?.trim() || DEFAULT_PROVIDER,
      aliasIndex,
    });
    return resolved ? { provider: resolved.ref.provider, modelId: resolved.ref.model } : null;
  };
}

/** Collects every model binding across crons, agent sessions, and aliases. */
function collectAllBindings(
  cfg: OpenClawConfig,
  resolveRef: ResolveRef,
  aliasIndex: AliasIndex,
): ModelBinding[] {
  const bindings: ModelBinding[] = [];

  const cronStore = loadCronJobsStoreSyncSafe();
  if (cronStore) {
    bindings.push(...collectCronBindings(cronStore, resolveRef));
  }

  for (const agentId of listAgentIds(cfg)) {
    const entries = readSessionEntriesSafe(resolveDefaultSessionStorePath(agentId));
    bindings.push(...collectAgentBindings(agentId, entries, resolveRef));
  }

  const aliasRefs = [...aliasIndex.byAlias.values()].map(({ alias, ref }) => ({
    alias,
    ref: { provider: ref.provider, modelId: ref.model },
  }));
  bindings.push(...collectAliasBindings(aliasRefs));

  return bindings;
}

function loadCronJobsStoreSyncSafe() {
  try {
    return loadCronJobsStoreSync(resolveCronJobsStorePath());
  } catch {
    return null;
  }
}

function readSessionEntriesSafe(storePath: string) {
  try {
    // Read-only binding scan: no clone keeps this on the shared store cache
    // (the former readSessionEntries snapshot helper was removed upstream).
    return listSessionEntries({ storePath, readOnly: true }).map(
      ({ sessionKey, entry }) => [sessionKey, entry] as const,
    );
  } catch {
    return [];
  }
}

/**
 * Builds the reassignment plan from current state. Returns an empty plan when no
 * models are deprecated, so callers can short-circuit before touching stores.
 */
export async function buildRuntimeReassignmentPlan(
  cfg: OpenClawConfig,
): Promise<RuntimeReassignmentPlan> {
  const { db } = openOpenClawStateDatabase();
  const deprecated = listDiscoveredModels(db, { status: "deprecated" });
  const upgrades = listSilentUpgrades(db);

  const catalog = await readPreparedModelCatalog({ config: cfg, readOnly: true });

  // Collect pre-announced deprecations from catalog entries (manifest/provider-index
  // data that carries a replacedBy hint before the model actually vanishes).
  const catalogReplacements: DeprecatedReplacement[] = [];
  for (const entry of catalog) {
    if (entry.replacedBy) {
      catalogReplacements.push({
        provider: entry.provider,
        deprecatedModelId: entry.id,
        replacementModelId: entry.replacedBy,
      });
    }
  }

  // Also collect pre-announced deprecations from the provider-index preview catalog
  // (pre-install discovery data; models here may not yet be in the runtime catalog).
  const providerIndexReplacements: DeprecatedReplacement[] = [];
  // Capability hints (input modalities, reasoning, context window) for models
  // discovery flagged deprecated. The merged runtime catalog filters vanished
  // entries out, so the provider index is often the last place their input
  // modalities (image, audio, realtime lanes) are still recorded; without these
  // hints the planner falls back to the provider-default preference and can
  // pick a modality-incompatible survivor (e.g. a text-only model for an
  // audio/realtime pin). Advisory only — missing rows degrade to legacy scoring.
  const providerIndexDeprecatedMeta = new Map<string, ReplacementCandidate>();
  try {
    const index = loadOpenClawProviderIndex();
    if (index) {
      const deprecatedKeys = new Set(
        deprecated.map(
          (row) =>
            `${normalizeModelCatalogProviderId(row.provider)}/${row.modelId.trim().toLowerCase()}`,
        ),
      );
      for (const provider of Object.values(index.providers)) {
        if (!provider.previewCatalog) continue;
        const providerId = normalizeModelCatalogProviderId(provider.id);
        for (const model of provider.previewCatalog.models) {
          if (model.status === "deprecated" && model.replacedBy) {
            providerIndexReplacements.push({
              provider: provider.id,
              deprecatedModelId: model.id,
              replacementModelId: model.replacedBy,
            });
          }
          const metaKey = `${providerId}/${model.id.trim().toLowerCase()}`;
          if (deprecatedKeys.has(metaKey)) {
            providerIndexDeprecatedMeta.set(metaKey, {
              provider: providerId,
              id: model.id,
              ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
              ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
              ...(model.input !== undefined ? { input: new Set<string>(model.input) } : {}),
            });
          }
        }
      }
    }
  } catch {
    // Provider-index is advisory; failures never block reassignment planning.
  }

  // Merge pre-specified replacements, with catalog entries taking priority.
  const preSpecifiedByKey = new Map<string, DeprecatedReplacement>();
  // Provider-index second so catalog entries take priority.
  for (const r of providerIndexReplacements) {
    const key = `${r.provider}/${r.deprecatedModelId}`.toLowerCase();
    if (!preSpecifiedByKey.has(key)) preSpecifiedByKey.set(key, r);
  }
  for (const r of catalogReplacements) {
    const key = `${r.provider}/${r.deprecatedModelId}`.toLowerCase();
    preSpecifiedByKey.set(key, r);
  }

  if (deprecated.length === 0 && upgrades.length === 0 && preSpecifiedByKey.size === 0) {
    return { plan: { actions: [], unresolved: [] }, deprecatedCount: 0 };
  }

  const candidates = catalog.map(toCandidate);
  const defaultRef = resolveConfiguredModelRef({
    cfg,
    defaultProvider: DEFAULT_PROVIDER,
  }) ?? { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL };
  const deprecatedReplacements = buildReplacementDecisions({
    deprecated: deprecated.map((row) => ({ provider: row.provider, modelId: row.modelId })),
    candidates,
    deprecatedMeta: providerIndexDeprecatedMeta,
    defaultModelByProvider: new Map([[defaultRef.provider, defaultRef.model]]),
  });
  // Silent upgrades repoint the superseded id directly onto its served id.
  const upgradeReplacements = upgrades.map((u) => ({
    provider: u.provider,
    deprecatedModelId: u.from,
    replacementModelId: u.to,
  }));
  // Pre-specified replacements take priority over scored ones.
  const replacements = [
    ...deprecatedReplacements.filter(
      (r) => !preSpecifiedByKey.has(`${r.provider}/${r.deprecatedModelId}`.toLowerCase()),
    ),
    ...upgradeReplacements,
    ...preSpecifiedByKey.values(),
  ];

  const aliasIndex = buildModelAliasIndex({ cfg, defaultProvider: DEFAULT_PROVIDER });
  const resolveRef = buildResolveRef(cfg, aliasIndex);
  const bindings = collectAllBindings(cfg, resolveRef, aliasIndex);
  const plan = planReassignments({ bindings, replacements });
  return { plan, deprecatedCount: deprecated.length + preSpecifiedByKey.size };
}

/**
 * Builds a `(provider, modelId) => displayName` lookup from active discovered
 * rows, so alias repointing can relabel to the live display name (e.g. the Kimi
 * coding plan's "K2.7 Code") when discovery provides one.
 */
export function buildDiscoveredDisplayNames(): (
  provider: string,
  modelId: string,
) => string | undefined {
  const { db } = openOpenClawStateDatabase();
  const rows = listDiscoveredModels(db, { status: "active" });
  const byKey = new Map<string, string>();
  for (const row of rows) {
    const name = row.name?.trim();
    if (name) {
      byKey.set(
        `${normalizeModelCatalogProviderId(row.provider)}/${row.modelId.toLowerCase()}`,
        name,
      );
    }
  }
  return (provider, modelId) =>
    byKey.get(`${normalizeModelCatalogProviderId(provider)}/${modelId.trim().toLowerCase()}`);
}

/** Store deps that apply a plan to the real cron + session stores. */
export function buildRuntimeApplyDeps(params: {
  nowMs: number;
  dryRun?: boolean;
}): ReassignApplyDeps {
  const cronStorePath = resolveCronJobsStorePath();
  return {
    loadCronStore: () => loadCronJobsStore(cronStorePath),
    saveCronStore: (store) => saveCronJobsStore(cronStorePath, store),
    patchAgentSession: async (agentId, sessionKey, patch) => {
      // Merge-patch the existing entry; missing sessions are skipped (returns null),
      // matching the removed applySessionStoreEntryPatch helper.
      await patchSessionEntryWithKey(
        { storePath: resolveDefaultSessionStorePath(agentId), sessionKey },
        () => patch,
      );
    },
    nowMs: params.nowMs,
    dryRun: params.dryRun,
  };
}
