/** Taking back an invoice that is final: with an invoice of its own, and nothing on the first one changes. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import * as buttons from "@/app/(admin)/admin/business/invoices/actions";
import InvoicePage from "@/app/(admin)/admin/business/invoices/[id]/page";
import InvoicesPage from "@/app/(admin)/admin/business/invoices/page";
import ClientInvoicePage from "@/app/(client)/client/invoices/[id]/page";
import ClientInvoicesPage from "@/app/(client)/client/invoices/page";
import { db } from "@/lib/db/client";
import { auditLog, chefExpenseClaims, clients, invoiceLines, invoices, notifications, shiftHourCorrections, shiftHours, shiftHourSurcharges } from "@/lib/db/schema";
import { voidHours } from "@/lib/domain/hours-admin";
import { balanceOf } from "@/lib/domain/invoice-balance";
import { createCreditInvoice, creditableLines } from "@/lib/domain/invoice-credit";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { addInvoiceLine, deleteInvoiceLine, setOrderNumber } from "@/lib/domain/invoice-lines";
import { generateInvoiceForPeriod, getUnbilledByClient, voidInvoice } from "@/lib/domain/invoicing";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { fillCompany } from "./_company";
import { form, makeWorkedJob, read } from "./_hours";
import { makeSentInvoice } from "./_sent-invoice";

useDatabase();

const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const linesOf = async (id: string) =>
  db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id)).orderBy(invoiceLines.description, invoiceLines.id);
const page = async (id: string, query: { ok?: string; err?: string } = {}) =>
  read(await InvoicePage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) }));
const press = (invoiceId: string, fields: Record<string, string | string[]> = {}) =>
  buttons.creditAction(null, form({ invoiceId, reason: "Verkeerd tarief", ...fields }));
const idIn = (to: string) => /invoices\/([0-9a-f-]{36})/.exec(to)![1]!;
const issue = async (invoiceId: string, actorUserId: string) => {
  const res = await issueInvoice({ invoiceId, actorUserId });
  assert.ok(res.ok, JSON.stringify(res));
  return res.invoice;
};
const credit = async (args: Omit<Parameters<typeof createCreditInvoice>[0], "reason" | "billAgain"> & { billAgain?: boolean }) => {
  const res = await createCreditInvoice({ reason: "Verkeerd tarief", billAgain: false, ...args });
  assert.ok(res.ok, JSON.stringify(res));
  return res.invoiceId;
};

const halfHourLess = (hoursId: string) =>
  db.insert(shiftHourCorrections).values({
    originalShiftHoursId: hoursId, correctionType: "time_change", reason: "Pauze vergeten", status: "approved",
    deltaWorkedMinutes: -30, deltaChefAmountCents: -1_400, deltaClientAmountCents: -2_250, newWorkedMinutes: 450, newClientRateCents: 4_500,
  });

const billsNothing = async (bill: () => ReturnType<typeof generateInvoiceForPeriod>) => {
  const before = await db.select().from(invoices);
  const res = await bill();
  assert.ok(res.ok && ["empty", "exists"].includes(res.status), JSON.stringify(res));
  assert.deepEqual(await db.select().from(invoices), before);
};

/** A finished job of 360 euro with a surcharge of 36 euro and a parking receipt of 15 euro, all on one issued invoice. */
async function billedWork() {
  await fillCompany();
  const { client, chef, hours } = await makeWorkedJob();
  await db.update(clients).set({ address: "Kade 2", city: "Teststad", billingEmail: "facturen@test.invalid" }).where(eq(clients.id, client.id));
  await db.insert(shiftHourSurcharges).values({
    shiftHoursId: hours.id, ruleCode: "evening", label: "Avondtoeslag", minutes: 120, chefPctBps: 4000, clientPctBps: 4000,
    baseClientRateCents: 4500, baseChefRateCents: 2800, chefAmountCents: 2_240, clientAmountCents: 3_600,
  });
  await db.insert(chefExpenseClaims).values({ chefId: chef.id, clientId: client.id, category: "parkeren", amountCents: 1000, sellAmountCents: 1500, status: "approved" });
  const actor = await makeUser();
  const bill = () =>
    generateInvoiceForPeriod({ clientId: client.id, periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31"), actorUserId: actor.id });
  const made = await bill();
  assert.ok(made.ok && made.status === "created", JSON.stringify(made));
  const invoice = await issue(made.invoiceId, actor.id);
  assert.equal(invoice.subtotalCents, 41_100);
  return { client, hours, actor, bill, id: invoice.id };
}

test("a credit invoice is the mirror of the first one, has the next number, and leaves the first one as it was", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-05T09:00:00Z") });
  await signIn({ role: "owner" });
  const { id, invoice, client, lines } = await makeSentInvoice();
  const user = await makeUser({ kind: "client" });
  await db.update(clients).set({ userId: user.id }).where(eq(clients.id, client.id));
  const before = { row: await row(id), lines: await linesOf(id) };
  assert.equal(invoice.totalCents, 45_965);

  const to = await redirectOf(press(id, { lineId: lines.map((line) => line.id) }));
  assert.match(to, /ok=credit-made$/);
  const draftId = idIn(to);
  assert.match(await page(draftId), new RegExp(`Concept van een creditfactuur .*Hoort bij factuur ${invoice.number} \\. Reden, alleen voor kantoor: Verkeerd tarief\\.`));
  assert.deepEqual({ row: await row(id), lines: await linesOf(id) }, before);
  assert.equal((await balanceOf(id)).openCents, 45_965, "a draft takes nothing off");

  assert.match(await redirectOf(buttons.sendInvoiceAction(form({ invoiceId: draftId, sentAt: "" }))), /ok=sent$/);
  const sent = await row(draftId);
  assert.equal(sent.status, "credit");
  assert.equal(Number(sent.number.slice(5)), Number(invoice.number.slice(5)) + 1);
  assert.deepEqual([sent.subtotalCents, sent.vatCents, sent.totalCents], [-37_988, -7_977, -45_965]);
  const back = await linesOf(draftId);
  assert.deepEqual(
    back.map((line) => [line.description, line.amountCents, line.creditsLineId, line.shiftHoursId]),
    before.lines.map((line) => [line.description, -line.amountCents, line.id, null]),
  );
  assert.deepEqual({ row: await row(id), lines: await linesOf(id) }, { ...before, row: { ...before.row, updatedAt: (await row(id)).updatedAt } });
  assert.equal((await balanceOf(id)).openCents, 0);

  // The mail and the bell say what it is.
  assert.equal(mails[0]!.subject, `Creditfactuur ${sent.number}`);
  assert.match(mails[0]!.html.replace(/<[^>]+>/g, " "), new RegExp(`Bij factuur\\s+${invoice.number} van 31 oktober 2026`));
  const [bell] = await db.select().from(notifications).where(eq(notifications.userId, user.id));
  assert.deepEqual([bell!.title, bell!.body], [`Creditfactuur ${sent.number}`, `Bij factuur ${invoice.number}. Je hoeft niets te doen.`]);
  assert.ok(!mails[0]!.html.includes("Verkeerd tarief"));

  // Each names the other.
  const first = await page(id);
  assert.match(first, new RegExp(`Gecrediteerd met ${sent.number}`));
  assert.match(first, /Er staat niets meer open/);
  assert.doesNotMatch(first, /Binnengekomen op|Opnieuw versturen|Maak een creditfactuur/);
  assert.match(await page(draftId), new RegExp(`Bij factuur ${invoice.number} van 31 oktober 2026`));
  const [made] = await db.select().from(auditLog).where(eq(auditLog.action, "invoices.credit_made"));
  assert.equal(made!.resourceId, draftId);
});

test("the client reads that nothing has to be paid any more", async () => {
  const { id, client, actor, invoice } = await makeSentInvoice();
  const creditId = await credit({ invoiceId: id, actorUserId: actor.id });
  await signIn({ role: "owner" });
  await redirectOf(buttons.sendInvoiceAction(form({ invoiceId: creditId, sentAt: "" })));
  const { number } = await row(creditId);

  const user = await signIn({ user: { kind: "client" } });
  await db.update(clients).set({ userId: user.id }).where(eq(clients.id, client.id));
  const list = await read(await ClientInvoicesPage());
  assert.match(list, new RegExp(`Creditfactuur ${number} .*Factuur ${invoice.number} .*Gecrediteerd`));
  assert.doesNotMatch(list, /Vervaldatum|Te voldoen/);
  const show = async (invoiceId: string) => read(await ClientInvoicePage({ params: Promise.resolve({ id: invoiceId }) }));
  assert.match(await show(id), /Gecrediteerd .*Er is verder niets te doen\./);
  const paper = await show(creditId);
  assert.match(paper, new RegExp(`Creditfactuur ${number}`));
  assert.doesNotMatch(paper, /te voldoen|Vervaldatum|Verkeerd tarief/);
});

test("two clicks at the same moment make one draft, and the page brings you to it", async () => {
  const { id, actor, lines } = await makeSentInvoice();
  const make = () => createCreditInvoice({ invoiceId: id, reason: "Dubbel", billAgain: false, actorUserId: actor.id });
  const [one, two] = await Promise.all([make(), make()]);
  assert.ok(one.ok && two.ok);
  assert.equal(one.invoiceId, two.invoiceId);
  assert.deepEqual([one.status, two.status].sort(), ["created", "exists"]);
  assert.equal((await db.select().from(invoices)).length, 2);

  await signIn({ role: "owner" });
  assert.match(await redirectOf(press(id, { lineId: lines[0]!.id })), new RegExp(`${one.invoiceId}\\?ok=credit-exists$`));
  assert.match(await page(id), /Er staat een creditfactuur klaar die nog niet is verstuurd/);
});

test("a line is taken back once", async () => {
  await signIn({ role: "owner" });
  const { id, actor, lines } = await makeSentInvoice([31_350, 6_638]);
  const [first, second] = lines;
  const one = await credit({ invoiceId: id, lineIds: [second!.id], actorUserId: actor.id });
  await issue(one, actor.id);
  assert.deepEqual((await creditableLines(id)).map((line) => line.id), [first!.id]);
  // An old screen still offers both.
  assert.match(String(await press(id, { lineId: [first!.id, second!.id] })), /een van deze regels is intussen al gecrediteerd/);
  assert.match(String(await press(id, { lineId: [] })), /Kies welke regels je crediteert/);
  assert.match(String(await press(id, { lineId: [first!.id], reason: " " })), /Zet erbij waarom/);
  // The database holds the line too.
  await assert.rejects(
    db.insert(invoiceLines).values({ invoiceId: one, description: "Nog eens", amountCents: -6_638, creditsLineId: second!.id }),
    { code: "23505" },
  );
  await issue(await credit({ invoiceId: id, actorUserId: actor.id }), actor.id);
  assert.deepEqual(await createCreditInvoice({ invoiceId: id, reason: "Nog eens", billAgain: false, actorUserId: actor.id }), { ok: false, error: "nothing_left" });
});

test("credited in parts, the last part leaves not a cent open", async () => {
  // Three lines of which the VAT is 0,2 cent each: rounded per part that is nothing, together it is a cent.
  const { id, actor, lines, invoice } = await makeSentInvoice([101, 101, 101]);
  assert.equal(invoice.totalCents, 367);
  for (const line of lines) await issue(await credit({ invoiceId: id, lineIds: [line.id], actorUserId: actor.id }), actor.id);
  assert.deepEqual(await balanceOf(id), { creditedCents: 367, receivedCents: 0, openCents: 0 });
});

test("with billing again the work waits for an invoice once the credit invoice is issued, and not before", async () => {
  const { id, actor, hours, bill } = await billedWork();
  assert.deepEqual(await getUnbilledByClient(), []);
  const creditId = await credit({ invoiceId: id, billAgain: true, actorUserId: actor.id });
  const cancelHours = () => voidHours({ hoursId: hours.id, actorUserId: actor.id, reason: "Dienst ging niet door" });

  assert.deepEqual(await getUnbilledByClient(), []);
  await billsNothing(bill);
  assert.equal((await cancelHours()).ok, false);

  await issue(creditId, actor.id);
  const [waiting] = await getUnbilledByClient();
  assert.deepEqual([waiting!.hoursCount, waiting!.costsCount, waiting!.totalCents], [1, 1, 41_100]);
  // The hours were corrected in the meantime: the new invoice has that too.
  await halfHourLess(hours.id);
  const again = await bill();
  assert.ok(again.ok && again.status === "created" && again.invoiceId !== id);
  assert.equal(again.subtotalCents, 41_100 - 2_250);
  assert.deepEqual(await getUnbilledByClient(), []);
  // The first one still says what was on it.
  assert.equal((await linesOf(id)).length, 3);
});

test("hours that a credit invoice made free can lapse, hours on a sent invoice cannot", async () => {
  for (const billAgain of [false, true]) {
    const { id, actor, hours } = await billedWork();
    await issue(await credit({ invoiceId: id, billAgain, actorUserId: actor.id }), actor.id);
    const lapsed = await voidHours({ hoursId: hours.id, actorUserId: actor.id, reason: "Dienst ging niet door" });
    assert.equal(lapsed.ok, billAgain);
  }
});

test("without billing again the work is not offered any more, nor what is corrected on it later", async () => {
  const { id, actor, hours, bill } = await billedWork();
  await issue(await credit({ invoiceId: id, actorUserId: actor.id }), actor.id);
  await halfHourLess(hours.id);
  assert.deepEqual(await getUnbilledByClient(), []);
  await billsNothing(bill);
});

test("hours take their surcharges along, and a surcharge alone cannot be billed again", async () => {
  const { id, actor } = await billedWork();
  const lines = await linesOf(id);
  const of = (kind: string) => lines.find((line) => line.kind === kind)!;
  const make = (kind: string, billAgain: boolean) =>
    createCreditInvoice({ invoiceId: id, lineIds: [of(kind).id], reason: "Test", billAgain, actorUserId: actor.id });
  assert.deepEqual(await make("surcharge", true), { ok: false, error: "surcharge_alone" });
  const made = await make("hours", true);
  assert.ok(made.ok);
  assert.deepEqual((await linesOf(made.invoiceId)).map((line) => line.amountCents).sort(), [-3_600, -36_000].sort());
  assert.ok((await voidInvoice({ invoiceId: made.invoiceId, actorUserId: actor.id })).ok);
  const surcharge = await make("surcharge", false);
  assert.ok(surcharge.ok);
  assert.equal((await row(surcharge.invoiceId)).subtotalCents, -3_600);
});

test("hours take a correction on the same invoice along", async () => {
  await fillCompany();
  const { client, hours } = await makeWorkedJob();
  await db.update(clients).set({ address: "Kade 2", city: "Teststad" }).where(eq(clients.id, client.id));
  await halfHourLess(hours.id);
  const actor = await makeUser();
  const made = await generateInvoiceForPeriod({ clientId: client.id, periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31"), actorUserId: actor.id });
  assert.ok(made.ok && made.status === "created");
  await addInvoiceLine({ invoiceId: made.invoiceId, kind: "fee", description: "Materiaal", amountCents: 10_000, userId: actor.id });
  assert.equal((await issue(made.invoiceId, actor.id)).subtotalCents, 36_000 - 2_250 + 10_000);

  const picked = (await linesOf(made.invoiceId)).find((line) => line.kind === "hours")!;
  const back = await issue(await credit({ invoiceId: made.invoiceId, lineIds: [picked.id], actorUserId: actor.id }), actor.id);
  assert.equal(back.subtotalCents, -(36_000 - 2_250));
  assert.deepEqual((await creditableLines(made.invoiceId)).map((line) => line.description), ["Materiaal"]);
});

test("a correction on another invoice is named when its hours are taken back for good", async () => {
  await signIn({ role: "owner" });
  const { id, actor, client, hours, bill } = await billedWork();
  await halfHourLess(hours.id);
  const next = await makeWorkedJob();
  await db.update(shiftHours).set({ clientId: client.id }).where(eq(shiftHours.id, next.hours.id));
  const made = await bill();
  assert.ok(made.ok && made.status === "created");
  assert.equal(made.subtotalCents, 36_000 - 2_250);

  const again = await credit({ invoiceId: id, billAgain: true, actorUserId: actor.id });
  assert.doesNotMatch(await page(again), /nog een correctie/, "then the hours come back too, and it all adds up");
  await voidInvoice({ invoiceId: again, actorUserId: actor.id });

  const creditId = await credit({ invoiceId: id, actorUserId: actor.id });
  assert.match(await page(creditId), /Let op: op een conceptfactuur staat nog een correctie van deze uren\. Verstuur eerst deze creditfactuur\./);
  const { number } = await issue(made.invoiceId, actor.id);
  assert.match(await page(creditId), new RegExp(`Let op: op factuur ${number} staat nog een correctie van deze uren\\.`));
  assert.doesNotMatch(await page(id), /nog een correctie/);

  // Somebody takes it back there: nothing is left over.
  await issue(creditId, actor.id);
  const correction = (await linesOf(made.invoiceId)).find((line) => line.correctionId)!;
  await issue(await credit({ invoiceId: made.invoiceId, lineIds: [correction.id], actorUserId: actor.id }), actor.id);
  assert.doesNotMatch(await page(creditId), /nog een correctie/);
  const all = (await db.select().from(invoices)).filter((invoice) => invoice.status !== "void");
  assert.equal(all.reduce((sum, invoice) => sum + invoice.subtotalCents, 0), 36_000, "only the hours of the other job");
  assert.deepEqual(await getUnbilledByClient(), []);
});

test("a discount that is taken back is added to what is open, and the client reads so", async () => {
  await signIn({ role: "owner" });
  const { id, actor, lines } = await makeSentInvoice([10_000, -2_000]);
  const creditId = await credit({ invoiceId: id, lineIds: [lines[1]!.id], actorUserId: actor.id });
  assert.equal((await issue(creditId, actor.id)).totalCents, 2_420);
  assert.equal((await balanceOf(id)).openCents, 12_100);
  assert.match(await page(creditId), /Dit bedrag komt bij wat nog openstaat\./);
  assert.doesNotMatch(await page(creditId), /trekken we af/);
});

test("a line at 0% without a reason can be taken back like any other", async () => {
  const { id, actor, lines } = await makeSentInvoice();
  await db.update(invoiceLines).set({ vatRateBps: 0 }).where(eq(invoiceLines.id, lines[1]!.id));
  const creditId = await credit({ invoiceId: id, lineIds: [lines[1]!.id], actorUserId: actor.id });
  assert.equal((await issue(creditId, actor.id)).totalCents, -6_638);
});

test("work with reversed VAT is taken back with reversed VAT, and the credit invoice says so", async () => {
  await signIn({ role: "owner" });
  const { id, actor, client, lines } = await makeSentInvoice([31_350]);
  await db.update(clients).set({ btw: "NL000000000B00" }).where(eq(clients.id, client.id));
  await db.update(invoiceLines).set({ vatRateBps: 0, vatNote: "reverse_charged" }).where(eq(invoiceLines.id, lines[0]!.id));
  await db.update(invoices).set({ vatCents: 0, totalCents: 31_350 }).where(eq(invoices.id, id));
  const creditId = await credit({ invoiceId: id, actorUserId: actor.id });
  const { totalCents, vatCents } = await issue(creditId, actor.id);
  assert.deepEqual([totalCents, vatCents], [-31_350, 0]);
  assert.match(await page(creditId), /Btw .*verlegd/i);
});

test("a draft that is thrown away took nothing off and freed nothing", async () => {
  await signIn({ role: "owner" });
  const { id, actor } = await billedWork();
  const before = await balanceOf(id);
  const creditId = await credit({ invoiceId: id, billAgain: true, actorUserId: actor.id });
  const to = await redirectOf(buttons.voidInvoiceAction(form({ invoiceId: creditId })));
  assert.match(to, /ok=credit-voided$/);
  const text = await page(creditId, { ok: "credit-voided" });
  assert.match(text, /Aan de eerste factuur is niets veranderd\. .*Er is niets gecrediteerd\./);
  assert.deepEqual(await getUnbilledByClient(), []);
  assert.deepEqual(await balanceOf(id), before);
  assert.equal((await creditableLines(id)).length, 3, "the lines can be taken back after all");
});

test("the lines and the order number of a credit invoice are those of the first one", async () => {
  await signIn({ role: "owner" });
  const { id, actor } = await makeSentInvoice(undefined, { clientReference: "PO-1" });
  const creditId = await credit({ invoiceId: id, actorUserId: actor.id });
  const before = { row: await row(creditId), lines: await linesOf(creditId) };
  assert.equal(before.row.clientReference, "PO-1");
  const text = await page(creditId);
  assert.doesNotMatch(text, /Regel toevoegen|Ordernummer opslaan|verwijderen/);
  assert.equal((await addInvoiceLine({ invoiceId: creditId, kind: "fee", description: "Extra", amountCents: 100, userId: actor.id })).ok, false);
  assert.equal((await deleteInvoiceLine({ lineId: before.lines[0]!.id, userId: actor.id })).ok, false);
  assert.equal((await setOrderNumber({ invoiceId: creditId, typed: "PO-2", userId: actor.id })).ok, false);
  assert.deepEqual({ row: await row(creditId), lines: await linesOf(creditId) }, before);
});

test("only an invoice that is final can be credited, also when its mail did not leave", async () => {
  await signIn({ role: "owner" });
  const { id, actor, invoice } = await makeSentInvoice();
  const refused = { ok: false, error: "not_creditable" };
  const make = (invoiceId: string) => createCreditInvoice({ invoiceId, reason: "Test", billAgain: false, actorUserId: actor.id });
  for (const values of [{ status: "draft" as const, issuedAt: null }, { status: "void" as const }]) {
    await db.update(invoices).set(values).where(eq(invoices.id, id));
    assert.deepEqual(await make(id), refused);
    assert.doesNotMatch(await page(id), /Maak een creditfactuur/);
  }
  await db.update(invoices).set({ status: "draft", issuedAt: invoice.issuedAt }).where(eq(invoices.id, id));
  const made = await make(id);
  assert.ok(made.ok);
  await issue(made.invoiceId, actor.id);
  assert.deepEqual(await make(made.invoiceId), refused, "a credit invoice is not taken back itself");
  // The client still does not have the first one.
  assert.equal((await row(id)).status, "draft");
  assert.equal((await balanceOf(id)).openCents, 0);
});

test("the list says which invoices are credit invoices and what is still open on the others", async () => {
  await signIn({ role: "owner" });
  const { id, actor, lines, client } = await makeSentInvoice();
  await issue(await credit({ invoiceId: id, lineIds: [lines[1]!.id], actorUserId: actor.id }), actor.id);
  const text = await read(await InvoicesPage({ searchParams: Promise.resolve({}) }));
  assert.match(text, new RegExp(`Creditfactuur \\d{4}-\\d{4} · ${client.companyName}`));
  assert.match(text, /€ 459,65 nog € 379,33 open Deels gecrediteerd/);
});

test("who may only look sees the credit invoices and has no button to make one", async () => {
  const { id, actor } = await makeSentInvoice();
  await issue(await credit({ invoiceId: id, actorUserId: actor.id }), actor.id);
  const { id: other } = await makeSentInvoice();
  await signIn({ role: "reader", grants: ["cockpit.read", "invoices.read"] });
  assert.match(await page(id), /Gecrediteerd met/);
  assert.doesNotMatch(await page(other), /Maak een creditfactuur|Binnengekomen op|Zet in overleg|Boek dit bedrag/);
  assert.equal(await redirectOf(press(other)), "/admin");
});
