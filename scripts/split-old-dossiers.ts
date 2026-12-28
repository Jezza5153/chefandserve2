/**
 * Makes one row of every note in the block of the old system, for all chefs and clients.
 *
 *   scripts/with-prod-env.sh scripts/split-old-dossiers.ts            counts only, writes nothing
 *   scripts/with-prod-env.sh scripts/split-old-dossiers.ts --write    writes the rows
 *
 * It shows numbers, never a name or a text. First run it without `--write`: "not lossless" has to be 0.
 * Somebody of whom a word would get lost is left out. The block in `chefs.notes` and `clients.notes` is
 * not touched, and a second run adds nothing.
 */
import "./lib/ops-db.mjs";

import { recordAuditCore } from "@/lib/audit";
import { copyOldDossiers } from "@/lib/domain/dossier-notes";

const args = process.argv.slice(2);
const write = args.includes("--write");
if (args.some((arg) => arg !== "--write")) {
  console.error("Usage: split-old-dossiers.ts [--write]");
  process.exit(2);
}

async function main() {
  const counts = await copyOldDossiers({ write });
  for (const [who, n] of Object.entries(counts)) {
    console.log(
      `${who}: ${n.people} people, ${n.notes} notes, ${n.undated} without a date, ` +
        `${n.added} ${write ? "written" : "to write"}, not lossless: ${n.notLossless}`,
    );
  }
  if (write) {
    await recordAuditCore({ userId: null, action: "dossier.old_notes_copied", resource: "dossier_notes", after: counts });
  } else {
    console.log("Nothing was written. Add --write to do it.");
  }
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    // The message of the database can hold the text of a note.
    console.error("Stopped:", err instanceof Error ? err.name : "unknown error");
    process.exit(1);
  },
);
