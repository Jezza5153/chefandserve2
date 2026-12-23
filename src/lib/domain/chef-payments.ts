/**
 * What a chef gets, and where it stands. "Te ontvangen" on the first page, the page about money and
 * the assistant all take it from `getChefPaymentStatus`, so they cannot say two amounts.
 *
 * Every amount is what this chef earns, never what the client pays: hours times rate, with the
 * surcharges stored at the approval, what the office corrected afterwards, and approved claims.
 * Without a rate there is no amount: such a shift is counted as unknown, never as nothing.
 *
 * Holiday pay is an ESTIMATE on hours times rate. Without surcharges: whether those count is up to
 * the payroll party. We do not know what was paid out before, so it says "schatting".
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { getMoneyAssumptions } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import {
  chefExpenseClaims,
  chefInvoiceItems,
  clients,
  payrollBatchLines,
  shiftHourCorrections,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import { correctionsAreTold } from "@/lib/domain/hours-corrections";
import { chefSurchargeCents } from "@/lib/domain/surcharges";
import { computeChefAmountCents } from "@/lib/hours-labels";

/** Where the money is, in the order of the chain. */
const STAGES = [
  /** The chef still owes the hours. */
  "to_submit",
  "awaiting_client",
  "awaiting_office",
  /** Approved, and not passed on yet: this is "Te ontvangen". */
  "approved",
  /** On an invoice of the chef that the office approved. */
  "invoiced",
  /** Handed to payroll. */
  "paid_out",
  /** The chef has to fix something. */
  "rejected",
] as const;
export type PaymentStage = (typeof STAGES)[number];

export type PaymentLine = {
  key: string;
  /** `correction`: what still changes for hours that were passed on before. */
  kind: "hours" | "correction" | "claim";
  /** The page of the hours. Null for a claim. */
  placementId: string | null;
  company: string | null;
  startsAt: Date;
  workedMinutes: number;
  /** Null: nobody filled in a rate yet. */
  amountCents: number | null;
};

export type PaymentBucket = {
  stage: PaymentStage;
  count: number;
  amountCents: number;
  /** How many of them have no amount yet. */
  unknown: number;
  /** The newest first. */
  lines: PaymentLine[];
};

export type ChefPaymentStatus = {
  /** Only the stages with something in them. */
  buckets: PaymentBucket[];
  /** `earlier`: other work was passed on before, so this is not everything the chef worked for. */
  toReceive: { amountCents: number; unknown: number; earlier: boolean };
};

const STAGE_OF: Record<(typeof shiftHours.$inferSelect)["status"], PaymentStage | null> = {
  draft: "to_submit",
  submitted: "awaiting_client",
  client_signed: "awaiting_office",
  admin_approved: "approved",
  exported: "paid_out",
  client_rejected: "rejected",
  admin_rejected: "rejected",
  void: null,
};

/** One of `shiftHoursId`, `correctionId` and `expenseClaimId`, in payroll or on an invoice. */
const passedOn = {
  toPayroll: sql<boolean>`${payrollBatchLines.id} is not null`,
  onInvoice: sql<boolean>`${chefInvoiceItems.id} is not null`,
};
const passedTo = (row: { toPayroll: boolean; onInvoice: boolean }): PaymentStage =>
  row.toPayroll ? "paid_out" : row.onInvoice ? "invoiced" : "approved";

/** Everything this chef worked for, by where the money is. A shift that lapsed is not in it. */
export async function getChefPaymentStatus(chefId: string): Promise<ChefPaymentStatus> {
  const byStage = new Map<PaymentStage, PaymentLine[]>();
  const add = (stage: PaymentStage, line: PaymentLine) => byStage.set(stage, [...(byStage.get(stage) ?? []), line]);

  const hours = await db
    .select({
      id: shiftHours.id,
      placementId: shiftHours.placementId,
      status: shiftHours.status,
      workedMinutes: shiftHours.workedMinutes,
      rateCents: shiftHours.chefRateCents,
      surchargeCents: chefSurchargeCents,
      company: clients.companyName,
      startsAt: shifts.startsAt,
      onInvoice: passedOn.onInvoice,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .leftJoin(clients, eq(clients.id, shiftHours.clientId))
    .leftJoin(chefInvoiceItems, eq(chefInvoiceItems.shiftHoursId, shiftHours.id))
    .where(eq(shiftHours.chefId, chefId))
    .orderBy(shifts.startsAt, shiftHours.id);

  const corrections = correctionsAreTold()
    ? await db
        .select({
          id: shiftHourCorrections.id,
          hoursId: shiftHourCorrections.originalShiftHoursId,
          deltaCents: sql<number>`coalesce(${shiftHourCorrections.deltaChefAmountCents}, 0)`.mapWith(Number),
          deltaMinutes: sql<number>`coalesce(${shiftHourCorrections.deltaWorkedMinutes}, 0)`.mapWith(Number),
          rateCents: shiftHourCorrections.newChefRateCents,
          ...passedOn,
        })
        .from(shiftHourCorrections)
        .innerJoin(shiftHours, eq(shiftHours.id, shiftHourCorrections.originalShiftHoursId))
        .leftJoin(
          payrollBatchLines,
          and(eq(payrollBatchLines.correctionId, shiftHourCorrections.id), eq(payrollBatchLines.status, "exported")),
        )
        .leftJoin(chefInvoiceItems, eq(chefInvoiceItems.correctionId, shiftHourCorrections.id))
        .where(and(eq(shiftHours.chefId, chefId), eq(shiftHourCorrections.status, "approved")))
        .orderBy(asc(shiftHourCorrections.createdAt), asc(shiftHourCorrections.id))
    : [];

  for (const { id, status, onInvoice, rateCents, surchargeCents, ...row } of hours) {
    const own = STAGE_OF[status];
    if (!own) continue;
    const stage = own === "approved" && onInvoice ? "invoiced" : own;
    const line: PaymentLine = {
      key: id,
      kind: "hours",
      ...row,
      amountCents: rateCents ? computeChefAmountCents(row.workedMinutes, rateCents) + surchargeCents : null,
    };
    let after = 0;
    for (const c of corrections) {
      if (c.hoursId !== id) continue;
      // Hours that went out before keep their amount; what changed since then still has to go out.
      if (passedTo(c) !== "approved" || stage === "approved") {
        line.amountCents = line.amountCents === null && !c.rateCents ? null : (line.amountCents ?? 0) + c.deltaCents;
        line.workedMinutes += c.deltaMinutes;
      } else {
        after += c.deltaCents;
      }
    }
    add(stage, line);
    if (after) add("approved", { ...line, key: `${id}:after`, kind: "correction", amountCents: after });
  }

  const claims = await db
    .select({
      id: chefExpenseClaims.id,
      amountCents: chefExpenseClaims.amountCents,
      company: clients.companyName,
      startsAt: sql<Date>`coalesce(${shifts.startsAt}, ${chefExpenseClaims.createdAt})`.mapWith(shifts.startsAt),
      ...passedOn,
    })
    .from(chefExpenseClaims)
    .leftJoin(shifts, eq(shifts.id, chefExpenseClaims.shiftId))
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .leftJoin(
      payrollBatchLines,
      and(eq(payrollBatchLines.expenseClaimId, chefExpenseClaims.id), eq(payrollBatchLines.status, "exported")),
    )
    .leftJoin(chefInvoiceItems, eq(chefInvoiceItems.expenseClaimId, chefExpenseClaims.id))
    // Paid by hand: the chef has that money.
    .where(
      and(
        eq(chefExpenseClaims.chefId, chefId),
        eq(chefExpenseClaims.status, "approved"),
        isNull(chefExpenseClaims.settledOutsideAt),
      ),
    )
    .orderBy(chefExpenseClaims.createdAt, chefExpenseClaims.id);
  for (const c of claims) {
    add(passedTo(c), {
      key: c.id,
      kind: "claim",
      placementId: null,
      company: c.company,
      startsAt: c.startsAt,
      workedMinutes: 0,
      amountCents: c.amountCents,
    });
  }

  const buckets = STAGES.flatMap((stage): PaymentBucket[] => {
    const lines = byStage.get(stage);
    if (!lines) return [];
    lines.sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime());
    return [
      {
        stage,
        count: lines.length,
        amountCents: lines.reduce((sum, l) => sum + (l.amountCents ?? 0), 0),
        unknown: lines.filter((l) => l.amountCents === null).length,
        lines,
      },
    ];
  });
  const { amountCents, unknown } = totalOf(buckets, "approved");
  return { buckets, toReceive: { amountCents, unknown, earlier: byStage.has("invoiced") || byStage.has("paid_out") } };
}

/** The buckets of these stages together. */
export function totalOf(buckets: PaymentBucket[], ...stages: PaymentStage[]): { amountCents: number; unknown: number } {
  const chosen = buckets.filter((b) => stages.includes(b.stage));
  return {
    amountCents: chosen.reduce((sum, b) => sum + b.amountCents, 0),
    unknown: chosen.reduce((sum, b) => sum + b.unknown, 0),
  };
}

export type ChefVacationEstimate = {
  /** Gross basis = chef pay from finalised hours (admin_approved + exported). */
  basisCents: number;
  pct: number;
  /** Estimated vakantiegeld accrued = basis × pct. */
  accruedCents: number;
  assumptionsUpdated: string;
};

/**
 * Estimated vakantiegeld accrued, derived from the gross of finalised hours.
 * INDICATIE only — payroll holds the real ledger. No payouts subtracted in v1.
 */
export async function getChefVacationEstimate(chefId: string): Promise<ChefVacationEstimate> {
  const rows = await db
    .select({
      workedMinutes: shiftHours.workedMinutes,
      chefRateCents: shiftHours.chefRateCents,
    })
    .from(shiftHours)
    .where(
      and(
        eq(shiftHours.chefId, chefId),
        inArray(shiftHours.status, ["admin_approved", "exported"]),
      ),
    );

  const basisCents = rows.reduce(
    (s, r) => s + computeChefAmountCents(r.workedMinutes ?? 0, r.chefRateCents ?? 0),
    0,
  );
  const assumptions = await getMoneyAssumptions();
  const pct = assumptions.vacationPct;
  return {
    basisCents,
    pct,
    accruedCents: Math.round(basisCents * (pct / 100)),
    assumptionsUpdated: assumptions.lastUpdated,
  };
}
