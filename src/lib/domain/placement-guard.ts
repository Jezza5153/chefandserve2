/**
 * May this chef be put on this shift? One answer for every route: propose, publish,
 * accept, claim, confirm (single, batch, assistant).
 *
 *   overlap: the chef already said yes to, or is confirmed on, another shift at that time.
 *   full:    the shift already has as many confirmed chefs as the client asked for.
 *
 * For the office two gates come on top, each behind its own flag: `gateBlockers`.
 *
 * A check alone is not enough: two people can press at the same moment. So a route that
 * writes calls `lockForPlacement` first, inside its `withTx`, and checks after that.
 * The office may go on with a reason (audited); a chef may not.
 */
import { and, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";

import { clients, placements, shifts } from "@/lib/db/schema";
import { db } from "@/lib/db/client";
import type { TxConn } from "@/lib/db/tx";
import { assertChefsDeployable } from "@/lib/domain/chef-deployability-gate";
import { env } from "@/lib/env";

type Conn = typeof db | TxConn;

export type PlacementBlock = {
  kind: "overlap" | "full";
  /** For the office: names the other client. Never show this to a chef or a client. */
  label: string;
};

/** The shortest reason that counts as one when the office goes against a check. */
const OVERRIDE_MIN_REASON = 10;

export function overrideReason(override: { reason: string } | undefined): string | null {
  const reason = override?.reason.trim() ?? "";
  return reason.length >= OVERRIDE_MIN_REASON ? reason : null;
}

/**
 * Let one change at a time through, per chef and per shift. Held until the transaction ends.
 * Always chef first, then shift, then the placement row: another order can deadlock.
 */
export async function lockForPlacement(
  tx: TxConn,
  on: { chefId: string; shiftId: string },
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chef:${on.chefId}`}, 0))`);
  await tx.select({ id: shifts.id }).from(shifts).where(eq(shifts.id, on.shiftId)).for("update");
}

const shortWhen = (start: Date, end: Date) => {
  const part = (d: Date, options: Intl.DateTimeFormatOptions) =>
    new Date(d).toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam", ...options });
  const time: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
  return `${part(start, { weekday: "short", day: "numeric", month: "short" })} ${part(start, time)}–${part(end, time)}`;
};

/** What stands in the way, per chef. A chef without an entry is free to go. */
export async function placementBlocks(
  conn: Conn,
  shiftId: string,
  chefIds: string[],
): Promise<Map<string, PlacementBlock[]>> {
  const blocks = new Map<string, PlacementBlock[]>();
  if (chefIds.length === 0) return blocks;
  const add = (chefId: string, block: PlacementBlock) =>
    blocks.set(chefId, [...(blocks.get(chefId) ?? []), block]);

  const [shift] = await conn
    .select({ startsAt: shifts.startsAt, endsAt: shifts.endsAt, headcount: shifts.headcount })
    .from(shifts)
    .where(eq(shifts.id, shiftId))
    .limit(1);
  if (!shift) return blocks;

  const elsewhere = await conn
    .select({
      chefId: placements.chefId,
      company: clients.companyName,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        inArray(placements.chefId, chefIds),
        ne(placements.shiftId, shiftId),
        inArray(placements.status, ["accepted", "confirmed"]),
        ne(shifts.status, "cancelled"),
        lt(shifts.startsAt, shift.endsAt),
        gt(shifts.endsAt, shift.startsAt),
      ),
    );
  for (const o of elsewhere) {
    add(o.chefId, {
      kind: "overlap",
      label: `staat al op een andere dienst: ${o.company}, ${shortWhen(o.startsAt, o.endsAt)}`,
    });
  }

  const confirmed = await conn
    .select({ chefId: placements.chefId })
    .from(placements)
    .where(and(eq(placements.shiftId, shiftId), inArray(placements.status, ["confirmed", "completed"])));
  const asked = Math.max(1, shift.headcount ?? 1);
  for (const chefId of chefIds) {
    const others = confirmed.filter((c) => c.chefId !== chefId).length;
    if (others >= asked) {
      add(chefId, { kind: "full", label: `dienst is al vol: ${others} van ${asked} chefs bevestigd` });
    }
  }
  return blocks;
}

/**
 * The office's own gates, per chef: papers and status (P3a) and the client's block list.
 * Both dark-launched: flag off, no query. Uses `db`, so call it before a transaction.
 */
export async function gateBlockers(shiftId: string, chefIds: string[]): Promise<Map<string, string[]>> {
  const blockers = new Map(chefIds.map((id) => [id, [] as string[]]));
  if (chefIds.length === 0) return blockers;
  if (env.COMPLIANCE_HARDGATE_ENABLED === "true") {
    for (const [id, gate] of await assertChefsDeployable(chefIds)) blockers.get(id)?.push(...gate.blockers);
  }
  if (env.KLANT_BLACKLIST_GATE_ENABLED === "true") {
    const [client] = await db
      .select({ blocked: clients.blockedChefIds })
      .from(shifts)
      .innerJoin(clients, eq(clients.id, shifts.clientId))
      .where(eq(shifts.id, shiftId))
      .limit(1);
    for (const id of client?.blocked ?? []) blockers.get(id)?.push("door deze klant geblokkeerd");
  }
  return blockers;
}
