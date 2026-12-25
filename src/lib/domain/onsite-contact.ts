/**
 * Who a chef asks for on the day of a shift, and how to report there. For the shift page, the
 * confirmation mail and the assistant, so all three name the same person.
 *
 * Only after a yes: for every other booking there is no contact here, whoever asks. The arrival text
 * can hold the code of a gate, so it goes along with the person.
 */
import { and, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clientContacts, clients, placements, shifts } from "@/lib/db/schema";

export type OnsiteContact = {
  /** Null: nobody filled in a name. Show the client then. */
  name: string | null;
  phone: string | null;
  /** Where to report, as the office released it for chefs. */
  arrival: string | null;
};

const filled = (text: string | null) => text?.trim() || null;

/** Per placement id. A booking without a yes of the chef, or without anything to say, is not in it. */
export async function onsiteContacts(placementIds: string[]): Promise<Map<string, OnsiteContact>> {
  const found = new Map<string, OnsiteContact>();
  if (placementIds.length === 0) return found;
  const rows = await db
    .select({
      placementId: placements.id,
      arrival: clients.arrivalInstructions,
      clientPhone: clients.phone,
      ofShift: { name: shifts.onsiteContactName, phone: shifts.onsiteContactPhone },
      ofFloor: { name: clientContacts.name, phone: clientContacts.phone },
      ofClient: { name: clients.contactName, phone: clients.phone },
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .leftJoin(clientContacts, and(eq(clientContacts.clientId, clients.id), eq(clientContacts.role, "onsite")))
    .where(and(inArray(placements.id, placementIds), inArray(placements.status, ["accepted", "confirmed"])));
  for (const { placementId, arrival, clientPhone, ofShift, ofFloor, ofClient } of rows) {
    // A name and a number of two people never go together. The number of the client itself fits everybody there.
    const person = [ofShift, ofFloor, ofClient]
      .map((who) => ({ name: filled(who?.name ?? null), phone: filled(who?.phone ?? null) }))
      .find((who) => who.name || who.phone);
    const contact = {
      name: person?.name ?? null,
      phone: person?.phone ?? filled(clientPhone),
      arrival: filled(arrival),
    };
    if (contact.name || contact.phone || contact.arrival) found.set(placementId, contact);
  }
  return found;
}

export async function onsiteContact(placementId: string): Promise<OnsiteContact | null> {
  return (await onsiteContacts([placementId])).get(placementId) ?? null;
}
