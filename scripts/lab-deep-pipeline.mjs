#!/usr/bin/env bun
/**
 * Deep-pipeline lab runner — drives the REAL workboard store + gateway handler
 * code in-process against the live state DB (same path the CLI uses).
 * Usage:
 *   bun scripts/lab-deep-pipeline.mjs list
 *   bun scripts/lab-deep-pipeline.mjs read --id <cardId>
 *   bun scripts/lab-deep-pipeline.mjs stage --id <cardId> --stage <stage> [--note "..."]
 *   bun scripts/lab-deep-pipeline.mjs block --id <cardId> --reason "..."
 */
import { openWorkboardCoreStore } from "../src/workboard/core-db-store.js";
import { createWorkboardGatewayHandlers } from "../src/workboard/api.js";

const args = process.argv.slice(2);
const cmd = args[0] ?? "list";
function opt(name) {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = args[i + 1];
  return v && !v.startsWith("--") ? v : undefined;
}

const store = await openWorkboardCoreStore();
const handlers = createWorkboardGatewayHandlers(store);

try {
  if (cmd === "list") {
    const { cards } = await handlers["workboard.cards.list"]({ boardId: "self-improvement-lab" });
    const rows = cards.map((c) => ({
      id: c.id,
      title: c.title,
      status: c.status,
      section: c.section,
      position: c.position,
      category: c.metadata?.research?.category ?? null,
      stage: c.metadata?.research?.stage ?? null,
      probeBaseline: c.metadata?.research?.probeBaseline,
      probeResult: c.metadata?.research?.probeResult,
    }));
    console.log(JSON.stringify({ count: rows.length, cards: rows }, null, 1));
  } else if (cmd === "read") {
    const { card } = await handlers["workboard.cards.read"]({ id: opt("id") });
    console.log(JSON.stringify(card, null, 1));
  } else if (cmd === "stage") {
    const out = await handlers["workboard.research.stage"]({
      id: opt("id"),
      stage: opt("stage"),
      ...(opt("note") ? { note: opt("note") } : {}),
    });
    const c = out.card;
    console.log(
      JSON.stringify({
        ok: true,
        id: c.id,
        status: c.status,
        stage: c.metadata?.research?.stage,
        stageLogTail: (c.metadata?.research?.stageLog ?? []).slice(-2),
      }),
    );
  } else if (cmd === "block") {
    const out = await handlers["workboard.cards.block"]({
      id: opt("id"),
      reason: opt("reason") ?? "Workboard card blocked.",
    });
    console.log(JSON.stringify({ ok: true, id: out.card.id, status: out.card.status }));
  } else {
    console.error(`unknown command: ${cmd}`);
    process.exitCode = 2;
  }
} catch (err) {
  console.error(`ERROR: ${err?.message ?? String(err)}`);
  process.exitCode = 1;
} finally {
  try {
    store.close?.();
  } catch {}
  process.exit(process.exitCode ?? 0);
}
