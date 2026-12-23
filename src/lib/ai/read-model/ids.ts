/**
 * The ids behind the names in an answer. The screens show names; the assistant needs the id for its
 * next step, and some of the figures it shares with the screens carry only the name.
 */
import { eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, placements, ratings, shifts } from "@/lib/db/schema";

/** shiftId → clientId */
export async function clientsOfShifts(shiftIds: string[]): Promise<Map<string, string>> {
  if (shiftIds.length === 0) return new Map();
  const rows = await db.select({ id: shifts.id, clientId: shifts.clientId }).from(shifts).where(inArray(shifts.id, shiftIds));
  return new Map(rows.map((r) => [r.id, r.clientId]));
}

/** placementId → chefId */
export async function chefsOfPlacements(placementIds: string[]): Promise<Map<string, string>> {
  if (placementIds.length === 0) return new Map();
  const rows = await db.select({ id: placements.id, chefId: placements.chefId }).from(placements).where(inArray(placements.id, placementIds));
  return new Map(rows.map((r) => [r.id, r.chefId]));
}

/** Null for a name that two of them share: no id is better than the wrong one. */
const byName = (rows: { name: string; id: string }[]): Map<string, string | null> => {
  const ids = new Map<string, string | null>();
  for (const { name, id } of rows) ids.set(name, ids.has(name) && ids.get(name) !== id ? null : id);
  return ids;
};

/** Name → id of the clients a chef ever stood on a shift of, or was rated by. */
export async function clientsOfChef(chefId: string): Promise<Map<string, string | null>> {
  const client = { name: clients.companyName, id: clients.id };
  const [worked, rated] = await Promise.all([
    db
      .selectDistinct(client)
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .innerJoin(clients, eq(clients.id, shifts.clientId))
      .where(eq(placements.chefId, chefId)),
    db.selectDistinct(client).from(ratings).innerJoin(clients, eq(clients.id, ratings.clientId)).where(eq(ratings.chefId, chefId)),
  ]);
  return byName([...worked, ...rated]);
}

/** Name → id of the chefs who ever stood on a shift of a client. */
export async function chefsOfClient(clientId: string): Promise<Map<string, string | null>> {
  return byName(
    await db
      .selectDistinct({ name: chefs.fullName, id: chefs.id })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .innerJoin(chefs, eq(chefs.id, placements.chefId))
      .where(eq(shifts.clientId, clientId)),
  );
}
