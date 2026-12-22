/**
 * Nightly encrypted backup of the database to its own bucket. Started by the supervisor when
 * BACKUP_ENABLED=true. What is and is not in it: `_backup.ts`. Setting up and restoring:
 * README.md, "Backup".
 */
import { makeBackup } from "./_backup";
import { log, sql } from "./_lib";
import { backupStore } from "./_r2";

makeBackup({ sql, store: backupStore(), key: process.env.BACKUP_ENCRYPTION_KEY })
  .then((r) => {
    log(`backup: ${r.name}, ${r.tables} tables, ${r.rows} rows, ${r.size} bytes, ${r.removed} old files removed`);
    process.exit(0);
  })
  .catch((err) => {
    console.error("[backup] FAILED:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
