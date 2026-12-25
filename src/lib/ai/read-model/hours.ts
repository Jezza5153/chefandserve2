/**
 * Hours read-model — targeted queries the assistant uses to answer "who needs what".
 * Mirrors the admin hours-list join; read-only.
 */
import { asc, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, shiftHours, shifts } from "@/lib/db/schema";
import { deviations } from "@/lib/domain/hours";
import { creditedCents, currentHours } from "@/lib/domain/hours-corrections";
import { hoursCreditedForGood } from "@/lib/domain/invoicing";
import { DEFINITIONS } from "@/lib/domain/report-definitions";
import { formatDutchDateTime, formatDutchRange, formatDutchTime } from "@/lib/dutch-time";
import { formatWorkedMinutes, humanStatus } from "@/lib/hours-labels";
import { formatChefRole } from "@/lib/labels";

const eur2 = (cents: number) => `€${(cents / 100).toFixed(2).replace(".", ",")}`;

/** Rows the klant has signed and that now await the owner's (admin) approval. */
export async function listHoursAwaitingApproval() {
  const rows = await db
    .select({
      hoursId: shiftHours.id,
      shiftId: shiftHours.shiftId,
      chefId: shiftHours.chefId,
      clientId: shiftHours.clientId,
      workedMinutes: shiftHours.workedMinutes,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      shiftStart: shifts.startsAt,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(shiftHours.status, "client_signed"))
    .orderBy(asc(shifts.startsAt), asc(shiftHours.id));
  // Every row here is 'client_signed' by the filter — stamp the human Dutch label so the
  // assistant reports "Door klant akkoord" and can NEVER echo the raw enum (the no-raw-status rule).
  return rows.map((r) => ({ ...r, status: humanStatus("client_signed") }));
}

export type HoursAwaitingApproval = Awaited<ReturnType<typeof listHoursAwaitingApproval>>[number];

/**
 * One hours row in full, for "kan ik deze uren goedkeuren?" — planned vs actual, rates +
 * margin, the Dutch status label, and (load-bearing for the approve decision + the R10 safety
 * rule) the anomaly flags surfaced PROMINENTLY: differs from the planning, chef/klant notes,
 * missing rate. Same rules as hoursRemark() in domain/hours.ts. Read-only.
 *
 * Hours that were corrected after the approval are shown as they stand now.
 */
export async function hoursDetailForAi(hoursId: string) {
  const [row] = await db
    .select({
      status: shiftHours.status,
      startedAt: shiftHours.startedAt,
      endedAt: shiftHours.endedAt,
      breakMinutes: shiftHours.breakMinutes,
      chefRateCents: shiftHours.chefRateCents,
      clientRateCents: shiftHours.clientRateCents,
      creditedForGood: hoursCreditedForGood,
      chefNotes: shiftHours.chefNotes,
      clientNotes: shiftHours.clientNotes,
      clientSignedAt: shiftHours.clientSignedAt,
      shiftId: shiftHours.shiftId,
      chefId: shiftHours.chefId,
      clientId: shiftHours.clientId,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
      role: shifts.roleNeeded,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(shiftHours.id, hoursId))
    .limit(1);
  const now = row && (await currentHours(hoursId));
  if (!now) return null;

  const scheduledMin = Math.round((new Date(row.shiftEnd).getTime() - new Date(row.shiftStart).getTime()) / 60000);
  const deviationMin = now.workedMinutes - scheduledMin;
  // What a credit invoice took back for good, the client does not pay.
  const credited = row.creditedForGood ? now.clientCents : creditedCents(now);
  const omzet = now.clientCents - credited;
  const loon = now.chefCents;
  const hasSurcharge = now.clientSurchargeCents !== 0 || now.chefSurchargeCents !== 0;

  const flags = deviations(row).map((what) => `rooster-afwijking: ${what}`);
  if (row.chefNotes?.trim()) flags.push(`notitie van de chef: "${row.chefNotes.trim()}"`);
  if (row.clientNotes?.trim()) flags.push(`notitie van de klant: "${row.clientNotes.trim()}"`);
  if (!row.chefRateCents || !row.clientRateCents) flags.push("tarief ontbreekt");

  const advies =
    row.status !== "client_signed"
      ? `Deze regel staat op '${humanStatus(row.status)}' — alleen 'Door klant akkoord' kan goedgekeurd worden.`
      : flags.length === 0
        ? "Schoon — geen afwijkingen. Veilig om goed te keuren."
        : "Let op: bekijk de markeringen hierboven vóór je goedkeurt — niet blind goedkeuren.";

  return {
    shiftId: row.shiftId,
    chefId: row.chefId,
    chef: row.chefName,
    clientId: row.clientId,
    klant: row.clientName,
    rol: formatChefRole(row.role ?? null),
    dienst: formatDutchRange(row.shiftStart, row.shiftEnd),
    gepland: formatWorkedMinutes(scheduledMin),
    werkelijk: `${formatWorkedMinutes(now.workedMinutes)} (${formatDutchTime(now.startedAt)}–${formatDutchTime(now.endedAt)}, pauze ${now.breakMinutes} min)`,
    afwijking: `${deviationMin > 0 ? "+" : ""}${deviationMin} min`,
    status: humanStatus(row.status),
    klantAkkoord: row.clientSignedAt ? formatDutchDateTime(row.clientSignedAt) : null,
    ...(now.lastCorrectionId ? { gecorrigeerd: "Na de goedkeuring gecorrigeerd. Uren en bedragen zijn die van nu." } : {}),
    omzet: eur2(omzet),
    ...(credited !== 0 ? { gecrediteerd: `${eur2(credited)} is definitief gecrediteerd en telt niet mee in de omzet.` } : {}),
    loonkosten: eur2(loon),
    tariefmarge: eur2(omzet - loon),
    uitleg: hasSurcharge
      ? "Omzet en loonkosten zijn met toeslagen. Tariefmarge = het verschil. Werkgeverslasten, onkosten en vaste kosten zijn er nog niet af."
      : DEFINITIONS.rateMargin,
    flags,
    advies,
  };
}

/** One hours row with everything needed to remind the blocking party (chef or klant). */
export async function loadHoursReminderTarget(hoursId: string) {
  const [row] = await db
    .select({
      status: shiftHours.status,
      placementId: shiftHours.placementId,
      shiftId: shiftHours.shiftId,
      clientId: shiftHours.clientId,
      chefId: shiftHours.chefId,
      chefFullName: chefs.fullName,
      chefEmail: chefs.email,
      chefUserId: chefs.userId,
      clientCompanyName: clients.companyName,
      clientUserId: clients.userId,
      shiftStartsAt: shifts.startsAt,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(shiftHours.id, hoursId))
    .limit(1);
  return row ?? null;
}
