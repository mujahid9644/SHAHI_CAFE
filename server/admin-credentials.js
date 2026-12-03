export async function getAdminPasswordHash(db, username, fallbackHash) {
  const row = await db.prepare("SELECT password_hash AS passwordHash FROM admin_credentials WHERE username=?").get(username);
  return row?.passwordHash || fallbackHash;
}

export async function updateAdminPassword(db, isPostgres, username, passwordHash, updatedAt) {
  const upsertSql = `
    INSERT INTO admin_credentials (username,password_hash,updated_at) VALUES (?,?,?)
    ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,updated_at=excluded.updated_at
  `;
  const invalidateSql = "DELETE FROM admin_sessions WHERE session_json LIKE ?";
  const adminSessionPattern = '%"admin":true%';

  if (isPostgres) {
    return db.transaction(async (tx) => {
      await tx.prepare(upsertSql).run(username, passwordHash, updatedAt);
      const result = await tx.prepare(invalidateSql).run(adminSessionPattern);
      return Number(result.changes || 0);
    })();
  }

  let invalidatedSessions = 0;
  db.transaction(() => {
    db.prepare(upsertSql).run(username, passwordHash, updatedAt);
    invalidatedSessions = db.prepare(invalidateSql).run(adminSessionPattern).changes;
  })();
  return invalidatedSessions;
}
