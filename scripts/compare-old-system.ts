/**
 * Compares the old planning system with this one, per day. Only reads.
 * How to use it, step by step: docs/ops/moving-from-the-old-system.md
 *
 *   scripts/with-prod-env.sh scripts/compare-old-system.ts \
 *     --shifts=~/overstap/diensten.csv --chefs=~/overstap/chefs.csv \
 *     --from=2027-01-04 --to=2027-01-10 --out=~/overstap/aantallen.csv
 */
import "./lib/ops-db.mjs";

import { compareCommand } from "@/lib/domain/old-system-command";

compareCommand(process.argv.slice(2)).then(
  (code) => void (process.exitCode = code),
  (e) => {
    console.error(e);
    process.exit(2);
  },
);
