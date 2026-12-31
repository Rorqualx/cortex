import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  INDUCTION_MAX_PROPOSALS_PER_SKILL,
  INDUCTION_RECURRENCE_CONTEXTS,
  INDUCTION_WINDOW_SIZE,
  aggregateEvidence,
  buildProposal,
  evaluateTriggers,
  recurrenceBudgetDecision,
  runInductionSweep,
} from "./induction-controller.js";
import type { SkillUsageRecord } from "./telemetry.js";

const TELEMETRY_DIR_PARTS = ["skill-forge", "telemetry"];
const CANDIDATES_DIR_PARTS = ["skill-forge", "candidates"];

/** Fixed-clock usage record; `outcome` absent = unstamped invoke-time record. */
function rec(outcome?: "correct" | "wrong" | "missed", contextKey?: string): SkillUsageRecord {
  return {
    at: "2026-01-01T00:00:00.000Z",
    ...(outcome ? { invocationOutcome: outcome } : {}),
    ...(contextKey ? { contextKey } : {}),
  };
}

/** Minimal telemetry entry fixture written as raw JSON (listTelemetryEntries
 *  is readdir + JSON.parse tolerant). */
async function writeTelemetryFixture(
  stateDir: string,
  name: string,
  usageLog: SkillUsageRecord[],
): Promise<void> {
  const telemetryDir = path.join(stateDir, ...TELEMETRY_DIR_PARTS);
  await fsp.mkdir(telemetryDir, { recursive: true });
  // The entry `name` lives in the JSON content (listTelemetryEntries reads
  // content, not file names) — hostile names get a safe FILE name but keep
  // their real name in the payload.
  const fileName = `${name.replaceAll(/[^A-Za-z0-9_-]/g, "_")}.json`;
  await fsp.writeFile(
    path.join(telemetryDir, fileName),
    `${JSON.stringify(
      {
        name,
        status: "promoted",
        createdAt: "2026-01-01T00:00:00.000Z",
        usageCount: usageLog.length,
        usageLog,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function telemetryEntryFixture(name: string, usageLog: SkillUsageRecord[]) {
  return {
    name,
    status: "promoted" as const,
    createdAt: "2026-01-01T00:00:00.000Z",
    usageCount: usageLog.length,
    usageLog,
  };
}

describe("skill-forge induction controller", () => {
  let stateDir: string;
  const env = (): NodeJS.ProcessEnv => ({
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_TEST_FAST: "1",
  });
  const candidatesDir = (): string => path.join(stateDir, ...CANDIDATES_DIR_PARTS);

  beforeEach(async () => {
    stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-ind-"));
  });

  afterEach(async () => {
    await fsp.rm(stateDir, { recursive: true, force: true });
  });

  describe("evaluateTriggers", () => {
    it("fires consecutive-streak on trailing wrong,wrong", () => {
      const evidence = aggregateEvidence([
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      expect(evaluateTriggers(evidence)).toEqual(["consecutive-streak"]);
    });

    it("fires wrong-rate without trailing streak", () => {
      const evidence = aggregateEvidence([
        rec("wrong"),
        rec("wrong"),
        rec("wrong"),
        rec("missed"),
        rec("correct"),
        rec("correct"),
      ]);
      expect(evaluateTriggers(evidence)).toEqual(["wrong-rate"]);
    });

    it("fires both triggers together, in fixed order", () => {
      const evidence = aggregateEvidence([
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
        rec("wrong"),
        rec("wrong"),
        rec("wrong"),
      ]);
      expect(evaluateTriggers(evidence)).toEqual(["consecutive-streak", "wrong-rate"]);
    });

    it("no-noise law: thin evidence (4 stamped, trailing wrong,wrong) fires nothing", () => {
      const evidence = aggregateEvidence([
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      expect(evidence.stampedCount).toBe(4);
      expect(evaluateTriggers(evidence)).toEqual([]);
    });

    it("no-noise law: all-correct evidence fires nothing", () => {
      const evidence = aggregateEvidence([
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
      ]);
      expect(evaluateTriggers(evidence)).toEqual([]);
    });

    it("no-noise law: unstamped-only evidence has an empty window", () => {
      const evidence = aggregateEvidence([rec(), rec(), rec(), rec(), rec(), rec()]);
      expect(evidence).toEqual({
        windowSize: 0,
        stampedCount: 0,
        wrongCount: 0,
        missedCount: 0,
        correctCount: 0,
        consecutiveStreak: 0,
        wrongRate: 0,
        distinctFailureContexts: 0,
      });
      expect(evaluateTriggers(evidence)).toEqual([]);
    });
  });

  describe("aggregateEvidence", () => {
    it("counts streak and rate on a hand-computed fixture", () => {
      const evidence = aggregateEvidence([
        rec("wrong"),
        rec("wrong"),
        rec("wrong"),
        rec("missed"),
        rec("correct"),
        rec("correct"),
      ]);
      expect(evidence).toEqual({
        windowSize: 6,
        stampedCount: 6,
        wrongCount: 3,
        missedCount: 1,
        correctCount: 2,
        consecutiveStreak: 0,
        wrongRate: 4 / 6,
        distinctFailureContexts: 4,
      });
      expect(Math.abs(evidence.wrongRate - 0.6667)).toBeLessThan(1e-3);
    });

    it(`windows to the last ${INDUCTION_WINDOW_SIZE} stamped records`, () => {
      const usageLog: SkillUsageRecord[] = [];
      for (let i = 0; i < INDUCTION_WINDOW_SIZE + 5; i++) {
        usageLog.push(rec("correct"));
      }
      usageLog.push(rec("wrong")); // 26th record: the only one inside the window
      const evidence = aggregateEvidence(usageLog);
      expect(evidence.stampedCount).toBe(INDUCTION_WINDOW_SIZE + 6);
      expect(evidence.windowSize).toBe(INDUCTION_WINDOW_SIZE);
      expect(evidence.wrongCount).toBe(1);
      expect(evidence.correctCount).toBe(INDUCTION_WINDOW_SIZE - 1);
      expect(evidence.consecutiveStreak).toBe(1);
      expect(evidence.wrongRate).toBe(1 / INDUCTION_WINDOW_SIZE);
    });
  });

  describe("recurrence (QW-3, arXiv:2612.48676)", () => {
    it("counts distinct contexts among failing records only", () => {
      const sameContext = aggregateEvidence([
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong", "sess-1"),
        rec("wrong", "sess-1"),
      ]);
      expect(sameContext.distinctFailureContexts).toBe(1);
      const acrossContexts = aggregateEvidence([
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong", "sess-1"),
        rec("wrong", "sess-2"),
      ]);
      expect(acrossContexts.distinctFailureContexts).toBe(2);
      // Correct invocations never contribute contexts.
      const clean = aggregateEvidence([rec("correct", "sess-1"), rec("correct", "sess-2")]);
      expect(clean.distinctFailureContexts).toBe(0);
    });

    it("treats unkeyed (legacy) failures as each their own context", () => {
      const legacy = aggregateEvidence([
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      expect(legacy.distinctFailureContexts).toBe(2);
    });

    it("stamps the recurring verdict on proposals via the threshold", () => {
      const singleLog = [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong", "sess-1"),
        rec("wrong", "sess-1"),
      ];
      const single = buildProposal(
        telemetryEntryFixture("single", singleLog),
        aggregateEvidence(singleLog),
        ["consecutive-streak"],
      );
      expect(single.recurring).toBe(false);
      const multiLog = [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong", "sess-1"),
        rec("wrong", "sess-2"),
      ];
      const multi = buildProposal(
        telemetryEntryFixture("multi", multiLog),
        aggregateEvidence(multiLog),
        ["consecutive-streak"],
      );
      expect(multi.recurring).toBe(true);
    });

    it("recurrenceBudgetDecision defers editor-LLM spend only on proven single-context streaks", () => {
      expect(recurrenceBudgetDecision({ distinctFailureContexts: 1 })).toEqual({
        spendEditorLlm: false,
        reason: "single-context-failure-streak",
      });
      expect(
        recurrenceBudgetDecision({ distinctFailureContexts: INDUCTION_RECURRENCE_CONTEXTS }),
      ).toEqual({ spendEditorLlm: true, reason: "recurring-failure-contexts" });
      // Legacy unkeyed data fails open toward spending.
      expect(recurrenceBudgetDecision({ distinctFailureContexts: 5 }).spendEditorLlm).toBe(true);
    });

    it("sweep report carries the recurring flag (single-context streak defers)", async () => {
      await writeTelemetryFixture(stateDir, "confined", [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong", "sess-1"),
        rec("wrong", "sess-1"),
      ]);
      const report = await runInductionSweep({ env: env() });
      expect(report.proposalsEmitted).toBe(1);
      expect(report.proposals[0]?.recurring).toBe(false);
      const raw = await fsp.readFile(path.join(candidatesDir(), report.proposals[0]!.file), "utf8");
      const proposal = JSON.parse(raw) as Record<string, unknown>;
      expect(proposal.recurring).toBe(false);
      expect((proposal.evidence as Record<string, number>).distinctFailureContexts).toBe(1);
    });
  });

  describe("runInductionSweep", () => {
    it("emits exactly one proposal for an armed skill, with the exact evidence", async () => {
      await writeTelemetryFixture(stateDir, "streaky", [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      const report = await runInductionSweep({ env: env() });
      expect(report.scanned).toBe(1);
      expect(report.proposalsEmitted).toBe(1);
      const files = await fsp.readdir(candidatesDir());
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^induction-streaky-[0-9a-f]{8}\.json$/);
      const raw = await fsp.readFile(path.join(candidatesDir(), files[0]!), "utf8");
      const proposal = JSON.parse(raw) as Record<string, unknown>;
      expect(proposal.schema).toBe("openclaw.skill-forge.induction-proposal.v1");
      expect(proposal.lane).toBe("induction");
      expect(proposal.skillName).toBe("streaky");
      expect(proposal.status).toBe("promoted");
      expect(proposal.suggestedAction).toBe("induce-refinement");
      // QW-3: unkeyed failures each count as their own context, so this
      // two-failure streak reads as recurring.
      expect(proposal.recurring).toBe(true);
      expect(proposal.triggers).toEqual(["consecutive-streak"]);
      expect(proposal.evidence).toEqual({
        windowSize: 6,
        stampedCount: 6,
        wrongCount: 2,
        missedCount: 0,
        correctCount: 4,
        consecutiveStreak: 2,
        wrongRate: 2 / 6,
        distinctFailureContexts: 2,
      });
      expect(typeof proposal.candidateId).toBe("string");
      expect(typeof proposal.rationale).toBe("string");
      expect(report.proposals).toEqual([
        { skillName: "streaky", triggers: ["consecutive-streak"], recurring: true, file: files[0] },
      ]);
    });

    it("idempotency law: re-run over unchanged state emits nothing and keeps files byte-identical", async () => {
      await writeTelemetryFixture(stateDir, "streaky", [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      const first = await runInductionSweep({ env: env() });
      expect(first.proposalsEmitted).toBe(1);
      const before = await fsp.readFile(
        path.join(candidatesDir(), first.proposals[0]!.file),
        "utf8",
      );
      const second = await runInductionSweep({ env: env() });
      expect(second.scanned).toBe(1);
      expect(second.proposalsEmitted).toBe(0);
      expect(second.proposals).toEqual([]);
      const after = await fsp.readFile(
        path.join(candidatesDir(), first.proposals[0]!.file),
        "utf8",
      );
      expect(after).toBe(before);
    });

    it(`cap law: a skill already holding ${INDUCTION_MAX_PROPOSALS_PER_SKILL} proposals emits nothing`, async () => {
      await writeTelemetryFixture(stateDir, "streaky", [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      await fsp.mkdir(candidatesDir(), { recursive: true });
      for (const suffix of ["00000001", "00000002", "00000003"]) {
        await fsp.writeFile(
          path.join(candidatesDir(), `induction-streaky-${suffix}.json`),
          "{}\n",
          "utf8",
        );
      }
      const report = await runInductionSweep({ env: env() });
      expect(report.scanned).toBe(1);
      expect(report.proposalsEmitted).toBe(0);
      const files = await fsp.readdir(candidatesDir());
      expect(files.sort()).toEqual([
        "induction-streaky-00000001.json",
        "induction-streaky-00000002.json",
        "induction-streaky-00000003.json",
      ]);
    });

    it("determinism law: identical fresh state dirs produce byte-identical proposal files", async () => {
      const usageLog = [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ];
      const dirA = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-det-a-"));
      const dirB = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-det-b-"));
      try {
        for (const dir of [dirA, dirB]) {
          const telemetryDir = path.join(dir, ...TELEMETRY_DIR_PARTS);
          await fsp.mkdir(telemetryDir, { recursive: true });
          await fsp.writeFile(
            path.join(telemetryDir, "streaky.json"),
            `${JSON.stringify(telemetryEntryFixture("streaky", usageLog), null, 2)}\n`,
            "utf8",
          );
        }
        const envFor = (dir: string): NodeJS.ProcessEnv => ({
          OPENCLAW_STATE_DIR: dir,
          OPENCLAW_TEST_FAST: "1",
        });
        const reportA = await runInductionSweep({ env: envFor(dirA) });
        const reportB = await runInductionSweep({ env: envFor(dirB) });
        expect(reportA.proposalsEmitted).toBe(1);
        expect(reportB.proposals[0]!.file).toBe(reportA.proposals[0]!.file);
        const bytesA = await fsp.readFile(
          path.join(dirA, ...CANDIDATES_DIR_PARTS, reportA.proposals[0]!.file),
        );
        const bytesB = await fsp.readFile(
          path.join(dirB, ...CANDIDATES_DIR_PARTS, reportB.proposals[0]!.file),
        );
        expect(bytesB.equals(bytesA)).toBe(true);
      } finally {
        await fsp.rm(dirA, { recursive: true, force: true });
        await fsp.rm(dirB, { recursive: true, force: true });
      }
    });

    it("OFF-identity law: no sweep call leaves no candidates dir; an empty sweep creates none", async () => {
      await fsp.mkdir(path.join(stateDir, ...TELEMETRY_DIR_PARTS), { recursive: true });
      await expect(fsp.stat(candidatesDir())).rejects.toThrow();
      const report = await runInductionSweep({
        env: env(),
        readTelemetry: async () => [],
      });
      expect(report).toEqual({ scanned: 0, proposalsEmitted: 0, proposals: [] });
      await expect(fsp.stat(candidatesDir())).rejects.toThrow();
    });

    it("clean and thin skills emit nothing", async () => {
      await writeTelemetryFixture(stateDir, "clean", [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
      ]);
      await writeTelemetryFixture(stateDir, "thin", [
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      const report = await runInductionSweep({ env: env() });
      expect(report.scanned).toBe(2);
      expect(report.proposalsEmitted).toBe(0);
      await expect(fsp.stat(candidatesDir())).rejects.toThrow();
    });

    it("injection seam: the readTelemetry stub is honored", async () => {
      const entry = telemetryEntryFixture("stubbed", [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      const report = await runInductionSweep({
        env: env(),
        readTelemetry: async () => [entry],
      });
      expect(report.scanned).toBe(1);
      expect(report.proposalsEmitted).toBe(1);
      expect(report.proposals[0]!.skillName).toBe("stubbed");
    });

    it("sanitizes hostile skill names into safe candidate file names", async () => {
      await writeTelemetryFixture(stateDir, "git/status tool!", [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      await writeTelemetryFixture(stateDir, "///", [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      await writeTelemetryFixture(stateDir, `${"a".repeat(90)}!`, [
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("correct"),
        rec("wrong"),
        rec("wrong"),
      ]);
      const report = await runInductionSweep({ env: env() });
      expect(report.proposalsEmitted).toBe(3);
      const files = (await fsp.readdir(candidatesDir())).sort();
      expect(files[0]).toMatch(/^induction-a{80}-[0-9a-f]{8}\.json$/);
      expect(files[1]).toMatch(/^induction-git_status_tool_-[0-9a-f]{8}\.json$/);
      expect(files[2]).toMatch(/^induction-skill-[0-9a-f]{8}\.json$/);
    });
  });
});
