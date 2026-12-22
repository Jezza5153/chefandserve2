/** Paying the invoices of zzp chefs: each one once, by the bank file or by hand. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { batchAanmaken, batchAnnuleren, betaaldMarkeren } from "@/app/(admin)/admin/business/betalingen/actions";
import { GET as downloadBankFile } from "@/app/(admin)/admin/business/betalingen/[id]/sepa.xml/route";
import BetalingenPage from "@/app/(admin)/admin/business/betalingen/page";
import { decideAction } from "@/app/(admin)/admin/business/chef-invoices/actions";
import ChefInvoicesPage from "@/app/(admin)/admin/business/chef-invoices/page";
import { encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import { auditLog, betaalbatches, betaalbatchRegels, chefInvoices } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, redirectOf, signIn } from "../_support/factories";
import { form, read, show } from "./_hours";

useDatabase();

async function approvedInvoice(reference = "F-1") {
  const chef = await makeChef({ employmentType: "zzp", ibanEncrypted: await encryptPii("NL91ABNA0417164300") });
  const [invoice] = await db
    .insert(chefInvoices)
    .values({ chefId: chef.id, amountCents: 50_000, status: "approved", reference, submittedAt: new Date() })
    .returning();
  return { chef, invoice: invoice! };
}

const makeBatch = (...ids: string[]) =>
  redirectOf(batchAanmaken(form({ factuur: ids, uitvoerDatum: "2026-11-02" })));
const cancel = (batchId: string) => redirectOf(batchAnnuleren(form({ batchId })));
const payByHand = (id: string) => redirectOf(decideAction(form({ id, decision: "paid" })));
const newestBatch = async () =>
  (await db.select().from(betaalbatches).orderBy(betaalbatches.nummer)).at(-1)!;
const statusOf = async (id: string) =>
  (await db.select({ s: chefInvoices.status }).from(chefInvoices).where(eq(chefInvoices.id, id)))[0]!.s;
const bankFile = async (id: string) =>
  (await downloadBankFile(new Request("https://app.test.invalid"), { params: Promise.resolve({ id }) })).text();
const invoicesPage = (query: { error?: string } = {}) => ChefInvoicesPage({ searchParams: Promise.resolve(query) });
const paymentsPage = (query: { ok?: string } = {}) => BetalingenPage({ searchParams: Promise.resolve(query) });

test("an invoice in a payment batch cannot be marked paid by hand", async () => {
  await signIn({ role: "owner" });
  const { invoice } = await approvedInvoice();
  assert.match(show(await invoicesPage()), /Markeer betaald/);
  await makeBatch(invoice.id);

  const batch = await newestBatch();
  const html = show(await invoicesPage());
  assert.doesNotMatch(html, /Markeer betaald/);
  assert.match(html, new RegExp(`Wordt betaald met ${batch.nummer}`));

  assert.match(await payByHand(invoice.id), /error=in-payment-batch/);
  assert.equal(await statusOf(invoice.id), "approved");
  assert.match(read(await invoicesPage({ error: "in-payment-batch" })), /Annuleer dan eerst de batch bij Betalingen/);
});

test("an invoice outside a batch is marked paid by hand once, and then is in no batch", async () => {
  await signIn({ role: "owner" });
  const { invoice } = await approvedInvoice();
  assert.doesNotMatch(await payByHand(invoice.id), /error/);
  assert.equal(await statusOf(invoice.id), "paid");
  assert.match(await payByHand(invoice.id), /error=wrong-state/);
  assert.match(await makeBatch(invoice.id), /error=/);
});

test("cancelling a payment batch opens its invoices again and keeps what was in it", async () => {
  await signIn({ role: "owner" });
  const one = await approvedInvoice("F-1");
  const two = await approvedInvoice("F-2");
  await makeBatch(one.invoice.id, two.invoice.id);
  const first = await newestBatch();
  assert.match(await cancel(first.id), /ok=geannuleerd/);

  const kept = await db.select().from(betaalbatchRegels).where(eq(betaalbatchRegels.batchId, first.id));
  assert.deepEqual(kept.map((r) => r.naamSnapshot).sort(), [one.chef.fullName, two.chef.fullName].sort());
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "betaalbatches.cancelled"));
  assert.match(JSON.stringify(log!.before), new RegExp(one.invoice.id));
  assert.match(read(await paymentsPage()), new RegExp(`${first.nummer} .* geannuleerd → de facturen staan weer open`));

  // One is paid by hand, the other goes into a new batch.
  assert.doesNotMatch(await payByHand(one.invoice.id), /error/);
  await makeBatch(two.invoice.id);
  const second = await newestBatch();
  assert.notEqual(second.id, first.id);
  assert.equal(second.totaalCents, 50_000);
  assert.match(await cancel(first.id), /error=/);
  assert.match(await bankFile(first.id), /geannuleerd/);
});

test("a paid batch cannot be cancelled", async () => {
  await signIn({ role: "owner" });
  const { invoice } = await approvedInvoice();
  await makeBatch(invoice.id);
  const batch = await newestBatch();
  await db.update(betaalbatches).set({ status: "generated" });
  assert.match(await redirectOf(betaaldMarkeren(form({ batchId: batch.id }))), /ok=1-betaald/);
  assert.match(await cancel(batch.id), /error=/);
  assert.equal(await statusOf(invoice.id), "paid");
  assert.equal((await db.select().from(betaalbatchRegels))[0]!.chefInvoiceId, invoice.id);
});

test("when one invoice cannot be booked, the batch is not paid either and can be confirmed again", async () => {
  await signIn({ role: "owner" });
  const one = await approvedInvoice("F-1");
  const two = await approvedInvoice("F-2");
  await makeBatch(one.invoice.id, two.invoice.id);
  await db.update(betaalbatches).set({ status: "generated" });
  const { id: batchId } = await newestBatch();
  const confirm = () => redirectOf(betaaldMarkeren(form({ batchId })));

  // The database gives way halfway.
  await db.execute(sql`alter table chef_invoices add constraint halfway check (reference <> 'F-2' or status <> 'paid')`);
  try {
    await assert.rejects(confirm());
  } finally {
    await db.execute(sql`alter table chef_invoices drop constraint halfway`);
  }
  assert.equal((await newestBatch()).status, "generated");
  assert.equal(await statusOf(one.invoice.id), "approved");

  assert.match(await confirm(), /ok=2-betaald/);
  assert.deepEqual([await statusOf(one.invoice.id), await statusOf(two.invoice.id)], ["paid", "paid"]);
});

test("no bank file for a batch with an invoice that was paid in the meantime", async () => {
  await signIn({ role: "owner" });
  const paid = await approvedInvoice("F-1");
  const open = await approvedInvoice("F-2");
  await makeBatch(paid.invoice.id, open.invoice.id);
  const batch = await newestBatch();
  await db.update(chefInvoices).set({ status: "paid", paidAt: new Date() }).where(eq(chefInvoices.id, paid.invoice.id));

  const answer = await bankFile(batch.id);
  assert.match(answer, new RegExp(`De factuur van ${paid.chef.fullName} staat niet meer open\\. Annuleer deze batch`));
  assert.doesNotMatch(answer, new RegExp(open.chef.fullName));
  assert.equal((await newestBatch()).status, "concept");
});
