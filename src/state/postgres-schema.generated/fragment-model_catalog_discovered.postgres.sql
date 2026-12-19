-- Generated runtime DDL; the owner supplies search_path and the transaction.

CREATE TABLE "model_catalog_discovered" (
  "provider" text COLLATE "C" NOT NULL,
  "model_id" text COLLATE "C" NOT NULL,
  "ref" text COLLATE "C" NOT NULL,
  "merge_key" text COLLATE "C" NOT NULL,
  "name" text COLLATE "C",
  "status" text COLLATE "C" NOT NULL DEFAULT 'active',
  "source" text COLLATE "C" NOT NULL DEFAULT 'models',
  "created_remote_ms" bigint,
  "first_seen_at_ms" bigint NOT NULL,
  "last_seen_at_ms" bigint NOT NULL,
  "deprecated_at_ms" bigint,
  "raw_json" text COLLATE "C" NOT NULL,
  "updated_at" bigint NOT NULL,
  PRIMARY KEY ("provider", "model_id")
);

CREATE INDEX "idx_model_catalog_discovered_provider_status" ON "model_catalog_discovered" (("provider") ASC, ("status") ASC, ("model_id") ASC);
