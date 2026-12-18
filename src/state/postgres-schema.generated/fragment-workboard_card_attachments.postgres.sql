-- Generated runtime DDL; the owner supplies search_path and the transaction.

CREATE TABLE "workboard_card_attachments" (
  "id" text COLLATE "C" NOT NULL,
  "card_id" text COLLATE "C" NOT NULL,
  "version" bigint NOT NULL DEFAULT 1,
  "data" text COLLATE "C" NOT NULL,
  "content" bytea DEFAULT NULL,
  PRIMARY KEY ("id")
);

CREATE INDEX "idx_workboard_card_attachments_card_id" ON "workboard_card_attachments" (("card_id") ASC);
