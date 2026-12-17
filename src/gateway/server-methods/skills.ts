import fsp from "node:fs/promises";
import path from "node:path";
import { normalizeTrimmedStringList } from "@openclaw/normalization-core/string-normalization";
import {
  buildClawHubTrustErrorDetails,
  ErrorCodes,
  errorShape,
  type SkillsInstallParams,
  type SkillsUpdateParams,
  validateSkillsBinsParams,
  validateSkillsDetailParams,
  validateSkillsInstallParams,
  validateSkillsSearchParams,
  validateSkillsSecurityVerdictsParams,
  validateSkillsSkillCardParams,
  validateSkillsStatusParams,
  validateSkillsUpdateParams,
} from "../../../packages/gateway-protocol/src/index.js";
import type { SkillLibrarySelection } from "../../../packages/gateway-protocol/src/schema/skill-library.js";
import { listAgentIds, resolveAgentWorkspaceDir } from "../../agents/agent-scope-config.js";
import { resolveNodeExecEligibilityAsync } from "../../agents/exec-defaults.js";
import { redactConfigObject } from "../../config/redact-snapshot.js";
import { fetchClawHubSkillDetail } from "../../infra/clawhub-skills.js";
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
import { listTelemetryEntries, type SkillTelemetryEntry } from "../../skill-forge/telemetry.js";
import { recordSkillDemotion } from "../../skill-forge/telemetry.js";
import { updateSkillConfigEntry } from "../../skills/config/mutations.js";
import { collectSkillBins } from "../../skills/discovery/bins.js";
import { buildWorkspaceSkillStatus } from "../../skills/discovery/status.js";
import { loadSkillLibrarySelection } from "../../skills/library/selection.js";
import { parseRequestedClawHubSkillRef } from "../../skills/lifecycle/clawhub-store.js";
import {
  installSkillFromClawHub,
  readLocalSkillCardContentSync,
  searchSkillsFromClawHub,
  updateSkillsFromClawHub,
} from "../../skills/lifecycle/clawhub.js";
import { installSkill } from "../../skills/lifecycle/install.js";
import { installUploadedSkillArchive } from "../../skills/lifecycle/upload-install.js";
import { prepareWorkspaceSkillEntries } from "../../skills/loading/workspace-skill-loader.js";
import { loadWorkspaceSkills } from "../../skills/loading/workspace-skill-loader.js";
import { ensureSkillsWatcher } from "../../skills/runtime/refresh.js";
import { getRemoteSkillEligibility } from "../../skills/runtime/remote.js";
import {
  collectClawHubVerdictTargets,
  fetchOpenClawSkillSecurityVerdicts,
} from "../../skills/security/clawhub-verdicts.js";
import {
  authorizeSessionSharingTarget,
  resolveSessionSharingTargetAsync,
} from "../session-sharing-policy.js";
import { skillsLibraryHandlers } from "./skills-library.js";
import { skillsRetiredHandlers } from "./skills-retired.js";
import { skillsUploadHandlers } from "./skills-upload.js";
import { skillsWorkshopHandlers } from "./skills-workshop.js";
import {
  resolveSkillsAgentWorkspace,
  type ResolvedSkillsWorkspace,
} from "./skills-workspace-handler.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";
import { assertValidParams } from "./validation.js";

type ClawHubInstallResult = Awaited<ReturnType<typeof installSkillFromClawHub>>;
type ClawHubInstallParams = Parameters<typeof installSkillFromClawHub>[0];

const clawHubInstallsInFlight = new Map<string, Promise<ClawHubInstallResult>>();

function installClawHubSkillDeduped(params: ClawHubInstallParams): Promise<ClawHubInstallResult> {
  // A WebSocket can disappear after the request reached the Gateway. Keep one
  // exact install per workspace in flight so a reconnect can safely reattach.
  const key = JSON.stringify([
    params.workspaceDir,
    params.slug,
    params.version ?? null,
    params.force ?? false,
  ]);
  const active = clawHubInstallsInFlight.get(key);
  if (active) {
    return active;
  }
  const install = installSkillFromClawHub(params);
  clawHubInstallsInFlight.set(key, install);
  void install
    .finally(() => {
      if (clawHubInstallsInFlight.get(key) === install) {
        clawHubInstallsInFlight.delete(key);
      }
    })
    .catch(() => undefined);
  return install;
}

async function buildRemoteAwareWorkspaceSkillStatus(
  resolved: ResolvedSkillsWorkspace,
  selections?: SkillLibrarySelection[],
) {
  // Remote skill availability depends on the agent's executable-node surface,
  // not only the workspace contents, so status reports include live eligibility.
  const nodeSkills = await resolveNodeExecEligibilityAsync({
    cfg: resolved.cfg,
    agentId: resolved.agentId,
  });
  return buildWorkspaceSkillStatus(resolved.workspaceDir, {
    ...(selections?.length
      ? {
          entries: [
            ...loadWorkspaceSkills(resolved.workspaceDir, {
              config: resolved.cfg,
              agentId: resolved.agentId,
              agentSkillFilter: "ignore",
            }),
            ...loadSkillLibrarySelection(selections),
          ],
        }
      : {}),
    config: resolved.cfg,
    agentId: resolved.agentId,
    eligibility: {
      nodeSkills,
      remote: getRemoteSkillEligibility({ advertiseExecNode: nodeSkills.canExec }),
    },
  });
}

/** Gateway request handlers for skill status, catalogs, installs, updates, Workshop, and Skill Forge. */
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
  ...skillsLibraryHandlers,
  ...skillsUploadHandlers,
  // Upstream Workshop RPCs (list/changes/read/archive/restore) and guidance stubs for the
  // retired skills.proposals.* / skills.curator.* methods; fork skills.forge.* stays below.
  ...skillsWorkshopHandlers,
  ...skillsRetiredHandlers,
  "skills.status": async ({ params, respond, context, client }) => {
    if (!assertValidParams(params, validateSkillsStatusParams, "skills.status", respond)) {
      return;
    }
    const resolved = resolveSkillsAgentWorkspace(params, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    const target = params.sessionKey
      ? await resolveSessionSharingTargetAsync({
          cfg: resolved.cfg,
          sessionKey: params.sessionKey,
          agentId: resolved.agentId,
        })
      : undefined;
    if (params.sessionKey && !target) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "Session not found."));
      return;
    }
    if (target) {
      const denied = authorizeSessionSharingTarget({ cfg: resolved.cfg, client, target });
      if (denied) {
        respond(false, undefined, denied);
        return;
      }
    }
    ensureSkillsWatcher({
      workspaceDir: resolved.workspaceDir,
      config: resolved.cfg,
      agentId: resolved.agentId,
    });
    const report = await buildRemoteAwareWorkspaceSkillStatus(
      resolved,
      target?.entry.skillLibrarySelections,
    );
    respond(true, report, undefined);
  },
  "skills.securityVerdicts": async ({ params, respond, context }) => {
    if (
      !assertValidParams(
        params,
        validateSkillsSecurityVerdictsParams,
        "skills.securityVerdicts",
        respond,
      )
    ) {
      return;
    }
    const resolved = resolveSkillsAgentWorkspace(params, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    try {
      const report = await buildRemoteAwareWorkspaceSkillStatus(resolved);
      const targets = collectClawHubVerdictTargets(report);
      if (targets.length === 0) {
        respond(true, { schema: "openclaw.skills.security-verdicts.v1", items: [] }, undefined);
        return;
      }
      const items = await fetchOpenClawSkillSecurityVerdicts(targets);
      respond(true, { schema: "openclaw.skills.security-verdicts.v1", items }, undefined);
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(err)));
    }
  },
  "skills.skillCard": ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsSkillCardParams, "skills.skillCard", respond)) {
      return;
    }
    const resolved = resolveSkillsAgentWorkspace(params, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    const report = buildWorkspaceSkillStatus(resolved.workspaceDir, {
      config: resolved.cfg,
      agentId: resolved.agentId,
    });
    const skill = report.skills.find((candidate) => candidate.skillKey === params.skillKey);
    if (!skill?.skillCard) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `skill card not found for ${params.skillKey}`),
      );
      return;
    }
    const content = readLocalSkillCardContentSync(skill.baseDir);
    if (content === undefined) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, `skill card not readable for ${params.skillKey}`),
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
      // Node inventories include missing requirements, not only locally usable skills.
      const { entries } = await prepareWorkspaceSkillEntries(
        resolveAgentWorkspaceDir(cfg, agentId),
        {
          config: cfg,
          agentId,
          agentSkillFilter: "ignore",
        },
      );
      for (const bin of collectSkillBins(entries)) {
        bins.add(bin);
      }
    }
    respond(true, { bins: [...bins].toSorted() }, undefined);
  },
  "skills.search": async ({ params, respond }) => {
    if (!assertValidParams(params, validateSkillsSearchParams, "skills.search", respond)) {
      return;
    }
    try {
      const results = await searchSkillsFromClawHub({
        query: params.query,
        limit: params.limit,
      });
      registerClawHubCatalogIconUrls(results.map((result) => result.icon ?? undefined));
      respond(true, { results }, undefined);
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(err)));
    }
  },
  "skills.detail": async ({ params, respond }) => {
    if (!assertValidParams(params, validateSkillsDetailParams, "skills.detail", respond)) {
      return;
    }
    try {
      // Same reference grammar as skills.install, so a client cannot review one publisher's
      // card and then install another's.
      const requested = parseRequestedClawHubSkillRef(params.slug);
      if (requested.requestedReference) {
        // ClawHub has no source-qualified read endpoint, so reading this by bare slug would
        // show a same-slug registry skill while install resolves the external artifact.
        // Refusing keeps review and install on one identity until that contract exists.
        respond(
          false,
          undefined,
          errorShape(
            ErrorCodes.INVALID_REQUEST,
            `ClawHub cannot return details for ${requested.requestedReference}; external skill sources are install-only. Install it directly, or run "openclaw skills install ${requested.requestedReference}".`,
          ),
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
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, formatErrorMessage(err)));
    }
  },
  "skills.install": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsInstallParams, "skills.install", respond)) {
      return;
    }
    const p: SkillsInstallParams = params;
    const resolved = resolveSkillsAgentWorkspace(params, context);
    if (!resolved.ok) {
      respond(false, undefined, resolved.error);
      return;
    }
    const cfg = resolved.cfg;
    const workspaceDirRaw = resolved.workspaceDir;
    // Skill installs are intentionally routed by source; each source owns its
    // validation, provenance checks, and result payload shape.
    if ("source" in p && p.source === "clawhub") {
      const result = await installClawHubSkillDeduped({
        workspaceDir: workspaceDirRaw,
        slug: p.slug,
        version: p.version,
        force: Boolean(p.force),
        logger: context.logGateway,
        config: cfg,
      });
      const errorDetails = result.ok ? undefined : buildClawHubTrustErrorDetails(result);
      respond(
        result.ok,
        result.ok
          ? {
              ok: true,
              message: `Installed ${result.slug}@${result.version}`,
              stdout: "",
              stderr: "",
              code: 0,
              slug: result.slug,
              version: result.version,
              targetDir: result.targetDir,
              ...(result.warning ? { warning: result.warning } : {}),
            }
          : result,
        result.ok
          ? undefined
          : errorShape(
              ErrorCodes.UNAVAILABLE,
              result.error,
              errorDetails ? { details: errorDetails } : undefined,
            ),
      );
      return;
    }
    if ("source" in p && p.source === "upload") {
      const result = await installUploadedSkillArchive({
        uploadId: p.uploadId,
        slug: p.slug,
        force: Boolean(p.force),
        sha256: p.sha256,
        timeoutMs: p.timeoutMs,
        workspaceDir: workspaceDirRaw,
        config: cfg,
        log: context.logGateway,
      });
      const errorCode =
        !result.ok && result.errorKind === "invalid-request"
          ? ErrorCodes.INVALID_REQUEST
          : ErrorCodes.UNAVAILABLE;
      const responseResult = result.ok
        ? result
        : {
            ok: false,
            error: result.error,
            errorCode,
          };
      respond(
        result.ok,
        responseResult,
        result.ok ? undefined : errorShape(errorCode, result.error),
      );
      return;
    }
    const result = await installSkill({
      workspaceDir: workspaceDirRaw,
      skillName: p.name,
      installId: p.installId,
      timeoutMs: p.timeoutMs,
      config: cfg,
    });
    respond(
      result.ok,
      result,
      result.ok ? undefined : errorShape(ErrorCodes.UNAVAILABLE, result.message),
    );
  },
  "skills.update": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateSkillsUpdateParams, "skills.update", respond)) {
      return;
    }
    const p: SkillsUpdateParams = params;
    if ("source" in p) {
      if (!p.slug && !p.all) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, 'clawhub skills.update requires "slug" or "all"'),
        );
        return;
      }
      if (p.slug && p.all) {
        respond(
          false,
          undefined,
          errorShape(
            ErrorCodes.INVALID_REQUEST,
            'clawhub skills.update accepts either "slug" or "all", not both',
          ),
        );
        return;
      }
      const resolved = resolveSkillsAgentWorkspace(params, context);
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
    const updated = await updateSkillConfigEntry(p);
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
