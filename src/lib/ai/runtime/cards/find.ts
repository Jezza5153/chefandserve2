/** What the cards of every area share: looking somebody up, and who hears about it. */
import { eq } from "drizzle-orm";

import { ownerAddress } from "@/lib/ai/actions/send-owner-email";
import type { ActionCard, CardItem } from "@/lib/ai/runtime/action-card";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { refusedText } from "@/lib/ai/tools/add-people";
import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { recipientsForClient, type ClientEmailEvent } from "@/lib/domain/client-recipients";
import { whyNotNew, type NewFields } from "@/lib/domain/new-people";
import { openWays, type ShiftNewsEvent } from "@/lib/domain/shift-news";
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { formatShiftRole } from "@/lib/labels";

/** What the builder of a card gives. The rest of the card is made in `prepareAction`. */
export type Draft = Omit<ActionCard, "risk" | "recipients" | "lines" | "items"> & {
  lines?: [label: string, value: string | null | undefined][];
  recipients?: string[];
  /** Fields of the input that only hold a name, with the name from the database. */
  names?: Record<string, string>;
  list?: CardList;
};
export type Lines = NonNullable<Draft["lines"]>;

/**
 * Several things on one card. `values` are what the tool gets in its input under `field`, one for each
 * line and in the same order: they are kept with the card, and a line that is left out never reaches
 * the tool. Something that cannot be done stays in the list, with the reason in `leftOut`.
 */
export type CardList = {
  field: string;
  values: unknown[];
  items: CardItem[];
  /** Fewer than the usual number of lines. */
  max?: number;
};

/** The way back is a button, for thirty days. Only for a tool that gives `undo`. */
export const UNDO: ActionCard["undo"] = { can: true };
/** There is no way back. `instead` is what somebody can do when it turns out wrong, as in "corrigeer de uren". */
export const noUndo = (instead?: string): ActionCard["undo"] => ({ can: false, ...(instead && { instead }) });

/** A reason in plain Dutch why there is nothing to approve. */
export class NoCard extends Error {}

/** What the tool itself refuses, in words, is also why there is no card. */
export async function asTheTool<T>(read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    throw new NoCard(err instanceof Error ? err.message : String(err));
  }
}

export const FINAL = "Dit kun je niet terugdraaien.";
export const NOTHING_SENT = "Niemand krijgt hiervan bericht.";
export const AFTER_READING = "De assistent heeft in dit gesprek tekst van anderen gelezen. Kijk of dit is wat je wilt.";
export const INVITE_LATER = `${NOTHING_SENT} Uitnodigen voor het portaal doe je daarna.`;

export const NOBODY_LIKE_IT =
  "Er staat nog niemand met deze naam, dit e-mailadres of dit telefoonnummer. Een naam die anders gespeld is vinden we niet: zoek bij twijfel eerst zelf.";

export function when(start: Date, end: Date): string {
  const day = formatDutchDay(start, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `${day}, ${formatDutchTime(start)} tot ${formatDutchTime(end)}`;
}

export const mailTo = (name: string, address: string | null) => (address ? [`${name} <${address}>`] : []);

/** The mails of the assistant itself go in copy to the owner. */
export async function ownerCopy(to: string[]): Promise<string[]> {
  const owner = await ownerAddress();
  return to.some((address) => address.toLowerCase() === owner.toLowerCase()) ? [] : [`Kopie: ${owner}`];
}

export async function findChef(id: string) {
  const [chef] = await db
    .select({ id: chefs.id, name: chefs.fullName, email: chefs.email, userId: chefs.userId })
    .from(chefs)
    .where(eq(chefs.id, id))
    .limit(1);
  if (!chef) throw new NoCard("Deze chef bestaat niet (meer).");
  return chef;
}

export async function findClient(id: string) {
  const [client] = await db.select({ name: clients.companyName, userId: clients.userId }).from(clients).where(eq(clients.id, id)).limit(1);
  if (!client) throw new NoCard("Deze klant bestaat niet (meer).");
  return client;
}

export async function clientMail(id: string, name: string, event: ClientEmailEvent): Promise<string[]> {
  return (await recipientsForClient(id, event)).map((address) => `${name} <${address}>`);
}

export async function findShift(id: string) {
  const [row] = await db
    .select({ shift: shifts, client: clients.companyName, clientUserId: clients.userId })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, id))
    .limit(1);
  if (!row) throw new NoCard("Deze dienst bestaat niet (meer).");
  const { shift, client, clientUserId } = row;
  const lines: Lines = [
    ["Klant", client],
    ["Dienst", `${formatShiftRole(shift.roleNeeded)}, ${when(shift.startsAt, shift.endsAt)}`],
    ["Plaats", shift.location ?? shift.city],
  ];
  return { shift, client, clientUserId, lines };
}

export async function findPlacement(id: string) {
  const [placement] = await db
    .select({ chefId: placements.chefId, shiftId: placements.shiftId, status: placements.status })
    .from(placements)
    .where(eq(placements.id, id))
    .limit(1);
  if (!placement) throw new NoCard("Deze plaatsing bestaat niet (meer).");
  const chef = await findChef(placement.chefId);
  const { lines, ...rest } = await findShift(placement.shiftId);
  return { ...rest, status: placement.status, chef, lines: [["Chef", chef.name], ...lines] as Lines };
}

export type OneShift = Pick<typeof shifts.$inferSelect, "clientId" | "startsAt" | "endsAt">;

export type Reached = { name: string; email: string | null; userId: string | null };

/** How a chef with this status hears about it. Empty: not at all. */
export function chefHears(event: ShiftNewsEvent, status: string, chef: Reached, shift: OneShift): string[] {
  const ways = openWays(event, { chefWas: status }, shift);
  return [
    ...(ways.includes("mail") ? mailTo(chef.name, chef.email) : []),
    ...(ways.includes("bell") && chef.userId ? [`${chef.name} (melding in de app)`] : []),
  ];
}

/** A decision of the office reaches a chef as a notification, and only who can log in reads those. */
export async function bellOf(chefId: string): Promise<string[]> {
  const [chef] = await db.select({ name: chefs.fullName, userId: chefs.userId }).from(chefs).where(eq(chefs.id, chefId));
  return chef?.userId ? [`${chef.name} (melding in de app)`] : [];
}

export async function clientHears(event: ShiftNewsEvent, client: string, clientUserId: string | null, shift: OneShift): Promise<string[]> {
  const ways = openWays(event, "client", shift);
  return [
    ...(ways.includes("mail") ? await clientMail(shift.clientId, client, "generic") : []),
    ...(ways.includes("bell") && clientUserId ? [`${client} (melding in het portaal)`] : []),
  ];
}

/** Who gets a message about this placement when it goes through, and how. */
export async function whoHears(
  event: ShiftNewsEvent,
  { status, chef, shift, client, clientUserId }: Awaited<ReturnType<typeof findPlacement>>,
): Promise<string[]> {
  return [
    ...chefHears(event, status, chef, shift),
    ...(status === "draft" ? [] : await clientHears(event, client, clientUserId, shift)),
  ];
}

export const perHour = (v: unknown) => `${formatEuro(Number(v))} per uur`;

export const listed = (names: string[]) => [...new Set(names)].sort().join(", ");

/** Stops here when these fields would add nobody, and says who was found. */
export async function mayAdd(asked: NewFields, userId: string): Promise<void> {
  const { effectivePerms } = await resolveAiActor(userId);
  const refused = await whyNotNew(asked, effectivePerms);
  if (refused) throw new NoCard(refusedText(asked.kind, refused));
}
