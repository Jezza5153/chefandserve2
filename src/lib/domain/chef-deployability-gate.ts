/**
 * Compliance hard-gate (P3a) — the async side of the deployability check used at the
 * propose call site. The PURE blocker logic + the DeployabilityGate type live in
 * chef-inzetbaarheid.ts (single source of truth, db-free, unit-tested); this module
 * only does the I/O: gather a chef's status + onboarding-readiness signals and run
 * evaluateChefBlockers. Reuses the EXACT readiness inputs (CHEF_COLS/chefPapers/readinessFor) the
 * chef-detail verdict card uses, so the gate and the card can never disagree.
 *
 * Fail-closed: an unknown/missing chef is treated as NOT deployable. Labels only
 * (field names like "Ontbreekt: BSN"), never the underlying PII values (AVG).
 *
 * The BLOCK-vs-OVERRIDE decision belongs to the caller (proposePlacement) — this only
 * computes the verdict.
 */
import { inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { CHEF_COLS, chefPapers, readinessFor, type ChefRow } from "@/lib/ai/read-model/onboarding";
import { evaluateChefBlockers, type DeployabilityGate } from "@/lib/domain/chef-inzetbaarheid";

export type { DeployabilityGate } from "@/lib/domain/chef-inzetbaarheid";

const NOT_FOUND: DeployabilityGate = { deployable: false, blockers: ["Chef niet gevonden"] };

/**
 * Deployability verdict for many chefs in 2 queries (chef rows + their docs).
 * Returns a Map keyed by chefId; ids with no row map to fail-closed NOT_FOUND.
 * Inside a transaction, pass it as `conn`.
 */
export async function assertChefsDeployable(
  chefIds: string[],
  conn: typeof db | TxConn = db,
): Promise<Map<string, DeployabilityGate>> {
  const out = new Map<string, DeployabilityGate>();
  const ids = [...new Set(chefIds.filter(Boolean))];
  if (ids.length === 0) return out;

  const rows = (await conn
    .select({ ...CHEF_COLS, status: chefs.status })
    .from(chefs)
    .where(inArray(chefs.id, ids))) as (ChefRow & { status: unknown })[];

  const papers = await chefPapers(ids, conn);

  for (const c of rows) {
    const r = readinessFor(c, papers.get(c.id)!.counting);
    out.set(
      c.id,
      evaluateChefBlockers({
        status: String(c.status ?? ""),
        onboardingMissingCritical: r.missingCritical,
        idExpired: r.idExpired,
      }),
    );
  }
  for (const id of ids) if (!out.has(id)) out.set(id, NOT_FOUND);
  return out;
}

/** Deployability verdict for one chef. Fail-closed if the chef is gone. */
export async function assertChefDeployable(chefId: string): Promise<DeployabilityGate> {
  const m = await assertChefsDeployable([chefId]);
  return m.get(chefId) ?? NOT_FOUND;
}
