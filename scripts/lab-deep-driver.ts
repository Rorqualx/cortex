import fs from "node:fs";
import { openWorkboardCoreStore } from "../src/workboard/core-db-store.js";
import { createWorkboardGatewayHandlers } from "../src/workboard/api.js";

// Throwaway deep-pipeline driver (cron worktree only): calls the exact gateway
// RPC handlers (workboard.cards.list/read/block, workboard.research.stage) against
// the live state DB from an external connection — the pattern the store's
// data_version watcher explicitly supports (CLI vs gateway commits).

const argv = process.argv.slice(2);
const cmd = argv[0];
const args: Record<string, string> = {};
for (let i = 1; i < argv.length; i += 2) {
  const key = argv[i];
  if (!key || !key.startsWith("--")) continue;
  args[key.slice(2)] = argv[i + 1] ?? "";
}

const METHODS: Record<string, string> = {
  list: "workboard.cards.list",
  read: "workboard.cards.read",
  stage: "workboard.research.stage",
  block: "workboard.cards.block",
};
const method = METHODS[cmd ?? ""];
if (!method) {
  fs.writeSync(2, "usage: lab-deep-driver.ts list|read|stage|block [--k v ...]\n");
  process.exit(2);
}

const store = openWorkboardCoreStore(process.env);
const handlers = createWorkboardGatewayHandlers(store);
try {
  const fn = handlers[method] as unknown as (p: Record<string, unknown>) => Promise<unknown>;
  const res = await fn(args);
  fs.writeSync(1, JSON.stringify(res) + "\n");
  process.exit(0);
} catch (e) {
  fs.writeSync(2, "ERROR: " + (e instanceof Error ? e.message : String(e)) + "\n");
  process.exit(1);
}
