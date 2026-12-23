/** Demo rows carry a marker. This finds them, checks that nothing real hangs on them, and removes them. */
import { and, eq, inArray, isNotNull, like, notInArray, or, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

import {
  aiFacts,
  betaalbatchRegels,
  chefExpenseClaims,
  chefInvoiceItems,
  chefInvoices,
  chefs,
  clients,
  clientSubmissions,
  dossierNotes,
  invoiceLines,
  invoicePayments,
  invoices,
  officeReminders,
  payrollBatchLines,
  placements,
  ratings,
  shiftHourCorrections,
  shiftHours,
  shifts,
  users,
} from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";

export const DEMO_MARKER = "[demo-fixture]";

export type DemoCleanup = {
  found: Record<string, number>;
  /** Why nothing may be removed. Empty when it is safe. */
  blockers: string[];
  removed: boolean;
};

export async function clearDemoData({ execute }: { execute: boolean }): Promise<DemoCleanup> {
  return withTx(async (tx) => {
    const marked = `%${DEMO_MARKER}%`;
    const idsOf = (rows: { id: string }[]) => rows.map((r) => r.id);

    const chefIds = idsOf(await tx.select({ id: chefs.id }).from(chefs).where(like(chefs.notes, marked)));
    const clientIds = idsOf(await tx.select({ id: clients.id }).from(clients).where(like(clients.notes, marked)));
    const shiftIds = idsOf(
      await tx
        .select({ id: shifts.id })
        .from(shifts)
        .where(or(like(shifts.notes, marked), inArray(shifts.clientId, clientIds))),
    );
    const placementIds = idsOf(
      await tx.select({ id: placements.id }).from(placements).where(inArray(placements.shiftId, shiftIds)),
    );
    const hoursIds = idsOf(
      await tx.select({ id: shiftHours.id }).from(shiftHours).where(inArray(shiftHours.shiftId, shiftIds)),
    );
    const correctionIds = idsOf(
      await tx
        .select({ id: shiftHourCorrections.id })
        .from(shiftHourCorrections)
        .where(inArray(shiftHourCorrections.originalShiftHoursId, hoursIds)),
    );
    const claimIds = idsOf(
      await tx.select({ id: chefExpenseClaims.id }).from(chefExpenseClaims).where(inArray(chefExpenseClaims.chefId, chefIds)),
    );
    const chefInvoiceIds = idsOf(
      await tx.select({ id: chefInvoices.id }).from(chefInvoices).where(inArray(chefInvoices.chefId, chefIds)),
    );
    const invoiceIds = idsOf(
      await tx.select({ id: invoices.id }).from(invoices).where(inArray(invoices.clientId, clientIds)),
    );
    const requestIds = idsOf(
      await tx
        .select({ id: clientSubmissions.id })
        .from(clientSubmissions)
        .where(like(clientSubmissions.notes, marked)),
    );
    const userIds = idsOf(
      await tx.select({ id: users.id }).from(users).where(like(users.seedKey, `${DEMO_MARKER}%`)),
    );

    const count = (table: PgTable, where: SQL | undefined) => tx.$count(table, where);
    const checks: [number, string][] = [
      [
        await count(placements, and(inArray(placements.chefId, chefIds), notInArray(placements.shiftId, shiftIds))),
        "demo chefs are on a real shift",
      ],
      [
        await count(
          invoices,
          and(inArray(invoices.id, invoiceIds), or(notInArray(invoices.status, ["draft", "void"]), isNotNull(invoices.issuedAt))),
        ),
        "invoices of a demo client were issued or sent. The number must stay, so decide about them by hand",
      ],
      [await count(invoicePayments, inArray(invoicePayments.invoiceId, invoiceIds)), "a payment is noted on an invoice of a demo client"],
      [
        await count(invoiceLines, and(inArray(invoiceLines.correctionId, correctionIds), notInArray(invoiceLines.invoiceId, invoiceIds))),
        "a correction of demo hours is on an invoice of a real client",
      ],
      [
        await count(
          payrollBatchLines,
          or(
            inArray(payrollBatchLines.shiftHoursId, hoursIds),
            inArray(payrollBatchLines.expenseClaimId, claimIds),
            inArray(payrollBatchLines.correctionId, correctionIds),
          ),
        ),
        "demo hours, claims or corrections are in a payroll batch",
      ],
      [await count(betaalbatchRegels, inArray(betaalbatchRegels.chefId, chefIds)), "demo chefs are in a payment batch"],
      [
        await count(chefInvoices, and(inArray(chefInvoices.id, chefInvoiceIds), eq(chefInvoices.status, "paid"))),
        "invoices of demo chefs are marked as paid",
      ],
      [
        await count(chefExpenseClaims, and(inArray(chefExpenseClaims.id, claimIds), isNotNull(chefExpenseClaims.settledOutsideAt))),
        "claims of demo chefs are marked as paid by hand",
      ],
      [
        await count(
          chefInvoiceItems,
          and(
            or(
              inArray(chefInvoiceItems.shiftHoursId, hoursIds),
              inArray(chefInvoiceItems.expenseClaimId, claimIds),
              inArray(chefInvoiceItems.correctionId, correctionIds),
            ),
            notInArray(chefInvoiceItems.chefInvoiceId, chefInvoiceIds),
          ),
        ),
        "demo hours, claims or corrections are on the invoice of a real chef",
      ],
    ];
    const blockers = checks.filter(([n]) => n > 0).map(([n, text]) => `${n} × ${text}.`);

    const found = {
      chefs: chefIds.length,
      clients: clientIds.length,
      shifts: shiftIds.length,
      placements: placementIds.length,
      hours: hoursIds.length,
      invoices: invoiceIds.length,
      claims: claimIds.length,
      "invoices of chefs": chefInvoiceIds.length,
      requests: requestIds.length,
      logins: userIds.length,
      // These go along with the chef, the client or the login.
      notes: await count(dossierNotes, or(inArray(dossierNotes.chefId, chefIds), inArray(dossierNotes.clientId, clientIds))),
      facts: await count(
        aiFacts,
        or(inArray(aiFacts.chefId, chefIds), inArray(aiFacts.clientId, clientIds), inArray(aiFacts.personalTo, userIds)),
      ),
      reminders: await count(officeReminders, inArray(officeReminders.userId, userIds)),
    };
    if (!execute || blockers.length) return { found, blockers, removed: false };

    await tx.delete(invoices).where(inArray(invoices.id, invoiceIds));
    await tx.delete(chefInvoiceItems).where(inArray(chefInvoiceItems.chefInvoiceId, chefInvoiceIds));
    await tx.delete(chefInvoices).where(inArray(chefInvoices.id, chefInvoiceIds));
    await tx.delete(chefExpenseClaims).where(inArray(chefExpenseClaims.id, claimIds));
    await tx.delete(shiftHourCorrections).where(inArray(shiftHourCorrections.id, correctionIds));
    await tx.delete(shiftHours).where(inArray(shiftHours.id, hoursIds));
    await tx
      .delete(ratings)
      .where(or(inArray(ratings.placementId, placementIds), inArray(ratings.chefId, chefIds), inArray(ratings.clientId, clientIds)));
    await tx.delete(shifts).where(inArray(shifts.id, shiftIds)); // placements go along
    await tx.delete(clientSubmissions).where(inArray(clientSubmissions.id, requestIds));
    await tx.delete(chefs).where(inArray(chefs.id, chefIds));
    await tx.delete(clients).where(inArray(clients.id, clientIds));
    await tx.delete(users).where(inArray(users.id, userIds));
    return { found, blockers, removed: true };
  });
}
