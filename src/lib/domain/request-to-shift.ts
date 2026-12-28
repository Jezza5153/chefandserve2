/**
 * From a request of a client to a shift. A person checks the form and saves; one request gives one
 * shift, however often somebody presses.
 *
 * What the client did not know stays open on the form and is named, so somebody asks. Nothing here
 * fills it in.
 */
import { eq } from "drizzle-orm";

import { recordAuditCore, type AuditValues } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { clients, clientSubmissions, segmentEnum, users, type ClientSubmission } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { isOpen, loadSubmission } from "@/lib/domain/conversions";
import { endsNextDay, readRequestDetails, requestDetailRows } from "@/lib/domain/portal-request-details";
import { requestRoleLabel, roleForShift } from "@/lib/domain/request-role";
import type { ShiftFields } from "@/lib/domain/shift-changes";
import { namesTown, oneLine, type Contact } from "@/lib/domain/shift-defaults";
import { addDaysToKey, formatDutchDay, parseDutchDateTime, skippedTimeMessage } from "@/lib/dutch-time";
import { createNotification } from "@/lib/integrations";
import { formatSegment } from "@/lib/labels";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Refused = { ok: false; error: string; /** The shift that was made of it before. */ shiftId?: string };

const daysOf = (row: ClientSubmission) => row.dateNeeded?.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
/** One shift is one day. A request that repeats has a request for every day. */
export const asksMoreDays = (row: ClientSubmission) => daysOf(row).length > 1;

/** Why no shift can be made of this request (any more), or null. */
export function whyNoShift(row: ClientSubmission | null): Refused | null {
  const no = (error: string): Refused => ({ ok: false, error });
  if (!row) return no("Deze aanvraag bestaat niet (meer).");
  if (row.convertedToShiftId) {
    return { ...no("Van deze aanvraag is al een dienst gemaakt."), shiftId: row.convertedToShiftId };
  }
  if (row.status === "cancelled_by_client") return no("De klant heeft deze aanvraag ingetrokken.");
  if (!isOpen(row)) return no("Deze aanvraag is al verwerkt.");
  if (!row.clientId) return no("Deze aanvraag hoort nog niet bij een klant. Voeg eerst de klant toe in de inbox.");
  if (asksMoreDays(row)) {
    return no("De klant vraagt meer dagen in één aanvraag. Maak per dag zelf een dienst, en markeer de aanvraag daarna als opgepakt.");
  }
  return null;
}

/* ----- what the form starts with ---------------------------------------------------- */

export type RequestForShift = {
  ok: true;
  id: string;
  clientId: string;
  /** Only what the client said. */
  fields: Partial<ShiftFields>;
  /** Left out: the client named nobody. */
  contact?: Contact;
  /** The words of the client, to read next to the form. */
  words: { label: string; value: string }[];
  /** What somebody has to ask the client: "de eindtijd". */
  unknown: string[];
};

export async function requestForShift(id: string): Promise<RequestForShift | Refused> {
  const row = (await loadSubmission("client", id))?.row as ClientSubmission | undefined;
  const no = whyNoShift(row ?? null);
  if (no) return no;
  const { clientId } = row!;
  const [client] = await db
    .select({ city: clients.city, deletedAt: clients.deletedAt })
    .from(clients)
    .where(eq(clients.id, clientId!));
  if (!client || client.deletedAt) return { ok: false, error: "De klant van deze aanvraag is verwijderd." };
  return { ok: true, id, clientId: clientId!, ...read(row!, client.city) };
}

function read(row: ClientSubmission, clientCity: string | null): Pick<RequestForShift, "fields" | "contact" | "words" | "unknown"> {
  const asked = readRequestDetails(row.rawPayload);
  const [day] = daysOf(row);
  const { startTime, endTime, onsiteContactName: name = null, onsiteContactPhone: phone = null } = asked;
  // A time that the clock skips that night is no time.
  const at = (date: string, time: string) => (skippedTimeMessage(date, time) ? null : parseDutchDateTime(date, time));
  const startsAt = day && startTime ? at(day, startTime) : null;
  // Without a start nobody knows whether "tot 01:00" is that day or the next.
  const endsAt =
    startsAt && endTime ? at(endsNextDay(startTime!, endTime) ? addDaysToKey(day!, 1) : day!, endTime) : null;
  const roleNeeded = roleForShift(row.source, row.roleRequested);
  const segment = segmentEnum.enumValues.find((value) => value === row.segment);

  const place = oneLine(row.location);
  const town = clientCity?.trim() || null;
  // Before the address was asked, a request held the town only.
  const isAddress = place !== null && place !== town && (startTime !== undefined || /\d/.test(place));
  const where: Partial<ShiftFields> = isAddress
    ? { location: place, city: town && namesTown(place, town) ? town : null }
    : place && place !== town
      ? { location: null, city: place }
      : {};

  const { rateHint } = (row.rawPayload ?? {}) as { rateHint?: unknown };
  const words: [label: string, value: string | null | undefined][] = [
    ["Datum", day ? formatDutchDay(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : row.dateNeeded],
    ...requestDetailRows(row.rawPayload).map(({ label, value }): [string, string] => [label, value]),
    ["Rol", row.roleRequested && requestRoleLabel(row.roleRequested)],
    ["Aantal personen", row.headcount === null ? null : String(row.headcount)],
    ["Segment", formatSegment(row.segment)],
    ["Locatie", place],
    ["Tarief-indicatie", typeof rateHint === "string" ? rateHint : null],
    ["Opmerking", row.notes],
  ];
  return {
    fields: {
      ...(startsAt && { startsAt }),
      ...(endsAt && { endsAt }),
      ...(roleNeeded && { roleNeeded }),
      ...(segment && { segment }),
      // There with nothing in it: then the field on the form stays empty.
      headcount: row.headcount || undefined,
      ...where,
      clientReference: asked.clientReference ?? row.clientReference,
    },
    ...(name || phone ? { contact: { name, phone } } : {}),
    words: words.flatMap(([label, value]) => (value ? [{ label, value }] : [])),
    unknown: [
      !day && "de datum",
      !(day ? startsAt : startTime) && "de begintijd",
      !(startsAt ? endsAt : endTime) && "de eindtijd",
      asked.breakMinutes === null && "de pauze",
      !roleNeeded && "de rol",
      !row.headcount && "het aantal personen",
    ].filter((what): what is string => Boolean(what)),
  };
}

/* ----- one request, one shift ------------------------------------------------------- */

/** Holds the request until the transaction ends, so a second press waits, and then reads what the first one made. */
export async function lockRequest(tx: TxConn, id: string, clientId: string): Promise<Refused | null> {
  const [row] = UUID.test(id)
    ? await tx.select().from(clientSubmissions).where(eq(clientSubmissions.id, id)).for("update")
    : [];
  const no = whyNoShift(row ?? null);
  if (no) return no;
  return row!.clientId === clientId
    ? null
    : { ok: false, error: "Er is niets opgeslagen: deze aanvraag is van een andere klant." };
}

/** `by` is who pressed, `stamp` where from (`stampFromRequest`). */
export async function closeRequest(tx: TxConn, id: string, shiftId: string, by: string, stamp: AuditValues): Promise<void> {
  const now = new Date();
  await tx
    .update(clientSubmissions)
    .set({ status: "converted", convertedToShiftId: shiftId, triagedAt: now, triagedBy: by, updatedAt: now })
    .where(eq(clientSubmissions.id, id));
  await recordAuditCore(
    {
      ...stamp,
      action: "intake.fulfilled_by_shift",
      resource: "client_submission",
      resourceId: id,
      after: { ...(stamp.after as object), shiftId },
    },
    tx,
  );
}

/** After the commit. Gives why the client does not know it, so somebody can call, or null. */
export async function tellRequestPickedUp(
  requestId: string,
  clientId: string,
  shiftId: string | null,
): Promise<"no_login" | "failed" | null> {
  try {
    const [login] = await db
      .select({ userId: users.id, status: users.status })
      .from(clients)
      .innerJoin(users, eq(users.id, clients.userId))
      .where(eq(clients.id, clientId))
      .limit(1);
    if (!login) return "no_login";
    const sent = await createNotification({
      userId: login.userId,
      type: "request_fulfilled",
      title: "Je aanvraag is opgepakt",
      body: shiftId
        ? "We hebben je personeelsaanvraag omgezet naar een dienst. Bekijk 'm in je overzicht."
        : "We hebben je personeelsaanvraag opgepakt en nemen contact op.",
      actionUrl: shiftId ? `/client/shifts/${shiftId}` : "/client/requests",
      entityType: "client_submission",
      entityId: requestId,
    });
    // Who cannot log in does not read it.
    if (login.status !== "active") return "no_login";
    return sent.ok ? null : "failed";
  } catch (e) {
    console.error("[request-to-shift] the client was not told:", e);
    return "failed";
  }
}
