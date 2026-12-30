#!/usr/bin/env node
// workboard_block equivalent (write) for cron sessions.
// Replicates the essential persisted semantics of workboard.cards.block:
// status -> blocked, failureCount+1, reason comment, failed notification,
// moved event, updatedAt. usage: cron-lab-block.mjs <cardId> [reason]
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const [cardId, ...rest] = process.argv.slice(2);
const reason = rest.join(" ").trim().slice(0, 2000) || "Workboard card blocked.";
if (!cardId) {
  console.error("usage: node cron-lab-block.mjs <cardId> [reason]");
  process.exit(2);
}
const db = new DatabaseSync(process.env.HOME + "/.openclaw/state/openclaw.sqlite");
db.exec("PRAGMA busy_timeout = 5000");
try {
  const row = db.prepare("SELECT data FROM workboard_cards WHERE id = ?").get(cardId);
  if (!row) throw new Error("card not found: " + cardId);
  const persisted = JSON.parse(row.data);
  const card = persisted.card ?? persisted;
  if (card.status === "blocked") {
    console.log(JSON.stringify({ status: "idempotent-noop", id: cardId }));
    process.exit(0);
  }
  if (card.status === "done") throw new Error("card is done; cannot block");
  const now = Date.now();
  const prevStatus = card.status;
  const metadata = card.metadata ?? {};
  card.status = "blocked";
  card.updatedAt = now;
  card.events = [
    ...(card.events ?? []),
    { id: randomUUID(), kind: "moved", at: now, fromStatus: prevStatus, toStatus: "blocked" },
  ];
  metadata.failureCount = (metadata.failureCount ?? 0) + 1;
  metadata.comments = [
    ...(metadata.comments ?? []),
    { id: randomUUID(), body: reason, createdAt: now },
  ].slice(-50);
  metadata.notifications = [
    ...(metadata.notifications ?? []),
    { id: randomUUID(), kind: "failed", createdAt: now, message: reason.slice(0, 240) },
  ].slice(-50);
  card.metadata = metadata;
  db.prepare("UPDATE workboard_cards SET data = ? WHERE id = ?").run(
    JSON.stringify(persisted),
    cardId,
  );
  console.log(
    JSON.stringify({
      status: "ok",
      id: cardId,
      prevStatus,
      blocked: true,
      reasonLen: reason.length,
    }),
  );
} finally {
  db.close();
}
