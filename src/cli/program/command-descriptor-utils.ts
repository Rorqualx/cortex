// Utilities for defining safe Commander placeholder descriptors and descriptor catalogs.
import type { Command } from "commander";
import { sanitizeForLog } from "../../../packages/terminal-core/src/ansi.js";
import { dedupeByKey } from "../../shared/dedupe-by-key.js";
import type { NamedCommandDescriptor } from "./command-group-descriptors.js";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";

/** Minimal descriptor shape used before a command is fully registered. */
type CommandDescriptorLike = Pick<NamedCommandDescriptor, "name" | "description" | "hidden">;

const SAFE_COMMAND_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Descriptor catalog plus derived name lists used by lazy command registration. */
type CommandDescriptorCatalog<TDescriptor extends NamedCommandDescriptor> = {
  descriptors: readonly TDescriptor[];
  getDescriptors: () => readonly TDescriptor[];
  getNames: () => string[];
  getCommandsWithSubcommands: () => string[];
  getParentDefaultHelpCommands: () => string[];
};

/** Normalize and validate a command descriptor name for safe Commander registration. */
export function normalizeCommandDescriptorName(name: string): string | null {
  const normalized = name.trim();
  return SAFE_COMMAND_NAME_PATTERN.test(normalized) ? normalized : null;
}

function assertSafeCommandDescriptorName(name: string): string {
  const normalized = normalizeCommandDescriptorName(name);
  if (!normalized) {
    throw new Error(`Invalid CLI command name: ${JSON.stringify(name.trim())}`);
  }
  return normalized;
}

/** Strip unsafe terminal content from descriptor descriptions. */
export function sanitizeCommandDescriptorDescription(description: string): string {
  return sanitizeForLog(description).trim();
}

/** Return descriptor names in registration order. */
function getCommandDescriptorNames(descriptors: readonly CommandDescriptorLike[]): string[] {
  return descriptors.map((descriptor) => descriptor.name);
}

/** Return descriptor names that should remain parent commands with subcommands. */
function getCommandsWithSubcommands(descriptors: readonly NamedCommandDescriptor[]): string[] {
  return descriptors
    .filter((descriptor) => descriptor.hasSubcommands)
    .map((descriptor) => descriptor.name);
}

/** Return descriptors whose parent command should show help by default. */
function getParentDefaultHelpCommands(descriptors: readonly NamedCommandDescriptor[]): string[] {
  return descriptors
    .filter((descriptor) => descriptor.parentDefaultHelp)
    .map((descriptor) => descriptor.name);
}

/** Merge descriptor groups while keeping the first descriptor for each command name. */
export function collectUniqueCommandDescriptors<TDescriptor extends CommandDescriptorLike>(
  descriptorGroups: readonly (readonly TDescriptor[])[],
): TDescriptor[] {
  return dedupeByKey(descriptorGroups.flat(), (descriptor) => descriptor.name);
}

/** Create a descriptor catalog with stable derived lists. */
export function defineCommandDescriptorCatalog<TDescriptor extends NamedCommandDescriptor>(
  descriptors: readonly TDescriptor[],
): CommandDescriptorCatalog<TDescriptor> {
  return {
    descriptors,
    getDescriptors: () => descriptors,
    getNames: () => getCommandDescriptorNames(descriptors),
    getCommandsWithSubcommands: () => getCommandsWithSubcommands(descriptors),
    getParentDefaultHelpCommands: () => getParentDefaultHelpCommands(descriptors),
  };
}

/** Add safe placeholder commands to Commander without duplicating existing command names. */
export function addCommandDescriptorsToProgram(
  program: Command,
  descriptors: readonly CommandDescriptorLike[],
  existingCommands: Set<string> = new Set(),
): Set<string> {
  for (const descriptor of descriptors) {
    const name = assertSafeCommandDescriptorName(descriptor.name);
    if (existingCommands.has(name)) {
      continue;
    }
    program
      .command(name, { hidden: descriptor.hidden })
      .description(sanitizeCommandDescriptorDescription(descriptor.description));
    existingCommands.add(name);
  }
  return existingCommands;
}


// --- symbol restored (sandbox r119, column-0 extraction) ---
export function normalizePluginCliRegistrationMetadata(
  opts:
    | {
        parentPath?: readonly string[];
        commands?: readonly string[];
        descriptors?: readonly PluginCliRegistrationDescriptor[];
      }
    | undefined,
  reportError: (message: string) => void,
):
  | {
      parentPath: string[];
      commands: string[];
      descriptors: PluginCliRegistrationDescriptor[];
    }
  | undefined {
  const normalizeCommandRoot = (raw: string, source: "command" | "descriptor") => {
    const normalized = normalizeCommandDescriptorName(raw);
    if (!normalized) {
      reportError(`invalid cli ${source} name: ${JSON.stringify(raw.trim())}`);
    }
    return normalized;
  };
  const parentPath = (opts?.parentPath ?? []).map((segment) =>
    normalizeCommandRoot(segment, "command"),
  );
  if (!parentPath.every((segment) => segment !== null)) {
    return undefined;
  }
  const rootRegistration = parentPath.length === 0;
  const inputDescriptors = opts?.descriptors ?? [];
  const descriptors = inputDescriptors
    .map((descriptor) => {
      const name = normalizeCommandRoot(descriptor.name, "descriptor");
      const description = sanitizeCommandDescriptorDescription(descriptor.description);
      const machineOutput = rootRegistration ? descriptor.machineOutput : undefined;
      if (!name || !description) {
        return null;
      }
      const normalized: PluginCliRegistrationDescriptor = {
        name,
        description,
        hasSubcommands: descriptor.hasSubcommands,
      };
      if (machineOutput) {
        normalized.machineOutput = machineOutput;
      }
      return normalized;
    })
    .filter((descriptor): descriptor is PluginCliRegistrationDescriptor => descriptor !== null);
  const commands = uniqueStrings(
    [...(opts?.commands ?? []), ...descriptors.map((descriptor) => descriptor.name)]
      .map((command) => normalizeCommandRoot(command, "command"))
      .filter((command): command is string => command !== null),
  );
  if (commands.length === 0) {
    reportError("cli registration missing explicit commands metadata");
    return undefined;
  }
  return { parentPath, commands, descriptors };
}
