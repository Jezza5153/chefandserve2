/**
 * Differences in money that nobody typed on purpose: a rate on the hours that is not the agreed one, a
 * draft invoice that says something else than its hours, approved hours that stay off every invoice.
 * It only reads. Every finding names both amounts and where they come from; a person decides.
 *
 * Only what stands in this system counts. All amounts are without VAT.
 */
import { and, asc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, invoiceLines, invoices, placements, shiftHourCorrections, shiftHours, shifts } from "@/lib/db/schema";
import { currentHoursOf } from "@/lib/domain/hours-corrections";
import { isOpenDraft } from "@/lib/domain/invoice-lines";
import { collectBillable } from "@/lib/domain/invoicing";
import { amsterdamDayKey, daysBetweenKeys, formatDutchDay } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";

/** Approved hours may wait this many days for an invoice. */
const MAY_WAIT_DAYS = 14;

export type MoneyFinding = {
  /** What it is about, such as one sheet. */
  key: string;
  /** Changes when the finding itself does. */
  fingerprint: string;
  title: string;
  why: string;
  href: string;
  /** For the order: the day of the shift, or since when it waits. */
  at: Date;
};

/** "3 januari", with the year when it is another one. */
export const dayText = (d: Date, now: Date) => {
  const year = amsterdamDayKey(d).slice(0, 4) === amsterdamDayKey(now).slice(0, 4) ? undefined : "numeric";
  return formatDutchDay(d, { day: "numeric", month: "long", year });
};

/** Work somebody can still change: on no invoice, or on a draft. */
const onNoIssuedInvoice = or(isNull(invoiceLines.id), and(isOpenDraft, isNull(invoices.creditsInvoiceId)));
/** The one line that bills these hours now. */
const liveLine = and(
  eq(invoiceLines.shiftHoursId, shiftHours.id),
  eq(invoiceLines.kind, "hours"),
  isNull(invoiceLines.releasedAt),
  isNull(invoiceLines.creditsLineId),
);

/** The hours that can still be billed otherwise, with their agreement and the draft they are on. */
async function openHours() {
  return db
    .select({
      hoursId: shiftHours.id,
      status: shiftHours.status,
      client: clients.companyName,
      chef: chefs.fullName,
      startsAt: shifts.startsAt,
      rateOfShift: shifts.clientRateCents,
      agreed: placements.agreedClientRateCents,
      invoiceId: invoices.id,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(placements, eq(placements.id, shiftHours.placementId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .leftJoin(invoiceLines, liveLine)
    .leftJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(ne(shiftHours.status, "void"), onNoIssuedInvoice, or(gt(placements.agreedClientRateCents, 0), isOpenDraft)))
    .orderBy(asc(shifts.startsAt), asc(shiftHours.id));
}

type Billed = { onDraft: number; elsewhere: number };

/**
 * What the live lines ask for these hours: the hours, their surcharges and their corrections. Most of the
 * time all of it stands on the draft. A correction can be on the invoice of another month, and a surcharge
 * that was credited for good still counts on the old one.
 */
async function billedFor(hours: { hoursId: string; invoiceId: string | null }[]): Promise<Map<string, Billed>> {
  const draftOf = new Map(hours.flatMap((h) => (h.invoiceId ? [[h.hoursId, h.invoiceId] as const] : [])));
  if (draftOf.size === 0) return new Map();
  const hoursId = sql<string>`coalesce(${invoiceLines.shiftHoursId}, ${shiftHourCorrections.originalShiftHoursId})`;
  const rows = await db
    .select({ hoursId, invoiceId: invoiceLines.invoiceId, cents: sql<number>`sum(${invoiceLines.amountCents})::int` })
    .from(invoiceLines)
    .leftJoin(shiftHourCorrections, eq(shiftHourCorrections.id, invoiceLines.correctionId))
    .where(and(inArray(hoursId, [...draftOf.keys()]), isNull(invoiceLines.releasedAt), isNull(invoiceLines.creditsLineId)))
    .groupBy(hoursId, invoiceLines.invoiceId);
  const billed = new Map<string, Billed>();
  for (const { hoursId: id, invoiceId, cents } of rows) {
    const sum = billed.get(id) ?? { onDraft: 0, elsewhere: 0 };
    sum[invoiceId === draftOf.get(id) ? "onDraft" : "elsewhere"] += cents;
    billed.set(id, sum);
  }
  return billed;
}

/** The rate on the hours against the agreed one, and a draft invoice against its hours. */
async function wrongAmounts(now: Date): Promise<MoneyFinding[]> {
  const rows = await openHours();
  const [current, billed] = await Promise.all([
    currentHoursOf(rows.map((r) => r.hoursId)),
    billedFor(rows),
  ]);
  return rows.flatMap((r): MoneyFinding[] => {
    const { workedMinutes, clientRateCents: rate, clientCents, lastCorrectionId } = current.get(r.hoursId)!;
    const about = `${r.client}, ${dayText(r.startsAt, now)}`;
    const found: MoneyFinding[] = [];
    if (r.agreed && rate !== r.agreed && workedMinutes > 0) {
      found.push({
        key: `rate_differs:${r.hoursId}`,
        fingerprint: `${rate}:${r.agreed}`,
        title: `${about}: ${rate ? `tarief op de uren ${formatEuro(rate)}` : "op de uren staat geen tarief"}, afgesproken ${formatEuro(r.agreed)}.`,
        why: `Uren van ${r.chef}. Afgesproken is het tarief dat is vastgelegd toen de chef werd bevestigd. Op de dienst staat nu ${
          r.rateOfShift ? formatEuro(r.rateOfShift) : "geen tarief"
        }.`,
        href: `/admin/business/hours/${r.hoursId}`,
        at: r.startsAt,
      });
    }
    const { onDraft, elsewhere } = billed.get(r.hoursId) ?? { onDraft: 0, elsewhere: 0 };
    const belongs = clientCents - elsewhere;
    if (r.invoiceId && onDraft !== belongs) {
      found.push({
        key: `draft_differs:${r.hoursId}`,
        fingerprint: `${onDraft}:${belongs}`,
        title: `${about}: op de conceptfactuur ${formatEuro(onDraft)}, volgens de uren ${formatEuro(belongs)}.`,
        why: `Uren van ${r.chef}, met toeslag en zonder btw. ${
          elsewhere ? `Van deze uren staat ${formatEuro(elsewhere)} op een andere factuur, dat telt hier niet mee. ` : ""
        }${lastCorrectionId ? "De uren zijn gecorrigeerd. " : ""}Annuleer het concept en maak het opnieuw, dan klopt het.`,
        href: `/admin/business/invoices/${r.invoiceId}`,
        at: r.startsAt,
      });
    }
    return found;
  });
}

/** Per client: approved hours that are on no invoice after two weeks, with their surcharges and corrections. */
async function forgottenHours(now: Date): Promise<MoneyFinding[]> {
  const billable = await collectBillable(null, null);
  const hoursIds = billable.flatMap((b) => (b.kind === "hours" ? b.shiftHoursId! : []));
  if (hoursIds.length === 0) return [];
  const approvedAt = sql`coalesce(${shiftHours.adminApprovedAt}, ${shiftHours.createdAt})`.mapWith(shiftHours.createdAt);
  const [old, corrections] = await Promise.all([
    db
      .select({ hoursId: shiftHours.id, clientId: shiftHours.clientId, client: clients.companyName, approvedAt })
      .from(shiftHours)
      .innerJoin(clients, eq(clients.id, shiftHours.clientId))
      .where(and(inArray(shiftHours.id, hoursIds), lt(approvedAt, new Date(now.getTime() - MAY_WAIT_DAYS * 86_400_000).toISOString())))
      .orderBy(asc(approvedAt), asc(shiftHours.id)),
    db
      .select({ id: shiftHourCorrections.id, hoursId: shiftHourCorrections.originalShiftHoursId })
      .from(shiftHourCorrections)
      .where(inArray(shiftHourCorrections.originalShiftHoursId, hoursIds)),
  ]);
  const hoursOf = new Map(corrections.map((c) => [c.id, c.hoursId]));
  const centsOf = new Map<string, number>();
  for (const { shiftHoursId, correctionId, amountCents } of billable) {
    const hoursId = shiftHoursId ?? hoursOf.get(correctionId ?? "");
    if (hoursId) centsOf.set(hoursId, (centsOf.get(hoursId) ?? 0) + amountCents);
  }

  return [...new Set(old.map((h) => h.clientId))].flatMap((clientId): MoneyFinding[] => {
    const sheets = old.filter((h) => h.clientId === clientId);
    const cents = sheets.reduce((sum, h) => sum + centsOf.get(h.hoursId)!, 0);
    if (cents === 0) return [];
    const { client, approvedAt: since } = sheets[0]!;
    const one = sheets.length === 1;
    const days = daysBetweenKeys(amsterdamDayKey(since), amsterdamDayKey(now));
    return [
      {
        key: `unbilled:${clientId}`,
        fingerprint: `${sheets.length}:${sheets.at(-1)!.hoursId}:${cents}`,
        title: `${client}: ${one ? "1 goedgekeurd urenbriefje staat" : `${sheets.length} goedgekeurde urenbriefjes staan`} op geen factuur, ${
          one ? "" : "samen "
        }${formatEuro(cents)}.`,
        why: `${one ? "Het" : "Het oudste"} is ${days} dagen geleden goedgekeurd. Zonder btw; alleen facturen uit dit systeem tellen mee.`,
        href: "/admin/business/invoices",
        at: since,
      },
    ];
  });
}

export async function nightlyChecks(now: Date): Promise<MoneyFinding[]> {
  const [wrong, forgotten] = await Promise.all([wrongAmounts(now), forgottenHours(now)]);
  return [...wrong, ...forgotten];
}
