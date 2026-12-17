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
- Generated (docs/.generated/config-baseline.*, postgres-schema.generated/*): upstream; REGENERATE.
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
