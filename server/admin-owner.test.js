import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { getAdminPasswordHash, updateAdminPassword } from "./admin-credentials.js";
import { getDeletionCatalog } from "./data-exports.js";
import { deleteInactiveExportHistory } from "./export-history.js";

test("owner password changes persist and invalidate staff sessions only", async () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE admin_credentials (username TEXT PRIMARY KEY, password_hash TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE admin_sessions (sid TEXT PRIMARY KEY, session_json TEXT NOT NULL);
    INSERT INTO admin_sessions VALUES ('staff', '{"cookie":{},"admin":true}');
    INSERT INTO admin_sessions VALUES ('owner', '{"cookie":{},"owner":true}');
  `);
  try {
    assert.equal(await getAdminPasswordHash(db, "missing@example.test", "environment-hash"), "environment-hash");
    const invalidated = await updateAdminPassword(db, false, "admin@example.test", "new-hash", "2026-12-04 00:00:00");
    assert.equal(invalidated, 1);
    assert.equal(await getAdminPasswordHash(db, "admin@example.test", "fallback"), "new-hash");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM admin_sessions WHERE sid='staff'").get().count, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM admin_sessions WHERE sid='owner'").get().count, 1);
  } finally {
    db.close();
  }
});

test("owner export-history cleanup removes inactive jobs and preserves active jobs", async () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE data_export_jobs (id TEXT PRIMARY KEY, storage_key TEXT, status TEXT, created_at TEXT);
    INSERT INTO data_export_jobs VALUES
      ('done','exports/done.csv','completed','2026-12-01'),
      ('failed','', 'failed','2026-12-02'),
      ('queued','', 'queued','2026-12-03'),
      ('running','', 'running','2026-12-04');
  `);
  const removedFiles = [];
  try {
    const result = await deleteInactiveExportHistory(
      db,
      async (storageKey) => removedFiles.push(storageKey),
    );
    assert.deepEqual(result, { deletedCount: 2, failedCount: 0, activePreserved: 2 });
    assert.deepEqual(removedFiles, ["exports/done.csv"]);
    assert.deepEqual(db.prepare("SELECT id FROM data_export_jobs ORDER BY id").all().map(({ id }) => id), ["queued", "running"]);
  } finally {
    db.close();
  }
});

test("owner deletion catalog protects stored admin credentials", () => {
  const protectedTables = getDeletionCatalog({ owner: true }).protectedTables.map(({ table }) => table);
  assert.ok(protectedTables.includes("admin_credentials"));
  assert.ok(protectedTables.includes("admin_sessions"));
});
