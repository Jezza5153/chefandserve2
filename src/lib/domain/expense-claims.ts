/**
 * Approved expense claims: paying the chef, and passing the cost on to the client.
 *
 * Deciding on a claim is in `chef-requests.ts`. After that two things happen, apart from each other:
 *
 *  - The chef gets the money, once: through a payroll batch, on the own invoice of a zzp chef, or by
 *    hand outside this system. The two indexes on the lines and `settledOutsideAt` keep it to one.
 *  - The client pays `sellAmountCents`, but only when somebody typed it. Passing a cost on is a
 *    decision: empty means that we carry the cost ourselves. `invoiceLineId` keeps it to one invoice.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, notExists, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import {
  chefExpenseClaims,
  chefInvoiceItems,
  chefs,
  clients,
  payrollBatchLines,
  placements,
  shifts,
} from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc } from "@/lib/dutch-time";

type Conn = typeof db | TxConn;

export type DoorTeBelastenDeclaratie = {
  id: string;
  chefNaam: string;
  categorie: string;
  omschrijving: string | null;
  sellAmountCents: number;
  kostprijsCents: number;
};

/**
 * Approved claims for this klant that carry a sell amount and are not on an invoice yet.
 *
 * Called by invoice generation, so a cost that was approved during the period lands on the
 * same invoice as the hours it belongs to.
 */
export async function getDoorTeBelastenDeclaraties(clientId: string): Promise<DoorTeBelastenDeclaratie[]> {
  const rows = (await db
    .select({
      id: chefExpenseClaims.id,
      chefNaam: chefs.fullName,
      categorie: chefExpenseClaims.category,
      omschrijving: chefExpenseClaims.description,
      sellAmountCents: chefExpenseClaims.sellAmountCents,
      kostprijsCents: chefExpenseClaims.amountCents,
    })
    .from(chefExpenseClaims)
    .innerJoin(chefs, eq(chefs.id, chefExpenseClaims.chefId))
    .where(
      and(
        eq(chefExpenseClaims.clientId, clientId),
        eq(chefExpenseClaims.status, "approved"),
        isNotNull(chefExpenseClaims.sellAmountCents),
        isNull(chefExpenseClaims.invoiceLineId),
      ),
    )
    .orderBy(asc(chefExpenseClaims.createdAt), asc(chefExpenseClaims.id))) as DoorTeBelastenDeclaratie[];
  return rows.filter((r) => r.sellAmountCents > 0);
}

/** Names for the UI. */
export const CATEGORIE_LABEL: Record<string, string> = {
  reiskosten: "reiskosten",
  parkeren: "parkeerkosten",
  ov: "openbaar vervoer",
  kilometers: "kilometervergoeding",
  overig: "overige kosten",
};

/* ----- the shift a cost belongs to ----------------------------------------- */

/** How far back the office can pick a shift for a cost. */
const DAYS_BACK = 60;

export type ClaimShift = { shiftId: string; clientId: string; clientName: string; startsAt: Date };

/** The chef really stood on this shift, or still will today. */
const workedBy = (chefIds: string[]) =>
  and(inArray(placements.chefId, chefIds), inArray(placements.status, ["confirmed", "completed"]));

/** Per chef the own shifts of the last 60 days, today included, the newest first. */
export async function recentShiftsOf(chefIds: string[], now = new Date()): Promise<Map<string, ClaimShift[]>> {
  const perChef = new Map<string, ClaimShift[]>();
  if (chefIds.length === 0) return perChef;
  const today = amsterdamDayKey(now);
  const rows = await db
    .select({
      chefId: placements.chefId,
      shiftId: shifts.id,
      clientId: shifts.clientId,
      clientName: clients.companyName,
      startsAt: shifts.startsAt,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        workedBy(chefIds),
        ne(shifts.status, "cancelled"),
        gte(shifts.startsAt, amsterdamMidnightUtc(addDaysToKey(today, -DAYS_BACK))),
        lt(shifts.startsAt, amsterdamMidnightUtc(addDaysToKey(today, 1))),
      ),
    )
    .orderBy(desc(shifts.startsAt), shifts.id);
  for (const { chefId, ...shift } of rows) perChef.set(chefId, [...(perChef.get(chefId) ?? []), shift]);
  return perChef;
}

/** The client of a shift this chef stood on, or null when it is not a shift of this chef. */
export async function clientOfOwnShift(tx: TxConn, chefId: string, shiftId: string): Promise<string | null> {
  const [shift] = await tx
    .select({ clientId: shifts.clientId })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .where(and(eq(shifts.id, shiftId), workedBy([chefId])))
    .limit(1);
  return shift?.clientId ?? null;
}

/* ----- paying the chef ----------------------------------------------------- */

/** In no payroll batch that counts, and on no invoice of the chef. */
export const claimIsOpen = and(
  eq(chefExpenseClaims.status, "approved"),
  isNull(chefExpenseClaims.settledOutsideAt),
  notExists(
    db
      .select({ one: sql`1` })
      .from(payrollBatchLines)
      .where(and(eq(payrollBatchLines.expenseClaimId, chefExpenseClaims.id), ne(payrollBatchLines.status, "void"))),
  ),
  notExists(
    db.select({ one: sql`1` }).from(chefInvoiceItems).where(eq(chefInvoiceItems.expenseClaimId, chefExpenseClaims.id)),
  ),
);

export type OpenClaim = {
  claimId: string;
  chefId: string;
  chefName: string;
  /** Null: the cost belongs to no client. */
  clientName: string | null;
  category: string;
  description: string | null;
  claimedAt: Date;
  /** A zzp chef puts the cost on the own invoice: never in a payroll batch. */
  ownInvoice: boolean;
  chefCents: number;
  /** What the client pays for it, 0 when we carry the cost ourselves. */
  clientCents: number;
};

/** Approved claims the chef has not got the money for, as far as this system knows. The oldest first. */
export async function listOpenClaims(conn: Conn = db): Promise<OpenClaim[]> {
  return conn
    .select({
      claimId: chefExpenseClaims.id,
      chefId: chefExpenseClaims.chefId,
      chefName: chefs.fullName,
      clientName: clients.companyName,
      category: chefExpenseClaims.category,
      description: chefExpenseClaims.description,
      claimedAt: chefExpenseClaims.createdAt,
      ownInvoice: sql<boolean>`${chefs.employmentType} is not distinct from 'zzp'`,
      chefCents: chefExpenseClaims.amountCents,
      clientCents: sql<number>`coalesce(${chefExpenseClaims.sellAmountCents}, 0)`.mapWith(Number),
    })
    .from(chefExpenseClaims)
    .innerJoin(chefs, eq(chefs.id, chefExpenseClaims.chefId))
    .leftJoin(clients, eq(clients.id, chefExpenseClaims.clientId))
    .where(claimIsOpen)
    .orderBy(asc(chefExpenseClaims.createdAt), asc(chefExpenseClaims.id));
}

/**
 * The chef got this money by hand, before or beside this system: from now on nothing pays it any
 * more. `undo` puts it back on the list, for somebody who pressed the wrong line.
 *
 * Refused for a claim that is in a batch or on an invoice of the chef. The claim is locked first,
 * as a batch does, so one of the two wins.
 */
export async function settleClaimOutside(args: {
  claimId: string;
  actorUserId: string;
  undo?: boolean;
}): Promise<{ ok: true } | { ok: false; reason: "not-open" }> {
  const stamp = await stampFromRequest({
    userId: args.actorUserId,
    action: args.undo ? "chef_expense_claim.settled_outside_undone" : "chef_expense_claim.settled_outside",
    resource: "chef_expense_claims",
    resourceId: args.claimId,
  });
  const done = await withTx(async (tx) => {
    const mine = eq(chefExpenseClaims.id, args.claimId);
    await tx.select({ id: chefExpenseClaims.id }).from(chefExpenseClaims).where(mine).for("update");
    const now = new Date();
    const [claim] = await tx
      .update(chefExpenseClaims)
      .set(
        args.undo
          ? { settledOutsideAt: null, settledOutsideBy: null, updatedAt: now }
          : { settledOutsideAt: now, settledOutsideBy: args.actorUserId, updatedAt: now },
      )
      .where(and(mine, args.undo ? isNotNull(chefExpenseClaims.settledOutsideAt) : claimIsOpen))
      .returning({ chefId: chefExpenseClaims.chefId, amountCents: chefExpenseClaims.amountCents });
    if (!claim) return false;
    await recordAuditCore({ ...stamp, after: { ...(stamp.after as object), ...claim } }, tx);
    return true;
  });
  return done ? { ok: true } : { ok: false, reason: "not-open" };
}

/** For the message after `settleClaimOutside`: whose claim it was. Null when it is not settled that way. */
export async function claimSettledOutside(claimId: string) {
  const [claim] = await db
    .select({ claimId: chefExpenseClaims.id, chefName: chefs.fullName, chefCents: chefExpenseClaims.amountCents })
    .from(chefExpenseClaims)
    .innerJoin(chefs, eq(chefs.id, chefExpenseClaims.chefId))
    .where(and(eq(chefExpenseClaims.id, claimId), isNotNull(chefExpenseClaims.settledOutsideAt)))
    .limit(1);
  return claim ?? null;
}
