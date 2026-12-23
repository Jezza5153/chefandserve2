/**
 * What a shift takes over from its client: the address, what the chef wears, and who the chef asks
 * for. A form shows it, and `createShift` fills in what was left empty. Per shift it can differ.
 *
 * For what a chef reads about the contact, use `onsiteContact`: only a chef who said yes gets it.
 */
import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clientContacts, clients, type shifts } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { shiftAddress } from "@/lib/domain/chef-today";

/** One person. A name and a number of two people never go together. */
export type Contact = { name: string | null; phone: string | null };
export type Place = { location: string | null; city: string | null };
export type ClientDefaults = Place & {
  companyName: string;
  /** Removed from the list of clients: no new shifts. */
  removed: boolean;
  dressCode: string | null;
  /** The contact for the work floor, else the contact of the client itself. */
  contact: Contact;
};

const filled = (text: string | null | undefined) => text?.trim() || null;
/** A name or a number as the forms keep it: on one line, with single spaces. */
export const flat = (text: string | null | undefined) => filled(text?.replace(/\s+/g, " "));
/** A field for an address holds one line. */
export const oneLine = (text: string | null | undefined) => filled(text?.replace(/,?\s*[\r\n]+\s*/g, ", "));
const words = (text: string | null) => ` ${(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Does this address name this town? In whole words: "Breedestraat 5" is not in Ede. */
export const namesTown = (address: string | null, town: string | null) => words(address).includes(words(town));

export async function clientDefaults(clientId: string, conn: typeof db | TxConn = db): Promise<ClientDefaults | null> {
  const [row] = await conn
    .select({
      client: {
        companyName: clients.companyName,
        deletedAt: clients.deletedAt,
        shiftAddress: clients.shiftAddress,
        address: clients.address,
        city: clients.city,
        dressCode: clients.dressCodeDefault,
        contactName: clients.contactName,
        phone: clients.phone,
      },
      floor: { name: clientContacts.name, phone: clientContacts.phone },
    })
    .from(clients)
    .leftJoin(clientContacts, and(eq(clientContacts.clientId, clients.id), eq(clientContacts.role, "onsite")))
    .where(eq(clients.id, clientId));
  if (!row) return null;
  const { client, floor } = row;
  const phone = flat(client.phone);
  return {
    companyName: client.companyName,
    removed: client.deletedAt !== null,
    location: oneLine(client.shiftAddress) ?? oneLine(client.address),
    city: filled(client.city),
    dressCode: filled(client.dressCode),
    contact: floor && filled(floor.name)
      ? { name: flat(floor.name), phone: flat(floor.phone) ?? phone }
      : { name: flat(client.contactName), phone },
  };
}

/** Where a shift is, with the address of the client for an empty one. In another town that says nothing, so it stays open. */
export function placeOfShift(typed: Partial<Place>, client: Place): Place {
  const location = oneLine(typed.location);
  const city = filled(typed.city);
  if (location) return { location, city };
  return isElsewhere(city, client) ? { location: null, city } : { location: client.location, city: city ?? client.city };
}

function isElsewhere(city: string | null, client: Place): boolean {
  return city !== null && words(city) !== words(client.city) && !namesTown(client.location, city);
}

/** What to say when `placeOfShift` found no address. Null: there is one. */
export function whyNoAddress({ location, city }: Place, client: Place): string | null {
  if (location) return null;
  return client.location && isElsewhere(city, client)
    ? `Er is nog geen adres: deze dienst is in ${city}, en het adres van de klant noemt die plaats niet. Vul het adres in.`
    : "Er is nog geen adres. Vul het in bij deze dienst of bij de klant.";
}

/** The address and the town on one line. */
export const placeInWords = (place: Place): string | null =>
  shiftAddress(place, { shiftAddress: null, address: null, city: null });

const NOBODY: Contact = { name: null, phone: null };

/** For on the shift: nothing when it is just the contact of the client, so a change there counts here too. */
export function ownContact(typed: Partial<Contact>, ofClient: Contact): Contact {
  const own = { name: flat(typed.name), phone: flat(typed.phone) };
  return own.name === ofClient.name && own.phone === ofClient.phone ? NOBODY : own;
}

/** Who the chef asks for on this shift. */
export function contactOnShift(
  shift: Pick<typeof shifts.$inferSelect, "onsiteContactName" | "onsiteContactPhone">,
  ofClient: Contact,
): Contact {
  const own = { name: flat(shift.onsiteContactName), phone: flat(shift.onsiteContactPhone) };
  return own.name || own.phone ? own : ofClient;
}

/** The name and the number on one line. Null when nobody is known. */
export const contactInWords = ({ name, phone }: Contact): string | null => [name, phone].filter(Boolean).join(", ") || null;
