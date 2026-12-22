/**
 * Takes over future shifts, the chefs on them and open hours from the old planning system.
 * Shows what it would do; only --execute saves. How to use it, step by step:
 * docs/ops/moving-from-the-old-system.md
 *
 *   scripts/with-prod-env.sh scripts/import-old-shifts.ts --cutover=2027-02-01 \
 *     --shifts=~/overstap/diensten.csv --chefs=~/overstap/chefs.csv [--execute]
 */
import "./lib/ops-db.mjs";

import { importCommand } from "@/lib/domain/old-system-command";

importCommand(process.argv.slice(2)).then(
  (code) => void (process.exitCode = code),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
