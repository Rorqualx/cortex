-- Generated runtime DDL; the owner supplies search_path and the transaction.

CREATE TABLE "vault_secret" (
  "name" text COLLATE "C" NOT NULL,
  "host_allowlist_json" text COLLATE "C" NOT NULL,
  "header_template" text COLLATE "C" NOT NULL DEFAULT '',
  "value_iv" text COLLATE "C" NOT NULL,
  "value_cipher" text COLLATE "C" NOT NULL,
  "value_tag" text COLLATE "C" NOT NULL,
  "approval_policy" text COLLATE "C" NOT NULL DEFAULT 'ask',
  "auth_kind" text COLLATE "C" NOT NULL DEFAULT 'bearer',
  "auth_config_json" text COLLATE "C" NOT NULL DEFAULT '{}',
  "credential_type" text COLLATE "C",
  "description" text COLLATE "C",
  "cred_revision" bigint,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL,
  PRIMARY KEY ("name")
);
