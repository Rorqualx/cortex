#!/usr/bin/env node
// workboard_list equivalent (read-only) for cron sessions.
// usage: cron-lab-list.mjs [boardId] [--pipeline|--inflight]
import { DatabaseSync } from "node:sqlite";
const DB_PATH = process.env.HOME + "/.openclaw/state/openclaw.sqlite";
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA busy_timeout = 5000");
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const mode = process.argv.find((a) => a.startsWith("--")) ?? "--pipeline";
const boardId = args[0] ?? "self-improvement-lab";
const TERMINAL = new Set(["implement", "ready", "done", "blocked"]);
try {
  const rows = db.prepare("SELECT id, data FROM workboard_cards").all();
  const mine = [];
  for (const row of rows) {
    let p;
    try {
      p = JSON.parse(row.data);
    } catch {
      continue;
    }
    const card = p.card ?? p;
    const bid = card.metadata?.automation?.boardId ?? "default";
    if (bid !== boardId) continue;
    const r = card.metadata?.research;
    const cat = r?.category;
    const stage = r?.stage;
    if (cat !== "architecture" && cat !== "long-horizon") continue;
    if (!stage) continue;
    if (
      mode === "--inflight" &&
      (stage === "research" || TERMINAL.has(stage) || TERMINAL.has(card.status))
    )
      continue;
    if (mode === "--pipeline" && (TERMINAL.has(stage) || TERMINAL.has(card.status))) continue;
    mine.push({
      id: row.id,
      short: row.id.slice(0, 8),
      title: (card.title ?? "").slice(0, 85),
      status: card.status,
      section: card.section,
      position: card.position,
      category: cat,
      stage,
      lastLog: (r?.stageLog ?? []).slice(-1)[0] ?? null,
      updatedAt: card.updatedAt,
    });
  }
  mine.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  console.log(JSON.stringify({ boardId, mode, count: mine.length, cards: mine }, null, 1));
} finally {
  db.close();
}
