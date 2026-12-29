#!/usr/bin/env node
// workboard_read equivalent (read-only). usage: cron-lab-read.mjs <cardId> [maxChars]
import { DatabaseSync } from "node:sqlite";
const [cardId, maxArg] = process.argv.slice(2);
const max = Number(maxArg) || 3000;
const db = new DatabaseSync(process.env.HOME + "/.openclaw/state/openclaw.sqlite");
db.exec("PRAGMA busy_timeout = 5000");
try {
  const row = db.prepare("SELECT id, data FROM workboard_cards WHERE id = ?").get(cardId);
  if (!row) {
    console.log(JSON.stringify({ error: "card not found" }));
    process.exit(1);
  }
  const p = JSON.parse(row.data);
  const card = p.card ?? p;
  console.log(
    JSON.stringify(
      {
        id: row.id,
        title: card.title,
        status: card.status,
        section: card.section,
        notes: typeof card.notes === "string" ? card.notes.slice(0, max) : card.notes,
        research: card.metadata?.research ?? null,
      },
      null,
      1,
    ),
  );
} finally {
  db.close();
}
