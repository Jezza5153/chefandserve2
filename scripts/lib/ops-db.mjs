// First import of a script that sometimes has to run on production, through scripts/with-prod-env.sh.
import { guard } from "./databases.mjs";

guard({ mayBeProduction: true });
