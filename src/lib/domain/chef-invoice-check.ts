/**
 * An invoice of a zzp chef next to the work it is for.
 *
 * The office approves an invoice by saying which approved work it pays. That work is written on the
 * invoice (`chef_invoice_items`), and from then on nothing else pays it: no payroll batch, no second
 * invoice. Work that is not ticked stays open for a later invoice.
 *
 * What is open comes from `openHours`, like a payroll batch, and is held the same way (`holdWork`).
 *
 * For the office only: the details name the reasons of corrections, and those are internal.
 */
import { and, asc, desc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  betaalbatches,
  betaalbatchRegels,
  chefExpenseClaims,
  chefInvoiceItems,
  chefInvoices,
  chefs,
  clients,
  shiftHourCorrections,
  shiftHours,
  shifts,
  users,
  type NewChefInvoiceItem,
} from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { CATEGORIE_LABEL, claimIsOpen } from "@/lib/domain/expense-claims";
import { holdWork, openHours, type PayrollLine } from "@/lib/domain/payroll";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { computeChefAmountCents, formatEuro, formatWorkedMinutes } from "@/lib/hours-labels";

type Conn = typeof db | TxConn;

/** What stands on the invoice for one part of the work. */
export type WorkLine = Pick<NewChefInvoiceItem, "shiftHoursId" | "correctionId" | "expenseClaimId" | "amountCents">;

export type OpenWork = {
  /** Which work this is, also in a form. */
  key: string;
  /** `correction`: a change of hours that stand on an earlier invoice. */
  kind: "hours" | "correction" | "claim";
  /** The Dutch day of the shift. Of the claim itself, when it belongs to no shift. */
  day: string;
  /** Null for a cost that belongs to no client. */
  clientName: string | null;
  /** How the amount is made up, in words. */
  detail: string;
  /** Without VAT. Below zero: an earlier invoice paid too much. */
  chefCents: number;
  lines: WorkLine[];
};

const invoiceLine = ({ shiftHoursId, correctionId, amountCents }: PayrollLine): WorkLine => ({
  shiftHoursId,
  correctionId,
  amountCents,
});

const sumOf = (rows: { chefCents: number }[]) => rows.reduce((sum, row) => sum + row.chefCents, 0);

/**
 * Everything that was approved for this chef and that nobody paid yet, each part once: hours with
 * their surcharges and corrections, corrections of hours on an earlier invoice, and claims.
 */
export async function openWorkOf(chefId: string, conn: Conn = db): Promise<OpenWork[]> {
  const { hours, afterInvoice } = await openHours({ chefId }, conn);
  const claims = await conn
    .select({
      id: chefExpenseClaims.id,
      category: chefExpenseClaims.category,
      description: chefExpenseClaims.description,
      amountCents: chefExpenseClaims.amountCents,
      claimedAt: chefExpenseClaims.createdAt,
      shiftStart: shifts.startsAt,
      clientName: clients.companyName,
    })
    .from(chefExpenseClaims)
    .leftJoin(shifts, eq(shifts.id, chefExpenseClaims.shiftId))
    .leftJoin(clients, eq(clients.id, chefExpenseClaims.clientId))
    .where(and(eq(chefExpenseClaims.chefId, chefId), claimIsOpen))
    .orderBy(asc(chefExpenseClaims.createdAt), asc(chefExpenseClaims.id));

  const work: OpenWork[] = [
    ...hours.map((h): OpenWork => {
      const { workedMinutes, chefRateCents, chefCents } = h.approved;
      const surcharge = chefCents - computeChefAmountCents(workedMinutes, chefRateCents);
      const correction = h.chefCents - chefCents;
      return {
        key: `hours:${h.hoursId}`,
        kind: "hours",
        day: amsterdamDayKey(h.shiftStart),
        clientName: h.clientName,
        detail: [
          `${formatWorkedMinutes(workedMinutes)} à ${formatEuro(chefRateCents)}`,
          surcharge ? `toeslag ${formatEuro(surcharge)}` : null,
          h.corrected ? `correctie ${formatEuro(correction)} (${h.reasons.join("; ")})` : null,
        ]
          .filter(Boolean)
          .join(" · "),
        chefCents: h.chefCents,
        lines: h.lines.map(invoiceLine),
      };
    }),
    ...afterInvoice.map((c): OpenWork => ({
      key: `correction:${c.hoursId}`,
      kind: "correction",
      day: amsterdamDayKey(c.shiftStart),
      clientName: c.clientName,
      detail: `Correctie van uren die al op een factuur staan (${c.reasons.join("; ")})`,
      chefCents: c.chefCents,
      lines: c.lines.map(invoiceLine),
    })),
    ...claims.map((c): OpenWork => ({
      key: `claim:${c.id}`,
      kind: "claim",
      day: amsterdamDayKey(c.shiftStart ?? c.claimedAt),
      clientName: c.clientName,
      detail: ["Declaratie", CATEGORIE_LABEL[c.category] ?? c.category, c.description].filter(Boolean).join(" · "),
      chefCents: c.amountCents,
      lines: [{ expenseClaimId: c.id, amountCents: c.amountCents }],
    })),
  ];
  return work.sort((a, b) => a.day.localeCompare(b.day) || a.key.localeCompare(b.key));
}

/** The period on an invoice, as day keys, both included. */
type Period = { periodFrom: string | null; periodTo: string | null };

/** The chef typed an end before the start. Such a period says nothing, so it counts as none. */
export const endsBeforeStart = ({ periodFrom, periodTo }: Period): boolean =>
  Boolean(periodFrom && periodTo && periodTo < periodFrom);

const within = (day: string, period: Period) =>
  endsBeforeStart(period) ||
  ((!period.periodFrom || day >= period.periodFrom) && (!period.periodTo || day <= period.periodTo));

/**
 * What is ticked when the page opens: the work in the period of the invoice, or all of it without a
 * period. A correction of an earlier invoice comes along whatever the period, also one below zero.
 */
export const tickedAtStart = (work: Pick<OpenWork, "kind" | "day">, period: Period): boolean =>
  work.kind === "correction" || within(work.day, period);

/** Work as the office saw it: a tick and the amount beside it. */
export type SeenWork = { key: string; chefCents: number };

/**
 * Keep the ticked work for this transaction. Null when part of it is no longer open, or has another
 * amount than the office saw. Call it after locking the invoice.
 */
export async function holdOpenWork(
  chefId: string,
  seen: SeenWork[],
  tx: TxConn,
): Promise<{ lines: WorkLine[]; expectedCents: number } | null> {
  const wanted = new Map(seen.map((s) => [s.key, s.chefCents]));
  const pick = async () => {
    const work = (await openWorkOf(chefId, tx)).filter((w) => wanted.get(w.key) === w.chefCents);
    return work.length === wanted.size ? work : null;
  };
  const before = await pick();
  if (!before) return null;
  const idsOf = (...kinds: OpenWork["kind"][]) =>
    before.filter((w) => kinds.includes(w.kind)).map((w) => w.key.slice(w.key.indexOf(":") + 1));
  await holdWork({ hoursIds: idsOf("hours", "correction"), claimIds: idsOf("claim") }, tx);
  // Payroll, another invoice or a correction may just have been first.
  const now = await pick();
  return now && { lines: now.flatMap((w) => w.lines), expectedCents: sumOf(now) };
}

/* ----- the page of one invoice --------------------------------------------- */

const SENT = ["submitted", "approved", "paid"] as const;

/** An invoice of the same chef that may be for the same work. */
export type OtherInvoice = {
  id: string;
  amountCents: number;
  reference: string | null;
  status: (typeof SENT)[number];
  sameReference: boolean;
  sameDays: boolean;
};

const plain = (reference: string | null) => (reference ?? "").replace(/\s+/g, "").toLowerCase();

/** Both name days, and at least one of those is the same. */
const overlaps = (a: Period, b: Period) =>
  Boolean((a.periodFrom || a.periodTo) && (b.periodFrom || b.periodTo)) &&
  (!a.periodTo || !b.periodFrom || b.periodFrom <= a.periodTo) &&
  (!b.periodTo || !a.periodFrom || a.periodFrom <= b.periodTo);

/** Everything the office sees of one invoice that was sent in, or null. */
export async function getInvoiceToCheck(id: string) {
  const [invoice] = await db
    .select({
      id: chefInvoices.id,
      chefId: chefInvoices.chefId,
      chefName: chefs.fullName,
      employmentType: chefs.employmentType,
      status: chefInvoices.status,
      amountCents: chefInvoices.amountCents,
      vatCents: chefInvoices.vatCents,
      expectedCents: chefInvoices.expectedCents,
      approvalReason: chefInvoices.approvalReason,
      decisionNote: chefInvoices.decisionNote,
      periodFrom: chefInvoices.periodFrom,
      periodTo: chefInvoices.periodTo,
      reference: chefInvoices.reference,
      note: chefInvoices.note,
      hasFile: sql<boolean>`${chefInvoices.invoiceR2Key} is not null`,
      submittedAt: chefInvoices.submittedAt,
      decidedAt: chefInvoices.decidedAt,
      decidedByName: users.name,
      paidAt: chefInvoices.paidAt,
    })
    .from(chefInvoices)
    .innerJoin(chefs, eq(chefs.id, chefInvoices.chefId))
    .leftJoin(users, eq(users.id, chefInvoices.decidedBy))
    .where(and(eq(chefInvoices.id, id), ne(chefInvoices.status, "concept")));
  if (!invoice) return null;

  const others = await db
    .select({
      id: chefInvoices.id,
      amountCents: chefInvoices.amountCents,
      reference: chefInvoices.reference,
      status: sql<OtherInvoice["status"]>`${chefInvoices.status}`,
      periodFrom: chefInvoices.periodFrom,
      periodTo: chefInvoices.periodTo,
      expectedCents: chefInvoices.expectedCents,
    })
    .from(chefInvoices)
    .where(and(eq(chefInvoices.chefId, invoice.chefId), ne(chefInvoices.id, id), inArray(chefInvoices.status, [...SENT])))
    .orderBy(desc(chefInvoices.submittedAt), chefInvoices.id);
  const alike = others
    .map(
      (other): OtherInvoice => ({
        id: other.id,
        amountCents: other.amountCents,
        reference: other.reference,
        status: other.status,
        sameReference: plain(other.reference) !== "" && plain(other.reference) === plain(invoice.reference),
        sameDays: overlaps(invoice, other),
      }),
    )
    .filter((other) => other.sameReference || other.sameDays);

  return {
    invoice,
    alike,
    /** Invoices that were approved without saying for which work: that work still shows as open. */
    approvedWithoutWork: others.filter((o) => o.status !== "submitted" && o.expectedCents === null).length,
    open: invoice.status === "submitted" ? await openWorkOf(invoice.chefId) : [],
    waiting: invoice.status === "submitted" ? await waitingWorkOf(invoice.chefId, invoice) : [],
    paid: await workOn(id),
    paymentBatch: await paymentBatchOf(id),
  };
}

/**
 * Shifts in the days of the invoice, or all of them without a period, whose hours nobody approved yet.
 * Paying for one of these leaves it open, so once its hours are approved it would be paid again.
 */
async function waitingWorkOf(chefId: string, period: Period) {
  const rows = await db
    .select({ hoursId: shiftHours.id, shiftStart: shifts.startsAt, clientName: clients.companyName })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .where(and(eq(shiftHours.chefId, chefId), notInArray(shiftHours.status, ["admin_approved", "exported", "void"])))
    .orderBy(desc(shifts.startsAt), shiftHours.id);
  return rows
    .map(({ shiftStart, ...row }) => ({ ...row, day: amsterdamDayKey(shiftStart) }))
    .filter((row) => within(row.day, period));
}

/** The work an invoice was approved for. */
async function workOn(invoiceId: string) {
  const rows = await db
    .select({
      id: chefInvoiceItems.id,
      amountCents: chefInvoiceItems.amountCents,
      correction: shiftHourCorrections.reason,
      category: chefExpenseClaims.category,
      description: chefExpenseClaims.description,
      claimedAt: chefExpenseClaims.createdAt,
      shiftStart: shifts.startsAt,
      clientName: clients.companyName,
    })
    .from(chefInvoiceItems)
    .leftJoin(shiftHourCorrections, eq(shiftHourCorrections.id, chefInvoiceItems.correctionId))
    .leftJoin(
      shiftHours,
      eq(shiftHours.id, sql`coalesce(${chefInvoiceItems.shiftHoursId}, ${shiftHourCorrections.originalShiftHoursId})`),
    )
    .leftJoin(chefExpenseClaims, eq(chefExpenseClaims.id, chefInvoiceItems.expenseClaimId))
    .leftJoin(shifts, eq(shifts.id, sql`coalesce(${shiftHours.shiftId}, ${chefExpenseClaims.shiftId})`))
    .leftJoin(clients, eq(clients.id, sql`coalesce(${shiftHours.clientId}, ${chefExpenseClaims.clientId})`))
    .where(eq(chefInvoiceItems.chefInvoiceId, invoiceId))
    .orderBy(sql`coalesce(${shifts.startsAt}, ${chefExpenseClaims.createdAt})`, chefInvoiceItems.id);
  return rows.map((r) => ({
    id: r.id,
    day: amsterdamDayKey((r.shiftStart ?? r.claimedAt)!),
    clientName: r.clientName,
    detail: r.category
      ? ["Declaratie", CATEGORIE_LABEL[r.category] ?? r.category, r.description].filter(Boolean).join(" · ")
      : r.correction !== null
        ? `Correctie (${r.correction})`
        : "Uren, met de toeslag",
    amountCents: r.amountCents,
  }));
}

/** The number of the payment batch that pays this invoice, or null. */
async function paymentBatchOf(invoiceId: string): Promise<string | null> {
  const [batch] = await db
    .select({ number: betaalbatches.nummer })
    .from(betaalbatchRegels)
    .innerJoin(betaalbatches, eq(betaalbatches.id, betaalbatchRegels.batchId))
    .where(and(eq(betaalbatchRegels.chefInvoiceId, invoiceId), ne(betaalbatches.status, "cancelled")))
    .limit(1);
  return batch?.number ?? null;
}
