-- Generated runtime DDL; the owner supplies search_path and the transaction.

CREATE TABLE "vault_secret_grant" (
  "name" text COLLATE "C" NOT NULL,
  "host" text COLLATE "C" NOT NULL,
  "decision" text COLLATE "C" NOT NULL,
  "granted_at" bigint NOT NULL,
  PRIMARY KEY ("name", "host")
);
