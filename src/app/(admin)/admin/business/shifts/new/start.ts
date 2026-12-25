/** What the page for a new shift and the reader of a message both start from. */
import { asc, isNull } from "drizzle-orm";

import type { Reading } from "@/lib/ai/read-model/message-reader";
import { db } from "@/lib/db/client";
import { clients } from "@/lib/db/schema";
import { findSame, type Rights } from "@/lib/domain/new-people";
import type { Contact } from "@/lib/domain/shift-defaults";

import type { FieldNote } from "../_components/ShiftFields";

export const NOBODY: Contact = { name: null, phone: null };
export const NO_MAIL = "Dit bericht bestaat niet, of het staat in een mailbox waar je geen toegang toe hebt.";

export type ClientToChoose = { id: string; companyName: string };
export const clientsToChoose = (): Promise<ClientToChoose[]> =>
  db.select({ id: clients.id, companyName: clients.companyName }).from(clients).where(isNull(clients.deletedAt)).orderBy(asc(clients.companyName));

/**
 * Which client a message is from. With one candidate that one stands in the form, always as a
 * question; with more the person chooses.
 */
export async function whoAsks(
  { client: named, sender }: Extract<Reading, { ok: true }>,
  /** The client whose address the mail came from. */
  senderId: string | null,
  known: ClientToChoose[],
  rights: Rights,
): Promise<{ client: ClientToChoose | null; note: FieldNote }> {
  const pick = (id: string | null) => known.find((one) => one.id === id) ?? null;
  const note = (text: string): FieldNote => ({ text, look: true });

  const same = (await findSame("client", { name: named.value, ...sender }, rights)).filter((one) => one.record && pick(one.id));
  const sure = pick(senderId);
  if (sure) return { client: sure, note: note("Het bericht komt van het e-mailadres van deze klant. Klopt dit?") };
  if (same.length === 1) return { client: pick(same[0]!.id), note: note(`Herkend: ${same[0]!.why}. Klopt dit?`) };
  if (same.length > 1) {
    const names = same.map((one) => `${pick(one.id)!.companyName} (${one.why})`);
    return { client: null, note: note(`Dit kunnen er meer zijn: ${names.join("; ")}. Kies de klant.`) };
  }
  return {
    client: null,
    note: note(named.value ? `In het bericht staat '${named.value}'. Die naam staat niet bij je klanten.` : "In het bericht staat geen klant die we kennen."),
  };
}
