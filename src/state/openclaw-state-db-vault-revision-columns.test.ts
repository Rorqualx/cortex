import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../test/helpers/temp-dir.js";
import { requireNodeSqlite } from "../infra/node-sqlite.js";
import { encryptSecret, loadOrCreateVaultKey } from "../secrets/vault/crypto.js";
import { getVaultSession, saveVaultSecret } from "../secrets/vault/store.js";
import { closeStateDatabaseForTest } from "../test-utils/database-cleanup.js";
import { assertOpenClawDatabasesReady } from "./openclaw-database-preflight.js";
import { OPENCLAW_STATE_SCHEMA_VERSION } from "./openclaw-state-db-contract.js";
import { openOpenClawStateDatabase } from "./openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "./openclaw-state-db.paths.js";
import { OPENCLAW_STATE_SCHEMA_SQL } from "./openclaw-state-schema.js";

const tempDirs = useAutoCleanupTempDirTracker(afterEach);

afterEach(async () => {
  await closeStateDatabaseForTest();
  vi.unstubAllEnvs();
});

/** A current-version database from before the revision columns, holding one cached login. */
function createPreRevisionStateDatabase(env: NodeJS.ProcessEnv): void {
  const pathname = resolveOpenClawStateSqlitePath(env);
  fs.mkdirSync(path.dirname(pathname), { recursive: true });
  const key = loadOrCreateVaultKey(env);
  const secret = encryptSecret(JSON.stringify({ kind: "bearer", token: "synthetic" }), key);
  const token = encryptSecret("cached-token", key);
  const { DatabaseSync } = requireNodeSqlite();
  const database = new DatabaseSync(pathname);
  try {
    database.exec("PRAGMA journal_mode = WAL;");
    database.exec(OPENCLAW_STATE_SCHEMA_SQL);
    database.exec("ALTER TABLE vault_secret DROP COLUMN cred_revision;");
    database.exec("ALTER TABLE vault_session DROP COLUMN secret_revision;");
    database.exec(`PRAGMA user_version = ${OPENCLAW_STATE_SCHEMA_VERSION};`);
    database
      .prepare(
        `INSERT INTO schema_meta
           (meta_key, role, schema_version, agent_id, app_version, created_at, updated_at)
         VALUES ('primary', 'global', ?, NULL, NULL, 1, 1)`,
      )
      .run(OPENCLAW_STATE_SCHEMA_VERSION);
    database
      .prepare(
        `INSERT INTO vault_secret
           (name, host_allowlist_json, value_iv, value_cipher, value_tag,
            auth_kind, auth_config_json, created_at, updated_at)
         VALUES ('site', '["example.test"]', ?, ?, ?, 'bearer', '{"kind":"bearer"}', 1, 1)`,
      )
      .run(secret.iv, secret.ciphertext, secret.tag);
    database
      .prepare(
        `INSERT INTO vault_session
           (name, host, token_iv, token_cipher, token_tag, expires_at, created_at)
         VALUES ('site', 'example.test', ?, ?, ?, 10000, 1)`,
      )
      .run(token.iv, token.ciphertext, token.tag);
  } finally {
    database.close();
  }
}

function readRevisionSchema(database: ReturnType<typeof openOpenClawStateDatabase>["db"]) {
  return database
    .prepare(
      `SELECT m.name AS tableName, c.name, c.type, c."notnull", c.dflt_value
         FROM sqlite_schema AS m, pragma_table_info(m.name) AS c
        WHERE m.name IN ('vault_secret', 'vault_session')
          AND c.name IN ('cred_revision', 'secret_revision')
        ORDER BY m.name`,
    )
    .all();
}

const revisionSchema = [
  {
    tableName: "vault_secret",
    name: "cred_revision",
    type: "INTEGER",
    notnull: 0,
    dflt_value: null,
  },
  {
    tableName: "vault_session",
    name: "secret_revision",
    type: "INTEGER",
    notnull: 0,
    dflt_value: null,
  },
];

it("adds the vault credential revision columns during gateway startup", async () => {
  const stateDir = fs.realpathSync.native(tempDirs.make("vault-revision-columns-"));
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
  const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };
  const options = { env, now: 1_000 };
  createPreRevisionStateDatabase(env);

  // The gateway's startup gate, which refused this database as "requires repair".
  await assertOpenClawDatabasesReady({ env, operation: "gateway-startup", config: {} });
  const { db } = openOpenClawStateDatabase(options);

  expect(readRevisionSchema(db)).toEqual(revisionSchema);
  // Neither row has a revision yet, so a login cached before the upgrade is still served.
  expect(getVaultSession("site", "example.test", options)).toBe("cached-token");
  saveVaultSecret(
    { name: "site", authKind: "bearer", token: "rotated", hostAllowlist: ["example.test"] },
    options,
  );
  expect(getVaultSession("site", "example.test", options)).toBeUndefined();

  // The next start finds nothing left to add and keeps the rows.
  await closeStateDatabaseForTest();
  await assertOpenClawDatabasesReady({ env, operation: "gateway-startup", config: {} });
  const reopened = openOpenClawStateDatabase(options).db;
  expect(readRevisionSchema(reopened)).toEqual(revisionSchema);
  expect(reopened.prepare("SELECT cred_revision FROM vault_secret").get()).toEqual({
    cred_revision: 1,
  });
});

// Builds before this one added the columns as NOT NULL DEFAULT 0 on any writable open.
it("starts on the constrained columns an earlier build could already have added", async () => {
  const stateDir = fs.realpathSync.native(tempDirs.make("vault-revision-constrained-"));
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
  const env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };
  const options = { env, now: 1_000 };
  createPreRevisionStateDatabase(env);
  const { DatabaseSync } = requireNodeSqlite();
  const database = new DatabaseSync(resolveOpenClawStateSqlitePath(env));
  database.exec("ALTER TABLE vault_secret ADD COLUMN cred_revision INTEGER NOT NULL DEFAULT 0;");
  database.exec("ALTER TABLE vault_session ADD COLUMN secret_revision INTEGER NOT NULL DEFAULT 0;");
  database.close();

  await assertOpenClawDatabasesReady({ env, operation: "gateway-startup", config: {} });

  expect(readRevisionSchema(openOpenClawStateDatabase(options).db)).toEqual(
    revisionSchema.map(({ tableName, name, type }) => ({
      tableName,
      name,
      type,
      notnull: 1,
      dflt_value: "0",
    })),
  );
  expect(getVaultSession("site", "example.test", options)).toBe("cached-token");
});
