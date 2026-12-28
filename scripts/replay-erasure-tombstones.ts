/**
 * After a backup is put back: erase again whoever was erased since that backup was made.
 * Required before the restored database is used for anything (docs/privacy/backup-erasure-policy.md).
 *
 *   npx tsx scripts/replay-erasure-tombstones.ts             # count only
 *   npx tsx scripts/replay-erasure-tombstones.ts --execute   # erase
 *
 * Needs RATE_LIMIT_HASH_SECRET of production: the mail addresses on record are hashed with it.
 * Prints numbers, never a name. Can be run again.
 */
import "./lib/ops-db.mjs";

import { describe, replayErasures } from "./lib/replay-erasures";

const execute = process.argv.includes("--execute");

replayErasures({ execute })
  .then((report) => {
    console.log(describe(report, execute));
    process.exit(0);
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
