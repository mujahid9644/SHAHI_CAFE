export async function deleteInactiveExportHistory(db, removeStoredFile, onError = () => {}) {
  const jobs = await db.prepare(`
    SELECT id,storage_key AS storageKey
    FROM data_export_jobs
    WHERE status IN ('completed','failed')
    ORDER BY created_at,id
  `).all();
  let deletedCount = 0;
  let failedCount = 0;

  for (const job of jobs) {
    try {
      if (job.storageKey) await removeStoredFile(job.storageKey);
      const result = await db.prepare(`
        DELETE FROM data_export_jobs
        WHERE id=? AND status IN ('completed','failed')
      `).run(job.id);
      deletedCount += Number(result.changes || 0);
    } catch (error) {
      failedCount += 1;
      onError(error, job.id);
    }
  }

  const active = await db.prepare("SELECT COUNT(*) AS count FROM data_export_jobs WHERE status IN ('queued','running')").get();
  return {
    deletedCount,
    failedCount,
    activePreserved: Number(active.count),
  };
}
