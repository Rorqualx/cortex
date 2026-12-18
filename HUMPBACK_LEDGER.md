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
