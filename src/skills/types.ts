import type { SkillLibraryFile } from "../../packages/gateway-protocol/src/schema/skill-library.js";
import type { Skill } from "./loading/skill-contract.js";

export const SKILLS_DISCOVERY_KEY = Symbol.for("openclaw.skillsDiscovery");

export type SkillInstallSpec = {
  id?: string;
  kind: "brew" | "node" | "go" | "uv" | "download";
  label?: string;
  bins?: string[];
  os?: string[];
  formula?: string;
  package?: string;
  module?: string;
  url?: string;
  sha256?: string;
  archive?: string;
  extract?: boolean;
  stripComponents?: number;
  targetDir?: string;
};

export type OpenClawSkillMetadata = {
  always?: boolean;
  skillKey?: string;
  primaryEnv?: string;
  emoji?: string;
  homepage?: string;
  os?: string[];
  /**
   * QW-4 (2026-12-24): capability classes the skill declares it uses, for the
   * security bundle scan's declaration-vs-usage check. Optional; a skill whose
   * body/support files use an undeclared class gets a warn finding (surfaced,
   * never blocking). Recognized classes: shell-exec, fs-write, network-egress,
   * credential-access (see src/skills/security/skill-bundle-scan.ts).
   */
  capabilities?: string[];
  requires?: {
    bins?: string[];
    anyBins?: string[];
    env?: string[];
    config?: string[];
  };
  install?: SkillInstallSpec[];
  /**
   * QW-3 (2026-12-25, Lambda Meta Genesis-inspired): machine-readable
   * applicability predicate — a flat AND of equals/gte terms
   * (`env.NODE_ENV=production & tool.node>=22 & repo.file=package.json`).
   * Absent = allow (backward compat with every existing SKILL.md). Parsed
   * and evaluated by src/skill-forge/applicability.ts.
   */
  applicability?: string;
};

export type SkillInvocationPolicy = {
  userInvocable: boolean;
  disableModelInvocation: boolean;
};

type SkillCommandDispatchSpec = {
  kind: "tool";
  toolName: string;
  argMode?: "raw";
};

export type SkillTelemetrySource = "bundled" | "unknown" | "workspace";

export type SkillUsagePath = {
  readPath: string;
  sourceReadPath?: string;
  sourceFilePath?: string;
  skillFile: string;
  skillName: string;
  skillSource: SkillTelemetrySource;
};

export type ExplicitSkillSelection = {
  name: string;
  path: string;
};

export type SkillCommandSpec = {
  name: string;
  displayName?: string;
  skillFile?: string;
  skillName: string;
  description: string;
  modelVisible?: boolean;
  skillSource?: SkillTelemetrySource;
  librarySlug?: string;
  descriptionLocalizations?: Record<string, string>;
  dispatch?: SkillCommandDispatchSpec;
  promptTemplate?: string;
  sourceFilePath?: string;
};

export type SkillsInstallPreferences = {
  preferBrew: boolean;
  nodeManager: "npm" | "pnpm" | "yarn" | "bun";
};

export type ParsedSkillFrontmatter = Record<string, string>;

type SkillExposure = {
  includeInRuntimeRegistry: boolean;
  includeInAvailableSkillsPrompt: boolean;
  userInvocable: boolean;
};

export type SkillEntry = {
  skill: Skill;
  frontmatter: ParsedSkillFrontmatter;
  metadata?: OpenClawSkillMetadata;
  invocation?: SkillInvocationPolicy;
  exposure?: SkillExposure;
  syncSourceDir?: string;
  syncDirName?: string;
  disableCommandDispatch?: boolean;
  librarySlug?: string;
};

export type SkillEligibilityContext = {
  nodeSkills?: {
    canExec: boolean;
    node?: string;
  };
  remote?: {
    platforms: string[];
    hasBin: (bin: string) => boolean;
    hasAnyBin: (bins: string[]) => boolean;
    note?: string;
  };
};

export const WORKSPACE_SKILLS_PROMPT_FORMAT_VERSION = 8;

export type SkillSnapshot = {
  librarySelections?: import("../../packages/gateway-protocol/src/schema/skill-library.js").SkillLibrarySelection[];
  prompt: string;
  skills: Array<{
    name: string;
    source?: Pick<Skill, "filePath" | "fileHost">;
    gatewayFilePath?: string;
    skillKey?: string;
    primaryEnv?: string;
    requiredEnv?: string[];
  }>;
  skillFilter?: string[];
  skillOverrides?: Record<string, boolean>;
  nodeSkillsEligibility?: SkillEligibilityContext["nodeSkills"];
  resolvedSkills?: Skill[];
  discoverySkills?: Skill[];
  skillRoots?: {
    agentWorkspaceDir: string;
    executionWorkspaceDir: string;
  };
  version?: number;
  promptFormatVersion?: number;
};

export type SkillResourceSourceReader = {
  readInstructions: (filePath: string, options: { signal?: AbortSignal }) => Promise<string>;
  resolveExplicitSkill: (selection: ExplicitSkillSelection) => Promise<Skill | null>;
  readSkillFiles: (
    skill: Skill,
    options: { allowMissingRoot: boolean },
  ) => Promise<SkillLibraryFile[] | null>;
};
