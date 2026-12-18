-- Generated runtime DDL; the owner supplies search_path and the transaction.

CREATE TABLE "vault_session" (
  "name" text COLLATE "C" NOT NULL,
  "host" text COLLATE "C" NOT NULL,
  "token_iv" text COLLATE "C" NOT NULL,
  "token_cipher" text COLLATE "C" NOT NULL,
  "token_tag" text COLLATE "C" NOT NULL,
  "expires_at" bigint NOT NULL,
  "secret_revision" bigint,
  "created_at" bigint NOT NULL,
  PRIMARY KEY ("name", "host")
);
