/**
 * Payroll batches: approved hours that go to the payroll party in one file.
 *
 * Which hours go along:
 *   - Approved, not exported, and not in another live batch. A partial unique index on
 *     `payroll_batch_lines` enforces that last one, also for two batches at the same moment.
 *   - Not the hours of a chef who sends their own invoice (`zzp`): those are paid through
 *     Betalingen, and in both places the chef would be paid twice.
 *   - `both` means payroll for one shift and an invoice for the next. Nothing on a shift
 *     says which, so these hours stay out until a person picks them.
 *
 * Every amount is hours × rate plus the surcharges stored when the hours were approved. It is
 * written on the line when the batch is made, and a batch that exists never changes.
 *
 * Cancelling a draft sets the batch and its lines to 'void', which frees the hours. An
 * exported batch is final: payroll has the file.
 *
 * A batch says nothing about the invoice to the klant; see `./invoicing`.
 */
import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  payrollBatches,
  payrollBatchLines,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { chefSurchargeCents, clientSurchargeCents } from "@/lib/domain/surcharges";
import { getDutchPeriod } from "@/lib/dutch-time";
import { computeChefAmountCents } from "@/lib/hours-labels";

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

export type PayrollHours = {
  hoursId: string;
  chefName: string;
  clientName: string;
  shiftStart: Date;
  /** Nobody filled in how this chef is paid. */
  typeUnknown: boolean;
  /** Surcharges included. */
  chefCents: number;
  clientCents: number;
  /** The part of `chefCents` that is a surcharge. */
  chefSurchargeCents: number;
  /** The part of `clientCents` that is a surcharge. */
  clientSurchargeCents: number;
};

export type PayrollPreview = {
  /** Goes into the batch. */
  included: PayrollHours[];
  /** Chef works both ways: a person decides per shift. */
  toChoose: PayrollHours[];
  /** Chef sends their own invoice: never in a payroll batch. */
  ownInvoice: PayrollHours[];
};

const notCancelled = sql`${payrollBatchLines.status} <> 'void'`;

/** All approved hours that are in no live batch, split by how the chef is paid. */
export async function getPayrollPreview(period?: PayrollPeriod): Promise<PayrollPreview> {
  const startsIn = period && getDutchPeriod(keyOfDate(period.start), keyOfDate(period.end));
  const rows = await db
    .select({
      hoursId: shiftHours.id,
      workedMinutes: shiftHours.workedMinutes,
      chefRateCents: shiftHours.chefRateCents,
      clientRateCents: shiftHours.clientRateCents,
      chefSurchargeCents,
      clientSurchargeCents,
      employmentType: chefs.employmentType,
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
        startsIn ? gte(shifts.startsAt, startsIn.startUtc) : undefined,
        startsIn ? lt(shifts.startsAt, startsIn.endUtc) : undefined,
      ),
    )
    .orderBy(shifts.startsAt);

  const preview: PayrollPreview = { included: [], toChoose: [], ownInvoice: [] };
  for (const { workedMinutes, chefRateCents, clientRateCents, employmentType, ...row } of rows) {
    // An unknown type goes along: only `zzp` and `both` can send an invoice in the portal.
    const group =
      employmentType === "zzp" ? "ownInvoice" : employmentType === "both" ? "toChoose" : "included";
    preview[group].push({
      ...row,
      typeUnknown: employmentType === null,
      chefCents: computeChefAmountCents(workedMinutes, chefRateCents) + row.chefSurchargeCents,
      clientCents: computeChefAmountCents(workedMinutes, clientRateCents) + row.clientSurchargeCents,
    });
  }
  return preview;
}

/** Put the open hours of a period in a new draft batch. */
export async function createPayrollBatch(args: {
  period: PayrollPeriod;
  /** Hours from `toChoose` that a person sends through payroll. Other ids are ignored. */
  chosenHoursIds: string[];
  actorUserId: string;
}): Promise<{ ok: true; batchId: string; rowCount: number } | { ok: false; reason: "no-rows" }> {
  const { included, toChoose } = await getPayrollPreview(args.period);
  const rows = [...included, ...toChoose.filter((h) => args.chosenHoursIds.includes(h.hoursId))];
  if (rows.length === 0) return { ok: false, reason: "no-rows" };

  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "payroll_batches.created",
    resource: "payroll_batches",
  });
  const batch = await withTx(async (tx) => {
    const [header] = await tx
      .insert(payrollBatches)
      .values({
        periodStart: args.period.start,
        periodEnd: args.period.end,
        provider: "csv",
        status: "draft",
      })
      .returning({ id: payrollBatches.id });

    // Hours that another batch took a moment ago fall out here, so count what landed.
    const lines = await tx
      .insert(payrollBatchLines)
      .values(
        rows.map((h) => ({
          batchId: header.id,
          shiftHoursId: h.hoursId,
          amountCents: h.chefCents,
          clientAmountCents: h.clientCents,
        })),
      )
      .onConflictDoNothing({ target: payrollBatchLines.shiftHoursId, where: notCancelled })
      .returning({ chef: payrollBatchLines.amountCents, client: payrollBatchLines.clientAmountCents });
    if (lines.length === 0) {
      await tx.delete(payrollBatches).where(eq(payrollBatches.id, header.id));
      return null;
    }

    const totalChefCostCents = lines.reduce((sum, l) => sum + l.chef, 0);
    const totalClientRevenueCents = lines.reduce((sum, l) => sum + l.client, 0);
    await tx
      .update(payrollBatches)
      .set({
        rowCount: lines.length,
        totalChefCostCents,
        totalClientRevenueCents,
        totalMarginCents: totalClientRevenueCents - totalChefCostCents,
      })
      .where(eq(payrollBatches.id, header.id));
    await recordAuditCore(
      { ...auditBase, resourceId: header.id, after: { rowCount: lines.length, totalChefCostCents } },
      tx,
    );
    return { batchId: header.id, rowCount: lines.length };
  });
  return batch ? { ok: true, ...batch } : { ok: false, reason: "no-rows" };
}

class HoursChanged extends Error {}

/**
 * Payroll has the file: the batch, its lines and its hours become 'exported', all or nothing.
 * Refused when hours in the batch are no longer approved, because the file then pays for them.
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
        .returning({ shiftHoursId: payrollBatchLines.shiftHoursId });
      // A line can also be an expense claim, which has no hours.
      const hoursIds = lines.flatMap((l) => l.shiftHoursId ?? []);
      const exported = await tx
        .update(shiftHours)
        .set({ status: "exported", payingitExportedAt: now, payingitExportRef: args.batchId })
        .where(and(inArray(shiftHours.id, hoursIds), eq(shiftHours.status, "admin_approved")))
        .returning({ id: shiftHours.id });
      if (exported.length !== hoursIds.length) throw new HoursChanged();

      await recordAuditCore(auditBase, tx);
      return true;
    });
  } catch (err) {
    if (err instanceof HoursChanged) return { ok: false, reason: "hours-changed" };
    throw err;
  }
  return done ? { ok: true } : { ok: false, reason: "stale" };
}

/** Cancel a draft: the batch stays visible, its hours are free for a new one. */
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
