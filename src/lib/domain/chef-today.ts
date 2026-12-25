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

/** In whole words. Two towns have two names, and people write both. */
const words = (text: string | null) =>
  ` ${(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `
    .replace(" s gravenhage ", " den haag ")
    .replace(" s hertogenbosch ", " den bosch ");
/** Does this address name this town? In whole words: "Breedestraat 5" is not in Ede. */
export const namesTown = (address: string | null, town: string | null) => words(address).includes(words(town));
/** Another town than that of the client, and the address of the client does not name it either. */
export const isElsewhere = (city: string | null, client: Place) =>
  city !== null && words(city) !== words(client.city) && !namesTown(client.location, city);

/** Stands behind the town when nobody filled in a street there. */
export const NO_ADDRESS_YET = "adres nog niet bekend";

/**
 * Where the chef has to be: the place of the shift itself, else the address where chefs report at
 * this client. That one says nothing about a shift in another town: then the address is not known yet.
 * Null when nobody filled in either. Always one line, also when it was typed on several.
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
  if (!own && isElsewhere(city, { location: street, city: client.city })) return `${city}, ${NO_ADDRESS_YET}`;
  return namesTown(street, city) ? street : `${street}, ${city}`;
}

/** For a page of the chef: the address in the language of the reader, and a map only when there is something to find. */
export function addressOnPage(address: string | null, notKnownYet: string) {
  const known = address !== null && !address.endsWith(NO_ADDRESS_YET);
  return {
    text: address?.replace(NO_ADDRESS_YET, notKnownYet) ?? null,
    map: known ? `https://maps.google.com/?q=${encodeURIComponent(address)}` : null,
  };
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
