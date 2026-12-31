#!/usr/bin/env node
import { randomUUID } from "node:crypto";
// Deep-pipeline stage recorder (recreated 2026-12-22 from commit 77f372891e0f).
// The workboard_* agent tools are not exposed to cron sessions, so this
// replicates the write semantics of the workboard.research.stage RPC handler
// directly against the shared state DB (~/.openclaw/state/openclaw.sqlite, WAL).
import { DatabaseSync } from "node:sqlite";

const STAGES = ["research", "rescope", "design", "plan", "probe", "test", "review", "implement"];
const [cardId, stage, note] = process.argv.slice(2);
if (!cardId || !STAGES.includes(stage)) {
  console.error("usage: node cron-lab-stage.mjs <cardId> <stage> [note]");
  process.exit(2);
}
const DB_PATH = process.env.HOME + "/.openclaw/state/openclaw.sqlite";
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA busy_timeout = 5000");
try {
  const row = db.prepare("SELECT data FROM workboard_cards WHERE id = ?").get(cardId);
  if (!row) throw new Error("card not found: " + cardId);
  const persisted = JSON.parse(row.data);
  const card = persisted.card;
  const research = card.metadata?.research;
  if (!research) throw new Error("card has no research metadata");
  if (research.category !== "architecture" && research.category !== "long-horizon") {
    throw new Error("research stage pipeline is only for architecture/long-horizon cards");
  }
  const prevStage = research.stage ?? null;
  const currentIdx = prevStage ? STAGES.indexOf(prevStage) : -1;
  if (STAGES.indexOf(stage) > currentIdx + 1) {
    throw new Error("cannot skip stages: " + (prevStage ?? "(none)") + " -> " + stage);
  }
  if (card.status === "done" || card.status === "blocked") {
    throw new Error("card is " + card.status + "; deep pipeline is complete");
  }
  if (stage === prevStage) {
    console.log(JSON.stringify({ status: "idempotent-noop", id: cardId, stage: prevStage }));
    process.exit(0);
  }
  const now = Date.now();
  const trimmed = typeof note === "string" && note.trim() ? note.trim().slice(0, 400) : undefined;
  research.stageLog = [
    ...(research.stageLog ?? []),
    { stage, at: now, ...(trimmed ? { note: trimmed } : {}) },
  ];
  research.stage = stage;
  const wasImplementQueued = prevStage === "implement" && card.status === "ready";
  if (stage === "implement") card.status = "ready";
  else if (wasImplementQueued && research.userTouched !== true) card.status = "backlog";
  card.updatedAt = now;
  card.events = [...(card.events ?? []), { id: randomUUID(), kind: "edited", at: now }];
  db.prepare("UPDATE workboard_cards SET data = ? WHERE id = ?").run(
    JSON.stringify(persisted),
    cardId,
  );
  console.log(
    JSON.stringify({
      status: "ok",
      id: cardId,
      prevStage,
      stage,
      status2: card.status,
      noteLen: trimmed?.length ?? 0,
    }),
  );
} finally {
  db.close();
}
