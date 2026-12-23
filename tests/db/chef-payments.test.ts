/** Paying the invoices of zzp chefs: each one once, by the bank file or by hand. And what a chef reads that he gets. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { batchAanmaken, batchAnnuleren, betaaldMarkeren } from "@/app/(admin)/admin/business/betalingen/actions";
import { GET as openBankFile, POST as downloadBankFile } from "@/app/(admin)/admin/business/betalingen/[id]/sepa.xml/route";
import BetalingenPage from "@/app/(admin)/admin/business/betalingen/page";
import { decideAction } from "@/app/(admin)/admin/business/chef-invoices/actions";
import ChefInvoicesPage from "@/app/(admin)/admin/business/chef-invoices/page";
import { createBatchAction, markExportedAction } from "@/app/(admin)/admin/business/payroll/actions";
import EarningsPage from "@/app/(chef)/chef/earnings/page";
import ChefHomePage from "@/app/(chef)/chef/page";
import { chefMyHours } from "@/lib/ai/read-model/chef-self";
import { encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import {
  auditLog, betaalbatches, betaalbatchRegels, businessSettings, chefExpenseClaims, chefInvoiceItems, chefInvoices, chefs,
  payrollBatches, shiftHourCorrections, shiftHours,
} from "@/lib/db/schema";
import { nextBankDay } from "@/lib/bank-days";
import { getChefPaymentStatus } from "@/lib/domain/chef-payments";
import { approveHoursRow } from "@/lib/domain/hours";
import { correctApprovedHours } from "@/lib/domain/hours-corrections";
import { addDaysToKey, amsterdamDayKey } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeHours, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, transaction } from "../_support/preload";
import { show as chefPage, words } from "./_chef-portal";
import { COMPANY, fillCompany } from "./_company";
import { form, makeWorkedJob, read, show } from "./_hours";

useDatabase();

async function approvedInvoice(reference = "F-1") {
  const chef = await makeChef({ employmentType: "zzp", ibanEncrypted: await encryptPii("NL91ABNA0417164300") });
  const [invoice] = await db
    .insert(chefInvoices)
    .values({ chefId: chef.id, amountCents: 50_000, status: "approved", reference, submittedAt: new Date() })
    .returning();
  return { chef, invoice: invoice! };
}

const today = amsterdamDayKey(new Date());
const payDay = nextBankDay(addDaysToKey(today, 1));
const makeBatch = (...ids: string[]) => makeBatchOn(payDay, ...ids);
const makeBatchOn = async (uitvoerDatum: string, ...ids: string[]) =>
  decodeURIComponent(await redirectOf(batchAanmaken(form({ factuur: ids, uitvoerDatum }))));
const cancel = (batchId: string) => redirectOf(batchAnnuleren(form({ batchId })));
const payByHand = (id: string) => redirectOf(decideAction(form({ id, decision: "paid" })));
const newestBatch = async () =>
  (await db.select().from(betaalbatches).orderBy(betaalbatches.nummer)).at(-1)!;
const statusOf = async (id: string) =>
  (await db.select({ s: chefInvoices.status }).from(chefInvoices).where(eq(chefInvoices.id, id)))[0]!.s;
/** Somebody else is just ahead: `rival` is done when the transaction of `action` begins. */
async function rivalFirst<T>(rival: () => Promise<unknown>, action: () => Promise<T>): Promise<T> {
  const run = transaction.run;
  transaction.run = async (fn) => {
    transaction.run = run;
    await rival();
    return run(fn);
  };
  try {
    return await action();
  } finally {
    transaction.run = run;
  }
}
/** The file, or why there is none. */
const bankFile = async (id: string) => {
  const request = new Request("https://app.test.invalid", { method: "POST" });
  const answer = await downloadBankFile(request, { params: Promise.resolve({ id }) });
  return answer.status === 200 ? answer.text() : decodeURIComponent(answer.headers.get("location")!);
};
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
  await fillCompany();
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

test("the bank file pays every invoice of the batch from the account of the company, and is written down", async () => {
  const owner = await signIn({ role: "owner" });
  await fillCompany();
  const one = await approvedInvoice("F-1");
  const two = await approvedInvoice("F-2");
  assert.match(await makeBatch(one.invoice.id, two.invoice.id), /ok=BET-/);
  const batch = await newestBatch();
  assert.deepEqual([batch.aantalRegels, batch.totaalCents, batch.uitvoerDatum], [2, 100_000, payDay]);

  // Opening the address is no download.
  const opened = await openBankFile();
  assert.equal(opened.headers.get("location"), "/admin/business/betalingen");
  assert.equal((await newestBatch()).status, "concept");
  assert.match(show(await paymentsPage()), new RegExp(`<form action="[^"]*/${batch.id}/sepa\\.xml" method="post">`));

  const file = await bankFile(batch.id);
  assert.match(file, new RegExp(`<Dbtr><Nm>${COMPANY.accountName}</Nm></Dbtr>\\s*<DbtrAcct><Id><IBAN>${COMPANY.iban}<`));
  assert.match(file, new RegExp(`<ReqdExctnDt>${payDay}<`));
  assert.match(file, /<NbOfTxs>2<.*\s*<CtrlSum>1000\.00</);
  assert.equal(file.match(/<InstdAmt Ccy="EUR">500\.00</g)!.length, 2);
  const lines = await db.select().from(betaalbatchRegels);
  const ids = [...file.matchAll(/<EndToEndId>(.*?)</g)].map((m) => m[1]);
  assert.deepEqual(ids.sort(), lines.map((l) => l.id.replaceAll("-", "")).sort());

  assert.equal((await newestBatch()).status, "generated");
  const logs = await db.select().from(auditLog).where(eq(auditLog.action, "betaalbatches.file_generated"));
  assert.deepEqual(logs.map((l) => [l.userId, l.resourceId]), [[owner.id, batch.id]]);
  assert.doesNotMatch(JSON.stringify(logs), /ABNA|TEST0123/);
});

test("a file that is asked for again is the same order for the bank, and is written down again", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { invoice } = await approvedInvoice();
  await makeBatch(invoice.id);
  const { id, nummer } = await newestBatch();
  const withoutClock = async () => (await bankFile(id)).replace(/<CreDtTm>.*?</, "<");
  const file = await withoutClock();
  assert.match(file, new RegExp(`<MsgId>${nummer}<`));
  assert.equal(await withoutClock(), file);
  assert.equal((await db.select().from(auditLog).where(eq(auditLog.action, "betaalbatches.file_generated"))).length, 2);
});

test("two hundred payments fit in one batch and one file", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { chef } = await approvedInvoice();
  const rows = Array.from({ length: 199 }, (_, i) => ({
    chefId: chef.id, amountCents: 50_001, status: "approved" as const, reference: `F-${i + 2}`, submittedAt: new Date(),
  }));
  await db.insert(chefInvoices).values(rows);
  const ids = (await db.select({ id: chefInvoices.id }).from(chefInvoices)).map((i) => i.id);
  assert.match(await makeBatch(...ids), /ok=BET-/);
  const file = await bankFile((await newestBatch()).id);
  assert.match(file, /<NbOfTxs>200<.*\s*<CtrlSum>100001\.99</);
  assert.equal(file.match(/<CdtTrfTxInf>/g)!.length, 200);
});

test("one chef without an account number the bank can use: no batch, and the page says who", async () => {
  await signIn({ role: "owner" });
  const good = await approvedInvoice("F-1");
  const none = await approvedInvoice("F-2");
  const wrong = await approvedInvoice("F-3");
  await db.update(chefs).set({ ibanEncrypted: null }).where(eq(chefs.id, none.chef.id));
  await db.update(chefs).set({ ibanEncrypted: await encryptPii("NL91ABNA0417163400") }).where(eq(chefs.id, wrong.chef.id));
  const answer = await makeBatch(good.invoice.id, none.invoice.id, wrong.invoice.id);
  assert.match(answer, new RegExp(`${none.chef.fullName} \\(geen rekeningnummer bekend\\)`));
  assert.match(answer, new RegExp(`${wrong.chef.fullName} \\(het opgeslagen rekeningnummer klopt niet\\)`));
  assert.doesNotMatch(answer, /ABNA/);
  assert.deepEqual(await db.select().from(betaalbatches), []);
});

test("without our own account there is no bank file, and the page says what is missing and where", async () => {
  await signIn({ role: "owner" });
  const { invoice } = await approvedInvoice();
  await makeBatch(invoice.id);
  const { id } = await newestBatch();

  assert.match(await bankFile(id), /geen bankbestand gemaakt\. Bij Bedrijfsgegevens ontbreekt: IBAN, Naam bij de rekening\./);
  const html = show(await paymentsPage());
  assert.match(html, /ontbreekt: (<!-- -->)?IBAN, Naam bij de rekening/);
  assert.match(html, /href="\/admin\/business\/bedrijfsgegevens"/);
  await fillCompany({ accountName: "" });
  assert.match(await bankFile(id), /ontbreekt: Naam bij de rekening\./);
  assert.equal((await newestBatch()).status, "concept");

  await fillCompany();
  assert.match(await bankFile(id), /^<\?xml/);
  assert.doesNotMatch(read(await paymentsPage()), /ontbreekt/);
  assert.equal((await db.select().from(businessSettings)).length, 1);
});

test("a payment is planned on a day the bank works, and otherwise the page names the first one", async () => {
  await signIn({ role: "owner" });
  const { invoice } = await approvedInvoice();
  const year = Number(today.slice(0, 4)) + 1;
  // Christmas, and then the weekend or the next working day.
  const christmas = `${year}-12-25`;
  const refused = await makeBatchOn(christmas, invoice.id);
  assert.match(refused, new RegExp(`Op \\w+dag 25 december ${year} voert de bank geen betalingen uit.*die kan is \\w+dag \\d+ december ${year}`));
  for (const wrong of [`${year}-02-30`, "morgen", ""]) assert.match(await makeBatchOn(wrong, invoice.id), /een dag in die bestaat/);
  assert.match(await makeBatchOn(addDaysToKey(today, -1), invoice.id), /is al geweest/);
  assert.equal((await db.select().from(betaalbatches)).length, 0);
  assert.match(await makeBatchOn(nextBankDay(christmas), invoice.id), /ok=BET-/);
});

test("a file is not made any more when its day has passed", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const { invoice } = await approvedInvoice();
  await makeBatch(invoice.id);
  const { id } = await newestBatch();
  await db.update(betaalbatches).set({ uitvoerDatum: "2026-11-02" });
  assert.match(await bankFile(id), /is al geweest.*annuleer deze batch/);
  // The bank may have it already: cancelling would pay everybody again.
  await db.update(betaalbatches).set({ status: "generated" });
  assert.match(await bankFile(id), /Staat het bestand al bij de bank, bevestig dan/);
});

test("two people who make a batch at the same moment get two numbers", async () => {
  await signIn({ role: "owner" });
  const one = await approvedInvoice("F-1");
  const two = await approvedInvoice("F-2");
  assert.match(await makeBatch(one.invoice.id), /ok=BET-/);
  // The second one counted before the first was there: its first try has the same number.
  await db.execute(sql`create sequence tries`);
  await db.execute(sql`create function same_number() returns trigger language plpgsql as $$ begin
    if nextval('tries') = 1 then new.nummer := (select max(nummer) from betaalbatches); end if;
    return new;
  end $$`);
  await db.execute(sql`create trigger same_number before insert on betaalbatches for each row execute function same_number()`);
  try {
    assert.match(await makeBatch(two.invoice.id), /ok=BET-/);
  } finally {
    await db.execute(sql`drop function same_number cascade`);
    await db.execute(sql`drop sequence tries`);
  }
  const numbers = (await db.select().from(betaalbatches)).map((b) => b.nummer);
  assert.equal(new Set(numbers).size, 2);
});

test("when somebody else just took one of the invoices, there is no smaller batch", async () => {
  await signIn({ role: "owner" });
  const one = await approvedInvoice("F-1");
  const two = await approvedInvoice("F-2");
  await makeBatch(one.invoice.id);
  assert.match(await makeBatch(one.invoice.id, two.invoice.id), /error=Niet alle gekozen facturen staan nog open/);

  const three = await approvedInvoice("F-3");
  const answers = await Promise.all([
    makeBatch(two.invoice.id, three.invoice.id),
    makeBatch(three.invoice.id, two.invoice.id),
  ]);
  assert.equal(answers.filter((a) => a.includes("ok=")).length, 1);
  const batches = await db.select().from(betaalbatches);
  assert.deepEqual(batches.map((b) => b.totaalCents).sort(), [100_000, 50_000]);
  assert.equal((await db.select().from(betaalbatchRegels)).length, 3);
});

test("an invoice that is paid or changed while the batch is made is not in it", async () => {
  await signIn({ role: "owner" });
  const paid = (await approvedInvoice("F-1")).invoice.id;
  const changed = (await approvedInvoice("F-2")).invoice.id;
  assert.match(await rivalFirst(() => payByHand(paid), () => makeBatch(paid)), /error=Deze factuur staat niet meer open/);
  const change = () => db.update(chefInvoices).set({ amountCents: 40_000 }).where(eq(chefInvoices.id, changed));
  assert.match(await rivalFirst(change, () => makeBatch(changed)), /error=Deze factuur staat niet meer open/);
  assert.deepEqual(await db.select().from(betaalbatches), []);
});

/* ---------- what a chef reads that he gets ---------- */

/** "Te ontvangen" wherever a chef can read it. */
async function toReceive(chefId: string) {
  const { toReceive } = await getChefPaymentStatus(chefId);
  const home = words(await chefPage(await ChefHomePage({ searchParams: Promise.resolve({}) })));
  const card = /Te ontvangen (.*?) In controle/.exec(home)![1]!;
  const assistant = (await chefMyHours(chefId)).money.teOntvangen.replace(/\s/g, " ");
  return { ...toReceive, card, assistant };
}
const euro = (cents: number) => `€ ${(cents / 100).toFixed(2).replace(".", ",")}`;

test("what a chef is to receive rises at the approval and is nothing after it was passed on, the same everywhere", async () => {
  const job = await makeWorkedJob({ status: "client_signed" });
  const { id } = job.chef;
  await job.asChef();
  let now = await toReceive(id);
  assert.deepEqual([now.amountCents, now.earlier], [0, false]);
  assert.match(now.card, /^€ 0,00/);

  const office = await signIn({ role: "owner" });
  const officeSession = login.session;
  assert.ok((await approveHoursRow({ hoursId: job.hours.id, approverUserId: office.id })).ok);
  await job.asChef();
  now = await toReceive(id);
  assert.equal(now.amountCents, 22_400);
  assert.ok(now.card.startsWith(euro(22_400)), now.card);
  assert.equal(now.assistant, euro(22_400));
  // Approved is not paid: the card says who still has to do something, and names no day.
  assert.match(now.card, /nog niet doorgezet/);
  assert.doesNotMatch(now.card, /binnen|werkdag|Eerder doorgezet/);

  login.session = officeSession;
  await redirectOf(createBatchAction(form({ periodStart: "2026-10-01", periodEnd: "2026-10-31" })));
  const [batch] = await db.select().from(payrollBatches);
  await redirectOf(markExportedAction(form({ batchId: batch!.id })));
  await job.asChef();
  now = await toReceive(id);
  assert.deepEqual([now.amountCents, now.earlier], [0, true]);
  assert.match(now.card, /^€ 0,00 .*Eerder doorgezet voor uitbetaling: bekijk bij Geld/);
  assert.match(words(await chefPage(await EarningsPage(), "/chef/earnings")), /€ 224,00/);
});

test("an approved claim is in the sum, a claim that waits or was paid by hand is not", async () => {
  const job = await makeWorkedJob();
  await job.asChef();
  const claim = { chefId: job.chef.id, category: "parkeren" as const };
  await db.insert(chefExpenseClaims).values([
    { ...claim, amountCents: 1_250, status: "approved" },
    { ...claim, amountCents: 5_000, status: "pending" },
    { ...claim, amountCents: 7_000, status: "approved", settledOutsideAt: new Date() },
  ]);
  assert.equal((await toReceive(job.chef.id)).amountCents, 23_650);
});

test("what is on an approved invoice of the chef is passed on, one that waits for the office is not", async () => {
  const job = await makeWorkedJob();
  await db.update(chefs).set({ employmentType: "zzp" }).where(eq(chefs.id, job.chef.id));
  await job.asChef();
  const invoice = { chefId: job.chef.id, amountCents: 22_400, reference: "F-1", submittedAt: new Date() };
  await db.insert(chefInvoices).values({ ...invoice, status: "submitted" });
  assert.equal((await toReceive(job.chef.id)).amountCents, 22_400);
  const [approved] = await db.insert(chefInvoices).values({ ...invoice, reference: "F-2", status: "approved" }).returning();
  await db.insert(chefInvoiceItems).values({ chefInvoiceId: approved!.id, shiftHoursId: job.hours.id, amountCents: 22_400 });
  const now = await toReceive(job.chef.id);
  assert.deepEqual([now.amountCents, now.earlier], [0, true]);
});

test("a shift without a rate makes the sum say that it is not complete", async (t) => {
  const job = await makeWorkedJob({ status: "admin_approved", chefRateCents: 0 });
  await job.asChef();
  let now = await toReceive(job.chef.id);
  assert.deepEqual([now.amountCents, now.unknown], [0, 1]);
  assert.match(now.card, /^Nog niet bekend/);
  assert.doesNotMatch(now.assistant, /€ 0/);

  const shift = await makeShift({ clientId: job.client.id, startsAt: new Date("2026-10-20T08:00:00Z") });
  const placement = await makePlacement({ shiftId: shift.id, chefId: job.chef.id, status: "completed" });
  await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: job.chef.id, clientId: job.client.id });
  now = await toReceive(job.chef.id);
  assert.deepEqual([now.amountCents, now.unknown], [22_400, 1]);
  assert.match(now.card, /^€ 224,00 .*1 dienst.*tarief/);

  t.after(() => {
    (env as Record<string, unknown>).I18N_ENABLED = undefined;
    cookieJar.clear();
  });
  (env as Record<string, unknown>).I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
  const home = words(await chefPage(await ChefHomePage({ searchParams: Promise.resolve({}) })));
  assert.match(home, /To receive € 224,00 1 shift is not in this amount: the rate is not known yet/);
  assert.doesNotMatch(home.slice(0, home.indexOf("Upcoming shifts")), /tarief|dienst|ontvangen|doorgezet/i);
});

test("a correction changes the sum once chefs hear of corrections, and only what still has to go out", async (t) => {
  const flags = env as Record<string, unknown>;
  t.after(() => void (flags.HOURS_CORRECTION_NOTICE_ENABLED = undefined));
  const office = await signIn({ role: "owner" });
  const job = await makeWorkedJob();
  const correct = async (endedAt: string, basedOn: string | null) => {
    const { startedAt, breakMinutes, chefRateCents, clientRateCents } = job.hours;
    const done = await correctApprovedHours({
      hoursId: job.hours.id, startedAt, endedAt: new Date(endedAt), breakMinutes, chefRateCents, clientRateCents,
      reason: "Eerder klaar", basedOn, actorUserId: office.id,
    });
    assert.ok(done.ok);
    return done.correctionId;
  };
  const first = await correct("2026-10-12T15:30:00Z", null);
  await job.asChef();
  assert.equal((await toReceive(job.chef.id)).amountCents, 22_400);
  flags.HOURS_CORRECTION_NOTICE_ENABLED = "true";
  assert.equal((await toReceive(job.chef.id)).amountCents, 21_000);

  // The hours went out as they were. What is still open is only the difference.
  await db.update(shiftHours).set({ status: "exported" });
  const minus = await toReceive(job.chef.id);
  assert.equal(minus.amountCents, -1_400);
  // Payroll takes nothing off by itself: neither page says that it does.
  for (const page of [minus.card, words(await chefPage(await EarningsPage(), "/chef/earnings"))]) {
    assert.match(page, /€ -14,00.* Je kreeg eerder te veel\. Kantoor spreekt met je af hoe/);
    assert.doesNotMatch(page, /volgende loonrun/);
  }
  await correct("2026-10-12T17:00:00Z", first);
  const now = await toReceive(job.chef.id);
  assert.deepEqual([now.amountCents, now.earlier], [2_800, true]);
  assert.equal(await db.$count(shiftHourCorrections), 2);
});
