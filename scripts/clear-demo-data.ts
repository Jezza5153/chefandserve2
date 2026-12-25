/**
 * Removes the rows that `src/lib/db/seed-demo.ts` made, and nothing else. It never adds anything.
 *
 *   npx tsx scripts/clear-demo-data.ts                              count only
 *   npx tsx scripts/clear-demo-data.ts --execute                    remove
 *   scripts/with-prod-env.sh scripts/clear-demo-data.ts [--execute] the same on production
 *
 * All or nothing: when a demo row is tied to something real, it says so and removes nothing.
 */
import "./lib/ops-db.mjs";

import { clearDemoData } from "@/lib/domain/demo-data";

async function main() {
  const execute = process.argv.includes("--execute");
  const { found, blockers, removed } = await clearDemoData({ execute });
  console.table(found);
  for (const b of blockers) console.log(`Stop: ${b}`);
  console.log(
    removed
      ? "Removed."
      : blockers.length
        ? "Nothing removed. Look at the points above first."
        : "Nothing removed. Start again with --execute to remove these rows.",
  );
  if (blockers.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
