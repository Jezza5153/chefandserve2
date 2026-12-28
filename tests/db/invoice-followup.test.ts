/** What holds back the reminders of an invoice: a client who does not agree, or a promise to pay later. */
import { cronRequest } from "./_ops-settings";
import { store } from "./_invoice-store";

import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import * as buttons from "@/app/(admin)/admin/business/invoices/actions";
import InvoicePage from "@/app/(admin)/admin/business/invoices/[id]/page";
import InvoicesPage from "@/app/(admin)/admin/business/invoices/page";
import ClientInvoicePage from "@/app/(client)/client/invoices/[id]/page";
import ClientInvoicesPage from "@/app/(client)/client/invoices/page";
import { GET as reminderRoute } from "@/app/api/cron/invoice-reminders/route";
import { invoicingOpen } from "@/lib/ai/tools/money";
import { db } from "@/lib/db/client";
import { auditLog, clients, invoices } from "@/lib/db/schema";
import { getDebiteurenOuderdom, ouderdomSamenvatting } from "@/lib/domain/invoice-aging";
import { createCreditInvoice } from "@/lib/domain/invoice-credit";
import { closeDispute, openDispute, pauseReminders } from "@/lib/domain/invoice-followup";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { markInvoicePaid } from "@/lib/domain/invoice-payments";
import { claimAanmaning, getAanmaningKandidaten } from "@/lib/domain/invoice-reminders";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { form, read } from "./_hours";
import { makeSentInvoice } from "./_sent-invoice";

useDatabase();
beforeEach(() => store.files.clear());

const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const page = async (id: string) => read(await InvoicePage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
/** Ten in the morning, Dutch time, when the reminders go. The invoice of these tests is due on 14 November 2026. */
const at = (t: TestContext, day: string) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${day}T09:00:00Z`) });
};
const due = async () => (await getAanmaningKandidaten()).map((k) => k.invoiceId);

/** One run of the job with sending on. */
async function run(t: TestContext) {
  for (const name of ["ENABLED", "SEND"]) process.env[`INVOICE_REMINDERS_${name}`] = "true";
  t.after(() => {
    for (const name of ["ENABLED", "SEND"]) delete process.env[`INVOICE_REMINDERS_${name}`];
  });
  return (await reminderRoute(cronRequest("x"))).json();
}

test("no reminder goes for an invoice the client does not agree with, until that is settled", async (t) => {
  at(t, "2026-11-20");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  assert.deepEqual(await due(), [id]);

  assert.match(String(await buttons.openDisputeAction(null, form({ invoiceId: id, reason: " " }))), /Vul dit eerst in/);
  assert.match(await redirectOf(buttons.openDisputeAction(null, form({ invoiceId: id, reason: "Chef was een uur te laat" }))), /ok=dispute-opened$/);
  assert.match(String(await buttons.openDisputeAction(null, form({ invoiceId: id, reason: "Nog eens" }))), /Er is niets veranderd/);
  assert.match(await page(id), /In overleg .*In overleg sinds 20 november 2026: Chef was een uur te laat/);
  assert.equal((await row(id)).status, "sent");
  assert.deepEqual(await due(), []);
  assert.equal((await run(t)).found, 0);
  assert.deepEqual(mails, []);

  assert.match(await redirectOf(buttons.closeDisputeAction(null, form({ invoiceId: id, outcome: "Factuur klopt" }))), /ok=dispute-closed$/);
  assert.equal((await run(t)).sent, 1);
  const log = await db.select().from(auditLog).where(eq(auditLog.resourceId, id)).orderBy(auditLog.createdAt);
  assert.deepEqual(
    log.filter((l) => l.action.includes("dispute")).map((l) => [l.action, (l.after as { reason?: string; outcome?: string }).reason ?? (l.after as { outcome?: string }).outcome]),
    [["invoices.dispute_opened", "Chef was een uur te laat"], ["invoices.dispute_closed", "Factuur klopt"]],
  );
});

test("what changes between choosing an invoice and sending the reminder stops it", async (t) => {
  at(t, "2026-11-20");
  const changes: [string, (id: string, actorUserId: string) => Promise<unknown>][] = [
    ["the client does not agree", (invoiceId, actorUserId) => openDispute({ invoiceId, reason: "Te veel uren", actorUserId })],
    ["the client pays later", (invoiceId, actorUserId) => pauseReminders({ invoiceId, until: "2026-11-27", actorUserId })],
    ["the money came in", (invoiceId, actorUserId) => markInvoicePaid({ invoiceId, actorUserId })],
    [
      "it is credited",
      async (invoiceId, actorUserId) => {
        const credit = await createCreditInvoice({ invoiceId, reason: "Dubbel", billAgain: false, actorUserId });
        assert.ok(credit.ok && (await issueInvoice({ invoiceId: credit.invoiceId, actorUserId })).ok);
      },
    ],
  ];
  for (const [what, change] of changes) {
    // Chosen, and not claimed yet.
    const early = await makeSentInvoice();
    assert.deepEqual(await due(), [early.id], what);
    await change(early.id, early.actor.id);
    assert.equal(await claimAanmaning(early.id), false, what);
    assert.equal((await row(early.id)).reminderCount, 0, what);

    // Claimed, and the PDF for the mail is being read.
    const late = await makeSentInvoice(undefined, { pdfR2Key: `invoices/${what}.pdf` });
    const { get } = Map.prototype;
    store.files.get = ((key: string) => {
      store.files.get = get;
      return change(late.id, late.actor.id).then(() => new Uint8Array([1])) as never;
    }) as never;
    const { sent, failed, already } = await run(t);
    assert.deepEqual([sent, failed, already], [0, 0, 1], what);
    assert.equal((await row(late.id)).reminderCount, 0, what);
  }
  assert.deepEqual(mails, []);
});

test("a pause up to and including Friday lets the reminder go after it", async (t) => {
  at(t, "2026-11-23");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  const pause = (until: string) => buttons.pauseRemindersAction(null, form({ invoiceId: id, until }));
  for (const wrong of ["2026-11-22", "", "2026-11-31"]) assert.match(String(await pause(wrong)), /Kies vandaag of een latere dag/, wrong);
  assert.match(await redirectOf(pause("2026-11-27")), /ok=reminders-paused$/);
  assert.match(await page(id), /Er gaan geen herinneringen uit tot en met 27 november 2026/);
  for (const day of ["2026-11-23", "2026-11-27"]) {
    at(t, day);
    assert.deepEqual(await due(), [], day);
    assert.equal(await claimAanmaning(id), false, day);
  }
  at(t, "2026-11-28");
  assert.deepEqual(await due(), [id]);
  assert.doesNotMatch(await page(id), /Er gaan geen herinneringen uit tot en met/);
  assert.equal(await claimAanmaning(id), true);
});

test("a pause can be ended before its day", async (t) => {
  at(t, "2026-11-23");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  await redirectOf(buttons.pauseRemindersAction(null, form({ invoiceId: id, until: "2026-12-31" })));
  assert.match(await redirectOf(buttons.pauseRemindersAction(null, form({ invoiceId: id, resume: "1" }))), /ok=reminders-resumed$/);
  assert.deepEqual(await due(), [id]);
  const log = (await db.select().from(auditLog).where(eq(auditLog.resourceId, id)).orderBy(auditLog.createdAt)).filter((l) => l.action.includes("reminders"));
  assert.deepEqual(log.map((l) => [l.action, (l.after as { until: string | null }).until]), [
    ["invoices.reminders_paused", "2026-12-31"],
    ["invoices.reminders_resumed", null],
  ]);
});

test("in the ageing list a dispute has its own total and is not too late", async (t) => {
  at(t, "2026-11-20");
  await signIn({ role: "owner" });
  const { id, actor, invoice } = await makeSentInvoice();
  await makeSentInvoice([10_000]);
  await openDispute({ invoiceId: id, reason: "Te veel uren", actorUserId: actor.id });
  const ageing = await getDebiteurenOuderdom();
  assert.deepEqual([ageing.openCents, ageing.teLaatCents, ageing.inOverleg.cents], [45_965 + 12_100, 12_100, 45_965]);
  assert.equal(ageing.bakken.reduce((sum, bak) => sum + bak.cents, 0), 12_100);
  assert.match(ouderdomSamenvatting(ageing).replace(/\u00a0/g, " "), /In overleg met de klant: € 459,65\.$/);
  assert.match(await read(await InvoicesPage({ searchParams: Promise.resolve({}) })), new RegExp(`In overleg: € 459,65 .*${invoice.number}`));

  const { data } = await invoicingOpen.run({ limit: 10 } as never, {} as never);
  assert.ok(!JSON.stringify(data).includes("Te veel uren"));
  assert.deepEqual((data as { invoices: { number: string; inOverleg?: boolean }[] }).invoices.filter((i) => i.inOverleg).map((i) => i.number), [invoice.number]);
});

test("an invoice is too late from the day after it falls due, by the Dutch clock", async (t) => {
  await makeSentInvoice();
  const late = async (moment: string) => {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["Date"], now: new Date(moment) });
    const { teLaatCents, bakken } = await getDebiteurenOuderdom();
    return [teLaatCents, bakken.find((bak) => bak.aantal > 0)!.bak];
  };
  // The last half hour of 14 November and the first of the day after.
  assert.deepEqual(await late("2026-11-14T22:30:00Z"), [0, "niet_vervallen"]);
  assert.deepEqual(await late("2026-11-14T23:30:00Z"), [45_965, "1-30"]);
});

test("the client sees nothing of a dispute or a pause", async (t) => {
  at(t, "2026-11-20");
  const { id, actor, client } = await makeSentInvoice();
  const user = await signIn({ user: { kind: "client" } });
  await db.update(clients).set({ userId: user.id }).where(eq(clients.id, client.id));
  const seen = async () => [await read(await ClientInvoicesPage()), await read(await ClientInvoicePage({ params: Promise.resolve({ id }) }))];
  const before = await seen();
  await openDispute({ invoiceId: id, reason: "Te veel uren", actorUserId: actor.id });
  await pauseReminders({ invoiceId: id, until: "2026-12-01", actorUserId: actor.id });
  assert.deepEqual(await seen(), before);
});

test("a dispute or a pause is for an invoice with something open", async (t) => {
  at(t, "2026-11-20");
  const { id, actor } = await makeSentInvoice();
  await markInvoicePaid({ invoiceId: id, actorUserId: actor.id });
  const notOpen = { ok: false, error: "not_open" };
  assert.deepEqual(await openDispute({ invoiceId: id, reason: "Te laat", actorUserId: actor.id }), notOpen);
  assert.deepEqual(await pauseReminders({ invoiceId: id, until: "2026-12-01", actorUserId: actor.id }), notOpen);
  assert.deepEqual(await closeDispute({ invoiceId: id, outcome: "Klaar", actorUserId: actor.id }), notOpen);
});

/* ----- the button -------------------------------------------------------------- */

const press = (id: string) => redirectOf(buttons.sendReminderAction(form({ invoiceId: id })));

test("the office sends the next reminder by hand, with the text on the page", async (t) => {
  const { id, actor } = await makeSentInvoice();
  at(t, "2026-11-14");
  await signIn({ role: "owner" });
  assert.match(await page(id), /nog niet te laat\. Een herinnering kan vanaf de dag na de vervaldatum/);
  assert.match(await press(id), /err=reminder-not-sent$/);

  at(t, "2026-11-15");
  const before = await page(id);
  assert.match(before, /Herinnering 1 van 3, naar \S+@test\.invalid\. De factuur is 1 dag te laat/);
  assert.match(before, /verviel op 14 november 2026 — dat is 1 dag geleden/);
  assert.match(await press(id), /ok=reminder-sent$/);
  assert.equal(mails.length, 1);
  assert.match(read(mails[0]!.html as never), /dat is 1 dag geleden/);
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "invoices.reminder_sent"));
  assert.deepEqual([log!.resourceId, log!.after], [id, { reminder: 1, recipientCount: 1 }]);
  assert.notEqual(log!.userId, actor.id);

  assert.match(await press(id), /err=reminder-not-sent$/);
  assert.match(await page(id), /De volgende herinnering kan vanaf 22 november 2026/);
  await db.update(invoices).set({ reminderCount: 3, lastReminderAt: new Date("2026-11-01") }).where(eq(invoices.id, id));
  assert.match(await page(id), /Na 3 herinneringen gaat er geen meer uit/);
  assert.match(await press(id), /err=reminder-not-sent$/);
  assert.equal(mails.length, 1);
});

test("the button and the job at one moment send one mail", async (t) => {
  at(t, "2026-11-20");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  await Promise.all([press(id), run(t), press(id)]);
  assert.equal(mails.length, 1);
  assert.equal((await row(id)).reminderCount, 1);
});

test("a reminder that did not arrive can be sent again at once, and an old invoice too", async (t) => {
  at(t, "2027-03-20");
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  mailService.refuse = "quota";
  t.after(() => (mailService.refuse = undefined));
  assert.match(await press(id), /err=reminder-failed$/);
  assert.deepEqual([(await row(id)).reminderCount, (await row(id)).lastReminderAt], [0, null]);
  mailService.refuse = undefined;
  assert.match(await press(id), /ok=reminder-sent$/);
  assert.equal((await row(id)).reminderCount, 1);
});

test("somebody who may only look sees no button", async (t) => {
  at(t, "2026-11-20");
  const { id } = await makeSentInvoice();
  await signIn({ role: "planner" });
  const shown = await page(id).catch(() => "");
  assert.doesNotMatch(shown, /Verstuur herinnering/);
  await assert.rejects(async () => buttons.sendReminderAction(form({ invoiceId: id })));
  assert.equal(mails.length, 0);
});
