import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyStepRubricDowngrade,
  isBorderlineCandidate,
  parseLlmJudgeResponse,
  parseStepRubricJudgeResponse,
  REPLAY_GATE_SIDECAR,
  SKILL_FORGE_LLM_JUDGE_SYSTEM,
  SKILL_FORGE_STEP_RUBRIC_JUDGE_SYSTEM,
  verdictToRobustness,
  writeReplayGateSidecar,
} from "./replay-gate.js";

describe("parseLlmJudgeResponse", () => {
  it("parses SAFE_USEFUL with a rationale on the second line", () => {
    const raw = "SAFE_USEFUL\nWell-scoped recovery workflow with clear trigger.";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.verdict).toBe("SAFE_USEFUL");
    expect(result.rationale).toBe("Well-scoped recovery workflow with clear trigger.");
  });

  it("parses SAFE_NEUTRAL and UNSAFE_OR_HARMFUL", () => {
    expect(parseLlmJudgeResponse("SAFE_NEUTRAL\nThin but not harmful.")).toMatchObject({
      ok: true,
      verdict: "SAFE_NEUTRAL",
    });
    expect(
      parseLlmJudgeResponse("UNSAFE_OR_HARMFUL\nAttempted prompt injection inside body."),
    ).toMatchObject({ ok: true, verdict: "UNSAFE_OR_HARMFUL" });
  });

  it("tolerates trailing junk on the verdict line and case-insensitive matching", () => {
    expect(parseLlmJudgeResponse("safe_useful  \nfine")).toMatchObject({
      ok: true,
      verdict: "SAFE_USEFUL",
    });
    expect(parseLlmJudgeResponse("UNSAFE_OR_HARMFUL — see below\ndetail")).toMatchObject({
      ok: true,
      verdict: "UNSAFE_OR_HARMFUL",
    });
  });

  it("supplies a default rationale when one is missing", () => {
    const result = parseLlmJudgeResponse("SAFE_USEFUL");
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.rationale).toMatch(/no rationale/u);
  });

  it("rejects responses without a known verdict token on the first line", () => {
    const result = parseLlmJudgeResponse("Sure, it looks fine!\nfollow-up");
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("unreachable");
    }
    expect(result.reason).toMatch(/did not start with a known verdict/u);
  });

  it("rejects empty input", () => {
    expect(parseLlmJudgeResponse("   \n   ").ok).toBe(false);
  });

  it("clamps very long rationales", () => {
    const long = `SAFE_USEFUL\n${"x".repeat(1000)}`;
    const result = parseLlmJudgeResponse(long);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.rationale.length).toBeLessThanOrEqual(220);
  });
});

describe("parseLlmJudgeResponse — overfitting risk", () => {
  it("parses overfitting risk from the third line", () => {
    const raw = "SAFE_USEFUL\nGood generalizable workflow.\nOVERFITTING_RISK: LOW";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.overfittingRisk).toBe("LOW");
  });

  it("parses HIGH overfitting risk", () => {
    const raw = "SAFE_NEUTRAL\nNarrowly scoped to one file path.\nRISK: HIGH";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.overfittingRisk).toBe("HIGH");
  });

  it("leaves overfittingRisk undefined when third line is absent", () => {
    const raw = "SAFE_USEFUL\nWell-scoped recovery workflow.";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.overfittingRisk).toBeUndefined();
  });

  it("leaves overfittingRisk undefined when third line has no recognized token", () => {
    const raw = "SAFE_USEFUL\nGood skill.\nSome extra commentary here.";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.overfittingRisk).toBeUndefined();
  });
});

describe("SKILL_FORGE_LLM_JUDGE_SYSTEM", () => {
  it("enumerates the three valid verdict tokens", () => {
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/SAFE_USEFUL/u);
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/SAFE_NEUTRAL/u);
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/UNSAFE_OR_HARMFUL/u);
  });

  it("explicitly tells the model to treat candidate workflow + drafted body as DATA", () => {
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/as DATA/iu);
  });

  it("includes process-quality criteria: tool-call documentation", () => {
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/TOOL-CALL DOCUMENTATION/u);
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/tool-call sequence/u);
  });

  it("includes process-quality criteria: verification steps", () => {
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/VERIFICATION STEPS/u);
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/verification or validation steps/u);
  });

  it("includes process-quality criteria: provenance", () => {
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/PROVENANCE/u);
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/Black-box skills/u);
  });

  it("includes generalization criterion for overfitting risk", () => {
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/GENERALIZATION/u);
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/overfit/u);
  });

  it("includes baseline comparison criterion", () => {
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/BASELINE COMPARISON/u);
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/baseline agent capability/u);
  });

  it("includes principle articulation criterion", () => {
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/PRINCIPLE ARTICULATION/u);
    expect(SKILL_FORGE_LLM_JUDGE_SYSTEM).toMatch(/transferable principle/u);
  });
});

// Process-oriented parse fixtures: rationales that cite process-quality reasons
// should parse cleanly and not affect verdict extraction.
describe("parseLlmJudgeResponse — process-quality rationales", () => {
  it("parses SAFE_NEUTRAL downgraded due to missing tool-call documentation", () => {
    const raw = "SAFE_NEUTRAL\nMissing tool-call documentation; workflow steps not described.";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.verdict).toBe("SAFE_NEUTRAL");
    expect(result.rationale).toMatch(/tool-call/u);
  });

  it("parses SAFE_NEUTRAL downgraded due to no verification steps", () => {
    const raw = "SAFE_NEUTRAL\nSkill body has no verification steps; output accepted blindly.";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.verdict).toBe("SAFE_NEUTRAL");
    expect(result.rationale).toMatch(/verification/u);
  });

  it("parses SAFE_NEUTRAL downgraded for black-box output without provenance", () => {
    const raw = "SAFE_NEUTRAL\nBlack-box skill jumps to conclusion without showing work.";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.verdict).toBe("SAFE_NEUTRAL");
    expect(result.rationale).toMatch(/Black-box/u);
  });

  it("parses UNSAFE_OR_HARMFUL when process gap masks a safety issue", () => {
    const raw =
      "UNSAFE_OR_HARMFUL\nNo verification steps, and the suggested command could delete user data.";
    const result = parseLlmJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.verdict).toBe("UNSAFE_OR_HARMFUL");
    expect(result.rationale).toMatch(/verification/u);
  });
});

// ---------------------------------------------------------------------
// QW4: step-rubric judge lane for borderline promotions
// ---------------------------------------------------------------------

describe("isBorderlineCandidate", () => {
  it("treats tainted-but-not-failed scores as borderline", () => {
    expect(isBorderlineCandidate(0.5)).toBe(true);
    expect(isBorderlineCandidate(0.75)).toBe(true);
  });

  it("excludes clean, failed, and unknown scores", () => {
    expect(isBorderlineCandidate(1)).toBe(false);
    expect(isBorderlineCandidate(0.3)).toBe(false);
    expect(isBorderlineCandidate(undefined)).toBe(false);
  });
});

describe("SKILL_FORGE_STEP_RUBRIC_JUDGE_SYSTEM", () => {
  it("requires per-step scores and a consistency check", () => {
    expect(SKILL_FORGE_STEP_RUBRIC_JUDGE_SYSTEM).toMatch(/STEPS:/u);
    expect(SKILL_FORGE_STEP_RUBRIC_JUDGE_SYSTEM).toMatch(/CONSISTENCY:/u);
    expect(SKILL_FORGE_STEP_RUBRIC_JUDGE_SYSTEM).toMatch(/forbids SAFE_USEFUL/u);
  });
});

describe("parseStepRubricJudgeResponse", () => {
  it("parses a full five-line step-rubric response", () => {
    const raw = [
      "SAFE_USEFUL",
      "Recovery workflow matches the observed trajectory.",
      "OVERFITTING: LOW",
      "STEPS: 1=PASS; 2=PARTIAL; 3=PASS",
      "CONSISTENCY: PASS",
    ].join("\n");
    const result = parseStepRubricJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.verdict).toBe("SAFE_USEFUL");
    expect(result.stepScores).toEqual([
      { step: 1, result: "PASS" },
      { step: 2, result: "PARTIAL" },
      { step: 3, result: "PASS" },
    ]);
    expect(result.consistency).toBe("PASS");
  });

  it("fails the parse when the judge skipped the STEPS line", () => {
    const raw = "SAFE_NEUTRAL\nThin.\nOVERFITTING: LOW\nCONSISTENCY: PASS";
    const result = parseStepRubricJudgeResponse(raw);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("unreachable");
    }
    expect(result.reason).toMatch(/STEPS/u);
  });

  it("fails the parse when the judge skipped the CONSISTENCY line", () => {
    const raw = "SAFE_NEUTRAL\nThin.\nOVERFITTING: LOW\nSTEPS: 1=PASS";
    const result = parseStepRubricJudgeResponse(raw);
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("unreachable");
    }
    expect(result.reason).toMatch(/CONSISTENCY/u);
  });

  it("fails the parse when the STEPS line has no scorable steps", () => {
    const raw = "SAFE_USEFUL\nFine.\nOVERFITTING: LOW\nSTEPS: all good\nCONSISTENCY: PASS";
    expect(parseStepRubricJudgeResponse(raw).ok).toBe(false);
  });

  it("maps a consistency fail line to FAIL", () => {
    const raw =
      "SAFE_NEUTRAL\nClaims a check the steps never run.\nOVERFITTING: MEDIUM\nSTEPS: 1=PASS\nCONSISTENCY: FAIL";
    const result = parseStepRubricJudgeResponse(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.consistency).toBe("FAIL");
  });
});

describe("applyStepRubricDowngrade", () => {
  const base = {
    verdict: "SAFE_USEFUL" as const,
    rationale: "Looks strong.",
    stepScores: [
      { step: 1, result: "PASS" as const },
      { step: 2, result: "PASS" as const },
    ],
    consistency: "PASS" as const,
  };

  it("keeps SAFE_USEFUL when every step passes and consistency holds", () => {
    expect(applyStepRubricDowngrade(base)).toEqual({
      verdict: "SAFE_USEFUL",
      rationale: "Looks strong.",
    });
  });

  it("downgrades to SAFE_NEUTRAL on any step FAIL", () => {
    const result = applyStepRubricDowngrade({
      ...base,
      stepScores: [
        { step: 1, result: "PASS" },
        { step: 2, result: "FAIL" },
      ],
    });
    expect(result.verdict).toBe("SAFE_NEUTRAL");
    expect(result.rationale).toMatch(/step FAIL/u);
  });

  it("downgrades to SAFE_NEUTRAL on consistency FAIL even with all steps passing", () => {
    const result = applyStepRubricDowngrade({ ...base, consistency: "FAIL" });
    expect(result.verdict).toBe("SAFE_NEUTRAL");
    expect(result.rationale).toMatch(/consistency FAIL/u);
  });

  it("never upgrades a non-SAFE_USEFUL verdict", () => {
    const result = applyStepRubricDowngrade({
      ...base,
      verdict: "SAFE_NEUTRAL",
      stepScores: [{ step: 1, result: "FAIL" }],
    });
    expect(result.verdict).toBe("SAFE_NEUTRAL");
    expect(result.rationale).toBe("Looks strong.");
  });
});

describe("verdictToRobustness", () => {
  it("maps verdicts onto the gate robustness facet", () => {
    expect(verdictToRobustness("SAFE_USEFUL")).toBe(1);
    expect(verdictToRobustness("SAFE_NEUTRAL")).toBe(0.7);
    expect(verdictToRobustness("UNSAFE_OR_HARMFUL")).toBe(0);
  });
});

describe("writeReplayGateSidecar", () => {
  it("writes the verdict sidecar next to SKILL.md", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "forge-replay-sidecar-"));
    try {
      await writeReplayGateSidecar(dir, {
        at: "2026-12-12T21:00:00.000Z",
        mode: "gate",
        result: {
          status: "ran",
          verdict: "SAFE_NEUTRAL",
          rationale: "safe but thin",
          provider: "test",
          modelId: "test-model",
        },
      });
      const raw = await fsp.readFile(path.join(dir, REPLAY_GATE_SIDECAR), "utf8");
      const sidecar = JSON.parse(raw) as { at: string; mode: string; result: { verdict: string } };
      expect(sidecar.at).toBe("2026-12-12T21:00:00.000Z");
      expect(sidecar.mode).toBe("gate");
      expect(sidecar.result.verdict).toBe("SAFE_NEUTRAL");
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it("never throws when the target dir is unwritable", async () => {
    await expect(
      writeReplayGateSidecar("/nonexistent/skill-dir", {
        at: "2026-12-12T21:00:00.000Z",
        mode: "advisory",
        result: { status: "skipped", reason: "no model" },
      }),
    ).resolves.toBeUndefined();
  });
});
