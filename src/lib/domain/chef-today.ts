/**
 * What a chef works today and where: for the card on the chef's home, the shift page and the
 * chef's calendar feed.
 */
import { and, eq, gt, gte, inArray, lt, or } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, placements, shifts } from "@/lib/db/schema";
import { getDutchDayRange } from "@/lib/dutch-time";

type Place = { location: string | null; city: string | null };

/** The columns of a client that `shiftAddress` needs, for a select of its own. */
export const clientAddress = {
  shiftAddress: clients.shiftAddress,
  address: clients.address,
  city: clients.city,
};

/**
 * Where the chef has to be: the place of the shift itself, else the address where chefs report at
 * this client. Null when nobody filled in either. Always one line, also when it was typed on several.
 */
export function shiftAddress(
  shift: Place,
  client: { shiftAddress: string | null; address: string | null; city: string | null },
): string | null {
  const known = (text: string | null) => text?.trim().replace(/,?\s*[\r\n]+\s*/g, ", ") || null;
  const own = known(shift.location);
  const street = own ?? known(client.shiftAddress) ?? known(client.address);
  const city = known(shift.city) ?? (own ? null : known(client.city));
  if (!street || !city) return street ?? city;
  return street.toLowerCase().includes(city.toLowerCase()) ? street : `${street}, ${city}`;
}

/** The shifts of this chef that start today, and one of last night until it ends. */
export async function chefToday(chefId: string, now = new Date()) {
  const today = getDutchDayRange(now);
  const rows = await db
    .select({ p: placements, s: shifts, clientName: clients.companyName, clientPhone: clients.phone, at: clientAddress })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        eq(placements.chefId, chefId),
        inArray(placements.status, ["confirmed", "accepted"]),
        or(gte(shifts.startsAt, today.startUtc), gt(shifts.endsAt, now)),
        lt(shifts.startsAt, today.endUtc),
      ),
    )
    .orderBy(shifts.startsAt);
  return rows.map(({ at, ...row }) => ({ ...row, address: shiftAddress(row.s, at) }));
}
