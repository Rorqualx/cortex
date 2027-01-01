#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.env.HOME + "/.openclaw/state/openclaw.sqlite");
db.exec("PRAGMA busy_timeout = 5000");
try {
  for (const t of ["workboard_boards", "workboard_cards", "workboard_card_attachments"]) {
    console.log(
      t + " cols:",
      JSON.stringify(
        db
          .prepare("PRAGMA table_info(" + t + ")")
          .all()
          .map((c) => c.name),
      ),
    );
  }
  const row = db.prepare("SELECT * FROM workboard_cards LIMIT 1").get();
  console.log("sample row keys:", JSON.stringify(Object.keys(row)));
  const p = JSON.parse(row.data);
  console.log("persisted top keys:", JSON.stringify(Object.keys(p)));
  const c = p.card ?? p;
  console.log("card keys:", JSON.stringify(Object.keys(c)));
  console.log(
    "sample card:",
    JSON.stringify({
      id: row.id,
      boardish: {
        board: c.board,
        boardId: c.boardId,
        project: c.project,
        projectId: c.projectId,
        list: c.list,
        column: c.column,
        lane: c.lane,
      },
      title: c.title,
      status: c.status,
      meta: c.metadata && Object.keys(c.metadata),
    }),
  );
  const boards = db.prepare("SELECT * FROM workboard_boards").all();
  console.log("boards:", JSON.stringify(boards));
} finally {
  db.close();
}
