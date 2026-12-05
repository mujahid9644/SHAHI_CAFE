import assert from "node:assert/strict";
import test from "node:test";
import { initializePostgresDatabase } from "./postgres.js";

test("PostgreSQL initialization skips repeated schema DDL after its version marker is recorded", async () => {
  const queries = [];
  let released = false;
  const client = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (sql === "SELECT to_regclass('app_seed_flags') AS table_name") return { rowCount: 1, rows: [{ table_name: "app_seed_flags" }] };
      if (sql === "SELECT 1 FROM app_seed_flags WHERE flag=$1") return { rowCount: 1, rows: [{ "?column?": 1 }] };
      return { rowCount: 0, rows: [] };
    },
    release() {
      released = true;
    },
  };

  await initializePostgresDatabase({ pool: { connect: async () => client } }, "test-secret");

  assert.equal(queries.some(({ sql }) => sql.includes("CREATE TABLE IF NOT EXISTS menu_items")), false);
  assert.equal(queries.at(-1).sql, "COMMIT");
  assert.equal(released, true);
});

test("PostgreSQL initialization records its schema marker after the first complete setup", async () => {
  const schemaVersionFlag = "postgres-schema-init-v2";
  const queries = [];
  let initialized = false;
  const client = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      if (sql === "SELECT to_regclass('app_seed_flags') AS table_name") return { rowCount: 1, rows: [{ table_name: "app_seed_flags" }] };
      if (sql === "SELECT 1 FROM app_seed_flags WHERE flag=$1") {
        return { rowCount: values[0] === schemaVersionFlag && initialized ? 1 : values[0] === schemaVersionFlag ? 0 : 1, rows: [{}] };
      }
      if (sql === "INSERT INTO app_seed_flags (flag) VALUES ($1) ON CONFLICT DO NOTHING" && values[0] === schemaVersionFlag) {
        initialized = true;
      }
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const db = { pool: { connect: async () => client } };

  await initializePostgresDatabase(db, "test-secret");
  const firstSetupDdlCount = queries.filter(({ sql }) => /^(CREATE|ALTER)/.test(sql)).length;
  await initializePostgresDatabase(db, "test-secret");
  const totalDdlCount = queries.filter(({ sql }) => /^(CREATE|ALTER)/.test(sql)).length;
  const repeatedDdl = queries.filter(({ sql }) => /^(CREATE|ALTER)/.test(sql)).slice(firstSetupDdlCount);

  assert.ok(firstSetupDdlCount > 0);
  assert.equal(totalDdlCount, firstSetupDdlCount + 3);
  assert.match(repeatedDdl[0].sql, /CREATE TABLE IF NOT EXISTS menu_categories/);
  assert.match(repeatedDdl[1].sql, /CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_categories_name_lower/);
  assert.equal(repeatedDdl[2].sql, "ALTER TABLE menu_categories ENABLE ROW LEVEL SECURITY");
  assert.equal(initialized, true);
});
