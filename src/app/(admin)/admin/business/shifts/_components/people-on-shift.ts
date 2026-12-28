import { asc, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import type { ShiftNewsReport } from "@/lib/domain/shift-news";

/** Everybody a message about this shift can be for, to read the names back with `newsFrom`. */
export async function peopleOnShift(shiftId: string): Promise<ShiftNewsReport["told"]> {
  const [client] = await db
    .select({ id: clients.id, name: clients.companyName })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, shiftId));
  const onShift = await db
    .select({ id: placements.id, name: chefs.fullName })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(eq(placements.shiftId, shiftId))
    .orderBy(asc(placements.id));
  return [
    ...onShift.map((p) => ({ kind: "chef" as const, ...p })),
    ...(client ? [{ kind: "client" as const, ...client }] : []),
    { kind: "all" as const, id: shiftId, name: "iedereen op deze dienst" },
  ];
}
