/**
 * Credit invoices: how an invoice that is final is taken back, whole or line by line.
 *
 * The invoice itself never changes. A credit invoice has the same lines with the amounts the other way
 * round, its own number in the same series, and names the invoice it belongs to. It starts as a draft:
 * a person looks at it and sends it, with the same buttons as any other invoice. Until it is issued it
 * takes nothing off and frees nothing, so a draft that is thrown away has done nothing.
 *
 * `billAgain`: the credited work may come on a new invoice, from the moment the credit invoice is issued.
 * Without it the work stays billed and is never offered again.
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { invoiceLines, invoices, shiftHourCorrections } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { isOpenDraft, releaseLines } from "@/lib/domain/invoice-lines";
import { amsterdamCalendarDayUTC } from "@/lib/dutch-time";
import { newDraftNumber } from "@/lib/invoice-labels";
import { totalsForRow } from "@/lib/invoice-totals";

type Conn = typeof db | TxConn;
type Invoice = typeof invoices.$inferSelect;

/** Final, and not a credit invoice itself. A draft that nobody issued is cancelled instead. */
export const mayBeCredited = (invoice: Pick<Invoice, "status" | "issuedAt" | "creditsInvoiceId">): boolean =>
  !invoice.creditsInvoiceId && (["sent", "paid"].includes(invoice.status) || (invoice.status === "draft" && invoice.issuedAt !== null));

/** No credit invoice takes this line back yet, also not a draft of one. */
const notTakenBack = sql`not exists (
  select 1 from invoice_lines back where back.credits_line_id = ${invoiceLines.id} and back.released_at is null
)`;

/** The lines of an invoice that can still be credited. */
export async function creditableLines(invoiceId: string, conn: Conn = db): Promise<(typeof invoiceLines.$inferSelect)[]> {
  return conn
    .select()
    .from(invoiceLines)
    .where(and(eq(invoiceLines.invoiceId, invoiceId), notTakenBack))
    .orderBy(asc(invoiceLines.createdAt), asc(invoiceLines.id));
}

/**
 * Lines of which the hours were corrected after the line was made, with those hours. The correction settled
 * a part already, so whoever takes such a line back looks at the hours first.
 */
export async function correctedSince(lines: Pick<typeof invoiceLines.$inferSelect, "id">[]): Promise<Map<string, string>> {
  if (lines.length === 0) return new Map();
  const c = shiftHourCorrections;
  const own = alias(shiftHourCorrections, "own");
  const hoursId = sql<string>`coalesce(${invoiceLines.shiftHoursId}, ${own.originalShiftHoursId})`;
  const rows = await db
    .selectDistinct({ lineId: invoiceLines.id, hoursId })
    .from(invoiceLines)
    .leftJoin(own, eq(own.id, invoiceLines.correctionId))
    .innerJoin(c, and(eq(c.originalShiftHoursId, hoursId), inArray(c.status, ["approved", "exported"]), gt(c.createdAt, invoiceLines.createdAt)))
    .where(inArray(invoiceLines.id, lines.map((line) => line.id)));
  return new Map(rows.map((row) => [row.lineId, row.hoursId]));
}

/** The credit invoices of an invoice, drafts included, the first one first. */
export async function creditsOf(invoiceId: string, conn: Conn = db) {
  return conn
    .select({
      id: invoices.id,
      number: invoices.number,
      isDraft: sql<boolean>`(${isOpenDraft})`,
      subtotalCents: invoices.subtotalCents,
      vatCents: invoices.vatCents,
      totalCents: invoices.totalCents,
    })
    .from(invoices)
    .where(and(eq(invoices.creditsInvoiceId, invoiceId), ne(invoices.status, "void")))
    .orderBy(asc(invoices.createdAt), asc(invoices.id));
}

/**
 * Invoices that still bill a correction of the hours on this credit invoice. When the hours are taken back
 * for good, that difference is left over, and only a person can take it back there.
 */
export async function correctionsElsewhere(creditInvoiceId: string) {
  return db
    .selectDistinct({ id: invoices.id, number: invoices.number, isDraft: sql<boolean>`(${isOpenDraft})` })
    .from(invoiceLines)
    .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .innerJoin(shiftHourCorrections, eq(shiftHourCorrections.id, invoiceLines.correctionId))
    .where(
      and(
        isNull(invoiceLines.releasedAt),
        isNull(invoiceLines.creditsLineId),
        ne(invoices.status, "void"),
        notTakenBack,
        sql`exists (
          select 1 from invoice_lines back join invoice_lines line on line.id = back.credits_line_id
          where back.invoice_id = ${creditInvoiceId} and line.kind = 'hours'
            and line.shift_hours_id = ${shiftHourCorrections.originalShiftHoursId}
        )`,
      ),
    )
    .orderBy(asc(invoices.number));
}

export type CreateCreditResult =
  /** `exists`: there was a draft of a credit invoice for this invoice already. That one comes first. */
  | { ok: true; status: "created" | "exists"; invoiceId: string }
  | {
      ok: false;
      /**
       * `lines_changed`: one of the lines is credited in the meantime, or is not of this invoice.
       * `surcharge_alone`: a surcharge comes on a new invoice only together with its hours.
       */
      error: "not_creditable" | "no_reason" | "no_lines" | "nothing_left" | "lines_changed" | "surcharge_alone";
    };

/**
 * Makes the draft of a credit invoice. `lineIds` left out: every line that is not credited yet. Hours
 * always take their surcharges and corrections along.
 */
export async function createCreditInvoice(args: {
  invoiceId: string;
  lineIds?: string[];
  reason: string;
  billAgain: boolean;
  actorUserId: string;
}): Promise<CreateCreditResult> {
  const { invoiceId, lineIds, billAgain, actorUserId } = args;
  const reason = args.reason.trim();
  if (!reason) return { ok: false, error: "no_reason" };
  if (lineIds?.length === 0) return { ok: false, error: "no_lines" };
  const stamp = await stampFromRequest({ userId: actorUserId, action: "invoices.credit_made", resource: "invoices", after: {} });

  return withTx<CreateCreditResult>(async (tx) => {
    // Whoever comes second waits here, and then finds the draft of the first.
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for("update");
    if (!invoice || !mayBeCredited(invoice)) return { ok: false, error: "not_creditable" };
    const earlier = await creditsOf(invoiceId, tx);
    const draft = earlier.find((credit) => credit.isDraft);
    if (draft) return { ok: true, status: "exists", invoiceId: draft.id };

    const left = await creditableLines(invoiceId, tx);
    if (left.length === 0) return { ok: false, error: "nothing_left" };
    const picked = lineIds ? left.filter((line) => lineIds.includes(line.id)) : left;
    if (lineIds && picked.length !== new Set(lineIds).size) return { ok: false, error: "lines_changed" };
    const hours = new Set(picked.filter((line) => line.kind === "hours").map((line) => line.shiftHoursId));
    const corrections = await tx
      .select({ id: shiftHourCorrections.id })
      .from(shiftHourCorrections)
      .where(inArray(shiftHourCorrections.originalShiftHoursId, [...hours].filter((id) => id !== null)));
    const lines = left.filter(
      (line) =>
        picked.includes(line) ||
        (line.shiftHoursId !== null && hours.has(line.shiftHoursId)) ||
        corrections.some((correction) => correction.id === line.correctionId),
    );
    if (billAgain && lines.some((line) => line.kind === "surcharge" && !hours.has(line.shiftHoursId))) {
      return { ok: false, error: "surcharge_alone" };
    }

    const opposite = lines.map((line) => ({
      kind: line.kind,
      description: line.description,
      chefName: line.chefName,
      shiftDate: line.shiftDate,
      workedMinutes: line.workedMinutes,
      rateCents: line.rateCents,
      amountCents: 0 - line.amountCents,
      vatRateBps: line.vatRateBps,
      vatNote: line.vatNote,
      correctionId: line.correctionId,
      creditsLineId: line.id,
    }));
    // The last one takes back exactly what is left. Added up from its lines it can be a cent apart, as
    // VAT is rounded once per invoice, and then the client would owe that cent for ever.
    const rest = (of: "subtotalCents" | "vatCents" | "totalCents") => earlier.reduce((sum, credit) => sum - credit[of], 0 - invoice[of]);
    const totals =
      lines.length === left.length
        ? { subtotalCents: rest("subtotalCents"), vatCents: rest("vatCents"), totalCents: rest("totalCents"), vatRateBps: invoice.vatRateBps }
        : totalsForRow(opposite);

    // The dates only hold their place: the real ones come when it is issued.
    const today = amsterdamCalendarDayUTC(new Date());
    const [credit] = await tx
      .insert(invoices)
      .values({
        number: newDraftNumber(),
        clientId: invoice.clientId,
        billToName: invoice.billToName,
        clientReference: invoice.clientReference,
        periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd,
        issueDate: today,
        dueDate: today,
        creditsInvoiceId: invoiceId,
        creditFreesWork: billAgain,
        notes: reason,
        createdBy: actorUserId,
        ...totals,
      })
      .returning({ id: invoices.id });
    // Without the hours themselves: those are on the line that is taken back.
    await tx.insert(invoiceLines).values(opposite.map((line) => ({ ...line, invoiceId: credit!.id })));
    const after = { of: invoice.number, reason, billAgain, lineCount: lines.length, totalCents: totals.totalCents };
    await recordAuditCore({ ...stamp, resourceId: credit!.id, after: { ...(stamp.after as object), ...after } }, tx);
    return { ok: true, status: "created", invoiceId: credit!.id };
  });
}

/** The credit invoice is issued: what it takes back can be billed again. */
export async function freeCreditedWork(creditInvoiceId: string, tx: TxConn): Promise<void> {
  const credited = tx
    .select({ id: invoiceLines.creditsLineId })
    .from(invoiceLines)
    .where(and(eq(invoiceLines.invoiceId, creditInvoiceId), isNotNull(invoiceLines.creditsLineId)));
  await releaseLines(inArray(invoiceLines.id, credited), tx);
}
