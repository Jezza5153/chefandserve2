/** Shared by the tests of what happens after an invoice is sent. */
import { db } from "@/lib/db/client";
import { sellerFrom } from "@/lib/company-details";
import { invoiceLines, invoices } from "@/lib/db/schema";
import { totalsForRow } from "@/lib/invoice-totals";

import { makeClient, makeUser } from "../_support/factories";
import { COMPANY, fillCompany } from "./_company";

let made = 0;

/**
 * An invoice the client has, with a typed line for each amount: 313,50 and 66,38 euro when nothing is
 * given, with 21% VAT 459,65 euro. Issued on 31 October 2026, to be paid within two weeks.
 */
export async function makeSentInvoice(amounts: number[] = [31_350, 6_638], v: Partial<typeof invoices.$inferInsert> = {}) {
  await fillCompany();
  const client = await makeClient({ address: "Kade 2", city: "Teststad", billingEmail: "facturen@test.invalid" });
  const lines = amounts.map((amountCents, i) => ({ kind: "fee" as const, description: `Post ${i + 1}`, amountCents, vatRateBps: 2100, vatNote: null }));
  const issuedAt = new Date("2026-10-31T09:00:00Z");
  const [invoice] = await db
    .insert(invoices)
    .values({
      clientId: client.id,
      // Room between them: what is issued in a test gets the number after the highest.
      number: `2026-${String(++made * 10).padStart(4, "0")}`,
      status: "sent",
      billToName: client.companyName,
      billToAddress: "Kade 2, Teststad",
      seller: sellerFrom(COMPANY),
      periodStart: new Date("2026-10-01"),
      periodEnd: new Date("2026-10-31"),
      issueDate: new Date("2026-10-31"),
      dueDate: new Date("2026-11-14"),
      issuedAt,
      sentAt: issuedAt,
      ...totalsForRow(lines),
      ...v,
    })
    .returning();
  const rows = await db.insert(invoiceLines).values(lines.map((line) => ({ ...line, invoiceId: invoice!.id }))).returning();
  return { client, actor: await makeUser(), id: invoice!.id, invoice: invoice!, lines: rows };
}
