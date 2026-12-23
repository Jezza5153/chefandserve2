/**
 * Payroll batches: what chefs get through the payroll party, in one file.
 *
 * Which hours go along:
 *   - Approved, not exported, and not in another live batch. A partial unique index on
 *     `payroll_batch_lines` enforces that last one, also for two batches at the same moment.
 *   - Not the hours of a chef who sends their own invoice (`zzp`): those are paid through
 *     Betalingen, and in both places the chef would be paid twice.
 *   - `both` means payroll for one shift and an invoice for the next. Nothing on a shift
 *     says which, so these hours stay out until a person picks them.
 *
 * A correction of approved hours is a line of its own, in the same batch as the hours. Did those
 * already go to payroll? Then the difference follows them: more for the chef goes along with the
 * next batch, less waits until a person ticks it, and a chef never ends below zero in a batch.
 *
 * An approved expense claim goes along only when a person ticks it, whatever the period.
 *
 * Every amount is hours × rate plus the surcharges stored when the hours were approved. It is
 * written on the line when the batch is made, and a batch that exists never changes.
 *
 * Cancelling a draft sets the batch and its lines to 'void', which frees what was in it. An
 * exported batch is final: payroll has the file.
 *
 * A batch says nothing about the invoice to the klant; see `./invoicing`.
 */
import { and, asc, eq, gte, inArray, isNull, lt, notExists, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import {
  chefExpenseClaims,
  chefInvoiceItems,
  chefs,
  clients,
  payrollBatches,
  payrollBatchLines,
  shiftHourCorrections,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { listOpenClaims, type OpenClaim } from "@/lib/domain/expense-claims";
import { chefSurchargeCents, clientSurchargeCents } from "@/lib/domain/surcharges";
import { getDutchPeriod } from "@/lib/dutch-time";
import { computeChefAmountCents } from "@/lib/hours-labels";

type Conn = typeof db | TxConn;

/** The first and the last day, both included. Calendar days, held as midnight UTC. */
export type PayrollPeriod = { start: Date; end: Date };

/** Two form dates (YYYY-MM-DD, both inclusive), or null when they are not a period. */
export function parsePayrollPeriod(start: string, end: string): PayrollPeriod | null {
  const period = { start: new Date(`${start}T00:00:00Z`), end: new Date(`${end}T00:00:00Z`) };
  if (!(period.start <= period.end)) return null;
  // Date turns 30 February into 2 March.
  return keyOfDate(period.start) === start && keyOfDate(period.end) === end ? period : null;
}

const keyOfDate = (d: Date) => d.toISOString().slice(0, 10);

/** One line of a batch: for hours, a correction or a claim. */
export type PayrollLine = Pick<
  typeof payrollBatchLines.$inferInsert,
  "shiftHoursId" | "correctionId" | "expenseClaimId" | "amountCents" | "clientAmountCents"
>;

export type PayrollHours = {
  hoursId: string;
  chefId: string;
  chefName: string;
  clientName: string;
  shiftStart: Date;
  /** Nobody filled in how this chef is paid. */
  typeUnknown: boolean;
  /** The office changed these hours after the approval; the amounts here are the new ones. */
  corrected: boolean;
  /** Surcharges included. */
  chefCents: number;
  clientCents: number;
  /** The part of `chefCents` that is a surcharge. */
  chefSurchargeCents: number;
  /** The part of `clientCents` that is a surcharge. */
  clientSurchargeCents: number;
  lines: PayrollLine[];
};

/** What a correction still changes for hours that already went to payroll. All corrections of one hours row together. */
export type PayrollCorrection = {
  hoursId: string;
  chefId: string;
  chefName: string;
  clientName: string;
  shiftStart: Date;
  reasons: string[];
  /** Below zero: the chef got too much. That waits until a person ticks it. */
  chefCents: number;
  clientCents: number;
  lines: PayrollLine[];
};

export type PayrollPreview = {
  /** Goes into the batch. */
  included: PayrollHours[];
  /** Chef works both ways: a person decides per shift. */
  toChoose: PayrollHours[];
  /** Chef sends their own invoice: never in a payroll batch. */
  ownInvoice: PayrollHours[];
  /** Whatever the period. */
  corrections: PayrollCorrection[];
  /** Whatever the period. Those with `ownInvoice` never go into a payroll batch. */
  claims: OpenClaim[];
};

const notCancelled = sql`${payrollBatchLines.status} <> 'void'`;

/**
 * The hours went to payroll, so what a correction changes goes there too, however the chef is paid now.
 * For a query that selects from `shiftHours`.
 */
export const hoursInPayroll = sql<boolean>`("shift_hours"."status" = 'exported' or exists (
  select 1 from ${payrollBatchLines} as hours_line
  where hours_line.shift_hours_id = "shift_hours"."id" and hours_line.status <> 'void'
))`;

/** All corrections that are in no live batch and on no invoice of the chef, the oldest first. */
async function openCorrections(conn: Conn) {
  return conn
    .select({
      correctionId: shiftHourCorrections.id,
      hoursId: shiftHourCorrections.originalShiftHoursId,
      reason: shiftHourCorrections.reason,
      chefDelta: sql<number>`coalesce(${shiftHourCorrections.deltaChefAmountCents}, 0)`.mapWith(Number),
      clientDelta: sql<number>`coalesce(${shiftHourCorrections.deltaClientAmountCents}, 0)`.mapWith(Number),
      newChefSurchargeCents: shiftHourCorrections.newChefSurchargeCents,
      newClientSurchargeCents: shiftHourCorrections.newClientSurchargeCents,
      chefId: shiftHours.chefId,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      shiftStart: shifts.startsAt,
      hoursInPayroll,
    })
    .from(shiftHourCorrections)
    .innerJoin(shiftHours, eq(shiftHours.id, shiftHourCorrections.originalShiftHoursId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .leftJoin(payrollBatchLines, and(eq(payrollBatchLines.correctionId, shiftHourCorrections.id), notCancelled))
    .leftJoin(chefInvoiceItems, eq(chefInvoiceItems.correctionId, shiftHourCorrections.id))
    .where(
      and(eq(shiftHourCorrections.status, "approved"), isNull(payrollBatchLines.id), isNull(chefInvoiceItems.id)),
    )
    .orderBy(asc(shiftHourCorrections.createdAt), asc(shiftHourCorrections.id));
}

const sumOf = <T>(rows: T[], cents: (row: T) => number) => rows.reduce((sum, row) => sum + cents(row), 0);

/** Everything that is approved and in no live batch, split by how the chef is paid. */
export async function getPayrollPreview(period?: PayrollPeriod, conn: Conn = db): Promise<PayrollPreview> {
  const startsIn = period && getDutchPeriod(keyOfDate(period.start), keyOfDate(period.end));
  const rows = await conn
    .select({
      hoursId: shiftHours.id,
      workedMinutes: shiftHours.workedMinutes,
      chefRateCents: shiftHours.chefRateCents,
      clientRateCents: shiftHours.clientRateCents,
      chefSurchargeCents,
      clientSurchargeCents,
      employmentType: chefs.employmentType,
      chefId: shiftHours.chefId,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      shiftStart: shifts.startsAt,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .leftJoin(
      payrollBatchLines,
      and(eq(payrollBatchLines.shiftHoursId, shiftHours.id), notCancelled),
    )
    .where(
      and(
        eq(shiftHours.status, "admin_approved"),
        isNull(shiftHours.payingitExportedAt),
        isNull(payrollBatchLines.id),
        // The chef already put these hours on an invoice.
        notExists(
          db.select({ one: sql`1` }).from(chefInvoiceItems).where(eq(chefInvoiceItems.shiftHoursId, shiftHours.id)),
        ),
        startsIn ? gte(shifts.startsAt, startsIn.startUtc) : undefined,
        startsIn ? lt(shifts.startsAt, startsIn.endUtc) : undefined,
      ),
    )
    .orderBy(shifts.startsAt, shiftHours.id);

  type Correction = Awaited<ReturnType<typeof openCorrections>>[number];
  const correctionsOf = new Map<string, Correction[]>();
  for (const c of await openCorrections(conn)) correctionsOf.set(c.hoursId, [...(correctionsOf.get(c.hoursId) ?? []), c]);
  const correctionLine = (c: Correction): PayrollLine => ({
    correctionId: c.correctionId,
    amountCents: c.chefDelta,
    clientAmountCents: c.clientDelta,
  });

  const preview: PayrollPreview = { included: [], toChoose: [], ownInvoice: [], corrections: [], claims: [] };
  for (const { workedMinutes, chefRateCents, clientRateCents, employmentType, ...row } of rows) {
    // An unknown type goes along: only `zzp` and `both` can send an invoice in the portal.
    const group =
      employmentType === "zzp" ? "ownInvoice" : employmentType === "both" ? "toChoose" : "included";
    const corrections = correctionsOf.get(row.hoursId) ?? [];
    const approved: PayrollLine = {
      shiftHoursId: row.hoursId,
      amountCents: computeChefAmountCents(workedMinutes, chefRateCents) + row.chefSurchargeCents,
      clientAmountCents: computeChefAmountCents(workedMinutes, clientRateCents) + row.clientSurchargeCents,
    };
    const lines = [approved, ...corrections.map(correctionLine)];
    preview[group].push({
      ...row,
      typeUnknown: employmentType === null,
      corrected: corrections.length > 0,
      chefCents: sumOf(lines, (l) => l.amountCents),
      clientCents: sumOf(lines, (l) => l.clientAmountCents),
      chefSurchargeCents: corrections.at(-1)?.newChefSurchargeCents ?? row.chefSurchargeCents,
      clientSurchargeCents: corrections.at(-1)?.newClientSurchargeCents ?? row.clientSurchargeCents,
      lines,
    });
  }

  for (const corrections of correctionsOf.values()) {
    const { hoursId, chefId, chefName, clientName, shiftStart, hoursInPayroll } = corrections[0]!;
    const chefCents = sumOf(corrections, (c) => c.chefDelta);
    if (!hoursInPayroll || chefCents === 0) continue;
    preview.corrections.push({
      hoursId,
      chefId,
      chefName,
      clientName,
      shiftStart,
      reasons: corrections.map((c) => c.reason),
      chefCents,
      clientCents: sumOf(corrections, (c) => c.clientDelta),
      lines: corrections.map(correctionLine),
    });
  }
  preview.claims = await listOpenClaims(conn);
  return preview;
}

export type BatchMade =
  | { ok: true; batchId: string; rowCount: number }
  | { ok: false; reason: "no-rows" }
  | { ok: false; reason: "below-zero"; chefId: string };

/**
 * Put what is open in a new draft batch: the hours of the period with their corrections, what
 * corrections of earlier hours add, and everything a person ticked. Ids that cannot go along are
 * ignored. Refused when a chef would end below zero.
 */
export async function createPayrollBatch(args: {
  period: PayrollPeriod;
  /** Hours from `toChoose` that a person sends through payroll. */
  chosenHoursIds: string[];
  /** The hours whose corrections take something off the wage. */
  chosenCorrectionHoursIds?: string[];
  chosenClaimIds?: string[];
  actorUserId: string;
}): Promise<BatchMade> {
  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "payroll_batches.created",
    resource: "payroll_batches",
  });
  return withTx(async (tx): Promise<BatchMade> => {
    const pick = async () => {
      const open = await getPayrollPreview(args.period, tx);
      return {
        hours: [
          ...open.included,
          ...open.toChoose.filter((h) => args.chosenHoursIds.includes(h.hoursId)),
          ...open.corrections.filter((c) => c.chefCents > 0 || args.chosenCorrectionHoursIds?.includes(c.hoursId)),
        ],
        claims: open.claims
          .filter((c) => !c.ownInvoice && args.chosenClaimIds?.includes(c.claimId))
          .map((c) => ({
            claimId: c.claimId,
            chefId: c.chefId,
            lines: [{ expenseClaimId: c.claimId, amountCents: c.chefCents, clientAmountCents: c.clientCents }],
          })),
      };
    };
    // Hold the hours and the claims, then look again: another batch or a correction may just have been first.
    const seen = await pick();
    const hoursIds = seen.hours.map((h) => h.hoursId);
    const claimIds = seen.claims.map((c) => c.claimId);
    await tx
      .select({ id: shiftHours.id })
      .from(shiftHours)
      .where(inArray(shiftHours.id, hoursIds))
      .orderBy(asc(shiftHours.id))
      .for("update");
    await tx
      .select({ id: chefExpenseClaims.id })
      .from(chefExpenseClaims)
      .where(inArray(chefExpenseClaims.id, claimIds))
      .orderBy(asc(chefExpenseClaims.id))
      .for("update");
    const now = await pick();
    const items = [
      ...now.hours.filter((h) => hoursIds.includes(h.hoursId)),
      ...now.claims.filter((c) => claimIds.includes(c.claimId)),
    ];
    const lines: PayrollLine[] = items.flatMap((i): PayrollLine[] => i.lines);
    if (lines.length === 0) return { ok: false, reason: "no-rows" };

    const perChef = new Map<string, number>();
    for (const { chefId, lines: own } of items) {
      perChef.set(chefId, (perChef.get(chefId) ?? 0) + sumOf<PayrollLine>(own, (l) => l.amountCents));
    }
    const short = [...perChef].find(([, cents]) => cents < 0);
    if (short) return { ok: false, reason: "below-zero", chefId: short[0] };

    const totalChefCostCents = sumOf(lines, (l) => l.amountCents);
    const totalClientRevenueCents = sumOf(lines, (l) => l.clientAmountCents);
    const [header] = await tx
      .insert(payrollBatches)
      .values({
        periodStart: args.period.start,
        periodEnd: args.period.end,
        provider: "csv",
        status: "draft",
        rowCount: lines.length,
        totalChefCostCents,
        totalClientRevenueCents,
        totalMarginCents: totalClientRevenueCents - totalChefCostCents,
      })
      .returning({ id: payrollBatches.id });
    await tx.insert(payrollBatchLines).values(lines.map((l) => ({ ...l, batchId: header.id })));
    await recordAuditCore(
      { ...auditBase, resourceId: header.id, after: { rowCount: lines.length, totalChefCostCents } },
      tx,
    );
    return { ok: true, batchId: header.id, rowCount: lines.length };
  });
}

class HoursChanged extends Error {}

/**
 * Payroll has the file: the batch, its lines and its hours become 'exported', all or nothing.
 * Refused when hours, a correction or a claim in the batch is no longer approved, because the file
 * then pays for it.
 */
export async function exportPayrollBatch(args: {
  batchId: string;
  actorUserId: string;
}): Promise<{ ok: true } | { ok: false; reason: "stale" | "hours-changed" }> {
  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "payroll_batches.exported",
    resource: "payroll_batches",
    resourceId: args.batchId,
  });
  let done: boolean;
  try {
    done = await withTx(async (tx) => {
      const now = new Date();
      const claimed = await tx
        .update(payrollBatches)
        .set({ status: "exported", exportedAt: now, exportedBy: args.actorUserId })
        .where(and(eq(payrollBatches.id, args.batchId), eq(payrollBatches.status, "draft")))
        .returning({ id: payrollBatches.id });
      if (claimed.length === 0) return false;

      const lines = await tx
        .update(payrollBatchLines)
        .set({ status: "exported", externalRef: args.batchId })
        .where(eq(payrollBatchLines.batchId, args.batchId))
        .returning({
          shiftHoursId: payrollBatchLines.shiftHoursId,
          correctionId: payrollBatchLines.correctionId,
          expenseClaimId: payrollBatchLines.expenseClaimId,
        });
      const hoursIds = lines.flatMap((l) => l.shiftHoursId ?? []);
      await tx
        .select({ id: shiftHours.id })
        .from(shiftHours)
        .where(inArray(shiftHours.id, hoursIds))
        .orderBy(asc(shiftHours.id))
        .for("update");
      const exported = await tx
        .update(shiftHours)
        .set({ status: "exported", payingitExportedAt: now, payingitExportRef: args.batchId })
        .where(and(inArray(shiftHours.id, hoursIds), eq(shiftHours.status, "admin_approved")))
        .returning({ id: shiftHours.id });
      if (exported.length !== hoursIds.length) throw new HoursChanged();

      const claimIds = lines.flatMap((l) => l.expenseClaimId ?? []);
      const claims = await tx
        .select({ id: chefExpenseClaims.id })
        .from(chefExpenseClaims)
        .where(and(inArray(chefExpenseClaims.id, claimIds), eq(chefExpenseClaims.status, "approved")));
      const correctionIds = lines.flatMap((l) => l.correctionId ?? []);
      const corrections = await tx
        .select({ id: shiftHourCorrections.id })
        .from(shiftHourCorrections)
        .where(and(inArray(shiftHourCorrections.id, correctionIds), eq(shiftHourCorrections.status, "approved")));
      if (claims.length !== claimIds.length || corrections.length !== correctionIds.length) throw new HoursChanged();

      await recordAuditCore(auditBase, tx);
      return true;
    });
  } catch (err) {
    if (err instanceof HoursChanged) return { ok: false, reason: "hours-changed" };
    throw err;
  }
  return done ? { ok: true } : { ok: false, reason: "stale" };
}

/** Cancel a draft: the batch stays visible, what was in it is free for a new one. */
export async function cancelPayrollBatch(args: {
  batchId: string;
  actorUserId: string;
}): Promise<{ ok: true } | { ok: false; reason: "stale" }> {
  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "payroll_batches.cancelled",
    resource: "payroll_batches",
    resourceId: args.batchId,
  });
  const ok = await withTx(async (tx) => {
    const claimed = await tx
      .update(payrollBatches)
      .set({ status: "void" })
      .where(and(eq(payrollBatches.id, args.batchId), eq(payrollBatches.status, "draft")))
      .returning({ id: payrollBatches.id });
    if (claimed.length === 0) return false;
    await tx
      .update(payrollBatchLines)
      .set({ status: "void" })
      .where(eq(payrollBatchLines.batchId, args.batchId));
    await recordAuditCore(auditBase, tx);
    return true;
  });
  return ok ? { ok: true } : { ok: false, reason: "stale" };
}
