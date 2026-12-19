-- Generated runtime DDL; the owner supplies search_path and the transaction.

CREATE TABLE "workboard_notification_subscriptions" (
  "id" text COLLATE "C" NOT NULL,
  "version" bigint NOT NULL DEFAULT 1,
  "data" text COLLATE "C" NOT NULL,
  PRIMARY KEY ("id")
);
