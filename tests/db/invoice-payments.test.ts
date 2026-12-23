/** Payments on an invoice: in parts, all of it, too much and taken back, and what is open after each. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";

import * as buttons from "@/app/(admin)/admin/business/invoices/actions";
import { MoneySection } from "@/app/(admin)/admin/business/invoices/[id]/_sections";
import InvoicePage from "@/app/(admin)/admin/business/invoices/[id]/page";
import InvoicesPage from "@/app/(admin)/admin/business/invoices/page";
import ClientInvoicePage from "@/app/(client)/client/invoices/[id]/page";
import ClientInvoicesPage from "@/app/(client)/client/invoices/page";
import { invoicingOpen } from "@/lib/ai/tools/money";
import { db } from "@/lib/db/client";
import { auditLog, clients, invoicePayments, invoices } from "@/lib/db/schema";
import { getDebiteurenOuderdom, getOpenstaandTotaalCents } from "@/lib/domain/invoice-aging";
import { balanceOf } from "@/lib/domain/invoice-balance";
import { createCreditInvoice } from "@/lib/domain/invoice-credit";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { listPayments, markInvoicePaid, registerPayment } from "@/lib/domain/invoice-payments";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { form, read, show } from "./_hours";
import { makeSentInvoice } from "./_sent-invoice";

useDatabase();

const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const payments = () => db.select().from(invoicePayments).orderBy(invoicePayments.createdAt);
const pageOf = async (id: string, query: { err?: string } = {}) =>
  InvoicePage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
const page = async (id: string, query: { err?: string } = {}) => read(await pageOf(id, query));
const at = (t: TestContext, day: string) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${day}T09:00:00Z`) });
};
/** The form for an amount, on a screen that was opened just now. */
const pay = async (invoiceId: string, amountEur: string, fields: Record<string, string> = {}) => {
  const openCents = String((await balanceOf(invoiceId)).openCents);
  return buttons.addPaymentAction(null, form({ invoiceId, amountEur, receivedOn: "2026-11-05", openCents, ...fields }));
};

test("a part comes in, a part is credited, the rest comes in: then it is paid", async (t) => {
  at(t, "2026-11-20");
  const owner = await signIn({ role: "owner" });
  const { id, invoice, lines } = await makeSentInvoice();
  assert.equal(invoice.totalCents, 45_965);

  assert.match(await redirectOf(pay(id, "200", { note: "Eerste deel", openCents: "45965" })), /ok=payment-added$/);
  assert.equal((await balanceOf(id)).openCents, 25_965);
  assert.match(await page(id), /Deels betaald .*Er staat nog € 259,65 open\. .*Ontvangen op 5 november 2026 Eerste deel · ingevuld door/);

  const credit = await createCreditInvoice({ invoiceId: id, lineIds: [lines[1]!.id], reason: "Te veel", billAgain: false, actorUserId: owner.id });
  assert.ok(credit.ok && (await issueInvoice({ invoiceId: credit.invoiceId, actorUserId: owner.id })).ok);
  assert.deepEqual(await balanceOf(id), { creditedCents: 8_032, receivedCents: 20_000, openCents: 17_933 });
  assert.equal((await row(id)).status, "sent");

  assert.match(await redirectOf(buttons.markPaidAction(form({ invoiceId: id, receivedOn: "2026-11-18", openCents: "17933" }))), /ok=paid$/);
  assert.deepEqual((await payments()).map((p) => [p.amountCents, p.receivedOn, p.createdBy]), [
    [20_000, "2026-11-05", owner.id],
    [17_933, "2026-11-18", owner.id],
  ]);
  const paid = await row(id);
  assert.equal(paid.status, "paid");
  assert.match(await page(id), /Betaald 18 november 2026/);
  // The invoice itself still says what it said.
  assert.deepEqual([paid.totalCents, paid.number, paid.dueDate], [invoice.totalCents, invoice.number, invoice.dueDate]);
  const logged = await db.select().from(auditLog).where(eq(auditLog.action, "invoices.payment_added"));
  assert.equal(logged.length, 2);
});

test("a second click on the same screen books nothing", async (t) => {
  at(t, "2026-11-20");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  // Half of it, so the second one would fit.
  const click = () => pay(id, "229,82", { openCents: "45965" });
  assert.match(await redirectOf(click()), /ok=payment-added$/);
  const second = await redirectOf(click());
  assert.match(second, /err=payment-changed$/);
  assert.match(await page(id, { err: "payment-changed" }), /er staat nu een ander bedrag open dan op je scherm.* Ontvangen op 5 november 2026/);

  const all = () => buttons.markPaidAction(form({ invoiceId: id, openCents: "22983" }));
  const answers = await Promise.all([redirectOf(all()), redirectOf(all())]);
  assert.deepEqual(answers.map((to) => to.split("?")[1]).sort(), ["err=payment-changed", "ok=paid"]);
  assert.equal((await payments()).length, 2);
});

test("the form carries the amount that the screen showed", async (t) => {
  at(t, "2026-11-20");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  assert.match(show(await pageOf(id)), /name="openCents" value="45965"/);
});

test("after a payment the form for an amount is empty again, so it is not booked twice", async (t) => {
  at(t, "2026-11-20");
  await signIn({ role: "owner" });
  const { id, invoice } = await makeSentInvoice();
  // React keeps what was typed in a form as long as its key stays the same.
  const keyOfForm = async () => {
    const section = MoneySection({ invoice, balance: await balanceOf(id), payments: await listPayments(id), mayWrite: true });
    const inside = (node: ReactNode): ReactElement[] =>
      Children.toArray(node).flatMap((child) => (isValidElement<{ children?: ReactNode }>(child) ? [child, ...inside(child.props.children)] : []));
    return inside(section).find((element) => (element.props as { action?: unknown }).action === buttons.addPaymentAction)!.key;
  };
  const before = await keyOfForm();
  assert.equal(await keyOfForm(), before);
  await redirectOf(pay(id, "200"));
  const after = await keyOfForm();
  assert.notEqual(after, before);
  await redirectOf(pay(id, "100"));
  assert.notEqual(await keyOfForm(), after);
});

test("more than is open goes in after a tick, and the page says that the client gets money back", async (t) => {
  at(t, "2026-11-20");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  assert.match(String(await pay(id, "500")), /dit is meer dan er openstaat/);
  assert.deepEqual(await payments(), []);
  assert.match(await redirectOf(pay(id, "500", { moreIsRight: "on" })), /ok=paid$/);
  assert.match(await page(id), /De klant krijgt nog € 40,35 terug\. .*Krijgt de klant terug € 40,35/);

  assert.match(String(await pay(id, "-40,35")), /zet erbij waarom het geld teruggaat/);
  assert.match(await redirectOf(pay(id, "-40,35", { note: "Te veel overgemaakt" })), /ok=paid$/);
  assert.equal((await balanceOf(id)).openCents, 0);
  assert.match(await page(id), /Terugbetaald op 5 november 2026 Te veel overgemaakt/);
  assert.equal((await row(id)).status, "paid");
});

test("a credit invoice for what was still open makes a partly paid invoice paid", async (t) => {
  at(t, "2026-11-20");
  const owner = await signIn({ role: "owner" });
  const { id, lines } = await makeSentInvoice();
  await redirectOf(pay(id, "379,33"));
  const credit = await createCreditInvoice({ invoiceId: id, lineIds: [lines[1]!.id], reason: "Te veel", billAgain: false, actorUserId: owner.id });
  assert.ok(credit.ok);
  assert.equal((await row(id)).status, "sent");
  assert.ok((await issueInvoice({ invoiceId: credit.invoiceId, actorUserId: owner.id })).ok);
  assert.equal((await row(id)).status, "paid");
});

test("a credit after everything was paid leaves the invoice paid, with money to give back", async (t) => {
  at(t, "2026-11-20");
  const owner = await signIn({ role: "owner" });
  const { id, lines } = await makeSentInvoice();
  assert.ok((await markInvoicePaid({ invoiceId: id, actorUserId: owner.id })).ok);
  const credit = await createCreditInvoice({ invoiceId: id, lineIds: [lines[1]!.id], reason: "Te veel", billAgain: false, actorUserId: owner.id });
  assert.ok(credit.ok && (await issueInvoice({ invoiceId: credit.invoiceId, actorUserId: owner.id })).ok);
  assert.equal((await row(id)).status, "paid");
  assert.match(await page(id), /De klant krijgt nog € 80,32 terug/);
});

test("a wrong day, a wrong amount and a wrong invoice book nothing, and say why", async (t) => {
  at(t, "2026-11-20");
  const owner = await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  const parts = { invoiceId: id, amountCents: 0.1 + 0.2, receivedOn: "2026-11-05", actorUserId: owner.id };
  assert.deepEqual(await registerPayment(parts), { ok: false, error: "no_amount" }, "whole cents only");
  for (const receivedOn of ["2026-11-21", "", "2026-02-30", "0026-11-05", "gisteren"]) {
    assert.match(String(await pay(id, "10", { receivedOn })), /vul de dag in waarop het geld binnenkwam/, receivedOn);
  }
  assert.match(await redirectOf(buttons.markPaidAction(form({ invoiceId: id, receivedOn: "2026-11-21" }))), /err=payment-day$/);
  for (const amount of ["", "0", "tien", "1.2.3"]) assert.match(String(await pay(id, amount)), /^(Bedrag: |Er is niets geboekt: )/, amount);
  for (const status of ["draft", "void", "credit"] as const) {
    await db.update(invoices).set({ status }).where(eq(invoices.id, id));
    assert.match(await redirectOf(pay(id, "10")), /err=not-paid$/, status);
    assert.match(await redirectOf(buttons.markPaidAction(form({ invoiceId: id }))), /err=not-paid$/, status);
  }
  assert.deepEqual(await payments(), []);
});

test("a payment that was a mistake is taken back once, stays on the page, and the invoice is open again", async (t) => {
  at(t, "2026-11-20");
  const owner = await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  await redirectOf(buttons.markPaidAction(form({ invoiceId: id })));
  const [payment] = await payments();
  assert.equal(payment!.receivedOn, "2026-11-20", "today, unless somebody says another day");
  const undo = () => redirectOf(buttons.reversePaymentAction(form({ invoiceId: id, paymentId: payment!.id })));
  const answers = await Promise.all([undo(), undo()]);
  assert.deepEqual(answers.map((to) => to.split("?")[1]).sort(), ["err=payment-not-reversed", "ok=payment-reversed"]);

  const [now] = await payments();
  assert.deepEqual([now!.amountCents, now!.reversedBy], [45_965, owner.id]);
  const logged = await db.select().from(auditLog).where(eq(auditLog.action, "invoices.payment_reversed"));
  assert.deepEqual(logged.map((line) => [line.userId, line.resourceId]), [[owner.id, id]]);
  assert.ok(now!.reversedAt);
  const { status, paidAt } = await row(id);
  assert.deepEqual([status, paidAt, (await balanceOf(id)).openCents], ["sent", null, 45_965]);
  assert.match(await page(id), /Ontvangen op 20 november 2026 .*teruggedraaid op 20 november 2026/);
});

test("no more goes back to the client than came in, whatever is done first", async (t) => {
  at(t, "2026-11-20");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  // A minus by mistake would make the client owe more than the invoice asks.
  assert.match(String(await pay(id, "-450", { note: "Overgemaakt" })), /er kan niet meer terug naar de klant dan er op deze factuur is binnengekomen/);
  assert.equal((await balanceOf(id)).openCents, 45_965);

  await redirectOf(pay(id, "200"));
  assert.match(String(await pay(id, "-200,01", { note: "Terug" })), /er kan niet meer terug/);
  assert.match(await redirectOf(pay(id, "-50", { note: "Terug" })), /ok=payment-added$/);
  const [came, back] = await payments();
  const undo = (paymentId: string) => redirectOf(buttons.reversePaymentAction(form({ invoiceId: id, paymentId })));
  assert.match(await undo(came!.id), /err=payment-paid-back$/);
  assert.match(await page(id, { err: "payment-paid-back" }), /Draai eerst die terugbetaling terug\./);
  assert.equal((await balanceOf(id)).receivedCents, 15_000);
  assert.match(await undo(back!.id), /ok=payment-reversed$/);
  assert.match(await undo(came!.id), /ok=payment-reversed$/);
  assert.equal((await balanceOf(id)).openCents, 45_965);
});

test("an invoice that was paid before payments were kept shows nothing open", async (t) => {
  at(t, "2026-11-20");
  const owner = await signIn({ role: "owner" });
  const { id } = await makeSentInvoice(undefined, { status: "paid", paidAt: new Date("2026-11-10T11:00:00Z") });
  assert.deepEqual(await balanceOf(id), { creditedCents: 0, receivedCents: 45_965, openCents: 0 });
  assert.match(await page(id), /Afgerond .*Ontvangen € -459,65 Staat nog open € 0,00/);

  // The money of then gets its own line with the first payment that is added.
  const back = await registerPayment({ invoiceId: id, amountCents: -5_000, receivedOn: "2026-11-20", note: "Coulance", actorUserId: owner.id });
  assert.deepEqual(back.ok && [back.paid, back.openCents], [false, 5_000]);
  assert.deepEqual((await payments()).map((p) => [p.amountCents, p.receivedOn]).sort(), [[-5_000, "2026-11-20"], [45_965, "2026-11-10"]]);
});

test("the ageing list, the list of invoices and the assistant count what is still open", async (t) => {
  at(t, "2026-11-20");
  const owner = await signIn({ role: "owner" });
  const { id, invoice } = await makeSentInvoice();
  const { id: paid } = await makeSentInvoice();
  await registerPayment({ invoiceId: id, amountCents: 20_000, receivedOn: "2026-11-05", actorUserId: owner.id });
  await markInvoicePaid({ invoiceId: paid, actorUserId: owner.id });

  const ageing = await getDebiteurenOuderdom();
  assert.deepEqual([ageing.openCents, ageing.teLaatCents, ageing.openAantal], [25_965, 25_965, 1]);
  assert.deepEqual(ageing.oudste.map((f) => [f.nummer, f.bedragCents]), [[invoice.number, 25_965]]);
  assert.equal(await getOpenstaandTotaalCents(), 25_965);
  assert.match(await read(await InvoicesPage({ searchParams: Promise.resolve({}) })), /Openstaand: € 259,65 .*€ 459,65 nog € 259,65 open Deels betaald/);

  const { data } = await invoicingOpen.run({ limit: 10 } as never, {} as never);
  const { outstandingCents, invoices: listed } = data as { outstandingCents: number; invoices: { number: string; totalCents: number; openCents: number }[] };
  assert.equal(outstandingCents, 25_965);
  assert.deepEqual(listed.map((i) => [i.number, i.totalCents, i.openCents]), [[invoice.number, 45_965, 25_965]]);
});

test("the client reads what is still to pay, with the details of invoices switched on", async (t) => {
  const settings = env as Record<string, unknown>;
  t.after(() => void delete settings.CLIENT_INVOICE_DETAILS_ENABLED);
  const { id, client, actor } = await makeSentInvoice();
  await registerPayment({ invoiceId: id, amountCents: 20_000, receivedOn: "2026-11-05", note: "Contant", actorUserId: actor.id });
  const user = await signIn({ user: { kind: "client" } });
  await db.update(clients).set({ userId: user.id }).where(eq(clients.id, client.id));
  const seen = async () => [await read(await ClientInvoicesPage()), await read(await ClientInvoicePage({ params: Promise.resolve({ id }) }))];

  for (const text of await seen()) assert.doesNotMatch(text, /259,65|Contant/);
  settings.CLIENT_INVOICE_DETAILS_ENABLED = "true";
  const [list, one] = await seen();
  assert.match(list!, /Nog te voldoen € 259,65/);
  assert.match(one!, /Nog te voldoen: € 259,65/);
  assert.doesNotMatch(one!, /Contant/);
});
