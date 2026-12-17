# Humpback ledger (fork catch-up experiment)

Branch `sandbox/humpback`, base upstream `376505129c0` (2026-12-16), fork tip merged `14e29b11cd4`.

## Round 1 — 2026-12-17 (stopped early: no rig slot)

### Stages

1. `humpback stage 1` — merge of 14e29b11cd4. Raw conflicts: 3,380 (3,103 UD + 277 UU).
2. `humpback stage 2` — pnpm-lock regenerated (`pnpm install --lockfile-only`), `pnpm install --frozen-lockfile --ignore-scripts` run (light booking).

Stage count: 2. Error trajectory: NOT MEASURED. No build-all/dts was run this round.

### Why no build

`rig book local --kind heavy` was refused: staticr-71 holds local heavy until 11:07, staticr-0c is booked after it until ~1:20pm.
My queued slot is `b-31d8b9` at 2:09pm (outside the 3h budget). `rig run` has no `--queue`; use `rig book ... --queue` then `rig wait <id>`.
The holders' pids are live, so nothing is STALE. `staticr-71` is not addressable via SendMessage. Did not build outside rig.
Next round: run `rig status` first. If b-31d8b9 (or an earlier slot) is available, build then; otherwise ask the driver for a rig grant.

### Stage 1 resolution policy (what was done)

- ui/: fork tree wholesale (git ls-files ui == fork tip's ui; 3,058 upstream-only ui/src files dropped).
- 8 fork-deleted non-ui tests: deletion honored. `src/gateway/server-methods/skills-status.ts` kept from upstream (upstream skills.ts imports it).
- 71 test/test-support/e2e conflicts: upstream version (incl. `test/non-isolated-runner.ts`, `test/vitest/vitest.shared.config.ts`, which carry fork delta — revisit if vitest config breaks). TEST DEBT: fork test changes in these files are lost.
- Source conflicts: resolved hunk-by-hunk with a 3-way comment-insensitive rule (theirs==base -> upstream; ours==base -> fork; else judgment). Most hunks were upstream's comment stripping.
- Upstream-wholesale: `extensions/zai/{index,provider-policy-api}.ts`, `src/config/sessions/types.ts`, `packages/agent-core/src/agent-loop.ts` (upstream has agent-loop-steering.ts), `src/plugin-sdk/agent-harness-runtime.ts`, docs/*, ChatViewModel.swift, `src/agents/sandbox/config.ts`.
- Fork delta ported onto upstream structure: `osSandbox` (sandbox/config.ts), agent-create `role`/`description`, cron-edit `skipMissedRuns`, redact.ts `scrubDynamicSecrets`.
- package.json: upstream + fork-only deps (@mistralai/mistralai, entities, highlight.js, qrcode, smol-toml, tar, lit stack, typescript-classic, ...), fork-only scripts, ui:* scripts, `memory-core-engine-runtime` export. `heartbeat-runtime` export NOT carried (upstream retired heartbeat glue).
- Generated (docs/.generated/config-baseline._, postgres-schema.generated/_): upstream; REGENERATE.
- scripts: control-ui scripts (check-control-ui-performance, control-ui-i18n(+catalog), ui.mts, restart-mac.sh) fork-side to match fork ui; build-all.mts upstream (still references `controlUiAssetsPrepared`; verify against fork ui build).

### Checks run (no build)

- esbuild syntax gate over all 1,397 non-ui files differing from upstream: clean (after fixing zai).
- Relative-import existence scan: no missing source modules (only test-support/bench noise).

### Known risks for the first build

- Fork-only symbols dropped by upstream-wholesale takes (sessions types: fork's `budgetWindow` on SessionGoal, `SessionRestartRecoveryState` imports; `SessionGoal & {budgetWindow}`) — expect TS2339/TS2305 clusters.
- Auto-merged "union" files from fork-port may still hold duplicate/legacy glue.
- Fork `ui/package.json` deps vs the regenerated lockfile (fork ui lit stack): verify `pnpm install --frozen-lockfile` stays green.
- Fork-config baseline (`fork-config-baseline.json`) will drift; regenerate after build.

### Next mechanical steps

1. Obtain heavy rig slot; run full build-all; cluster dts log by TS code+file.
2. Apply family policies (restore fork-only symbols; take upstream deletions).
3. Regenerate generated docs/schema, fork-config baseline.

## Round 2 — 2026-12-17 (stopped: no build slot inside the 3h budget)

### Stages

3. `humpback stage 3` (0f0013bc18b): `src/config/sessions/types.ts` was a hybrid, not a clean upstream take. Removed the duplicate `SessionGoal` import (it collided with the local `SessionGoal = PublicSessionGoal & { budgetWindow?: number }`, which upstream already has). Restored the `SessionRestartRecoveryState` and `MainRestartRecoveryState` imports and `SessionCompactionCheckpointReason`. The protocol schema has no `budgetWindow` at either tip, so the local intersection alias is the right place for it. esbuild syntax gate clean.

- `pnpm install --frozen-lockfile --ignore-scripts`: green, lockfile unchanged.

Stage count (cumulative): 3. Error trajectory: STILL NOT MEASURED. No build or dts was run, because no rig slot was available.

### Why no build

- `rig status`: local heavy is held by staticr-71 until 11:07, then staticr-0c until 1:20pm (exclusive windows at 11:41 and 12:50), then openclaw 1:22–2:07pm.
- My queued booking is `b-40228d`, heavy, 2:09–2:54pm, outside this round's budget. The old `b-31d8b9` is gone.
- No other rig has an openclaw workspace or a matching native `node_modules`. Moving the build would need a large copy, so I did not do it unasked.
- The decision was sent to the coordinator with options A (keep the 2:09 slot), B (earlier slot or grant) and C (light-booked tsgo core lane before 11:41). No card had arrived when this was written.

### Next mechanical steps

1. `rig wait b-40228d`, then `rig check local --kind heavy --session openclaw --require-booking`, then `node --import ./scripts/tsx.mjs scripts/build-all.mts` (use `--pid 0` on bookings).
2. Cluster the dts log by TS code and file. The playbook is in `~/.openclaw/workspace/memory/2026-12-13.md`.
3. Apply the family policies, running the esbuild gate per batch, one commit per stage.
4. Regenerate the generated docs and schema and `fork-config-baseline.json` once the build settles, then rebuild.

## Round 3 — 2026-12-17 (build-all GREEN, exit 0, dts = 0 errors)

Booking `b-40228d` went live early (10:38); released 10:55 after the build. Total build wall-clock 5m08s on the final run.

### Stages

4. `humpback stage 4` (d410f293db8): `scripts/build-all.mts` dropped stale `controlUiAssetsPrepared` arg (fork's step shape has no such param; ReferenceError at runSteps). `packages/agent-core/src/agent-loop.ts` was a hybrid that no longer compiled (TS2304 commitInputMessages/resetToolRepeatState/turnTaint) -> took upstream wholesale per the stage-1 policy. Regenerated `packages/gateway-protocol/src/compiled/protocol.generated` via `node scripts/prepare-protocol-validators.mjs gateway` (the committed output was stale; fork's build-all has no protocol-validators step, so it must be run by hand after schema changes).
5. `humpback stage 5`: duplicate `OpenClawConfig` import in `update-admission.ts`; `TSDOWN_MAX_OLD_SPACE_MB_ENV` was both imported and redeclared in `tsdown-build.mts` (now re-exported); 8 missing validator re-exports in the fork's hand-curated `packages/gateway-protocol/src/index.ts` (templates scripts review/enable, plugins recipes, session member tool grant revoke, systems history, first-run welcome x2); `update.ts` imports `renderUpdateRunNotice` from `update-run-conversation-notice.js` (upstream moved it out of `update-run-notice.js`).

Stage count (cumulative): 5.

### Error trajectory

Round 1-2: not measured. Round 3: build-all failed at the script, then tsdown-packages (7 TS errors), then tsdown (1 parse error, then 8 + 3 missing exports), then GREEN. The predicted fork-only-symbol dts clusters did not materialise: the dts phases (write-unified-entry-dts 2m28s, cache miss; write-plugin-sdk-entry-dts 58.9s) reported 0 `error TS`.

### Not done / caveats

- Only `build-all` was run. Tests, `tsc` over test files (test-file debt from stage 1's upstream-take of 71 test files), fork-subsystem tests, and `pnpm check` have NOT been run.
- Generated docs/config baselines and `fork-config-baseline.json` not regenerated yet.
- `extensions/diffs/assets/viewer-runtime.js` was modified by the build (generated asset); left uncommitted.
- Duplicate-declaration scan (TS API, top-level import/decl names) over changed files only found overload false positives plus the two fixed; esbuild syntax gate alone does not catch duplicate imports.

### Next steps

1. Decide whether to commit the regenerated `viewer-runtime.js`.
2. Regenerate docs/.generated/config-baseline.*, postgres-schema.generated, fork-config-baseline.json; rebuild.
3. Typecheck test files and run fork subsystem tests (memory-l3, attestation, exec-policy/seatbelt) and the unit/gateway suites; revisit stage-1 test debt.
4. Behavior check: start gateway from this build on an isolated port.

## Round 4 — 2026-12-17 (verification pass: BLOCKED on rig; only tasks 1 and 5 done)

### Done

1. `extensions/diffs/assets/viewer-runtime.js` committed (8880837a89e). The unrelated dirty `AGENTS.md` and untracked `native-declarations-*.tsconfig.json` were left alone (not mine).
2. Test-debt inventory (read-only, git only; below).

### Not done, and why

Tasks 2, 3, 4, 6 (baseline regen, rebuild, tests, gateway boot) did NOT run. At 13:06 `rig check local --kind light` was refused: staticr-0c holds exclusive windows on local (b-81ab89 until 2:54pm, b-05ec2d 2:56–4:16pm), and exclusive refuses light too. Heavy then follows main's `b-b8de8e` (4:18–5:03pm, left alone). My queued heavy booking is `b-3140ff`, 5:05–5:50pm, past the 3h budget. No other rig has the openclaw workspace (round 2). Nothing was run outside rig. `coord-addr` printed `/login (Branch 3)`, which is not a session name, so I did not message it.
Result: no test, regeneration or rebuild evidence exists. Baselines are still stale.

### Test-debt inventory (stage-1 upstream take of fork-modified tests)

Method: files where HEAD blob == upstream 376505129c0, fork tip 14e29b11cd4 differs from upstream, and the fork changed the file vs old base cc1572 -> 67 files (list: `git diff --name-only cc1572 14e29b11cd4`, intersected). Biggest fork deltas lost (fork added/removed lines vs old base):

- `embedded-agent-runner-extraparams.test.ts` (+3511/-744), `agent-bundle-mcp-runtime.test.ts` (+2708/-1403), `config/sessions/session-accessor.test.ts` (+2403/-969): provider extra-params, MCP runtime and session-accessor fork behavior.
- `auto-reply/reply/get-reply-run.media-only.test.ts`, `infra/run-node.test.ts`, `agent-tools.before-tool-call.e2e.test.ts` (+1590), `tool-search.test.ts`, `subscribe-embedded-agent-session*.test.ts`: reply/run-node/tool-hook/tool-search behavior.
- Gateway: `server-methods/agents-mutate.test.ts` (agent-create role/description), `hooks-mapping.test.ts`, `server-cron-notifications.test.ts`, `method-scopes.own-session.test.ts`, `server-broadcast.live-text.test.ts`, `server-runtime-services*.test.ts`. Cron: `cron-delivery-outcomes.e2e.test.ts`.
- Sandbox/exec: `sandbox/browser.create.test.ts`, `bash-tools.exec-runtime.test.ts`, `extensions/openshell/src/backend.e2e.test.ts`.
- Providers: `extensions/{zai,deepseek,kimi-coding,codex,whatsapp,line}` tests, `zai/provider-policy-api.test.ts` (matches the zai wholesale take).
- Also lost: `tool-terminal-outcome`, `tool-mutation`, `tool-error-warning`, `attempt-result`, `workspace`, `infra/tls/gateway` and `sqlite-worker-store` tests.
  Caveat: counts are fork delta size, not proof a behavior is uncovered (some fork lines may be formatting-only). Fork subsystem suites (memory-l3, attestation, exec-policy/seatbelt) were not in the 67 unless named above; confirm by running them.

### Promote-readiness verdict

NOT VERIFIED. Build-all is green (round 3) but there is no test, test-typecheck or regen evidence. Recommend the promote wait for: (a) a rig slot (ask staticr-0c's owner for a `rig grant`, or wait for 4:16pm for light work); (b) `config:docs:gen`, `db:postgres:gen` and `scripts/fork-config-snapshot.mjs` regens plus a rebuild; (c) the lane suites and fork subsystem suites. Telegram ping not sent (no tool available this round); the driver should report.

### Next steps (unchanged order)

`rig wait b-3140ff` (or earlier if it moves up) -> regenerate baselines (`pnpm config:docs:gen`, `pnpm db:postgres:gen`, fork-config snapshot) -> rebuild -> lane tests -> fork suites -> gateway boot check.
