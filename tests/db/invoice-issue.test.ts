/** Issuing and sending: one number, given when the invoice goes out, and nothing on it changes after that. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import * as buttons from "@/app/(admin)/admin/business/invoices/actions";
import InvoicePage from "@/app/(admin)/admin/business/invoices/[id]/page";
import InvoicesPage from "@/app/(admin)/admin/business/invoices/page";
import type { CompanyDetails } from "@/lib/company-details";
import { db } from "@/lib/db/client";
import { auditLog, clientContacts, clients, emailMessages, invoiceLines, invoices, notifications, shifts } from "@/lib/db/schema";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { markInvoicePaid } from "@/lib/domain/invoice-payments";
import { generateInvoiceForPeriod } from "@/lib/domain/invoicing";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { mails, mailService, onFetch, transaction } from "../_support/preload";
import { COMPANY, fillCompany } from "./_company";
import { form, makeWorkedJob, read, show } from "./_hours";

useDatabase();

const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const page = (id: string, query: { ok?: string; err?: string } = {}) =>
  InvoicePage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
const day = (d: Date) => d.toISOString().slice(0, 10);
const at = (t: TestContext, dayKey: string, time = "12:00") => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime(dayKey, time)! });
};

/** A client that can get an invoice, and the draft for its one job in October: 360 euro. */
async function makeDraft(client: Partial<typeof clients.$inferInsert> = {}) {
  const job = await makeWorkedJob();
  const details = { address: "Kade 2", city: "Teststad", billingEmail: "facturen@test.invalid", ...client };
  await db.update(clients).set(details).where(eq(clients.id, job.client.id));
  const actor = await makeUser();
  const made = await generateInvoiceForPeriod({
    clientId: job.client.id, periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31"), actorUserId: actor.id,
  });
  assert.ok(made.ok && made.status === "created");
  return { id: made.invoiceId, clientId: job.client.id };
}

/** Press send on the page as it stands now, or on an older one: what the page says next. */
async function send(id: string, screen?: { sentAt: Date | null }) {
  const { sentAt } = screen ?? (await row(id));
  const to = await redirectOf(buttons.sendInvoiceAction(form({ invoiceId: id, sentAt: sentAt?.toISOString() ?? "" })));
  return Object.fromEntries(new URL(to, "https://app.test.invalid").searchParams) as { ok?: string; err?: string };
}
const SENT = { ok: "sent" };
const TO_COMPANY = 'href="/admin/business/bedrijfsgegevens"';

test("a draft is called Concept: it has no number and no dates yet", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft();
  const text = await read(await page(id));
  assert.match(text, /Concept .*Factuurdatum De dag van versturen Vervaldatum 14 dagen later/);
  assert.match(text, /Kade 2, Teststad/);
  assert.doesNotMatch(text, /Nog nodig om te versturen/);
  const list = show(await InvoicesPage({ searchParams: Promise.resolve({}) }));
  assert.doesNotMatch(list, /concept-|Vervalt/);

  assert.deepEqual(await send(id), SENT);
  const { number } = await row(id);
  assert.match(number, /^\d{4}-0001$/);
  assert.match(await read(await page(id, SENT)), new RegExp(`Factuur ${number} .*Factuur verstuurd naar de klant\\.`));
});

/* ----- what is missing ------------------------------------------------------ */

const line = (v: Partial<typeof invoiceLines.$inferInsert>) => (id: string) =>
  db.insert(invoiceLines).values({ invoiceId: id, kind: "fee", description: "Voorrijden", amountCents: 1000, ...v });
const without = (field: keyof CompanyDetails) => () => fillCompany({ [field]: "" });
const MISSING: [string, (id: string, clientId: string) => PromiseLike<unknown>, RegExp][] = [
  ["our name", without("legalName"), /Bij onze bedrijfsgegevens ?: Naam van het bedrijf\./],
  ["our street", without("street"), /: Straat en huisnummer\./],
  ["our postcode", without("postcode"), /: Postcode\./],
  ["our city", without("city"), /: Plaats\./],
  ["our KvK number", without("kvk"), /: KvK-nummer\./],
  ["our VAT number", without("btw"), /: Btw-nummer\./],
  ["our account number", without("iban"), /: IBAN\./],
  ["the name on our account", without("accountName"), /: Naam bij de rekening\./],
  ["the address of the client", (_, id) => db.update(clients).set({ address: " " }).where(eq(clients.id, id)), /Bij de klant ?: Adres en stad\./],
  ["the city of the client", (_, id) => db.update(clients).set({ city: null }).where(eq(clients.id, id)), /Bij de klant ?: Adres en stad\./],
  ["the VAT number of a client who pays the VAT itself", line({ vatRateBps: 0, vatNote: "reverse_charged" }), /Bij de klant ?: Btw-nummer, omdat er btw wordt verlegd\./],
  ["why a line has no VAT", line({ vatRateBps: 0 }), /Op deze factuur: De reden van 0% btw\./],
  ["what a line is for", line({ description: " " }), /Op deze factuur: Een omschrijving bij elke regel\./],
  ["anything to bill", (id) => db.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id)), /Op deze factuur: Een regel: /],
  ["a total above zero", line({ kind: "discount", amountCents: -40_000 }), /Op deze factuur: Een totaal dat niet onder nul ligt/],
];
for (const [what, take, says] of MISSING) {
  test(`without ${what} nothing is sent, and the page names it`, async () => {
    await signIn({ role: "owner" });
    await fillCompany();
    const { id, clientId } = await makeDraft();
    await take(id, clientId);
    const before = await row(id);
    assert.match(await read(await page(id)), says);

    const answer = await send(id);
    assert.deepEqual(answer, { err: "missing" });
    assert.match(await read(await page(id, answer)), /Er is niets verstuurd\. Hieronder staat wat er nog nodig is\./);
    assert.deepEqual(await row(id), before);
    assert.deepEqual(mails, []);
  });
}

test("whoever may not change our details gets the names of what is missing, without the link", async () => {
  await signIn({ role: "invoicing", grants: ["invoices.read", "invoices.write"] });
  const { id } = await makeDraft();
  const html = show(await page(id));
  assert.match(html, /Bij onze bedrijfsgegevens/);
  assert.ok(!html.includes(TO_COMPANY));
});

test("a client without an e-mail address: no number is used up", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft({ billingEmail: null, email: null });
  const before = await row(id);
  assert.deepEqual(await send(id), { err: "no-recipient" });
  assert.deepEqual(await row(id), before);
});

test("the page says before sending to whom the mail goes, and it goes there", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id, clientId } = await makeDraft();
  assert.match(await read(await page(id)), /De mail gaat naar facturen@test\.invalid\./);
  const contact = { clientId, receivesNotifications: true };
  await db.insert(clientContacts).values([
    { ...contact, name: "Boekhouding", role: "finance", email: "Boekhouding@test.invalid" },
    { ...contact, name: "Keuken", role: "planning", email: "keuken@test.invalid" },
  ]);
  const text = await read(await page(id));
  assert.match(text, /Let op: facturen gaan nu naar boekhouding@test\.invalid, want er is een contactpersoon voor facturen\./);
  assert.doesNotMatch(text, /facturen@test\.invalid|keuken@/);
  assert.deepEqual(await send(id), SENT);
  assert.deepEqual(mails[0]!.to, ["boekhouding@test.invalid"]);
  // Before it goes once more too.
  assert.match(await read(await page(id)), /facturen gaan nu naar boekhouding@test\.invalid/);
});

test("without any address the page says so before somebody presses the button", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft({ billingEmail: null, email: null });
  assert.match(await read(await page(id)), /Er is geen e-mailadres voor facturen\./);
});

test("the address of the client always has the city, once", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  for (const [client, address] of [
    [{ address: "Kade 2, 1234 AB" }, "Kade 2, 1234 AB, Teststad"],
    [{ address: "Kade 2, 1234 AB TESTSTAD" }, "Kade 2, 1234 AB TESTSTAD"],
    // A street that is named after the city is not the city.
    [{ address: "Teststadseweg 12" }, "Teststadseweg 12, Teststad"],
    [{ address: "1e Teststadstraat 12" }, "1e Teststadstraat 12, Teststad"],
    [{ billingAddress: "Postbus 1, Elders", city: null }, "Postbus 1, Elders"],
  ] as const) {
    const { id } = await makeDraft(client);
    assert.deepEqual(await send(id), SENT);
    assert.equal((await row(id)).billToAddress, address);
  }
});

/* ----- number and dates ----------------------------------------------------- */

test("the number and the dates are those of the day it is sent", async (t) => {
  await signIn({ role: "owner" });
  await fillCompany();
  at(t, "2026-12-20");
  const { id } = await makeDraft({ paymentTermsDays: 30 });
  const noTerm = await makeDraft({ paymentTermsDays: null });
  at(t, "2027-01-05");
  assert.deepEqual([await send(id), await send(noTerm.id)], [SENT, SENT]);
  assert.equal(day((await row(noTerm.id)).dueDate), "2027-01-19");
  const sent = await row(id);
  assert.deepEqual([sent.number, day(sent.issueDate), day(sent.dueDate)], ["2027-0001", "2027-01-05", "2027-02-04"]);
  assert.match(mails[0]!.subject, /^Factuur 2027-0001 — te voldoen vóór 4 februari 2027$/);
});

test("the series has no holes: a cancelled draft and a refused send use no number", async (t) => {
  await signIn({ role: "owner" });
  at(t, "2026-12-20");
  const [cancelled, refused, first, second] = [await makeDraft(), await makeDraft(), await makeDraft(), await makeDraft()];
  assert.match(await redirectOf(buttons.voidInvoiceAction(form({ invoiceId: cancelled.id }))), /ok=voided$/);
  assert.deepEqual(await send(refused.id), { err: "missing" });
  await fillCompany();
  assert.deepEqual([await send(first.id), await send(second.id), await send(refused.id)], [SENT, SENT, SENT]);
  assert.deepEqual(
    await Promise.all([first, second, refused].map(async ({ id }) => (await row(id)).number)),
    ["2026-0001", "2026-0002", "2026-0003"],
  );
});

test("two invoices sent at the same moment get two numbers in a row", async (t) => {
  await signIn({ role: "owner" });
  await fillCompany();
  at(t, "2026-12-20");
  const drafts = [await makeDraft(), await makeDraft(), await makeDraft()];
  assert.deepEqual(await Promise.all(drafts.map(({ id }) => send(id))), [SENT, SENT, SENT]);
  const numbers = await Promise.all(drafts.map(async ({ id }) => (await row(id)).number));
  assert.deepEqual(numbers.sort(), ["2026-0001", "2026-0002", "2026-0003"]);
});

test("the series of a year is held until the invoice is saved: nobody else can read the same highest number", async (t) => {
  // The test database has one connection, so two people cannot really collide. The lock can be seen.
  const actor = await makeUser();
  await fillCompany();
  const { id } = await makeDraft();
  const held: number[] = [];
  const { run } = transaction;
  t.after(() => void (transaction.run = run));
  transaction.run = (work) =>
    run(async (tx) => {
      const done = await work(tx);
      const locks = await (tx as typeof db).execute(sql`select 1 from pg_locks where locktype = 'advisory' and granted`);
      held.push(locks.rows.length);
      return done;
    });
  assert.ok((await issueInvoice({ invoiceId: id, actorUserId: actor.id })).ok);
  assert.deepEqual(held, [1]);
});

test("a draft that has a number already keeps it, is added up again, and the next one counts on from there", async (t) => {
  await signIn({ role: "owner" });
  await fillCompany();
  at(t, "2026-12-20");
  const [old, fresh] = [await makeDraft(), await makeDraft()];
  await db.update(invoices).set({ number: "2026-0031", vatCents: 7561, totalCents: 43_561 }).where(eq(invoices.id, old.id));
  assert.deepEqual([await send(fresh.id), await send(old.id)], [SENT, SENT]);
  const sent = await row(old.id);
  assert.deepEqual([sent.number, (await row(fresh.id)).number], ["2026-0031", "2026-0032"]);
  assert.deepEqual([sent.vatCents, sent.totalCents], [7560, 43_560]);
});

/* ----- final ---------------------------------------------------------------- */

test("whatever changes after it, a sent invoice stays the same, and so does the mail when it goes again", async (t) => {
  await signIn({ role: "owner" });
  await fillCompany();
  at(t, "2026-12-20");
  const { id, clientId } = await makeDraft({ kvk: "87654321" });
  await send(id);
  const sent = await row(id);
  assert.deepEqual([sent.seller?.iban, sent.billToAddress, sent.totalCents], [COMPANY.iban, "Kade 2, Teststad", 43_560]);
  const shown = await read(await page(id));

  await fillCompany({ iban: "BE68539007547034", legalName: "Anders B.V." });
  await db.update(clients).set({ companyName: "Verhuisd", address: "Elders 1", kvk: null, paymentTermsDays: 60 }).where(eq(clients.id, clientId));
  for (const press of [
    () => buttons.addLineAction(null, form({ invoiceId: id, kind: "fee", description: "Extra", amountEur: "5", vat: "2100" })),
    async () => {
      const [first] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id));
      return buttons.removeLineAction(null, form({ invoiceId: id, lineId: first!.id }));
    },
  ]) {
    assert.match(await press(), /^Er is niets veranderd: deze factuur is geen concept meer\./);
  }
  assert.match(await redirectOf(buttons.voidInvoiceAction(form({ invoiceId: id }))), /err=not-voided$/);
  assert.deepEqual(await row(id), sent);
  assert.equal(await read(await page(id)), shown);

  at(t, "2026-12-28");
  assert.deepEqual(await send(id), SENT);
  assert.deepEqual(mails[1], mails[0]);
  const again = await row(id);
  assert.deepEqual({ ...again, sentAt: null, updatedAt: null }, { ...sent, sentAt: null, updatedAt: null });
  assert.equal(day(again.sentAt!), "2026-12-28");
});

test("two clicks give one mail and one number, also when the second one comes in late", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft();
  const screen = await row(id);
  const answers = await Promise.all([send(id, screen), send(id, screen)]);
  assert.equal(answers.filter((answer) => answer.ok === "sent").length, 1);
  assert.equal(mails.length, 1);

  // A browser holds the second click back until the first one is done.
  assert.deepEqual(await send(id, screen), { ok: "already-sent" });
  assert.equal(mails.length, 1);
  const logged = (await db.select().from(auditLog).where(eq(auditLog.resourceId, id))).map((entry) => entry.action);
  assert.deepEqual(logged.sort(), ["invoices.generated", "invoices.issued", "invoices.sent"]);
});

test("while one mail is on its way another click sends nothing, and a click that got lost does not block for good", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft();
  const claimedAgo = (minutes: number) =>
    db.update(invoices).set({ sendClaimedAt: new Date(Date.now() - minutes * 60_000) }).where(eq(invoices.id, id));
  await claimedAgo(1);
  assert.deepEqual(await send(id), { err: "busy" });
  assert.deepEqual(mails, []);
  await claimedAgo(3);
  assert.deepEqual(await send(id), SENT);
});

test("the client pays while the mail goes once more: the invoice stays paid", async (t) => {
  const actor = await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft();
  await send(id);
  t.after(
    onFetch((url) =>
      url.startsWith("https://api.resend.com/")
        ? markInvoicePaid({ invoiceId: id, actorUserId: actor.id }).then(() => Response.json({ id: "mail-again" }))
        : undefined,
    ),
  );
  assert.deepEqual(await send(id), SENT);
  assert.equal((await row(id)).status, "paid");
});

/** Press send with what is on this screen, as a browser does. */
function sendFrom(html: string) {
  const value = (name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)![1]!;
  const fields = { invoiceId: value("invoiceId"), sentAt: value("sentAt"), totalCents: value("totalCents") };
  return redirectOf(buttons.sendInvoiceAction(form(fields)));
}

test("a total that changed since the screen was opened is not sent, and the page shows the new one", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft();
  const opened = show(await page(id));
  // A colleague adds something.
  await redirectOf(buttons.addLineAction(null, form({ invoiceId: id, kind: "fee", description: "Extra", amountEur: "50", vat: "2100" })));
  const before = await row(id);
  assert.match(await sendFrom(opened), /err=changed$/);
  assert.deepEqual([await row(id), mails], [before, []]);

  const now = await page(id, { err: "changed" });
  assert.match(await read(now), /Er is niets verstuurd: het totaal is veranderd .*Totaal € 496,10/);
  assert.match(await sendFrom(show(now)), /ok=sent$/);
  assert.equal((await row(id)).totalCents, 49_610);
  // Sending again is about the same total.
  assert.match(await sendFrom(show(await page(id))), /ok=sent$/);
});

test("the order number is typed on the draft and stands on the page, in the mail and in its subject", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft();
  const save = (orderNumber: string) => buttons.setOrderNumberAction(null, form({ invoiceId: id, orderNumber }));
  assert.match(await save("x".repeat(61)), /^Dit ordernummer is te lang\./);
  assert.match(await redirectOf(save(" PO-4711 ")), /ok=order-number$/);
  assert.match(await read(await page(id)), /Ordernummer PO-4711/);
  await send(id);
  assert.match(mails[0]!.subject, /^Factuur \d{4}-0001, ordernummer PO-4711 — te voldoen vóór /);
  assert.match(mails[0]!.html, /PO-4711/);
  // Final now, also for whoever still has the draft on the screen.
  assert.match(await save("PO-1"), /^Er is niets veranderd: deze factuur is geen concept meer/);
  assert.equal((await row(id)).clientReference, "PO-4711");
  // The client gives the shift another number later: what goes again is what went before.
  await db.update(shifts).set({ clientReference: "PO-9" });
  await send(id);
  assert.deepEqual(mails[1], mails[0]);
});

/* ----- when the mail does not get through ----------------------------------- */

test("the mail is refused: the invoice stays as issued, nobody gets a bell, and the next try sends the same one", async (t) => {
  await signIn({ role: "owner" });
  await fillCompany();
  at(t, "2026-12-30");
  const { id, clientId } = await makeDraft();
  const portal = await makeUser({ kind: "client" });
  await db.update(clients).set({ userId: portal.id }).where(eq(clients.id, clientId));

  mailService.refuse = "limit";
  const answer = await send(id);
  assert.deepEqual(answer, { err: "mail-failed" });
  const issued = await row(id);
  assert.deepEqual([issued.number, issued.status, issued.sentAt, issued.sendClaimedAt], ["2026-0001", "draft", null, null]);
  assert.deepEqual(await db.select().from(notifications), []);
  const [failed] = await db.select().from(emailMessages);
  assert.deepEqual([failed!.status, failed!.entityId], ["failed", id]);

  const screen = await page(id, answer);
  assert.match(await read(screen), /Factuur 2026-0001 .*Niet verstuurd.* De mail is niet aangekomen\. De factuur staat wel vast/);
  assert.match(await read(screen), /Factuurdatum 30 december 2026/);
  assert.doesNotMatch(show(screen), /Regel toevoegen|Annuleer/);
  assert.match(await redirectOf(buttons.voidInvoiceAction(form({ invoiceId: id }))), /err=not-voided$/);

  delete mailService.refuse;
  at(t, "2027-01-04");
  assert.deepEqual(await send(id), SENT);
  assert.match(mails[0]!.subject, /^Factuur 2026-0001 — te voldoen vóór 13 januari 2027$/);
  const sent = await row(id);
  assert.deepEqual({ ...sent, status: "draft", sentAt: null, updatedAt: null }, { ...issued, updatedAt: null });
  const [bell] = await db.select().from(notifications);
  assert.deepEqual([bell!.userId, bell!.title], [portal.id, "Nieuwe factuur 2026-0001"]);
});

test("the mail service gave no answer: the next press is recognised as the same mail, a later one is not", async (t) => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft();
  const keys: string[] = [];
  let answers = false;
  t.after(
    onFetch((url, init) => {
      if (!url.startsWith("https://api.resend.com/")) return undefined;
      keys.push(new Headers(init?.headers).get("Idempotency-Key") ?? "");
      return answers ? undefined : Promise.reject(new Error("timeout"));
    }),
  );
  assert.deepEqual(await send(id), { err: "mail-failed" });
  answers = true;
  assert.deepEqual(await send(id), SENT);
  assert.deepEqual(await send(id), SENT);
  const [first, again, later] = [keys[0], keys.at(-2), keys.at(-1)];
  assert.ok(first && first.length <= 256);
  assert.equal(again, first);
  assert.notEqual(later, first);
});

test("somebody sends the issued invoice from their own mailbox and says so", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { id } = await makeDraft();
  const byHand = () => redirectOf(buttons.sentByHandAction(form({ invoiceId: id })));
  assert.match(await byHand(), /err=not-by-hand$/);
  assert.equal((await row(id)).issuedAt, null);

  mailService.refuse = "limit";
  await send(id);
  delete mailService.refuse;
  assert.match(show(await page(id)), /Ik heb hem zelf verstuurd/);

  // A colleague is mailing it at this moment.
  await db.update(invoices).set({ sendClaimedAt: new Date() }).where(eq(invoices.id, id));
  assert.match(await byHand(), /err=not-by-hand$/);
  await db.update(invoices).set({ sendClaimedAt: null }).where(eq(invoices.id, id));

  assert.match(await byHand(), /ok=sent-by-hand$/);
  const sent = await row(id);
  assert.equal(sent.status, "sent");
  assert.ok(sent.sentAt);
  assert.deepEqual(mails, []);
  assert.match(await byHand(), /err=not-by-hand$/);
});

/* ----- from before our details were kept on it ------------------------------- */

test("an invoice from before gets our details when it goes again, and keeps its amounts and dates", async () => {
  await signIn({ role: "owner" });
  const { id } = await makeDraft();
  const then = new Date("2026-06-01T08:00:00Z");
  await db
    .update(invoices)
    .set({ status: "sent", number: "2026-0007", sentAt: then, issueDate: new Date("2026-06-01"), dueDate: new Date("2026-06-15"), vatCents: 7561, totalCents: 43_561 })
    .where(eq(invoices.id, id));
  const before = await row(id);
  const answer = await send(id);
  assert.deepEqual(answer, { err: "missing" });
  assert.deepEqual(await row(id), before);
  const refused = await page(id, answer);
  assert.ok(show(refused).includes(TO_COMPANY));
  assert.match(await read(refused), /Hieronder staat wat er nog nodig is\. .*Nog nodig om opnieuw te versturen Bij onze bedrijfsgegevens ?: Naam van het bedrijf, .*Naam bij de rekening\./);
  // One cent more than the lines give now. The client has it like this.
  assert.match(await read(await page(id)), /Btw € 75,61 Totaal € 435,61/);

  await fillCompany();
  assert.doesNotMatch(await read(await page(id)), /Nog nodig/);
  assert.deepEqual(await send(id), SENT);
  const after = await row(id);
  assert.equal(after.seller?.btw, COMPANY.btw);
  assert.deepEqual({ ...after, seller: null, sentAt: then, updatedAt: null }, { ...before, updatedAt: null });
  assert.match(mails[0]!.subject, /2026-0007 — te voldoen vóór 15 juni 2026/);
});

test("issuing twice changes nothing the second time, and a cancelled draft cannot be issued", async () => {
  const actor = await makeUser();
  await fillCompany();
  const { id } = await makeDraft();
  const issue = () => issueInvoice({ invoiceId: id, actorUserId: actor.id });
  const first = await issue();
  assert.ok(first.ok);
  await fillCompany({ city: "Elders" });
  assert.deepEqual(await issue(), first);
  const gone = await makeDraft();
  await db.update(invoices).set({ status: "void" }).where(eq(invoices.id, gone.id));
  assert.deepEqual(await issueInvoice({ invoiceId: gone.id, actorUserId: actor.id }), { ok: false, error: "void" });
});
