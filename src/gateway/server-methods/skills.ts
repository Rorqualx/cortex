import fsp from "node:fs/promises";
import path from "node:path";
import {
  normalizeSortedUniqueTrimmedStringList,
  normalizeTrimmedStringList,
} from "@openclaw/normalization-core/string-normalization";
import {
  ErrorCodes,
  errorShape,
  validateSkillsBinsParams,
  validateSkillsCategoriesParams,
  validateSkillsDetailParams,
  validateSkillsSearchParams,
  validateSkillsSecurityVerdictsParams,
  validateSkillsSkillCardParams,
  validateSkillsUpdateParams,
} from "../../../packages/gateway-protocol/src/index.js";
import { listAgentIds, resolveAgentWorkspaceDir } from "../../agents/agent-scope-config.js";
import { redactConfigObject } from "../../config/redact-snapshot.js";
import { fetchClawHubSkillCategories } from "../../infra/clawhub-skill-categories.js";
import { fetchClawHubSkillDetail, searchClawHubSkillsPage } from "../../infra/clawhub-skills.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { registerClawHubCatalogIconUrls } from "../../plugins/catalog-icon-registry.js";
import {
  resolveSkillForgeSkillsRoot,
  resolveSkillForgeStagedSkillsDir,
  resolveSkillForgeRetiredSkillsDir,
  resolveSkillForgeCandidatesDir,
} from "../../skill-forge/paths.js";
import { runForgePipeline, type PipelineRunResult } from "../../skill-forge/pipeline.js";
import {
  promoteStagedSkill,
  runDecaySweep,
  DEFAULT_DECAY_POLICY,
} from "../../skill-forge/promoter.js";
import {
  listTelemetryEntries,
  recordSkillDemotion,
  type SkillTelemetryEntry,
} from "../../skill-forge/telemetry.js";
import {
  SkillApiKeyReferenceError,
  updateSkillConfigEntry,
} from "../../skills/config/mutations.js";
import { parseRequestedClawHubSkillRef } from "../../skills/lifecycle/clawhub-store.js";
import { updateSkillsFromClawHub } from "../../skills/lifecycle/clawhub.js";
import { prepareWorkspaceSkillEntries } from "../../skills/loading/workspace-skill-loader.js";
import {
  collectClawHubVerdictTargets,
  fetchOpenClawSkillSecurityVerdicts,
} from "../../skills/security/clawhub-verdicts.js";
import { respondError } from "./response.js";
import { skillsFilesHandlers } from "./skills-files.js";
import { handleSkillsInstall } from "./skills-install.js";
import { skillsLibraryHandlers } from "./skills-library.js";
import { skillsRetiredHandlers } from "./skills-retired.js";
import { buildRemoteAwareWorkspaceSkillStatus, handleSkillsStatus } from "./skills-status.js";
import { skillsUploadHandlers } from "./skills-upload.js";
import { skillsWorkshopHandlers } from "./skills-workshop.js";
import { resolveSkillsAgentWorkspace } from "./skills-workspace-handler.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";
import { assertValidParams, defineValidatedGatewayHandler } from "./validation.js";

/** Fork: Skill Forge status/pipeline helpers behind skills.forge.*. */
async function listDirs(dirPath: string): Promise<string[]> {
  try {
    const entries = await fsp.readdir(dirPath);
    const dirs: string[] = [];
    for (const entry of entries) {
      try {
        const stat = await fsp.stat(path.join(dirPath, entry));
        if (stat.isDirectory()) {
          dirs.push(entry);
        }
      } catch {
        // skip
      }
    }
    return dirs;
  } catch {
    return [];
  }
}

async function listCandidateFiles(candidatesDir: string): Promise<
  Array<{
    id: string;
    lane: string;
    failingTool: string;
    recoveringTool: string;
    rationale: string;
  }>
> {
  try {
    const entries = await fsp.readdir(candidatesDir);
    const candidates: Array<{
      id: string;
      lane: string;
      failingTool: string;
      recoveringTool: string;
      rationale: string;
    }> = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json")) {
        continue;
      }
      try {
        const raw = await fsp.readFile(path.join(candidatesDir, entry), "utf8");
        const data = JSON.parse(raw);
        candidates.push({
          id: data.candidateId ?? entry.replace(".json", ""),
          lane: data.lane ?? "unknown",
          failingTool: data.failingTool ?? "unknown",
          recoveringTool: data.recoveringTool ?? "unknown",
          rationale: data.rationale ?? "",
        });
      } catch {
        // skip malformed
      }
    }
    return candidates;
  } catch {
    return [];
  }
}

async function readSkillDescription(skillDir: string): Promise<string> {
  try {
    const mdPath = path.join(skillDir, "SKILL.md");
    const content = await fsp.readFile(mdPath, "utf8");
    // Parse YAML frontmatter between --- markers
    const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!match) {
      return "";
    }
    const descMatch = match[1]?.match(/^description:\s*['"]?(.+?)['"]?\s*$/m);
    return descMatch?.[1]?.trim() ?? "";
  } catch {
    return "";
  }
}

async function buildForgeStatus() {
  const [telemetry, promotedDirs, stagedDirs, retiredDirs, candidateFiles] = await Promise.all([
    listTelemetryEntries().catch(() => [] as SkillTelemetryEntry[]),
    listDirs(resolveSkillForgeSkillsRoot()),
    listDirs(resolveSkillForgeStagedSkillsDir()),
    listDirs(resolveSkillForgeRetiredSkillsDir()),
    listCandidateFiles(resolveSkillForgeCandidatesDir()),
  ]);

  const promoted = promotedDirs.filter((d) => d !== "_staging" && d !== "_retired");

  // Read descriptions from SKILL.md frontmatter
  const promotedSkillsRoot = resolveSkillForgeSkillsRoot();
  const stagedSkillsRoot = resolveSkillForgeStagedSkillsDir();
  const retiredSkillsRoot = resolveSkillForgeRetiredSkillsDir();

  const [promotedDescs, stagedDescs, retiredDescs] = await Promise.all([
    Promise.all(promoted.map((name) => readSkillDescription(path.join(promotedSkillsRoot, name)))),
    Promise.all(stagedDirs.map((name) => readSkillDescription(path.join(stagedSkillsRoot, name)))),
    Promise.all(
      retiredDirs.map((name) => readSkillDescription(path.join(retiredSkillsRoot, name))),
    ),
  ]);

  return {
    schema: "openclaw.skill-forge.status.v1" as const,
    candidates: candidateFiles.length,
    promoted: promoted.length,
    staged: stagedDirs.length,
    retired: retiredDirs.length,
    telemetry: telemetry.length,
    skills: {
      candidates: candidateFiles,
      promoted: promoted.map((name, i) => {
        const tel = telemetry.find((t) => t.name === name);
        return {
          name,
          description: promotedDescs[i],
          status: tel?.status ?? "promoted",
          usageCount: tel?.usageCount ?? 0,
          lastUsedAt: tel?.lastUsedAt,
          promotedAt: tel?.promotedAt,
        };
      }),
      staged: stagedDirs.map((name, i) => {
        const tel = telemetry.find((t) => t.name === name);
        return {
          name,
          description: stagedDescs[i],
          status: tel?.status ?? "staged",
          createdAt: tel?.createdAt,
        };
      }),
      retired: retiredDirs.map((name, i) => {
        const tel = telemetry.find((t) => t.name === name);
        return {
          name,
          description: retiredDescs[i],
          status: "retired",
          retiredAt: tel?.retiredAt,
          retiredReason: tel?.retiredReason,
        };
      }),
    },
  };
}

function respondSkillForgeError(respond: RespondFn, err: unknown) {
  respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, formatErrorMessage(err)));
}

export const skillsHandlers: GatewayRequestHandlers = {
  ...skillsFilesHandlers,
  ...skillsWorkshopHandlers,
  ...skillsLibraryHandlers,
  ...skillsUploadHandlers,
  ...skillsRetiredHandlers,
  "skills.status": handleSkillsStatus,
  "skills.securityVerdicts": defineValidatedGatewayHandler(
    "skills.securityVerdicts",
    validateSkillsSecurityVerdictsParams,
    async ({ params, respond, context }) => {
      const resolved = resolveSkillsAgentWorkspace(params, context);
      if (!resolved.ok) {
        respond(false, undefined, resolved.error);
        return;
      }
      try {
        const { report } = await buildRemoteAwareWorkspaceSkillStatus(resolved);
        const targets = collectClawHubVerdictTargets(report);
        const items = targets.length === 0 ? [] : await fetchOpenClawSkillSecurityVerdicts(targets);
        respond(true, { schema: "openclaw.skills.security-verdicts.v1", items }, undefined);
      } catch (error) {
        respondError(respond, ErrorCodes.UNAVAILABLE, formatErrorMessage(error));
      }
    },
  ),
  "skills.skillCard": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsSkillCardParams, "skills.skillCard", respond)) {
      return;
    }
    const resolved = resolveSkillsAgentWorkspace(params, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    const { report, files } = await buildRemoteAwareWorkspaceSkillStatus(
      resolved,
      undefined,
      params.skillKey,
    );
    const skill = report.skills.find((candidate) => candidate.skillKey === params.skillKey);
    const content = skill?.skillCard
      ? files.find((file) => file.name === skill.name && file.filePath === skill.filePath)
          ?.skillCard?.content
      : undefined;
    if (!skill?.skillCard || content === undefined) {
      respondError(
        respond,
        ErrorCodes.INVALID_REQUEST,
        `skill card not ${skill?.skillCard ? "readable" : "found"} for ${params.skillKey}`,
      );
      return;
    }
    respond(
      true,
      {
        schema: "openclaw.skills.skill-card.v1",
        skillKey: skill.skillKey,
        path: skill.skillCard.path,
        sizeBytes: skill.skillCard.sizeBytes,
        content,
      },
      undefined,
    );
  },
  "skills.bins": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsBinsParams, "skills.bins", respond)) {
      return;
    }
    const cfg = context.getRuntimeConfig();
    const bins = new Set<string>();
    for (const agentId of listAgentIds(cfg)) {
      const { entries } = await prepareWorkspaceSkillEntries(
        resolveAgentWorkspaceDir(cfg, agentId),
        {
          config: cfg,
          agentId,
          agentSkillFilter: "ignore",
        },
      );
      for (const bin of normalizeSortedUniqueTrimmedStringList(
        entries.flatMap((entry) =>
          (entry.metadata?.requires?.bins ?? []).concat(
            entry.metadata?.requires?.anyBins ?? [],
            (entry.metadata?.install ?? []).flatMap((spec) => spec?.bins ?? []),
          ),
        ),
      )) {
        bins.add(bin);
      }
    }
    respond(true, { bins: [...bins].toSorted() }, undefined);
  },
  "skills.categories": defineValidatedGatewayHandler(
    "skills.categories",
    validateSkillsCategoriesParams,
    async ({ respond }) => respond(true, await fetchClawHubSkillCategories(), undefined),
    (error) => errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(error)),
  ),
  "skills.search": defineValidatedGatewayHandler(
    "skills.search",
    validateSkillsSearchParams,
    async ({ params, respond }) => {
      if (params.query?.trim() && params.cursor) {
        respondError(
          respond,
          ErrorCodes.INVALID_REQUEST,
          "ClawHub text search does not support a cursor.",
        );
        return;
      }
      const page = await searchClawHubSkillsPage(params);
      registerClawHubCatalogIconUrls(page.results.map((result) => result.icon ?? undefined));
      respond(true, page, undefined);
    },
    (error) => errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(error)),
  ),
  "skills.detail": defineValidatedGatewayHandler(
    "skills.detail",
    validateSkillsDetailParams,
    async ({ params, respond }) => {
      const requested = parseRequestedClawHubSkillRef(params.slug);
      if (requested.requestedReference) {
        respondError(
          respond,
          ErrorCodes.INVALID_REQUEST,
          `ClawHub cannot return details for ${requested.requestedReference}; external skill sources are install-only. Install it directly, or run "openclaw skills install ${requested.requestedReference}".`,
        );
        return;
      }
      const detail = await fetchClawHubSkillDetail({
        slug: requested.slug,
        includeInspection: true,
        ...(params.version ? { version: params.version } : {}),
        ...(requested.ownerHandle ? { ownerHandle: requested.ownerHandle } : {}),
      });
      registerClawHubCatalogIconUrls([
        detail.skill?.icon ?? undefined,
        detail.owner?.image ?? undefined,
      ]);
      respond(true, detail, undefined);
    },
    (error) => errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(error)),
  ),
  "skills.install": handleSkillsInstall,
  "skills.update": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsUpdateParams, "skills.update", respond)) {
      return;
    }
    const p = params;
    if ("source" in p) {
      if (Boolean(p.slug) === Boolean(p.all)) {
        respondError(
          respond,
          ErrorCodes.INVALID_REQUEST,
          p.slug
            ? 'clawhub skills.update accepts either "slug" or "all", not both'
            : 'clawhub skills.update requires "slug" or "all"',
        );
        return;
      }
      const resolved = resolveSkillsAgentWorkspace(p, context);
      if (!resolved.ok) {
        respond(false, undefined, resolved.error);
        return;
      }
      const results = await updateSkillsFromClawHub({
        workspaceDir: resolved.workspaceDir,
        slug: p.slug,
        ...(p.force ? { force: true } : {}),
        logger: context.logGateway,
        config: resolved.cfg,
      });
      const errors = results.filter((result) => !result.ok);
      const warnings = normalizeTrimmedStringList(results.map((result) => result.warning));
      respond(
        errors.length === 0,
        {
          ok: errors.length === 0,
          skillKey: p.slug ?? "*",
          config: {
            source: "clawhub",
            results,
          },
        },
        errors.length === 0
          ? undefined
          : errorShape(ErrorCodes.UNAVAILABLE, errors.map((result) => result.error).join("; "), {
              details: {
                results,
                ...(warnings.length > 0 ? { warnings } : {}),
              },
            }),
      );
      return;
    }
    let updated: Record<string, unknown>;
    try {
      updated = await updateSkillConfigEntry(p);
    } catch (error) {
      if (error instanceof SkillApiKeyReferenceError) {
        respondError(respond, ErrorCodes.INVALID_REQUEST, error.message);
        return;
      }
      throw error;
    }
    respond(
      true,
      { ok: true, skillKey: p.skillKey, config: redactConfigObject(updated) },
      undefined,
    );
  },
  "skills.forge.status": async ({ respond }) => {
    try {
      const status = await buildForgeStatus();
      respond(true, status, undefined);
    } catch (err) {
      respondSkillForgeError(respond, err);
    }
  },
  "skills.forge.run": async ({ respond }) => {
    try {
      const result: PipelineRunResult = await runForgePipeline();
      respond(
        true,
        {
          schema: "openclaw.skill-forge.run.v1",
          scannedCaptureDirs: result.scannedCaptureDirs,
          candidateCount: result.candidates.length,
          draftedCount: result.drafted.length,
          promotedCount: result.promotions.filter((p) => p.status === "promoted").length,
          drafted: result.drafted.map((d) => ({ name: d.name, skillDir: d.skillDir })),
          promotions: result.promotions,
        },
        undefined,
      );
    } catch (err) {
      respondSkillForgeError(respond, err);
    }
  },
  "skills.forge.promote": async ({ params, respond }) => {
    const name = (params as { name?: string })?.name;
    if (!name) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "name is required"));
      return;
    }
    try {
      const result = await promoteStagedSkill({ name });
      if (result.status === "rejected") {
        respond(
          false,
          undefined,
          errorShape(
            ErrorCodes.INVALID_REQUEST,
            result.verdict.reasons.join("; ") ?? "gate check failed",
          ),
        );
        return;
      }
      respond(
        true,
        {
          schema: "openclaw.skill-forge.promote.v1",
          status: "promoted",
          name: result.name,
          promotedDir: result.promotedDir,
        },
        undefined,
      );
    } catch (err) {
      respondSkillForgeError(respond, err);
    }
  },
  "skills.forge.retire": async ({ params, respond }) => {
    const name = (params as { name?: string })?.name;
    const reason = (params as { reason?: string })?.reason ?? "manual retirement";
    if (!name) {
      // Run decay sweep
      try {
        const retired = await runDecaySweep({ policy: DEFAULT_DECAY_POLICY });
        respond(
          true,
          {
            schema: "openclaw.skill-forge.decay.v1",
            retiredCount: retired.length,
            retired,
          },
          undefined,
        );
      } catch (err) {
        respondSkillForgeError(respond, err);
      }
      return;
    }
    try {
      const entry = await recordSkillDemotion({ name, reason });
      respond(
        true,
        {
          schema: "openclaw.skill-forge.retire.v1",
          status: "retired",
          name,
          reason,
          entry,
        },
        undefined,
      );
    } catch (err) {
      respondSkillForgeError(respond, err);
    }
  },
  "skills.forge.telemetry": async ({ respond }) => {
    try {
      const entries = await listTelemetryEntries();
      respond(
        true,
        {
          schema: "openclaw.skill-forge.telemetry.v1",
          entries,
        },
        undefined,
      );
    } catch (err) {
      respondSkillForgeError(respond, err);
    }
  },
};
