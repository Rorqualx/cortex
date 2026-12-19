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

## Round 5 — 2026-12-17 (verification pass: regen + rebuild + partial tests + gateway boot)

Rig: b-3140ff was live; used for regen-rebuild and tests, released. Pre-booked b-fd3cfe moved up (4:25pm) and was used for the gateway/state suites, then released. `pnpm` is broken here (wrapper cannot switch to v12.15.0, ENOEXEC), so scripts ran as `node ...` / `node scripts/run-vitest.mjs`.

### Stages (cumulative 10)

6. `e495a242081` config baseline regenerated (`generate-config-doc-baseline.ts --write`; sha256 + counts).
   7a. `c8f9d80e17a` `scripts/lib/sqlite-schema-generation.mts`: historical catalog hashes with no equivalent now `continue` instead of throwing. Cause: the fork's `openclaw-state-schema.sql` adds tables (workboard_*, vault_*, model_catalog_discovered, activity_events), so upstream's historical hash `0c3068a4…` maps to a fingerprint no current catalog has. DECISION NEEDED: this drops recognition of upstream-release state hashes (fork DBs never had them). Revert and restore the throw if you disagree.
7. `f615f53f4e7` postgres schema outputs regenerated (`generate-postgres-schema.mts`).
8. fork-config baseline regenerated (`fork-config-snapshot.mjs generate`; verify now 10/10). Drift was the merge itself (tsconfig, oxlintrc, package.json, config schema).
9. `test/non-isolated-runner.ts`: stage 1's "upstream take" never happened for this file; the fork runner treated `sqliteTestSingletonPublications` values as one symbol but upstream's lifecycle makes them `symbol[]` -> `TypeError: Cannot convert a Symbol value to a string` at teardown of `plugin-exec-policy.test.ts` (tests passed, suite failed). Runner now iterates the array. (Taking upstream's runner whole fails: it imports `ui/src/test-helpers/solid-cleanup.ts`, which the fork ui lacks.)
10. build-regenerated `ui/src/lib/protocol-validators.generated/{approvals,history-state}.js` committed (stale committed output).

### Rebuild

`build-all.mts` GREEN, exit 0, 4m16s, after the regens.

### Tests

- GREEN: `run.cli-dispatch-lane.test.ts` 3/3, `lanes.test.ts` 5/5.
- GREEN: memory-l3, `src/attestation`, `src/exec-policy`, `src/sandbox/seatbelt`, `src/infra/exec-policy`, `src/node-host`, `cli/exec-policy-cli`, `mediated-exec-policy`, `workspace-attestation.worker` (155 tests; plus plugin-exec-policy 7/7 after stage 9).
- FAILED, `src/agents/embedded-agent-runner` (80 files: 3 failed / 77 passed; 47 tests):
  - `run/payloads.test.ts` (15) and `run/settled-tool-evidence.test.ts` (31): the fork's tests assert fork behavior ("Message failed" generic text, failed-tool surfacing, HEARTBEAT_OK suppression) that the merged source does not produce. With upstream's versions of those two test files both pass, so either fork behavior was lost in source or these tests are stale; needs a per-behavior call.
  - `model.zai.test.ts` (1): "preserves bundled reasoning facts after a provider-scoped model resolution" (deepseek reasoning:true came back undefined). Fails with upstream's version of the test too, so this is a real regression, likely from the zai/deepseek extension take.
- FAILED, `src/state` + `src/gateway` unit shard (5 files failed / 181 passed; 10 tests): `openclaw-state-db-head-layout-migration` (6), `openclaw-state-db-image-snapshot-migration` (1: "SQLite schema is incomplete or noncanonical … missing table activity_events, model_catalog_discovered, vault_*, workboard_*"), `sqlite-query-plan` (1: `idx_agent_session_nodes_entry_not_valid` missing, SCAN session_nodes), `secret-state-tables` (1: `vault_secret`, `vault_session` need classifying as redacted/safe), `openclaw-state-read-operation-registry` (1: import-cycle check reports a huge cycle set). Common root: the fork's extra state tables are not part of upstream's predecessor/migration schema derivation. Schema/migration territory, so not changed (needs approval).
- NOT RUN: the gateway vitest lane (`vitest.gateway.config.ts` fails to load: `test/vitest/vitest.gateway-methods-isolated.config.ts` imports `ui/config/control-ui-solid.ts`, missing in the fork ui). Other unit shards stop after the first failing shard. Test-file `tsc` not run. Round 4's test-debt inventory stands.

### Behavior check (gateway boot)

`node openclaw.mjs gateway run --port 38791 --bind loopback --allow-unconfigured` with a temp HOME/state dir: boots, `ready` in 5.5s, `/healthz` 200 live, `/readyz` ready:true, failing:[]. Stopped after; temp dir removed. FINDING: `/` returns 503 "Web app assets could not be prepared": the gateway tried to rebuild the Control UI and found its identity unknown. The gateway reads `data-openclaw-control-ui-build-id` from `dist/control-ui/index.html` (`CONTROL_UI_BUILD_ID_ATTRIBUTE`); the fork ui build (`ui/vite.config.ts`) does not emit it. The Control UI is not served from this build.

### Promote-readiness verdict

NOT READY. Build and gateway core boot are green and the fork exec/attestation/memory suites pass, but:

1. Control UI is not served (fork ui lacks the build-id attribute; also `ui/config/control-ui-solid.ts` for the gateway test lane).
2. State schema: fork tables are absent from upstream's predecessor/migration derivation (5 state test files red), plus decision 7a.
3. Embedded runner: fork payload/settled-tool tests disagree with merged source, and `model.zai` regressed.
4. The gateway test lane cannot load.
   Items 1 and 4 share one root: the fork ui was taken wholesale against upstream gateway and test contracts.
   Telegram ping: no Telegram tool in this session; the heartbeat session should report.

## Round 6 — 2026-12-18 (fix the four promote blockers; rebuild NOT yet run)

Rig: light checks passed throughout; every test run was light. The rebuild needs a heavy slot, and staticr holds heavy and exclusive windows on `local` until 3:44pm. My queued booking is `b-fd8a44` (heavy, 5:00–5:30pm, moves up by itself); the fallback `b-32effd` (7:25pm) was not touched. No other rig has the openclaw workspace. So there is NO round-6 rebuild: the Control UI `/` check below was done by running the plugin's own code against a copy of the existing `dist/control-ui`, not through a fresh vite build. No Telegram tool in this session; the heartbeat session should report. `pnpm` still broken: everything ran as `node ...`. Runner for tests: `node scripts/run-vitest.mjs run <explicit files>` (a directory argument pulls in the upstream `vitest.ui-isolated/timing/browser` configs, which import the missing `ui/config/control-ui-locales.ts` and abort the whole run; fork main has the same files, so that is baseline, not a regression).

### Stages (continuing the numbering; stages 12 and 13 each have two commits because a helper agent used the same numbers)

- 11 `1c3c93524ce` Control UI (blockers 1+4). `ui/vite.config.ts` gets `controlUiBuildIdAttributePlugin` (closeBundle, after the service-worker plugin): writes `data-openclaw-control-ui-build-id="<buildId>-<sha256 of ui/public>"` onto `<html>` in `dist/control-ui/index.html`, the same `<id>-<64 hex>` format the gateway's `inspectControlUiAssetHealth` parses (public-asset hash copied from upstream's `collectControlUiPublicAssets`). Not ported: upstream's offline-boot inventory, deferred assets and service-worker rewriting, none of which the gateway contract needs. `ui/config/control-ui-solid.ts` is a fork shim whose `controlUiSolidPlugin()` returns `[]`: upstream's copy imports `@solidjs/vite-plugin`, which is not installed (the fork ui has no Solid), and `vitest.gateway-methods-isolated.config.ts` evaluates the import because it matches `system-agent-setup-control-ui.test.ts`. Result: `vitest.gateway.config.ts` and the isolated methods config both load.
- 12 `7da837b8e16` State schema (blocker 2). The fork's nine native tables (`workboard_cards/boards/notification_subscriptions/card_attachments`, `model_catalog_discovered`, `vault_secret/_grant/_session`, `activity_events`) and four indexes join `LAZY_ADDITIVE_STATE_TABLES/INDEXES` through new `FORK_STATE_TABLES/INDEXES` in `openclaw-state-db-contract.ts`. They stay in the canonical schema (created by the migration's `executeCanonicalStateSchema`), but an upstream-lineage DB without them is no longer "incomplete or noncanonical" (fork DBs already have them). `vault_secret` and `vault_session` (encrypted value_*/token_* columns) added to `STATE_SECRET_TABLE_NAMES` (redacted).
- 13 `5f10dbda5fd` Import cycle (blocker 2, read-operation-registry). The registry closure had one 1,665-file SCC from three fork-added type imports: `compression/types.ts` -> `agents/runtime/index.ts` (now imports `AgentMessage` from `packages/agent-core/src/types.js`), `config/types.tools.ts` -> `agents/doom-loop-guard.ts` (type moved to new `doom-loop-guard.types.ts`, re-exported), `tool-error-summary.ts` -> `tool-mutation.ts` (`FileTarget` now lives in `tool-error-summary.ts`, re-exported from `tool-mutation.ts`). Found by diffing import specifiers against upstream and removing added edges greedily; the three edges are the minimal set.
- 14 `e3ffb5cae55` Regeneration. See decision 7a and the SQLite finding below.
- 15 `0e56b3b9eab` `src/skills/loading/local-loader-safe.ts` (fork file) passed upstream's `readSkillFileSync` result object, instead of its `.raw` string, to `parseSkillFrontmatter`, so the safe loader returned null for every skill. Found through the full typecheck below.
- 12 `3efe08b173a`, `a8ad1b3b314`, `5c6766d0e4f` and 13 `bcfa2b7835e`: embedded runner (blocker 3), by a helper agent; reviewed below.

### Blocker 2 detail: the SQLite-version finding (important for the promote)

`sqlite-schema-catalog-history.json` and the generated `sqlite-*-catalogs.*` encode facts read from the host SQLite (a typeless column reports type `""` on SQLite 3.53.x and `"BLOB"` on 3.54.1). Round 5 regenerated under node 26.13 (SQLite 3.54.1), which silently changed every fingerprint: 23/23 agent and 48/54 state historical hashes lost their mapping, and decision 7a's `continue` hid that. The shipped gateway runs on the managed node 26.4.0 (`~/.openclaw/runtime/node-v26.4.0-darwin-arm64`, SQLite 3.53.2, per `ai.openclaw.gateway.plist`). Regenerating with that node reproduces upstream's committed `sqlite-agent-catalogs.ts` and `sqlite-memory-catalogs.ts` byte for byte, so stage 14 regenerated everything with it (`node-v26.4.0.../bin/node --import ./scripts/tsx.mjs scripts/generate-postgres-schema.mts`). New fragments appear for the lazy fork tables. Agent history now maps 23/23; state maps 22/54.

DECISION 7a (commit c8f9d80e17a): KEPT, narrowed. The remaining 32 unmapped state hashes are upstream-release catalogs that cannot equal any fork catalog (the fork schema adds tables), consistent with fork-owned history. `sqlite-schema-generation.mts` now skips an unmapped historical hash only for the fork-extended `state` store and still throws for agent/memory/client/daemon, which stay upstream-identical. Consequence: upstream-release state DB hashes are not recognised as historical (fork DBs never had them). Cost: on a host whose SQLite is not 3.53.x (this Mac's default `node` 26.13 and the Bun test runner), generation or `test/scripts/generate-postgres-schema.test.ts` (4 tests) throws on agent hashes. If the main session wants those green on this host, revert to the blanket `continue` (one line), at the price of masking drift again.

### Blocker 3: per-behavior calls (helper agent; fork reference was commit a934b880ebd, fork delta = a934b880ebd vs 8b4d9e97da8)

Root cause: stage 47/56 base-adopted `payloads.ts`/`tool-error-warning.ts` from upstream, dropping the fork's heartbeat and failure-surfacing logic whose consumers (`heartbeat-dispatch.ts`, `heartbeat-delivery-normalization.ts`, `heartbeat-reply-payload.ts`) are still in the tree. Upstream retired the heartbeat executor and response tool in 5b4f83ce861; the fork kept it.

- FORK-FAVOR (source restored): `payloads.ts` returns a heartbeat tool response alone unless there is a terminal mutating failure or a `lastToolRecovery`; stamps `heartbeatTerminalToolFailure` and a `HEARTBEAT_OK` placeholder for mutating failures on heartbeat triggers; "✅ <tool> succeeded after retry." receipts; acknowledgement tracking. `tool-error-warning.ts`: failure-warning policy (generic "<Tool> failed" text, `sessions_send` relay suppression, `suppressToolErrorWarnings`, mutating/non-mutating split, middleware non-terminal flag); upstream's `createToolFailureWarningPayload` is unchanged unless `replyState` is passed. `tool-mutation.ts`: `buildToolMutationState` accepts owner options in either argument position (fork form had dropped `ownerKey` since the merge). Types for the heartbeat fields restored in `reply-payload.ts`, `run/types.ts`, `embedded-agent-runner/types.ts`. Upstream's native reply rendering, provider failure facts, rate-limit exhaustion and repeat guard were kept.
- UPSTREAM-BETTER (test updated or upstream taken): `settled-tool-evidence.test.ts` replaced by upstream's (the fork copy used `resolveSettledToolTerminalContinuationInstruction`, since redesigned upstream; the fork source delta there was empty); the keyword-based "recoverable error" warning suppression dropped (upstream removed it and its `payloads.tool-authored` test needs the warning); `payloads.test.ts` two stale expectations (receipt text lost its emoji, a nonexistent helper replaced by `selectHeartbeatToolResponse`); `tool-mutation.test.ts` presence case now `toMatchObject` (fork `actionFingerprint` feature upstream removed).
- model.zai: the wholesale deepseek take dropped `"family": "deepseek"` from `modelCatalog.providers.deepseek` in `extensions/deepseek/openclaw.plugin.json`; `resolveBundledCatalogRowsByCanonicalKey` finds the vendor row only through it. Restored; `model.zai.test.ts` 6/6.
- NOT DONE: the heartbeat PRODUCER chain. In HEAD nothing sets `heartbeatToolResponse`, `isHeartbeatTrigger` or `suppressToolErrorWarnings` for `buildEmbeddedRunPayloads`: no registration of `heartbeat-response-tool` in agent-tools/openclaw-tools, no subscription handlers or run-state getters, no `"heartbeat"` run trigger or `isHeartbeat` reply option, `terminal-preparation.ts` still upstream's. Reverse-applying 5b4f83ce861 conflicted in 19 files (agent-tools.ts heavily refactored) and was backed out. The payload boundary is correct and tested, but the heartbeat executor is orphaned. Joe's live `~/.openclaw/openclaw.json` has no `agents.defaults.heartbeat` and no per-agent heartbeat, so nothing exercises it on this install today. DECISION NEEDED (Joe): (A) fork-favor, re-port the producer chain as its own scoped round; (B) adopt upstream's retirement (delete the fork heartbeat executor, doctor-migrate the config). Recommendation: A only if heartbeat is wanted on any fork install; otherwise B, because the orphaned half-state is the worst option.

### Tests (this host: Bun test runner / node 26.13; "light" runs)

| Target                                                                                                                                              | Result                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/state/*.test.ts` (193 files)                                                                                                                   | 185 files pass, 1 fails (below), 7 skipped; 1,563 tests pass                                                                                                                                                                                                                                                                                                     |
| head-layout-migration 8/8, image-snapshot-migration, secret-state-tables, read-operation-registry (15)                                              | all pass                                                                                                                                                                                                                                                                                                                                                         |
| `sqlite-query-plan.test.ts`                                                                                                                         | 7 pass, 1 FAIL: `entry_valid != ?` plan is `SCAN session_nodes`. NOT a source defect: with the identical schema, node 26.4.0 (SQLite 3.53.2) and 26.7.0 (3.53.4) plan `USING INDEX idx_agent_session_nodes_entry_not_valid`; node 26.13 (3.54.1) and Bun scan. The index exists. Environment (SQLite planner) only                                               |
| `run/payloads.test.ts`, `payloads.errors`, `payloads.tool-authored`, `settled-tool-evidence` (42), `model.zai` (6), `tool-mutation`                 | 214 + 67 pass, 0 fail                                                                                                                                                                                                                                                                                                                                            |
| Fork subsystems (memory-l3, attestation, exec-policy, seatbelt, node-host, infra/cli/mediated exec-policy, workspace-attestation.worker; 185 files) | all pass except `src/node-host/runtime.worker-supervisor.test.ts` "keeps a claimed worker alive across invoke cancel and reconnect" (`store.get(launchId)` undefined). Deterministic, but node-host sources are byte-identical to upstream and it still fails with stage 12 and stage 14 outputs reverted to round 5, so it is not from round 6; cause not found |
| Gateway lane                                                                                                                                        | `vitest.gateway*.config.ts` load; `agents-mutate.test.ts` 91 pass; `system-agent-setup-control-ui.test.ts` FAILS to resolve `ui/src/pages/model-setup/*` (upstream test of an upstream Solid UI the fork does not have): test-debt, fork-UI-ownership                                                                                                            |
| `test/scripts/sqlite-schema-catalog-equivalence.test.ts`, `generate-postgres-schema.test.ts`                                                        | red on this host (SQLite 3.54.1/Bun vs catalogs generated by the shipped 3.53.2); see SQLite finding                                                                                                                                                                                                                                                             |
| `extensions/deepseek` `index.test.ts`, `provider-policy-api.test.ts`                                                                                | 7 FAIL (23 pass): thinking defaults/`resolveThinkingProfile` missing; same wholesale extension take, not investigated                                                                                                                                                                                                                                            |
| `src/skills/loading/workspace-skill-prompt.test.ts`                                                                                                 | 1 FAIL (extra property on the discovery result); not investigated                                                                                                                                                                                                                                                                                                |
| `src/auto-reply/reply/get-reply.imports.test.ts`                                                                                                    | FAIL (`runtime/resource-delivery-error.ts` in the skill-runtime import closure); not proven pre-existing                                                                                                                                                                                                                                                         |

### Control UI verification (partial)

Booted the gateway on loopback ports with a temp HOME (round-5 `dist`, auto root): original `dist/control-ui/index.html` -> `/` = 503; the same file after the new plugin's `configResolved/closeBundle` ran on it (with `OPENCLAW_CONTROL_UI_BUILD_ID` set to the dist build id, as `scripts/ui.mts` does) -> `/` = 200, `/healthz` 200. `dist/control-ui/index.html` restored afterwards; temp dirs removed. A configured root skips the stale check and returns 200 either way, so only the auto-root run counts. NOT verified: that a fresh `build-all` emits the attribute through vite itself, and `/` = 200 from that build.

### New finding: the tree does not typecheck

`node node_modules/typescript/bin/tsc -p tsconfig.core.json --noEmit` reports 71 errors in about 45 files (82 before round 6); round 3's "dts = 0 errors" was the declaration build, not this. Triage so far: dead fork files with no importer (`workspace-bootstrap-copy.ts`, `cron/store/run-receipt-drain.ts`, `agent-steering-queue.ts`, `tool-audit-store.ts`, `deliver-transcript.ts`, `workboard/legacy-db-migration.ts`; `openclaw-database-verify.ts` imports a deleted `.impl.js` and only a test-support file imports it); unused-import lints (about 14); orphaned heartbeat executor types (`heartbeat-runner-run.ts`, `heartbeat-monitor.ts` payload kind `heartbeat`, `heartbeat-outcome-store.ts` worker registry entry); `node:sqlite` `EngineConnection` type misuse in `ccr/store.ts`, `grounding/metrics-store.ts`; plus the one real bug fixed in stage 15. Not triaged to runtime impact: `skills/workshop/*`, `skills-status.ts` (`projection`), `chat-send-agent-dispatch.ts`. Full list: rerun the command above.

### Promote-readiness verdict

NOT READY. The four blockers are fixed in source and their tests pass, except for host-SQLite effects, but:

1. Rebuild and fresh `/` = 200 not yet run (needs the heavy slot). Plan: `build-all.mts` then the boot check, under `b-fd8a44`/`b-32effd`; the plugin logic itself is verified (503 -> 200).
2. Heartbeat producer chain missing (decision A/B above); payloads boundary is restored and tested.
3. 71 typecheck errors; at least one runtime bug found through them (fixed), the rest untriaged for runtime impact.
4. Open test reds not caused by round 6: node-host `runtime.worker-supervisor` (1), deepseek extension (7), `workspace-skill-prompt` (1), `get-reply.imports` (1), gateway `system-agent-setup-control-ui` (test of absent UI).
5. Host SQLite: generated catalogs now match the shipped runtime (3.53.2); the promote verification host needs the managed node for catalog tests, or the 7a guard widened again (decision for Joe).

What would flip it to READY: items 1 and 2 decided and done, item 3 at zero (or each remaining error shown dead or harmless), item 4 triaged. Next round (7) order: (a) rebuild + boot check at the heavy slot; (b) `tsc -p tsconfig.core.json` to zero; (c) heartbeat decision; (d) deepseek extension tests, node-host supervisor test, remaining reds.

## Round 7 — 2026-12-18 (rebuild + boot GREEN, typecheck zero, heartbeat retired, reds triaged; one big registry finding)

Rig: `b-fd8a44` moved up to 4:07–4:37pm. My own gateway sweep (705 files, load ~17) was still running when it opened, so `rig check` refused (load 1.29/cpu); I killed the sweep, waited for load to fall under 0.75/cpu, ran `rig check ... --require-booking` (OK at 4:24pm), built, booted, released the booking at ~4:30pm. `b-32effd`/`b-060490` untouched. No pushes; the main repo (`~/Documents/Cline/code/claudy/openclaw`) untouched. pnpm still broken: everything ran as `node ...`. Tests run on Bun by default here; the managed-node runs used `OPENCLAW_VITEST_RUNTIME=node` (without it, `run-vitest` ignores the node you launch it with). No Telegram tool in this session; the heartbeat session reports.

### Decisions applied (main session, 2026-12-18; Joe can override, each is recoverable from history)

1. **Heartbeat: option B, adopt upstream's retirement.** Implemented, stage 16. The orphaned producer side was already absent in HEAD (round 6), so the work was deleting the consumer-less executor files: `heartbeat-runner{,-run,-scheduler,-execution,-session,-prompt,-config}.ts`, `heartbeat-dispatch.ts`, `heartbeat-outcome-store{,.kernel,.worker}.ts`, `heartbeat-session-publication.ts`, `agents/tools/heartbeat-response-tool.ts`, `cron/heartbeat-monitor.ts`, `cron/system-monitor-jobs.ts`, `gateway/server-cron-system-jobs.ts` (the last three upstream deleted in 73067e85a55; no importer). Kept: `heartbeat-tool-response.ts`, `heartbeat-reply-payload.ts`, `heartbeat-delivery-normalization.ts` (+ `truncateHeartbeatPreview`, 3 lines, moved into it) and every payloads test. Doctor migration code (`commands/doctor-heartbeat-*`) was already present from upstream. Re-port path if wanted: round-8 scoped option A from history (`156d2af773f^`).
2. **7a guard stays narrowed.** Verified under the managed node 26.4.0 (SQLite 3.53.2, `OPENCLAW_VITEST_RUNTIME=node`): `generate-postgres-schema.test.ts` 23/23, `sqlite-query-plan.test.ts` 8/8 pass; `sqlite-schema-catalog-equivalence.test.ts` 246/259, and the 13 failures are all "serves the pre-X catalog after a build swap" / "keeps predecessor schemas ..." for historical upstream-release STATE hashes, i.e. exactly the accepted consequence of 7a (32 unmapped hashes). Default node 26.13 / Bun: 42 equivalence failures (typeless column `""` vs `"BLOB"`) plus the query-plan scan: host-environment only.

### Stages (continuing; commits 156d2af773f ... 65ec7e3451a, plus this ledger)

- 16 `156d2af773f` heartbeat retirement (above) and dead fork files with no importer, all of which upstream had deleted: `workspace-bootstrap-copy.ts`, `cron/store/run-receipt-drain.ts`, `agent-steering-queue.ts` (+ property test), `infra/outbound/deliver-transcript.ts`, `state/openclaw-database-verify.ts` (+ host/runtime test-support and its `vitest-worker-build-entries` entry), `tools/tool-audit-store.ts` (+ test), `workboard/legacy-db-migration.ts` (+ test), `gateway/server-methods/chat-steered-reply-gate.ts` (+ test; nothing sets `onAssistantMessagePersisted` any more, upstream turn adoption owns steered replies).
- 17 `ff7b4e16d87` typecheck to zero. **`tsgo` (`scripts/run-tsgo.mjs -p tsconfig.core.json`, the repo's canonical check) exits 0** (known-positive: a planted `number = "x"` fails it). `tsc -p tsconfig.core.json --noEmit` reports 0 semantic errors (71 at round start); once semantic errors reach zero `tsc` additionally prints ~690 declaration-emit diagnostics (TS2883/TS4058/TS4094) from `*.test-support.ts` because `tsconfig.json` has `declaration: true`; `tsgo` does not, and round 3's "dts = 0" refers to the declaration build. Real defects the errors exposed, per item:
  - `web_fetch`: the exec-policy `[web]` egress check (`evaluateWebPolicy` before cache/network, re-check after redirect, error text) had been lost in the merge, with no other caller anywhere: egress policy was unenforced. Restored; new `web-fetch.egress-policy.test.ts` (2 tests).
  - `agents/model-catalog.ts`: the live-discovery overlay (`applyDiscoveredOverlay`, auto-populate discovered models, hide deprecated) was unwired; `server-runtime-services.ts` started the catalog refresh timer but nothing stopped it (the old runner wrapper was gone). Overlay restored, refresh now stopped from `stopScheduledServices`.
  - `ccr/store.ts`, `grounding/metrics-store.ts`: `new sqlite.EngineConnection(...)` does not exist on `node:sqlite` (throws on first use); back to `DatabaseSync` (a rename that over-reached).
  - per-agent `souls/<agentId>.md` persona: `bootstrap-cache` passed `agentId` to a loader that ignored it; loader selects the per-agent SOUL again (`SOULS_DIRNAME`/`agentSoulRelativePath` moved to `workspace-bootstrap-policy.ts`, re-exported from `workspace.ts`). Not restored: the gateway agents editor RPC that read/wrote `souls/<id>.md` (`resolveSoulRelPath` in the fork's `agents.ts`); check whether `agents.files.*` still reaches it.
  - skills/workshop: `unused-archive` fails closed with no configured model, `tool-policy-diagnostic` tolerates it (upstream's `resolveDefaultModelForAgent` can return undefined); `review-outcome` passes a `ChatRef`; the transcript mirror union accepts the workshop notice again. `postWorkshopChangeNotice` has no production caller (only `experience-review`, itself test-only): harmless today.
  - `skills.status` `projection:"names"`: first removed as "unsendable", then restored in stage 20 (see below).
  - triaged dead/harmless, one line each: `chat-send-agent-dispatch.ts` unused gate import (gate deleted with its dead hook, stage 16); `skills-status.ts` `projection` (stage 20); `skills/workshop/*` (above); unused imports (10 files) removed; stale test-support mocks (`flushAssistantStream`/`getLastToolRecovery`, `filterToolsByClientCaps`, `providerResponseHeaders`) removed; test-support imports of absent fork-UI paths repointed (`ui/src/ui/chat/message-extract.ts`) or replaced (`src/cron/session-pr-automation-spec.test-support.ts`, node:crypto copy of the UI spec).
- 18 `08e1348bd6d` deepseek. Cause was not "dropped thinking defaults": the tree's manifest was the OLD fork copy, missing everything upstream added after the fork base (V4.1 aliases, `thinkingLevelMap`, current prices, web-search contract/config, `providerNames`). Rebuilt by 3-way merge (base 8b4d9e97da8, upstream 376505129c0, fork a934b880ebd) = upstream + fork's `deepseek-anthropic` provider (priced like the main block) + deprecated/replacedBy markers on the two legacy aliases; `resolveThinkingProfile` restored on the provider and in `provider-policy-api`. NOT restored (decision for Joe): the fork's `reasoning_effort` pass-through (medium/xhigh sent as-is) in `stream.ts`; upstream's later mapping (f8415db4464, medium/xhigh -> high) is kept and its tests expect it. `extensions/deepseek`: 4 files, 88 tests pass.
- 19 `0d7fcfe6d94` `get-reply.imports`: a dead fork function (`resolveReplyOperationAgentTurn`, no callers) in `reply-operation-run-state.ts` added a static edge to `reply-operation-abort` and so pulled `failover-error -> skills/runtime/resource-delivery-error` into the inline-actions closure. Removed; test passes.
- 20 `65ec7e3451a` `skills.ts`: the gateway handler was a whole-file fork copy of the pre-refactor upstream (descriptor advertised `skills.categories` with no handler; 21 skills gateway tests red). Rebuilt as upstream's `skills.ts` + the fork-only Forge handlers/helpers and the Workshop spread; `skills.status projection:"names"` restored with the schema field (`SkillsStatusParamsSchema`) and regenerated validators; per-agent SOUL lookup now awaits only when an `agentId` is given (otherwise `workspace.bootstrap-read-diagnostics` regressed: reads must start synchronously). Skills gateway tests 180/183.
- (this commit) `skills/workshop/config.test.ts` expectation gains `channelNotices:false` (source added the field).

### Rebuild + boot (the one that needed the slot)

`node --import ./scripts/tsx.mjs scripts/build-all.mts`: **GREEN, exit 0, 5m08s** at tip `65ec7e3451a`; no tracked file changed (no generated drift). The fresh vite build emitted `data-openclaw-control-ui-build-id="2026.12.13-65ec7e3451a6-2026-12-18T23-24-19.161Z-d963cf8e...a09e1"` on `<html>` in `dist/control-ui/index.html` (round 6 only proved this on a patched copy). Gateway boot: `node openclaw.mjs gateway run --port <38793|38794> --bind loopback --allow-unconfigured`, temp HOME/state/config, auto root: with `OPENCLAW_CONTROL_UI_BUILD_ID` set to the dist build id (as `scripts/ui.mts` does) **`/` = 200, `/healthz` = 200**; without the variable also `/` = 200, `/healthz` = 200. (`/readyz` read `ready:false, failing:["startup-sidecars"]` one second after start; not polled to ready this round.) Processes stopped, temp dirs removed. Not run: `tsgo:extensions` / `tsgo:scripts` (extensions config does not resolve `openclaw/plugin-sdk/*` types, and `scripts/android-pin-version.ts` imports exports its `lib` lacks; both outside the exit condition and not checked against the fork base).

### Test sweep (light runs, this host, Bun unless stated)

| Target                                                                                                                                                                                    | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/state/*.test.ts` (193 files)                                                                                                                                                         | 185 pass / 7 skipped / 1 fail: `sqlite-query-plan` (host SQLite; 8/8 under managed node)                                                                                                                                                                                                                                                                                                                                                                                  |
| payloads, payloads.errors/tool-authored, settled-tool-evidence, model.zai, tool-mutation                                                                                                  | 128 + 67 pass                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| fork subsystems (memory-l3, attestation, exec-policy, seatbelt, node-host, infra/cli/mediated exec-policy)                                                                                | all pass except `node-host/runtime.worker-supervisor` (1)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `agents/model-catalog*` (8 files), `web-fetch*` (+egress), `workspace*`/bootstrap (24), ccr+grounding, gateway runtime-services/close (37), cron PR automation, heartbeat tests, deepseek | pass; only `web-fetch.sandbox.test.ts "stages read-only output"` fails: BSD `stat -c` on macOS, host-environment                                                                                                                                                                                                                                                                                                                                                          |
| `src/gateway/server-methods/skills*` + `agents-mutate`                                                                                                                                    | 180/183; 3 red = `skills-workshop` "refuses ... once the requester loses authority" (fork test of fork handler: the handler's `assertLive` does not see the fake client's `invalidated`; access-loss behaviour of the fork-only Workshop RPCs is unverified)                                                                                                                                                                                                              |
| `src/skills/workshop/unused-archive.test.ts`                                                                                                                                              | 6 red: "Shared-state admission requires the host broker" (these fork tests run in `unit-fast`; they need an isolated gateway-database project and no isolation list names them); not run on the fork base, so unproven pre-existing                                                                                                                                                                                                                                       |
| `workspace-skill-prompt`                                                                                                                                                                  | passes (fixed by stage 15)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `get-reply.imports`                                                                                                                                                                       | passes (stage 19)                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `system-agent-setup-control-ui.test.ts`                                                                                                                                                   | NOT fixed, test debt: imports the Solid UI helpers and `model-setup-page.tsx` the fork UI does not have. Deleting it breaks `test/vitest-projects-config.test.ts`, which hard-codes the name in three lists (that test file is red anyway on baseline: it loads the missing `ui/config/control-ui-locales.ts`); left in place                                                                                                                                             |
| `node-host/runtime.worker-supervisor` "keeps a claimed worker alive..."                                                                                                                   | NOT solved. `store.get(launchId)` is undefined right after the launch response is entered; fails identically on default node and on managed node 26.4.0; sources byte-identical to upstream; round 6 showed it fails with stages 12/14 reverted. A debug copy of the test ran in the wrong vitest project (`unit`, not `infra`) and proved nothing. Environmental or fork-state-side cause unproven                                                                       |
| **`src/gateway/server-methods/*.test.ts` full sweep**                                                                                                                                     | killed at 7,614 results (about 705 files), **161 red** (by file: sessions-github-readiness 31, sessions-steer-active 28, chat-history-handler.cli-import 22, users-channel-identity 13, users-enumeration.worker 10, chat-prediction-handler 9, chat-branch 8, system-event-routing 6, system-info 5, chat-steer-now 4, chat-pending-inputs-dismiss 4, skills-workshop 3, sessions-row-projection.sqlite 3, and 13 files with 1-2); plus `server-methods-list.test.ts` 12 |

### Main finding: the gateway method registry is a fork copy of pre-refactor upstream

The reds above share a cause: `src/gateway/server-methods/core-handlers.ts` (and `core-descriptors.ts`, 288/152 lines off upstream; `skills.ts` was the same story) are fork-favor copies of an older upstream. `core-handlers.ts` is missing the families `device-pair-code`, `factory-github-proof`, `mcp-auth-logout`, `mcp-auth-status`, `mcp-events`, `openclaw-id`, `projects-session-move`, `sessions-trajectory-archive`, `tool-usage`, `update-handoff-sentinel` and routes `update` to the fork's old `update.ts` instead of `update-run` (`routedUpdateHandlers`); `core-descriptors` advertises methods whose handlers are therefore not registered (`sessions.steerActive`, `toolUsage.*`, `mcp.events.list`, `projects.rename`, `session.members.setAccess`, `openclaw.setup.options`, `models.authProfileRename`, `agents.avatar.generate`, `sessions.groups.create`: "unknown method" / "unknown gateway handler"), and some tests also show `missing scope: operator.admin`. Whether this is a regression or intended fork scope is not decided; the fork UI calls none of the missing methods that I found. A 3-way merge of `core-handlers.ts` (base 8b4d9e97da8, upstream 376505129c0, HEAD) is mechanically small (2 conflicts, both "keep both"), saved at `/tmp/h7-core-handlers-3way-merged.ts` (scratch, may vanish; regenerate with `git merge-file`). I applied it and backed it out: `CoreGatewayHandlerFamily` is derived from `core-descriptors*.ts`, so the families do not type-check until the descriptors are reconciled the same way, and the failing test files were not re-run. Not started: the descriptors merge and the `agents-list` family (HEAD's descriptors have no `agents-list`; `agents.list` is served from `agents.ts`).

### Promote-readiness verdict

**NOT READY.** Flipped since round 6: rebuild + boot (fresh-build `/` = 200, `/healthz` = 200), typecheck zero (tsgo core 0, tsc 0 semantic), heartbeat decision implemented, deepseek/get-reply/workspace-skill-prompt fixed, `skills.ts` repaired, and five real losses found and repaired (egress policy, catalog overlay + refresh teardown, two crashing sqlite constructors, per-agent souls). Still open, in order of weight:

1. Gateway method registry drift (main finding): ~160 red tests in about 27 files of the `server-methods` lane plus 12 in `server-methods-list`, and advertised-but-unregistered methods. Needs a decision (fork scope vs upstream parity) and, if parity, the descriptors + handlers merge as its own round. Until then the lane has not been shown green, and "pre-existing on the fork base" is unproven for all of it.
2. Fork-only Workshop RPC access-loss behaviour (3 red) and `unused-archive` host-broker tests (6 red): fork features whose tests do not run in a supported project.
3. `node-host` worker-supervisor (1): unexplained.
4. Accepted by decision: 7a (13 equivalence tests, managed node), deepseek effort pass-through dropped, fork-UI test debt (`system-agent-setup-control-ui`).

What would flip it to READY: item 1 decided and either reconciled or ruled out of scope with the red files listed and proven pre-existing against the fork base (build a base worktree and run the same files), and item 3 explained or proven pre-existing the same way. Round 8 order: (a) registry decision and merge, rerun the 27 files; (b) base-worktree comparison for any red that remains; (c) workshop RPC authority + isolation lists.

## Round 8 — 2026-12-18 (gateway method registry parity: merged; lane 173 red -> 1 unproven + 3 protocol-schema; NOT rebuilt)

Rig: only `rig check local --kind light` runs (exit 0 each time); no booking made and none touched (`b-324f4e`, `b-93952f`, `b-654241`, `b-060490` ... are others'). pnpm is broken in this tree: everything ran as `node ...` (tests on Bun by default; the git/node-host checks also on Node 26.13). No pushes; the main repo and `/tmp/openclaw-upstream-merge.hold` untouched. No Telegram tool in this session: the heartbeat session reports. Scratch worktrees (fork tip, upstream) were under `/tmp/h8`, removed at the end.

### Decisions applied (Joe can override; each is recoverable from history)

1. **Registry = upstream parity, fork-only handlers kept** (as ordered). Stage 21: `core-descriptors.ts` = upstream file + 50 fork-only rows appended after `...CORE_GATEWAY_METHOD_SPECS_APPENDED` (activity._, vault._, chat.branch(es), doctor.memory.l3Layers, sessions.compaction._, workboard._ (null family: injected by the aux surface), skills.forge.*); `core-handlers.ts` = the 3-way merge (2 conflicts, keep both). Agents-list: upstream shape (`agents-list` family). The fork-only `heartbeat`/`logs.tail` "compat" comment dropped.
2. **Legacy-prefix fixture = upstream's** (`server-methods-list.test-fixtures.ts`): the fork had inserted its 41 methods into the "legacy advertised prefix"; they are appended methods, not legacy.
3. **`skills.workshop.*` is owned by the `skill-workshop` PLUGIN (upstream), the fork's core copy is removed** (stage 26). Found by `server-methods.workshop-contract.test.ts` (13 red): the plugin is `enabledByDefault: true` and registers the same names, so with the fork's core descriptors + `skills-workshop.ts` both present, `createGatewayMethodRegistry` threw `gateway method already registered: skills.workshop.list` on any request that loads plugins. Removed: 6 core descriptor rows, the `skillsWorkshopHandlers` spread in `skills.ts`, `skills-workshop.ts` and its test (the 7-test access-loss test of stage 25 tested the removed copy; recover from `bb24b60a1cb`). `src/skills/workshop/*` (library, unused-archive, review, ...) stays in core: it duplicates `extensions/skill-workshop/src/*` (two Workshop libraries now exist, decision for Joe: converge on the plugin or keep the core one for the fork features such as `unused-archive`).
4. **Tool catalog = upstream shape** (stage 24): `tool-catalog.ts` was a whole-file fork copy of the pre-refactor upstream (upstream moved definitions to `core-tool-facts.ts`), so `github_publish`, `sessions_create`, `session_project`, `openclaw`, `suggest_task`, `structured_output` etc. were missing from the catalog/profile policies. Now `tool-catalog.ts` = upstream, and the fork-owned tools are added to `core-tool-facts.ts`: workboard_* (9), delegate_* (9, new "delegation" section), memory_reports, session_awareness, skill_forge. Dropped: `spawn_task` (= upstream `suggest_task`), `heartbeat_respond` (heartbeat retired, round 7 decision 1), the dead `core-tool-factory-descriptors.ts` copy (no importer). The fork's `tool-catalog.test.ts` expected lists were updated to the real lists (fork order kept).

### Stages (commits on `sandbox/humpback`)

- 21 `94a666be899` registry (decisions 1). `tsgo -p tsconfig.core.json` = 0.
- 22 `a7e6a8a49f7` `cli-session-history.claude.ts` = upstream refactor (fork delta was only a sync `readClaudeCliFallbackSeed`; every caller already `await`s), `cli-session-history.prompt-text.ts` removed (upstream deleted it; only importer gone), fixture (decision 2). Fixes `chat-history-handler.cli-import` 22/22.
- 23 `a71dc9670b5` `system.ts` = upstream + the fork's `gateway.auth.token.get` (admin-only token reveal; fixes system-info 5, system-event-routing 6, incognito 2); `chat-branch.test.ts` mocks the worker-based session loader the handler now uses and supplies `getRuntimeConfig` (8); `channels.start.test.ts` `channels.stop` test used the old `createOptions` signature (1); `unused-archive.test.ts` added to `databaseWorkerCoreTestFiles` (see below).
- 24 `32249190335` tool catalog (decision 4).
- 25 `bb24b60a1cb` (superseded by 26) workshop access-loss test drove the current request-authority guard (abort signal; the old `client.invalidated` / "Gateway requester authority changed" no longer exist anywhere in source).
- 26 `da2ca59be20` decision 3.

### Test results

- Lane at stage 21 (`src/gateway/server-methods-list.test.ts` + all of `src/gateway/server-methods`, 694 files): **8,375 pass / 53 fail / 7 skipped, 18 files red** (round 7: ~161 + 12 red). The 53 = chat-history cli-import 22, chat-branch 8, system-event-routing 6, system-info 5 (+1 authority, load timeout), skills-workshop 3, sessions-diff 2, incognito 2, tools-catalog 1, models-dispatch.lifecycle 1, channels.start 1, server-methods-list 1; plus 6 suites failing to load (below). After stages 22-26 every one of those was re-run: **173 tests in 10 files + `unused-archive` 6 + `tool-catalog`/`core-tool-facts` 18, all green in a scrubbed environment** (`/tmp/h8/final1.log`), plus 15 gateway/methods + skills files 135/135, 28 method-registry/authorization files 385/385, 4 real-server files (auth default-token/modes, agent rpc-contracts, agents config-readiness) 41/41. I did NOT re-run the whole lane after stage 21 (75 minutes under load); the later stages touched `skills.ts`, `core-descriptors.ts`, `core-tool-facts.ts` and were covered by the targeted sets above.
- **Run tests with a scrubbed environment.** This shell exports `OPENCLAW_STATE_DIR=/Users/joederas/.openclaw`, `OPENCLAW_SHELL`, `OPENCLAW_CLI`, `GIT_CONFIG_PARAMETERS` (and a `GIT_EDITOR`). `sessions-diff.test.ts` (2) and `session-diff-revisions.test.ts` (6) fail with them and pass fully without (`env -u OPENCLAW_STATE_DIR -u OPENCLAW_SHELL -u OPENCLAW_CLI -u OPENCLAW_PATH_BOOTSTRAPPED -u GIT_CONFIG_PARAMETERS -u GIT_EDITOR node scripts/test-projects.mts ...`: 39/39 and 22/22). Source of both is byte-identical to upstream. Round 7's "host-environment" reds were this class; I did not isolate which variable matters.

### (b) Base-worktree comparison

`git worktree add` at the fork tip `a934b880ebd` (the fork's pre-merge tip; `8b4d9e97da8` is the upstream merge base and has none of the fork code), `pnpm install --offline --frozen-lockfile` works there (5 s, store has it); it needs the stub `ui/config/control-ui-solid.ts` copied in or the vitest projects config does not load. The upstream tree cannot be installed (multi-document lockfile, pnpm 12.15) and its build needs `@lancedb/lancedb`, which this node_modules lacks, so no pure-upstream run exists. Results at the fork tip (older versions of the same tests):

- `models-dispatch.lifecycle.integration` "models.authRefresh revokes old executable rows ...": **red at the fork tip too** (clean env; plus the "retains executable rows on failed refresh" test red there, green here). Different assertion: the fork tip failed earlier ("Unknown model: opencode/account-a-only") than the merged tree ("status ok" instead of "This model was not found"). Pre-existing as a red test; the cause is not found. Ruled out by experiment (test still red): the discovered-catalog overlay (stage 17), the gateway `allowGatewaySubagentBinding` stamping in `server-kernel.ts`, the fork refresh timer (off under vitest), Node vs Bun runtime. 1 red, accepted as pre-existing.
- `node-host/runtime.worker-supervisor`: **explained, not a defect**: the test (the upstream version, `runtime.worker-supervisor.test.ts:53`) does `mockProcessPlatform("linux")`, then `requireNodeWorkerProcessIdentity(process.pid)` reads the start time Linux-style (`/proc`), which does not exist on macOS; the supervisor command returns UNAVAILABLE ("cannot establish PID-reuse-safe identity", captured). The fork tip's older one-test version passes; sources are byte-identical to upstream. Linux-only test on a macOS host.
- `sessions-diff` / `session-diff-revisions`: environment (above); the fork tip's older versions pass (23, 12).
- 6 suites that cannot load: `sessions-create-thinking-claim`, `session-change-event.fallback`, `session-change-event`, `agents-files`, `chat-metadata-runtime.required-worker`, `system-agent-setup-control-ui` import `ui/src/...` Solid modules that do not exist in the fork UI. **Pre-existing, proven statically**: all six test files exist at the fork tip, and each imported UI module (`ui/src/api/gateway.ts`, `lib/chat/chat-metadata-store.ts`, `lib/sessions/session-capability.test-support.ts`, `components/desktop/desktop-source.ts`, `pages/model-setup/...`) exists at the merge base and upstream but not at the fork tip. Fork-UI test debt, left in place (deleting them breaks the hard-coded lists in `test/vitest-projects-config.test.ts`).

### (c) Small reds

- Workshop RPC access-loss (3): the fork's core handler is gone (decision 3); the contract is now the plugin's (`extensions/skill-workshop`). The stage-25 test change exercised the removed copy.
- `unused-archive` host-broker (6): fixed by wiring, not by loosening: added to `databaseWorkerCoreTestFiles` in `test/vitest/vitest.database-worker-core-paths.mjs`; it now runs in the `infra` project and passes 6/6.
- node-host worker-supervisor (1): explained (above).

### Rebuild + boot: NOT RUN

Source changed since the last green build (`65ec7e3451a`), but `local` has no heavy slot before midnight that I could finish in: `b-324f4e` (heavy, another session) to 10:59pm, `b-654241` (staticr-71) from 11:01pm, `b-060490` (the openclaw nightly deploy build, not mine) 11:55pm; I did not book. The 11:55pm nightly build is the natural rebuild for this tip; the boot needs an RPC call this time, not just `/` = 200 (see the Workshop finding: a registry collision does not show on static `/`). Typecheck is the only build-class evidence at this tip: `tsgo -p tsconfig.core.json` = 0 after every stage.

### Promote-readiness verdict

**NOT READY** — two items, both small compared to round 7, and neither is a regression I can attribute to a decision above:

1. **Rebuild + boot not shown at this tip** (needs the nightly slot or a heavy booking). Flips with: `build-all` green + gateway boot + one real RPC that loads plugins (e.g. `skills.workshop.list`).
2. **Workshop plugin draft RPCs rejected by the fork's protocol schema**: `skills.workshop.read {draftId}` / `applyDraft` fail validation ("unexpected property 'draftId'"): `packages/gateway-protocol/src/schema/agents-models-skills.ts` is a fork copy (459 lines off upstream, 15 conflicts in a 3-way merge; compiled validators must be regenerated). 3 red in `server-methods.workshop-contract.test.ts` (10 of 13 pass). Feature-level gap (plugin draft flow), not a crash. Either accept as debt (the fork UI's draft pages already assume these methods: `ui/src/pages/skill-workshop/*`) or schedule the schema merge as round 9.

Accepted/proven pre-existing, no action: the 6 UI-import suites; `models-dispatch.lifecycle` (1, red on the fork tip too); worker-supervisor (1, Linux-only test); 7a (13 equivalence) and deepseek effort pass-through from round 7.

### Findings for the next round (not done)

- **More whole-file fork copies of pre-refactor upstream exist.** Round 8 found five (`core-descriptors`, `core-handlers`, `cli-session-history.claude`, `system.ts`, `tool-catalog`) by following red tests. A cheap detector (`/tmp/h8` script: files where HEAD == fork tip, upstream changed since the base) lists the rest: outside UI/docs only `src/commands/models/refresh.ts`, `src/config/types.skills.ts`, `src/commands/doctor/shared/legacy-config-migrations.runtime.skills.ts` (upstream added the skill-workshop-plugin migration, which the fork's built-in Workshop contradicts), `packages/gateway-protocol/src/validator-registry.ts` (upstream -592 lines), `extensions/telegram/src/config-ui-hints.ts`, and ~25 test files. Files edited on both sides (3-way merged) are not covered by this detector. `test/non-isolated-runner.ts` and `test/vitest/vitest.shared.config.ts` are also stale copies (fork delta is only "drop the Solid pieces"); I tried upstream versions and they changed nothing for the reds, so reverted.
- The fork's `gateway.auth.token.get` is the only fork-only method I ported by hand outside the registry; `workboard.*` descriptors have a null family and rely on the aux surface to inject handlers: the parity check "advertised without a handler" is not meaningful through `coreGatewayHandlers` alone (it lists ~60 injected methods), so use the registry tests.

## Round 9 — 2026-12-18 (workshop protocol schema closed; rebuild + boot + real RPC GREEN at tip; verdict READY)

Rig: booked `b-e18389` (--queue, landed 7:56am: useless), then `b-bc3a53` heavy 11:43pm-11:53pm in the gap before the openclaw nightly (`b-060490`); it moved up by itself to 11:03pm when staticr-71 released, `rig check ... --require-booking` OK, build run, released at 11:12pm (my `b-e18389` also released). Others' bookings (`b-060490`, `b-654241`, `b-f2df95` ...) untouched. Gateway boot ran under `rig check local --kind light` OK. No pushes; main repo and `/tmp/openclaw-upstream-merge.hold` untouched. pnpm is broken: everything ran as `node ...`, tests in a scrubbed environment (`env -u OPENCLAW_STATE_DIR -u OPENCLAW_SHELL -u OPENCLAW_CLI -u OPENCLAW_PATH_BOOTSTRAPPED -u GIT_CONFIG_PARAMETERS -u GIT_EDITOR`). No Telegram tool in this session (ToolSearch "telegram": none): the heartbeat session reports. Scratch: `/tmp/h8` (round 8 logs, no worktree) and this round's `/tmp/h9-*` removed; temp HOME and gateway process removed/stopped (port 38795 free).

### Stages (commits on `sandbox/humpback`)

- 27 `eed3d4d1586` **workshop protocol schema = upstream plugin contract.** The 3 reds were `skills.workshop.read/applyDraft` rejecting `draftId` ("unexpected property"): the plugin (`extensions/skill-workshop/src/gateway-methods.ts`) validates `read`, `applyDraft` and `discardDraft` with `validateSkillsWorkshopReadParams`, and the fork's copy of `packages/gateway-protocol/src/schema/agents-models-skills.ts` had dropped three upstream fields: `draftId` on `SkillsWorkshopReadParamsSchema`, `drafts` (optional array) and the `"propose"` mode on `SkillsWorkshopListResultSchema`. Ported those three lines (upstream/main is the reference; the fork's other workshop schemas, changes/archive/restore/undo, were already identical). Compiled predicates regenerated (`protocol:gen` + `prepare-protocol-validators`). `server-methods.workshop-contract.test.ts` **13/13** (was 10/13), `agents-models-skills.test.ts` 16/16, `extensions/skill-workshop` 155/155.
- 28 `b8a35179354` **validator-registry = upstream barrel + fork-owned `validators/fork.ts`.** Found by running the whole `packages/gateway-protocol` suite after stage 27: `channels.schema.test` "dictation recovery" red (`validateTalkDictationRecoveryParams is not a function`), red on the fork tip too. This is the stale whole-file copy round 8 listed: `validator-registry.ts` was 628 lines of the pre-refactor upstream file and lacked every validator upstream added since. Now the 17-line upstream barrel (`export * from "./validators/*.js"`) plus `validators/fork.ts` with the 11 fork-only validators (activity list/subscribe/unsubscribe, vault list/save/delete, `agents.composePrompt`, `sessions.recover`, `sessions.compaction` list/branch/restore; found by diffing exported names, 11 of 484 not provided by the barrel's sources). Generated artifacts follow the new layout (`validators-fork.*` added, `validator-registry.*` removed, `predicates.d.ts` reordered). `packages/gateway-protocol` **808/808** (90 files), `check-protocol-registry` passes, `tsgo -p tsconfig.core.json` **0 errors**.

### The one "unproven" red: `models-dispatch.lifecycle.integration` — NOT fixed, pre-existing, cause not found

`models.authRefresh revokes old executable rows before discovery and config.patch applies current policy and transport`: red (1 of 4). Behavior: while the replacement account's discovery is held, `models.list` correctly drops `account-a-only`, but `sessions.send` to `opencode/account-a-only` still returns `status: ok` (the dispatch goes out with `account-a-key`) instead of "This model was not found."; the same withdrawal after a **restart** errors correctly (`withdrawn-after-restart` passes in the same file). So the in-process executable row survives `models.authRefresh` until the next gateway start. Pre-existing: red at the fork tip `a934b880ebd` (round 8, `/tmp/h8` worktree, clean env, with a different assertion: the fork tip failed earlier with "Unknown model"), and this round I re-ran it at tip with the same result. Ruled out by experiment (test still red): the fork `allowGatewaySubagentBinding` plumbing in `server-model-catalog.ts` (replaced with the upstream file), the fork discovered-catalog overlay in `model-catalog.ts` (disabled), plus round 8's refresh timer, gateway stamping in `server-kernel.ts` and Node-vs-Bun. `model-auth-refresh.ts` is byte-identical to upstream, so the stale row is held below it (prepared model runtime / dispatch resolution); I stopped there (time-box). Impact: a window after an account swap in which a model the new account does not have can still be dispatched with the old credential; fixed by a restart. A separate item for Joe, not a regression of the merge.

### Rebuild + boot at tip (the item that needed the slot)

Tip at build: `b8a35179354` (clean except the untracked/modified files that predate the round: `AGENTS.md`, `native-declarations-*.tsconfig.json`; no tracked file changed by the build, no generated drift).

- `node --import ./scripts/tsx.mjs scripts/build-all.mts`: **rc 0, 4m49s** (`time -p` real 290.6 s; slowest step write-unified-entry-dts 2m24s). No `error` lines in the log.
- Boot: `node openclaw.mjs gateway run --port 38795 --bind loopback --allow-unconfigured` with a temp HOME/state/config and `OPENCLAW_GATEWAY_TOKEN`: `/` = **200**, `/healthz` = **200**, `/readyz` `ready:true, coreReady:true, failing:[]` (21.9 s uptime). No "already registered" / collision lines in the gateway log (0).
- Real RPC through `openclaw gateway call` over WebSocket with the token:
  - `health`: ok, 19 plugins loaded including `skill-workshop`, `errors: []`, `unavailable: []`.
  - `skills.workshop.list` (the plugin's surface, the method that collided in round 8): returns `{agentId:"main", mode:"auto", root:..., skills:[], archived:[], drafts:[]}`. Note `drafts` is now in the result shape (stage 27).
  - `skills.workshop.changes`: `{changes:[]}`.
  - `skills.workshop.read {name, draftId:"nope"}`: reaches the plugin and answers the domain error `Invalid draft id "nope"`, not the protocol "unexpected property" (the stage 27 fix, live).
  - `workboard.cards.list` (fork-only, null-family, injected by the aux surface): `{cards:[], statuses:[]}`. `activity.list` `{events:[]}` and `vault.list` `{entries:[]}` (fork-only, validators relocated in stage 28).
  - Known-negative: `nope.nothing` -> `unknown method`. (My first guess `workboard.list` is not a method; the registered name is `workboard.cards.list`: not a defect.)
- Gateway stopped, port free, temp HOME removed.

### Tests this round (scrubbed environment, light, nice)

| Target                                                                                                                                   | Result                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/gateway/server-methods.workshop-contract.test.ts`                                                                                   | 13/13 (was 10/13)                                                                                                                                          |
| `packages/gateway-protocol` (90 files)                                                                                                   | 808/808 (was 807/808)                                                                                                                                      |
| `extensions/skill-workshop` (16 files)                                                                                                   | 155/155                                                                                                                                                    |
| 30 gateway `server-methods` files touching the relocated validators (vault, activity, compaction, recover, compose, sessions._, agents_) | 307/307 tests; the one failed _file_ is `agents-files.test.ts` (UI import `ui/src/api/gateway.ts`: the known fork-UI debt, one of the 6 listed in round 8) |
| `models-dispatch.lifecycle.integration`                                                                                                  | 3 pass / 1 red (above)                                                                                                                                     |

I did NOT re-run the whole 694-file `server-methods` lane (75 min under load in round 8); stages 27-28 touch only `packages/gateway-protocol`, covered by its whole suite, the typecheck and the live boot.

### Lane reds, final accounting (vs round 8: "173 -> 1 unproven + 3 protocol-schema")

| Red                                                                   | Status                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Workshop protocol schema (3)                                          | **fixed**, stage 27                                                   |
| `channels.schema.test` dictation recovery (1, found this round)       | **fixed**, stage 28                                                   |
| `models-dispatch.lifecycle` (1)                                       | pre-existing (red on the fork tip), cause not found, documented above |
| `node-host/runtime.worker-supervisor` (1)                             | explained: Linux-only test on a macOS host (round 8)                  |
| 6 suites that cannot load (fork UI has no `ui/src/...` Solid modules) | pre-existing, proven statically (round 8), fork-UI debt               |

### Promote-readiness verdict

**READY.** Evidence: build-all **rc 0** (4m49s) at tip `b8a35179354`; `tsgo -p tsconfig.core.json` **0**; gateway boot on loopback: `/` 200, `/healthz` 200, `/readyz` ready with no failing probes; **real RPCs**: `health` (skill-workshop loaded, no plugin errors), `skills.workshop.list/changes/read`, `workboard.cards.list`, `activity.list`, `vault.list` all answer, the registry log has no collision; both items round 8 left are closed (rebuild+boot shown; workshop schema 13/13); lane reds = **0 unexplained, 1 pre-existing with known behavior** (`models-dispatch.lifecycle`, stale executable row after `models.authRefresh` until restart, red on the fork tip too) + 1 Linux-only test + 6 fork-UI-import suites.

What READY does not cover (decisions for the main session / Joe, none blocks the promote):

1. `models-dispatch.lifecycle` behavior gap above (cause not found, not a merge regression).
2. Two Workshop libraries now exist (`src/skills/workshop/*` in core and `extensions/skill-workshop/src/*`); round 8 decision 3 stands, convergence is open.
3. More whole-file stale copies may remain (round 8 detector list: `src/commands/models/refresh.ts`, `src/config/types.skills.ts`, `legacy-config-migrations.runtime.skills.ts`, `extensions/telegram/src/config-ui-hints.ts`, ~25 test files; `validator-registry.ts` is now done). Files edited on both sides are not covered by that detector.
4. The promote itself (merge, push, lifting `/tmp/openclaw-upstream-merge.hold`) is the main session's.
