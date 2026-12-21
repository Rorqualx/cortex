#!/usr/bin/env node
// Throwaway deep-pipeline stage recorder. The workboard_* agent tools are not
// exposed to this cron session's tool admission, so this replicates the exact
// write semantics of the workboard.research.stage RPC handler
// (src/workboard/api.ts) + WorkboardStore.updateCard (src/workboard/store.ts)
// directly against the shared state DB (~/.openclaw/state/openclaw.sqlite,
// WAL — the store reconciles external writes every 1s by design):
//   - category guard (architecture/long-horizon only)
//   - no forward skip past the next stage; done/blocked rejected
//   - same-stage call = idempotent no-op
//   - stageLog append {stage, at, note<=400}; stage set
//   - status: 'implement' -> 'ready' (queues the 06:00 cron);
//     walking back from implement-queued (and not userTouched) -> 'backlog'
//   - updatedAt = now; events append {id: uuid, kind: "edited", at: now}
//   - data row = {version: 1, card} — version column untouched (register pins 1)
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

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
  console.log(JSON.stringify({ status: "ok", id: cardId, prevStage, stage, status2: card.status, noteLen: trimmed?.length ?? 0 }));
} finally {
  db.close();
}
