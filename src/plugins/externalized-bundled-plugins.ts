
export type ExternalizedBundledPluginPreferredSource = "npm" | "clawhub";

export type ExternalizedBundledPluginBridge = {
  bundledPluginId: string;
  pluginId?: string;
  /** Preferred install source when both npm and ClawHub specs are known. */
  preferredSource?: ExternalizedBundledPluginPreferredSource;
  /** npm spec OpenClaw can install when migrating the bundled plugin out. */
  npmSpec?: string;
  /** Version of the bundled package that authored the install hint. */
  packageVersion?: string;
  /** npm package integrity hash pin for the bridge's exact npm spec, when known. */
  expectedIntegrity?: string;
  clawhubSpec?: string;
  clawhubUrl?: string;
  enabledByDefault?: boolean;
  legacyPluginIds?: readonly string[];
  channelIds?: readonly string[];
  preferOver?: readonly string[];
};

function normalizePluginId(value: string | undefined): string {
  return value?.trim() ?? "";
}

function normalizeOptionalSpec(value: string | undefined): string {
  return value?.trim() ?? "";
}

export function getExternalizedBundledPluginNpmSpec(
  bridge: ExternalizedBundledPluginBridge,
): string {
  return normalizeOptionalSpec(bridge.npmSpec);
}

export function getExternalizedBundledPluginClawHubSpec(
  bridge: ExternalizedBundledPluginBridge,
): string {
  return normalizeOptionalSpec(bridge.clawhubSpec);
}

export function getExternalizedBundledPluginTargetId(
  bridge: ExternalizedBundledPluginBridge,
): string {
  return normalizePluginId(bridge.pluginId) || normalizePluginId(bridge.bundledPluginId);
}

export function getExternalizedBundledPluginLookupIds(
  bridge: ExternalizedBundledPluginBridge,
): readonly string[] {
  return Array.from(
    new Set(
      [
        bridge.bundledPluginId,
        bridge.pluginId,
        ...(bridge.legacyPluginIds ?? []),
        ...(bridge.channelIds ?? []),
      ]
        .map(normalizePluginId)
        .filter(Boolean),
    ),
  );
}

export function getExternalizedBundledPluginLegacyPathSuffix(
  bridge: ExternalizedBundledPluginBridge,
): string {
  return ["extensions", bridge.bundledPluginId].join("/");
}
