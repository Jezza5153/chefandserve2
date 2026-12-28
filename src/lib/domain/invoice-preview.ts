/** What `generateInvoiceForPeriod` would make now, for one or more clients. Writes nothing. */
import { inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, invoiceLines } from "@/lib/db/schema";
import { getCompanyDetails } from "@/lib/company-details";
import { billToOf, missingInvoiceDetails, type MissingDetail } from "@/lib/domain/invoice-issue";
import { collectBillable, findLiveInvoice, findOpenDraft, type Billable } from "@/lib/domain/invoicing";
import type { DutchPeriod } from "@/lib/dutch-time";
import { totalsForRow } from "@/lib/invoice-totals";

export type InvoicePreview = {
  clientId: string;
  companyName: string;
  /** `extended`: it goes on a draft that is open already. The last four: nothing is made. */
  outcome: "created" | "extended" | "exists" | "empty" | "below_zero" | "zero";
  hoursCount: number;
  /** What comes on it now. With the rest of an open draft the VAT is rounded once, so this is the real difference. */
  subtotalCents: number;
  totalCents: number;
  /** What it needs before it can be sent. It can be made without. */
  missing: MissingDetail[];
};

/** `clientIds` null: everybody who has something to bill in this period, the most first. */
export async function previewInvoices({ clientIds, period }: { clientIds: string[] | null; period: DutchPeriod }): Promise<InvoicePreview[]> {
  const perClient = new Map<string, Billable[]>((clientIds ?? []).map((id) => [id, []]));
  for (const item of await collectBillable(clientIds?.length === 1 ? clientIds[0]! : null, period)) {
    const items = perClient.get(item.clientId);
    if (items) items.push(item);
    else if (!clientIds) perClient.set(item.clientId, [item]);
  }
  if (perClient.size === 0) return [];
  const [names, company] = await Promise.all([
    db.select({ id: clients.id, companyName: clients.companyName }).from(clients).where(inArray(clients.id, [...perClient.keys()])),
    getCompanyDetails(),
  ]);
  const [start, end] = [new Date(period.startKey), new Date(period.endKey)];

  const previews = await Promise.all(
    names.map(async ({ id: clientId, companyName }): Promise<InvoicePreview> => {
      const items = perClient.get(clientId)!;
      const nothing = { clientId, companyName, hoursCount: 0, subtotalCents: 0, totalCents: 0, missing: [] };
      if (items.length === 0) return { ...nothing, outcome: (await findLiveInvoice(clientId, start, end)) ? "exists" : "empty" };
      const draftId = await findOpenDraft(clientId, start, end);
      const there = draftId ? await db.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, [draftId])) : [];
      const lines = [...there, ...items.map((item) => ({ ...item, vatNote: null }))];
      const [before, after] = [totalsForRow(there), totalsForRow(lines)];
      const adds = items.reduce((sum, item) => sum + item.amountCents, 0);
      const outcome = !draftId && adds === 0 ? "zero" : after.totalCents < 0 && adds < 0 ? "below_zero" : draftId ? "extended" : "created";
      return {
        clientId,
        companyName,
        outcome,
        hoursCount: items.filter((item) => item.kind === "hours").length,
        subtotalCents: after.subtotalCents - before.subtotalCents,
        totalCents: after.totalCents - before.totalCents,
        missing: missingInvoiceDetails({ company, billTo: (await billToOf(clientId)).billTo, lines, isCredit: false }),
      };
    }),
  );
  if (!clientIds) return previews.sort((a, b) => b.totalCents - a.totalCents || a.companyName.localeCompare(b.companyName));
  return clientIds.flatMap((id) => previews.find((preview) => preview.clientId === id) ?? []);
}
