/**
 * Invoicing (facturatie) domain — PR-INVOICE-A2: making a draft, and what is still to bill.
 * Issuing and sending: `invoice-issue.ts`. The lines and totals of a draft: `invoice-lines.ts`.
 *
 * The klant-billing side of the hours chain. Payroll (`/admin/business/payroll`)
 * turns admin_approved hours into a chef-PAYOUT batch; this turns the SAME hours
 * into a klant INVOICE. Both bill by `shifts.startsAt`, so a given shift lands in
 * the same period for cost AND revenue — margin reconciles.
 *
 * Paid to the chef and billed to the klant are two separate facts, in any order. The
 * status of an hours row says how far PAYROLL is; whether it is billed only shows from a
 * live invoice line.
 *
 * Design rules (mirrors payroll + the financial hard-rules in CLAUDE.md):
 *   - A draft has no number and no dates of its own yet: it gets them, and the details of
 *     the client and of ourselves, when it is issued. After that nothing on it changes.
 *   - Generation is IDEMPOTENT per (client, period): the unique index guarantees
 *     one invoice per period; a second call returns the existing one.
 *   - Hours are on at most ONE live invoice line: a partial unique index enforces it, so
 *     a re-run with a shifted period, or two at the same moment, can't double-charge.
 *     Voiding an invoice releases its lines (`releasedAt`) and frees the hours and receipts.
 *   - Header + lines + audit commit ATOMICALLY (`withTx`) — never a half invoice.
 */
import { and, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  invoiceLines,
  invoices,
  shiftHours,
  type ShiftHours,
  shifts, chefExpenseClaims } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { CATEGORIE_LABEL, getDoorTeBelastenDeclaraties } from "@/lib/domain/expense-claims";
import { isOpenDraft, recomputeInvoiceTotals } from "@/lib/domain/invoice-lines";
import { amsterdamCalendarDayUTC, amsterdamDayKey, formatDutchDay, getDutchPeriod } from "@/lib/dutch-time";
import { computeChefAmountCents } from "@/lib/hours-labels";
import { newDraftNumber } from "@/lib/invoice-labels";
import { formatChefRole } from "@/lib/labels";

/** NL standard BTW rate, in basis points (21%). */
export const VAT_RATE_BPS = 2100;

export type GenerateInvoiceResult =
  | {
      ok: true;
      status: "created";
      invoiceId: string;
      number: string;
      lineCount: number;
      subtotalCents: number;
      vatCents: number;
      totalCents: number;
    }
  | { ok: true; status: "exists"; invoiceId: string; number: string }
  | { ok: true; status: "empty" }
  | { ok: false; error: string };

/**
 * The dates of an invoice are calendar days without a time, held as midnight UTC. A shift is a
 * moment: `amsterdamCalendarDayUTC` gives the day it starts on.
 */
function toDateOnly(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

const keyOfDate = (d: Date) => d.toISOString().slice(0, 10);

function fmtDateNl(d: Date): string {
  return formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });
}

/** Final hours. Whether payroll already has them makes no difference to the klant. */
const BILLABLE_STATUSES: ShiftHours["status"][] = ["admin_approved", "exported"];

/** Join condition: the line that bills an hours row now. A released line no longer counts. */
const liveInvoiceLine = and(
  eq(invoiceLines.shiftHoursId, shiftHours.id),
  eq(invoiceLines.kind, "hours"),
  isNull(invoiceLines.releasedAt),
);

/** Hours were voided, or a receipt was billed, between reading them and writing the lines. */
class ChangedMeanwhile extends Error {}

/** Postgres unique-violation: hours that are already on a live line. */
function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  if (code === "23505") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint/i.test(msg);
}

type GenerateInvoiceArgs = {
  clientId: string;
  periodStart: Date; // calendar day, inclusive (work on/after this day)
  periodEnd: Date; // calendar day, inclusive (work on/before this day)
  actorUserId: string;
};

/**
 * Generate (or return the existing) invoice for one klant over a period.
 *
 * Bills all approved shift_hours, exported to payroll or not, whose shift falls in
 * [periodStart, periodEnd] (inclusive, by the Dutch day it starts on) and that aren't on a
 * live invoice.
 * Returns:
 *   - status:"created" — a fresh draft invoice + its lines + audit.
 *   - status:"exists"  — an invoice already covers this exact (client, period).
 *   - status:"empty"   — no billable hours; nothing created.
 */
export async function generateInvoiceForPeriod(
  args: GenerateInvoiceArgs,
): Promise<GenerateInvoiceResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await tryGenerateInvoice(args);
    } catch (err) {
      // Somebody just took some of this work: look again what is left.
      const lookAgain = err instanceof ChangedMeanwhile || isUniqueViolation(err);
      if (!lookAgain || attempt === 5) throw err;
    }
  }
}

/** The live invoice for exactly this (client, period); a voided one doesn't count. */
async function findLiveInvoice(clientId: string, periodStart: Date, periodEnd: Date) {
  const [row] = await db
    .select({ id: invoices.id, number: invoices.number })
    .from(invoices)
    .where(
      and(
        eq(invoices.clientId, clientId),
        eq(invoices.periodStart, periodStart),
        eq(invoices.periodEnd, periodEnd),
        ne(invoices.status, "void"),
      ),
    )
    .limit(1);
  return row;
}

/** One attempt. Throws when somebody else got to the work first. */
async function tryGenerateInvoice(args: GenerateInvoiceArgs): Promise<GenerateInvoiceResult> {
  const periodStart = toDateOnly(args.periodStart);
  const periodEnd = toDateOnly(args.periodEnd);
  const startsIn = getDutchPeriod(keyOfDate(periodStart), keyOfDate(periodEnd));

  // 1. Idempotency — one LIVE invoice per (client, period).
  const existing = await findLiveInvoice(args.clientId, periodStart, periodEnd);
  if (existing) {
    return { ok: true, status: "exists", invoiceId: existing.id, number: existing.number };
  }

  // 2. Billing snapshot source.
  const [client] = await db.select().from(clients).where(eq(clients.id, args.clientId)).limit(1);
  if (!client) return { ok: false, error: "client_not_found" };

  // 3. Billable hours: approved, this client, in-period, not on a live invoice.
  const candidates = await db
    .select({
      hoursId: shiftHours.id,
      workedMinutes: shiftHours.workedMinutes,
      clientRateCents: shiftHours.clientRateCents,
      shiftStart: shifts.startsAt,
      roleNeeded: shifts.roleNeeded,
      chefName: chefs.fullName,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .leftJoin(invoiceLines, liveInvoiceLine)
    .where(
      and(
        eq(shiftHours.clientId, args.clientId),
        inArray(shiftHours.status, BILLABLE_STATUSES),
        gte(shifts.startsAt, startsIn.startUtc),
        lt(shifts.startsAt, startsIn.endUtc),
        isNull(invoiceLines.id), // exclude hours already on an invoice
      ),
    )
    .orderBy(shifts.startsAt);

  // Goedgekeurde declaraties die doorbelast mogen worden en nog nergens op staan. Ze
  // horen op DEZELFDE factuur als de uren waar ze bij horen — apart nasturen betekent in
  // de praktijk dat ze blijven liggen.
  const declaraties = await getDoorTeBelastenDeclaraties(args.clientId);

  if (candidates.length === 0 && declaraties.length === 0) return { ok: true, status: "empty" };

  // 4. Lines, ex BTW.
  const lineValues = candidates.map((c) => {
    const shiftStart = new Date(c.shiftStart);
    const role = c.roleNeeded ? formatChefRole(c.roleNeeded) : "Chef";
    const amountCents = computeChefAmountCents(c.workedMinutes, c.clientRateCents);
    return {
      shiftHoursId: c.hoursId,
      description: `${c.chefName} — ${role} op ${fmtDateNl(shiftStart)}`,
      chefName: c.chefName,
      shiftDate: amsterdamCalendarDayUTC(shiftStart),
      workedMinutes: c.workedMinutes,
      rateCents: c.clientRateCents,
      amountCents,
    };
  });
  const declaratieRegels = declaraties.map((d) => ({
    claimId: d.id,
    kind: "expense" as const,
    description: `${CATEGORIE_LABEL[d.categorie] ?? d.categorie}${d.omschrijving ? ` — ${d.omschrijving}` : ""} (${d.chefNaam})`,
    amountCents: d.sellAmountCents,
    vatRateBps: VAT_RATE_BPS,
  }));

  // 5. The dates only hold their place: the real ones come when the invoice is issued.
  const today = amsterdamCalendarDayUTC(new Date());
  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "invoices.generated",
    resource: "invoices",
    after: {
      clientId: args.clientId,
      periodStart: startsIn.startKey,
      periodEnd: startsIn.endKey,
      lineCount: lineValues.length + declaratieRegels.length,
      declaraties: declaratieRegels.length,
    },
  });

  // 6. Atomic insert (header + lines + audit).
  const result = await withTx(async (tx) => {
    const inserted = await tx
      .insert(invoices)
      .values({
        number: newDraftNumber(),
        clientId: args.clientId,
        status: "draft",
        billToName: client.companyName,
        periodStart,
        periodEnd,
        issueDate: today,
        dueDate: today,
        createdBy: args.actorUserId,
      })
      // Lost the (client, period) race → 0 rows, NOT a throw. The WHERE
      // matches the PARTIAL unique index (void invoices are excluded).
      .onConflictDoNothing({
        target: [invoices.clientId, invoices.periodStart, invoices.periodEnd],
        where: sql`${invoices.status} <> 'void'`,
      })
      .returning({ id: invoices.id, number: invoices.number });

    if (inserted.length === 0) return null; // somebody made this one at the same moment

    if (lineValues.length > 0) {
      await tx
        .insert(invoiceLines)
        .values(lineValues.map((l) => ({ ...l, invoiceId: inserted[0].id })));
      const stillFinal = await tx
        .select({ id: shiftHours.id })
        .from(shiftHours)
        .where(
          and(
            inArray(shiftHours.id, lineValues.map((l) => l.shiftHoursId)),
            inArray(shiftHours.status, BILLABLE_STATUSES),
          ),
        );
      if (stillFinal.length !== lineValues.length) throw new ChangedMeanwhile();
    }
    for (const d of declaratieRegels) {
      const [regel] = await tx
        .insert(invoiceLines)
        .values({
          invoiceId: inserted[0].id,
          kind: d.kind,
          description: d.description,
          amountCents: d.amountCents,
          vatRateBps: d.vatRateBps,
        })
        .returning({ id: invoiceLines.id });
      // In dezelfde transactie terugschrijven: dit is de enige bescherming tegen het
      // twee keer doorbelasten van hetzelfde bonnetje.
      const vastgelegd = await tx
        .update(chefExpenseClaims)
        .set({ invoiceLineId: regel.id, updatedAt: new Date() })
        .where(and(eq(chefExpenseClaims.id, d.claimId), isNull(chefExpenseClaims.invoiceLineId)))
        .returning({ id: chefExpenseClaims.id });
      if (vastgelegd.length === 0) throw new ChangedMeanwhile();
    }
    const counted = await recomputeInvoiceTotals(inserted[0].id, tx);
    if (!counted.ok) throw new Error(counted.error);
    const { subtotalCents, vatCents, totalCents } = counted.totals;
    await recordAuditCore(
      { ...auditBase, resourceId: inserted[0].id, after: { ...(auditBase.after as object), subtotalCents, totalCents } },
      tx,
    );
    return { ...inserted[0], subtotalCents, vatCents, totalCents };
  });

  if (!result) {
    const winner = await findLiveInvoice(args.clientId, periodStart, periodEnd);
    return winner
      ? { ok: true, status: "exists", invoiceId: winner.id, number: winner.number }
      : { ok: false, error: "race_no_winner" };
  }

  return {
    ok: true,
    status: "created",
    invoiceId: result.id,
    number: result.number,
    lineCount: lineValues.length + declaratieRegels.length,
    subtotalCents: result.subtotalCents,
    vatCents: result.vatCents,
    totalCents: result.totalCents,
  };
}

export type UnbilledClient = {
  clientId: string;
  companyName: string;
  hoursCount: number;
  /** Sum of client amounts, ex BTW. */
  totalCents: number;
  oldestShiftDate: string; // YYYY-MM-DD
  newestShiftDate: string; // YYYY-MM-DD
};

/**
 * Approved hours not on a live invoice, exported to payroll or not, grouped per klant —
 * the "te factureren" worklist. Makes invoicing proactive: the operator sees who has
 * billable hours waiting instead of having to remember + guess a period.
 */
export async function getUnbilledHoursByClient(): Promise<UnbilledClient[]> {
  const rows = await db
    .select({
      clientId: shiftHours.clientId,
      companyName: clients.companyName,
      workedMinutes: shiftHours.workedMinutes,
      clientRateCents: shiftHours.clientRateCents,
      shiftStart: shifts.startsAt,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .leftJoin(invoiceLines, liveInvoiceLine)
    .where(and(inArray(shiftHours.status, BILLABLE_STATUSES), isNull(invoiceLines.id)));

  const map = new Map<string, UnbilledClient>();
  for (const r of rows) {
    const amount = computeChefAmountCents(r.workedMinutes, r.clientRateCents);
    const day = amsterdamDayKey(r.shiftStart);
    const cur = map.get(r.clientId);
    if (cur) {
      cur.hoursCount += 1;
      cur.totalCents += amount;
      if (day < cur.oldestShiftDate) cur.oldestShiftDate = day;
      if (day > cur.newestShiftDate) cur.newestShiftDate = day;
    } else {
      map.set(r.clientId, {
        clientId: r.clientId,
        companyName: r.companyName,
        hoursCount: 1,
        totalCents: amount,
        oldestShiftDate: day,
        newestShiftDate: day,
      });
    }
  }
  return [...map.values()].sort((a, b) => b.totalCents - a.totalCents);
}

/** Mark a sent invoice paid. Atomic: only a 'sent' invoice can become 'paid'. */
export async function markInvoicePaid(args: {
  invoiceId: string;
  actorUserId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "invoices.paid",
    resource: "invoices",
    resourceId: args.invoiceId,
  });
  const ok = await withTx(async (tx) => {
    const u = await tx
      .update(invoices)
      .set({ status: "paid", paidAt: new Date(), updatedAt: new Date() })
      .where(and(eq(invoices.id, args.invoiceId), eq(invoices.status, "sent")))
      .returning({ id: invoices.id });
    if (u.length === 0) return false;
    await recordAuditCore(auditBase, tx);
    return true;
  });
  return ok ? { ok: true } : { ok: false, error: "not_sent_or_already_paid" };
}

/**
 * Void a draft (e.g. wrong period). An issued invoice can't be voided, whether it left or not:
 * that takes a credit invoice. Atomic + audited; frees its hours and receipts to re-invoice.
 */
export async function voidInvoice(args: {
  invoiceId: string;
  actorUserId: string;
  reason?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "invoices.voided",
    resource: "invoices",
    resourceId: args.invoiceId,
    after: args.reason ? { reason: args.reason } : undefined,
  });
  const ok = await withTx(async (tx) => {
    const u = await tx
      .update(invoices)
      .set({
        status: "void",
        notes: args.reason ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(invoices.id, args.invoiceId), isOpenDraft))
      .returning({ id: invoices.id });
    if (u.length === 0) return false;
    // Let go of the hours and receipts so they can be billed again. The lines stay, so the
    // cancelled draft still shows what was on it.
    const released = await tx
      .update(invoiceLines)
      .set({ releasedAt: new Date() })
      .where(eq(invoiceLines.invoiceId, args.invoiceId))
      .returning({ id: invoiceLines.id });
    await tx
      .update(chefExpenseClaims)
      .set({ invoiceLineId: null, updatedAt: new Date() })
      .where(inArray(chefExpenseClaims.invoiceLineId, released.map((l) => l.id)));
    await recordAuditCore(auditBase, tx);
    return true;
  });
  return ok ? { ok: true } : { ok: false, error: "not_voidable" };
}
