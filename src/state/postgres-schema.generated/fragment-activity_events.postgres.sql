-- Generated runtime DDL; the owner supplies search_path and the transaction.

CREATE TABLE "activity_events" (
  "event_id" text COLLATE "C" NOT NULL,
  "ts" bigint NOT NULL,
  "agent_id" text COLLATE "C",
  "session_key" text COLLATE "C",
  "run_id" text COLLATE "C",
  "group_key" text COLLATE "C",
  "kind" text COLLATE "C" NOT NULL,
  "status" text COLLATE "C" NOT NULL,
  "title" text COLLATE "C" NOT NULL,
  "detail_json" text COLLATE "C",
  "metrics_json" text COLLATE "C",
  "created_at" bigint NOT NULL,
  PRIMARY KEY ("event_id")
);

CREATE INDEX "idx_activity_events_agent_ts" ON "activity_events" (("agent_id") ASC NULLS FIRST, ("ts") DESC, ("event_id") ASC);

CREATE INDEX "idx_activity_events_ts" ON "activity_events" (("ts") DESC, ("event_id") ASC);
