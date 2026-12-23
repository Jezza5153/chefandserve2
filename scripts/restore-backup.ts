/**
 * Put a nightly backup back into a TEST database. Without --execute it only shows what would
 * happen. It refuses every database that is not on the list in scripts/lib/databases.mjs.
 *
 *   npx tsx scripts/restore-backup.ts                      # newest file, compare only
 *   npx tsx scripts/restore-backup.ts --name=db/…backup    # another file from the bucket
 *   npx tsx scripts/restore-backup.ts --file=./x.backup    # a file you downloaded
 *   npx tsx scripts/restore-backup.ts --execute            # replace everything in the database
 *
 * Needs BACKUP_ENCRYPTION_KEY and, without --file, the BACKUP_R2_* settings.
 * The whole procedure: workers/README.md, "Restoring".
 */
import "./lib/test-db.mjs";

import { readFileSync } from "node:fs";

import { db } from "@/lib/db/client";
import { restoreDrills } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";

import { open, PREFIX } from "../workers/_backup";
import { backupStore } from "../workers/_r2";

import { restore } from "./lib/restore";

const option = (key: string) => process.argv.find((a) => a.startsWith(`--${key}=`))?.slice(key.length + 3);
const execute = process.argv.includes("--execute");

async function fetchFile(): Promise<{ name: string; file: Buffer }> {
  const path = option("file");
  if (path) return { name: path, file: readFileSync(path) };
  const store = backupStore();
  const name = option("name") ?? (await store.list(PREFIX)).sort((a, b) => +a.at - +b.at).at(-1)?.name;
  if (!name) throw new Error("Er staat geen backup in de bucket.");
  return { name, file: await store.get(name) };
}

async function main() {
  const { name, file } = await fetchFile();
  const backup = open(file, process.env.BACKUP_ENCRYPTION_KEY);
  console.log(`${name}, gemaakt op ${backup.takenAt}`);

  const report = await withTx((tx) => restore(tx, backup, { execute }));
  console.table(report.tables.filter((t) => t.inBackup > 0 || t.inDatabase > 0));
  if (report.unknown.length > 0) console.log(`Deze database mist: ${report.unknown.join(", ")}. Draai eerst alle migraties.`);
  if (!report.written) return console.log("Er is niets veranderd. Met --execute wordt de inhoud van deze database vervangen.");

  await db.insert(restoreDrills).values({
    target: "neon_dev_branch",
    rowCountSpotCheck: report.tables.reduce((n, t) => n + t.inBackup, 0),
    result: report.broken.length > 0 ? "data_mismatch" : "ok",
    notes: [name, ...report.broken].join("; "),
  });
  console.log(report.broken.length > 0 ? `Teruggezet, maar deze relaties kloppen niet: ${report.broken.join(", ")}` : "Teruggezet en gecontroleerd.");
  console.log("Nu eerst: npx tsx scripts/replay-erasure-tombstones.ts, en daarna met --execute. Dan pas gebruiken.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
