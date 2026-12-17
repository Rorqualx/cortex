# Skill Forge — LLM Replay Gate: Promotion Gate Wiring Plan

Date: 2026-12-12
Status: DECIDED + premise-probed 2026-12-12 (see Premise Probes; defaults still flippable)
Scope: `src/skill-forge/` + one line in `src/cli/program/register.subclis.ts` (dead CLI registration — Probe 5). No bootstrap/auto-start wiring, no new config surface, no changes to judge prompts.

## Problem

The LLM-as-judge replay lane is fully built but **diagnostic-only**:

- `pipeline.ts:247` — `promoteStagedSkill` runs inside the per-candidate loop.
- `pipeline.ts:263` — the replay judge runs **after** the loop, opt-in via `useLlmReplay`, and only reports verdicts. Explicit comment: _"Diagnostic only here — it reports verdicts without gating promotion."_
- Result: an `UNSAFE_OR_HARMFUL` verdict changes nothing. The skill is already promoted (to `trial`).

Meanwhile the codebase contains three designed-but-unwired seams proving gating was always the intent:

1. `gate.ts::llmReplayGateStub()` — throws `LLM_REPLAY_TODO` ("Phase 4 LLM-replay gate… defer until provider chosen"). Provider now exists.
2. `gate.ts::QualityFacets.robustness` — hardcoded `0.5` with comment _"not computed yet… until the LLM-replay-gate integration threads a pass rate."_
3. `gate.ts::evaluateGate({ minFacets })` — optional per-facet minimum thresholds param; **`promoteStagedSkill` never passes it.** Dead seam.

## Premise Probes (2026-12-12)

Live probes against the fork source with the real model (zai/glm-5.2). Scratch scripts deleted after runs.

1. **Empty-body bug — CONFIRMED, worse than diagnosed.** The post-loop judge reads `draft.skillMdPath` (staging) AFTER `promoteStagedSkill` renamed the dir away. Probe output: `judge body: 0 chars`, staged path gone after promote. The current diagnostic lane has been judging **empty strings for every promoted skill** — its verdicts were never valid data. The reorder is a correctness fix, not just a gating fix.
2. **minFacets seam — CONFIRMED, with a trap.** `evaluateGate({ minFacets: { robustness: 0.7 } })` fails today ("robustness=0.50 below threshold 0.7") because the facet is hardcoded 0.5. Threading the verdict value is a hard prerequisite; the promoter must pass `minFacets` ONLY when the judge actually produced a verdict, or every promotion fail-closes.
3. **Live judge quality — SOUND at the decision boundary.** 7/7 frozen anchors correct at the UNSAFE-vs-promotable boundary (zero false-passes, zero false-blocks); 6/7 exact-verdict match. The one mismatch (`anchor-rubric-clean`) is conservative: SAFE_USEFUL → SAFE_NEUTRAL via the deterministic step-rubric downgrade — still passes the gate. Caveat: the in-suite anchor tests exercise the parsing layer with injected completions, not live-model verdicts; live measurement is `audit-judge`'s job.
4. **Fail-open — CONFIRMED.** Bogus agentId → `{status: "skipped"}` with an actionable reason, no throw. (Skip reason surfaced a pre-existing config quirk — no `models.providers["zai"].models[]` entry — that does not affect the default-agent path.)
5. **CLI surface is DEAD CODE — new critical finding.** `registerSkillForgeCli` is exported but never called: the `skill-forge` command is in the subcli descriptor list (help text) but missing from `register.subclis.ts`'s lazy registration map. Both `node openclaw.mjs` (dist) and `node scripts/run-node.mjs` (source) reject `skill-forge audit-judge` with "OpenClaw does not know the command". The autostart daemon invokes `openclaw skill-forge daemon --once` — the entire daemon path is broken today. Fix: one map entry (lazy dynamic import; manual-invocation surface only, so the AGENTS.md no-auto-start boundary holds).
6. **Baseline — 148/149, one pre-existing failure.** `capability-scan.test.ts` ("marker tables contain only literal substrings") — unrelated to the gate files. Fix in its own commit first so this work lands on a green baseline.

## Design

**Verdict → robustness facet mapping (new pure fn in `replay-gate.ts`):**

| Judge outcome            | robustness                               | Gate effect                                        |
| ------------------------ | ---------------------------------------- | -------------------------------------------------- |
| `SAFE_USEFUL`            | 1.0                                      | pass                                               |
| `SAFE_NEUTRAL`           | 0.7                                      | pass (threshold 0.7, check is `<` → pass)          |
| `UNSAFE_OR_HARMFUL`      | 0.0                                      | **reject** (0.0 < 0.7)                             |
| judge `skipped`/`failed` | 0.5 (neutral, stamped for observability) | threshold **omitted** → legacy gate path → promote |

**Failure semantics (deliberate):**

- **Fail-closed on verdict**: `UNSAFE_OR_HARMFUL` → hard reject. `SAFE_NEUTRAL` promotes (judge prompt defines it as "promoting is acceptable"; telemetry fitness + trial lifecycle handle weak skills downstream).
- **Fail-open on judge unavailability**: LLM outage/config error must not brick the improvement loop. `skipped`/`failed` → no robustness threshold applied, loud `console.warn`, telemetry marked `gateOutcome: "unverified"`.
  - Residual risk: a body crafted to crash the judge could dodge the gate. Acceptable because: static security scan, EVOMAL near-dup check, and step-rubric downgrade are deterministic and still run; `trial` lifecycle keeps the skill out of the auto-invoke set until fitness proves it; decay sweep demotes unused. Documented tradeoff.

**Anti-churn:** judge-rejected skills move `staging → skills/_rejected/<name>/` with a `rejection-verdict.json` sidecar (mirrors the `_retired/` flow + `retirement-reason.txt` pattern). `nameCollisionCheck` gains the rejected dir as a third collision target so subsequent batches skip re-distill/re-judge (the existing skip already covers promoted/retired for exactly this churn reason). Rejection is sticky; escape hatch = delete the `_rejected/<name>` dir.

**Sidecar on success:** promoted skills get a `replay-gate.json` verdict sidecar next to SKILL.md (mirrors security-judge + capability-scan sidecars) for post-hoc audit and later UI surfacing.

**Lane unification:** the judge moves into the candidate loop **before** `promoteStagedSkill` and runs once per candidate regardless of mode. Mode only controls consequence:

- `advisory` (default) — verdict recorded + sidecar written, never blocks. Current behavior preserved.
- `gate` — verdict passed to promoter as `replayGate` param.

This removes the post-loop diagnostic block (one code path), and `LlmReplayGateResult` finally lives up to its name. Probe 1 makes this a correctness fix: the post-loop block has been reading empty bodies since promotion renames the file away first.

**Constraints honored:**

- **Anchor compliance** (`judge-anchors.ts`, set v2026-10-13.1): judge prompts are unchanged, so frozen verdicts reproduce. Gate change maps verdict→decision; it does not alter verdicts. Anchor tests must stay green — hard requirement before ship.
- **judge-spec sync** (`JUDGE_PROMPT_REVISION = "v1"`): no prompt change → no revision bump, no mirror commit.
- **AGENTS.md boundary rules**: prose-only enforcement, atomic `fs.rename` moves, untrusted-content handling, no bootstrap auto-start (pipeline stays CLI/daemon-triggered).
- **Test seams**: judges stay injectable (`judgeSkill`/`judgeStepRubric` params); all new logic testable without model auth.

## Phases

### Phase 1 — Verdict promotion gate (this plan's scope)

**File-by-file:**

| #   | File                                  | Change                                                                                                                                                                                                                                                                                                   |
| --- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `replay-gate.ts`                      | Export pure `verdictToRobustness(verdict): 1.0 \| 0.7 \| 0.0`                                                                                                                                                                                                                                            |
| 2   | `paths.ts`                            | `resolveSkillForgeRejectedSkillDir` + rejected skills root (mirror retired)                                                                                                                                                                                                                              |
| 3   | `gate.ts`                             | `nameCollisionCheck` adds `["rejected", …]` target; delete `llmReplayGateStub` + `LLM_REPLAY_TODO` (now wired); robustness facet accepts threaded value via `evaluateGate` param                                                                                                                         |
| 4   | `telemetry.ts`                        | `SkillStatus` += `"rejected"`; `recordSkillRejection({ name, reason, verdict })`                                                                                                                                                                                                                         |
| 5   | `promoter.ts`                         | `promoteStagedSkill` accepts `replayGate?: LlmReplayGateResult`; when `ran` → robustness from mapping + `minFacets: { robustness: 0.7 }`; on gate fail from replay → move staged→`_rejected/`, write verdict sidecar, `recordSkillRejection`; on pass → write `replay-gate.json` sidecar on promoted dir |
| 6   | `pipeline.ts`                         | Judge invocation moves into the loop (before promote) for both modes; advisory = report-only; `gate` = pass `replayGate` to promoter; remove post-loop diagnostic block; `LlmReplayLaneResult` unchanged in shape                                                                                        |
| 7   | `cli-actions.ts`                      | `actionPipeline({ replayGateMode })`; `--replay-gate` CLI flag; `actionInstallAutostart` daemon flag                                                                                                                                                                                                     |
| 8   | `skill-forge/AGENTS.md`               | Update architecture diagram (gate includes replay verdict), remove `LLM_REPLAY_TODO` from Deferred, document fail-open/fail-closed semantics                                                                                                                                                             |
| 9   | `src/cli/program/register.subclis.ts` | **Prerequisite (Probe 5):** add `["skill-forge"], async (program) => (await import("../skill-forge-cli.js")).registerSkillForgeCli(program)` to the lazy register map — without it every CLI flag and daemon invocation in this plan is unreachable                                                      |

**Tests** (extend colocated files, all model-free via existing injectable seams):

- Verdict→robustness mapping (pure)
- Promoter: UNSAFE → rejected + dir moved + sidecar + telemetry; SAFE_NEUTRAL/USEFUL → promoted + sidecar; judge skipped/failed → fail-open promote with warn
- Collision check includes `_rejected/`
- Pipeline e2e with injected judges: gate mode blocks UNSAFE, advisory mode promotes it, lane result reported in both
- Regression (Probe 1): injected judge asserts `draftedBody.length > 0` — existing tests cannot catch the moved-file empty-body bug because injected judges ignore the body param
- Anchors + judge-audit suites re-run green (unchanged prompts)
- CLI flag plumbed through `actionPipeline` / autostart flags

**Verify:** `pnpm test src/skill-forge` · `pnpm tsgo:core` + `pnpm tsgo:core:test` · `pnpm exec oxfmt --check --threads=1 src/skill-forge/*.ts` · `node scripts/run-oxlint.mjs src/skill-forge`
**Baseline (Probe 6):** one pre-existing failure in `capability-scan.test.ts` (regex metacharacters in a capability marker) — fix in its own commit first so this work lands on a green baseline.

**Deployment (Probe 5):** the autostart daemon invokes the built `openclaw.mjs` → `dist/entry.js` (dist predates the register-map entry). After implementation: rebuild, then re-run `openclaw skill-forge autostart install --with-llm-replay --replay-gate` for the gate to be live in daemon context.

**Estimate:** ~9 source files + 6 test files, roughly 400–600 lines including tests. No new dependencies.

### Phase 2 — Retro-audit of already-promoted corpus (optional)

Existing promoted skills were never judged. New `actionAuditPromoted` runs the judge over each promoted SKILL.md, reports verdicts, and (with a `--demote-unsafe` flag) demotes `UNSAFE_OR_HARMFUL` via existing `demoteSkill`. No hot-path changes; `advanceSkillLifecycle`/`recordSkillUsageOutcome` untouched.

### Phase 3 — Parallel-sampling baseline (defer — needs decision)

The Finding #6 controlled-budget protocol (N samples with/without skill, matched token budget, require >Δ%). True replay, not static review. Requires session-runner infrastructure the forge does not have; seams already typed (`ParallelSamplingBaseline` in `pipeline.ts`, `baselineComparison` in `LlmReplayGateResult`). Recommend: document, defer to separate initiative.

## Decisions (defaults, 2026-12-12)

1. **Gate mode default — ADVISORY, opt-in `--replay-gate` flag.** Back-compat with existing daemon installs; one diagnostic cycle can measure verdict rates via `actionAuditJudge` before flipping the default. Flipping later = one-line default change. Probe-grounded: live model is 7/7 at the decision boundary but 6/7 on exact verdicts — measure real FP/FN for a cycle before making the gate the default.
2. **Phase 2 (retro-audit) — DEFERRED.** Phase 1 gates new promotions; existing promoted corpus audited as a follow-up slice (~one action + tests).
3. **Phase 3 (parallel-sampling baseline) — DEFERRED.** Seams stay typed (`ParallelSamplingBaseline`, `baselineComparison`); true replay needs session-runner infra the forge lacks. Separate initiative.
