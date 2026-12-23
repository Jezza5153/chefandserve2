/** Looking at money is one right; making invoices, closing payroll and paying are others. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import * as payments from "@/app/(admin)/admin/business/betalingen/actions";
import { POST as downloadBankFile } from "@/app/(admin)/admin/business/betalingen/[id]/sepa.xml/route";
import BetalingenPage from "@/app/(admin)/admin/business/betalingen/page";
import { approveAction, decideAction } from "@/app/(admin)/admin/business/chef-invoices/actions";
import ChefInvoicePage from "@/app/(admin)/admin/business/chef-invoices/[id]/page";
import ChefRequestsPage from "@/app/(admin)/admin/business/chef-requests/page";
import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import ChefInvoicesPage from "@/app/(admin)/admin/business/chef-invoices/page";
import * as invoicing from "@/app/(admin)/admin/business/invoices/actions";
import { INVOICE_ANSWERS } from "@/app/(admin)/admin/business/invoices/answers";
import InvoicePage from "@/app/(admin)/admin/business/invoices/[id]/page";
import InvoicesPage from "@/app/(admin)/admin/business/invoices/page";
import * as payroll from "@/app/(admin)/admin/business/payroll/actions";
import PayrollPage from "@/app/(admin)/admin/business/payroll/page";
import { nextBankDay } from "@/lib/bank-days";
import { encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import {
  betaalbatches,
  chefExpenseClaims,
  chefInvoices,
  clients,
  invoiceLines,
  invoices,
  payrollBatches,
  shiftHourCorrections,
  shiftHours,
  userPermissions,
} from "@/lib/db/schema";
import { addDaysToKey, amsterdamDayKey } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { fillCompany } from "./_company";
import { actionOn, form, makeWorkedJob, show } from "./_hours";

useDatabase();

const VIEWER = {
  role: "boekhouder",
  grants: ["cockpit.read", "invoices.read", "payroll.read", "payroll.export", "hours.read"],
};
/** The bank works on this day. */
const payDay = nextBankDay(addDaysToKey(amsterdamDayKey(new Date()), 1));
const october = { periodStart: "2026-10-01", periodEnd: "2026-10-31" };
const props = <T extends object>(query: T) => ({ searchParams: Promise.resolve(query) });

const september = {
  billToName: "Hotel",
  periodStart: new Date("2026-09-01"),
  periodEnd: new Date("2026-09-30"),
  issueDate: new Date("2026-10-01"),
  dueDate: new Date("2026-10-15"),
};

/** One of everything a person can press a button on. */
async function office() {
  const job = await makeWorkedJob();
  await fillCompany();
  await db.update(clients).set({ billingEmail: "billing@test.invalid", billingAddress: "Kade 2, Teststad" }).where(eq(clients.id, job.client.id));
  const [invoice] = await db
    .insert(invoices)
    .values({ clientId: job.client.id, number: "2026-9001", status: "sent", ...september })
    .returning();
  const [draft] = await db
    .insert(invoices)
    .values({ clientId: job.client.id, number: "2026-9002", ...september, periodEnd: new Date("2026-09-15") })
    .returning();
  const [issued] = await db
    .insert(invoices)
    .values({ clientId: job.client.id, number: "2026-9003", ...september, periodEnd: new Date("2026-09-20"), issuedAt: new Date() })
    .returning();
  const [line] = await db
    .insert(invoiceLines)
    .values({ invoiceId: draft!.id, kind: "fee", description: "Voorrijkosten", amountCents: 2500 })
    .returning();
  const [batch] = await db
    .insert(payrollBatches)
    .values({ periodStart: september.periodStart, periodEnd: september.periodEnd })
    .returning();
  const zzp = await makeChef({ employmentType: "zzp", ibanEncrypted: await encryptPii("NL91ABNA0417164300") });
  const [submitted, approved] = await db
    .insert(chefInvoices)
    .values([
      { chefId: zzp.id, amountCents: 100, status: "submitted" },
      { chefId: zzp.id, amountCents: 200, status: "approved" },
    ])
    .returning();
  const [payment] = await db
    .insert(betaalbatches)
    .values({ nummer: "BET-2026-0009", status: "generated", uitvoerDatum: payDay })
    .returning();
  const [claim] = await db
    .insert(chefExpenseClaims)
    .values({ chefId: job.chef.id, category: "parkeren", amountCents: 1250, status: "approved" })
    .returning();
  return {
    clientId: job.client.id,
    claimId: claim!.id,
    invoiceId: invoice!.id,
    draftId: draft!.id,
    issuedId: issued!.id,
    lineId: line!.id,
    batchId: batch!.id,
    submittedId: submitted!.id,
    approvedId: approved!.id,
    paymentId: payment!.id,
  };
}

type Office = Awaited<ReturnType<typeof office>>;
const everyAction = (o: Office): Record<string, () => Promise<unknown>> => ({
  "make an invoice": () => invoicing.generateInvoiceAction(form({ clientId: o.clientId, ...october })),
  "send an invoice": () => invoicing.sendInvoiceAction(form({ invoiceId: o.draftId })),
  "mark an invoice paid": () => invoicing.markPaidAction(form({ invoiceId: o.invoiceId })),
  "say an invoice was sent by hand": () => invoicing.sentByHandAction(form({ invoiceId: o.issuedId })),
  "cancel an invoice": () => invoicing.voidInvoiceAction(form({ invoiceId: o.draftId, reason: "Test" })),
  "add an invoice line": () =>
    invoicing.addLineAction(null, form({ invoiceId: o.draftId, kind: "fee", description: "Extra", amountEur: "5", vat: "2100" })),
  "remove an invoice line": () => invoicing.removeLineAction(null, form({ invoiceId: o.draftId, lineId: o.lineId })),
  "make a payroll batch": () => payroll.createBatchAction(form(october)),
  "close a payroll batch": () => payroll.markExportedAction(form({ batchId: o.batchId })),
  "cancel a payroll batch": () => payroll.cancelBatchAction(form({ batchId: o.batchId })),
  "settle a claim outside the system": () => payroll.settleClaimAction(form({ claimId: o.claimId })),
  "approve a chef invoice": () =>
    approveAction(null, form({ id: o.submittedId, vatEur: "0", approvalReason: "Proefdag, zo afgesproken" })),
  "reject a chef invoice": () => decideAction(form({ id: o.submittedId, decision: "rejected" })),
  "mark a chef invoice paid": () => decideAction(form({ id: o.approvedId, decision: "paid" })),
  "make a payment batch": () =>
    payments.batchAanmaken(form({ factuur: o.approvedId, uitvoerDatum: payDay })),
  "confirm a payment batch": () => payments.betaaldMarkeren(form({ batchId: o.paymentId })),
  "cancel a payment batch": () => payments.batchAnnuleren(form({ batchId: o.paymentId })),
  "make the bank file": () =>
    downloadBankFile(new Request("https://app.test.invalid", { method: "POST" }), { params: Promise.resolve({ id: o.paymentId }) }),
});

/** Everything the actions can change. */
const books = async () => ({
  invoices: await db.select().from(invoices).orderBy(invoices.number),
  lines: await db.select().from(invoiceLines),
  hours: await db.select().from(shiftHours),
  payroll: await db.select().from(payrollBatches),
  claims: await db.select().from(chefExpenseClaims),
  chefInvoices: await db.select().from(chefInvoices).orderBy(chefInvoices.amountCents),
  payments: await db.select().from(betaalbatches).orderBy(betaalbatches.nummer),
});

for (const who of [VIEWER, { role: "planner" }]) {
  test(`a ${who.role} changes nothing about money`, async () => {
    const o = await office();
    await signIn(who);
    const before = await books();
    const home = who.role === "planner" ? "/admin/planning" : "/admin";
    for (const [name, act] of Object.entries(everyAction(o))) assert.equal(await redirectOf(act()), home, name);
    assert.deepEqual(await books(), before);
    assert.deepEqual(mails, []);
  });
}

const BUTTONS = [
  "Maak factuur",
  "Verstuur naar klant",
  "Opnieuw versturen",
  "Ik heb hem zelf verstuurd",
  "Regel toevoegen",
  "verwijderen",
  "Nieuwe factuur",
  "Markeer betaald",
  "Goedkeuren",
  "Afwijzen",
  "Maak batch",
  "Annuleer",
  "Markeer geëxporteerd",
  "Batch samenstellen",
  "Bankbestand",
  "Bank heeft uitgevoerd",
];
/** Every money page, one after the other. */
const allPages = async (o: Office) => {
  const pages = [
    await InvoicesPage(props({})),
    await InvoicePage({ params: Promise.resolve({ id: o.draftId }), ...props({}) }),
    await InvoicePage({ params: Promise.resolve({ id: o.issuedId }), ...props({}) }),
    await InvoicePage({ params: Promise.resolve({ id: o.invoiceId }), ...props({}) }),
    await PayrollPage(props({ van: october.periodStart, tot: october.periodEnd })),
    await ChefInvoicesPage(props({})),
    await ChefInvoicePage({ params: Promise.resolve({ id: o.submittedId }) }),
    await BetalingenPage(props({})),
  ];
  return pages.map(show);
};
/** What a person can press. */
const pressable = (html: string) =>
  [...html.matchAll(/<(button|a)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => m[2]!.replace(/<!-- -->/g, "").trim());

test("somebody who may only look sees the pages without the buttons", async () => {
  const o = await office();
  await signIn(VIEWER);
  const pages = await allPages(o);
  for (const text of ["2026-9001", "Voorrijkosten", "Hotel", "Payroll", "Facturen van ZZP-chefs", "BET-2026-0009"]) {
    assert.ok(pages.some((html) => html.includes(text)), text);
  }
  const seen = pages.flatMap(pressable);
  for (const button of BUTTONS) assert.ok(!seen.some((label) => label.startsWith(button)), button);
});

test("the owner opens every page and has the buttons", async () => {
  const o = await office();
  await signIn({ role: "owner" });
  const seen = (await allPages(o)).flatMap(pressable);
  for (const button of BUTTONS.filter((b) => b !== "Nieuwe factuur")) {
    assert.ok(seen.some((label) => label.startsWith(button)), button);
  }
});

test("the owner makes, sends and settles an invoice, and cancels a draft", async () => {
  const o = await office();
  await signIn({ role: "owner" });
  const made = await redirectOf(everyAction(o)["make an invoice"]!());
  const invoiceId = made.match(/invoices\/([0-9a-f-]{36})\?ok=created$/)?.[1];
  assert.ok(invoiceId, made);
  assert.match(await redirectOf(invoicing.sendInvoiceAction(form({ invoiceId }))), /ok=sent$/);
  assert.equal(mails.length, 1);
  // The client has it: cancelling is for a draft.
  assert.match(await redirectOf(invoicing.voidInvoiceAction(form({ invoiceId }))), /err=not-voided$/);
  assert.match(await redirectOf(invoicing.markPaidAction(form({ invoiceId }))), /ok=paid$/);
  assert.match(await redirectOf(invoicing.markPaidAction(form({ invoiceId }))), /err=not-paid$/);
  assert.match(await redirectOf(everyAction(o)["cancel an invoice"]!()), /ok=voided$/);
});

test("every answer of the invoice buttons reads as a sentence, and an unknown one shows nothing", async () => {
  const o = await office();
  await signIn({ role: "owner" });
  const pageWith = async (query: { ok?: string; err?: string }) =>
    show(await InvoicePage({ params: Promise.resolve({ id: o.draftId }), ...props(query) }));
  const quiet = await pageWith({});
  for (const [code, answer] of Object.entries(INVOICE_ANSWERS)) {
    const html = await pageWith(answer.tone === "refused" ? { err: code } : { ok: code });
    assert.ok(html.includes(answer.text.replaceAll("'", "&#x27;")), code);
  }
  for (const err of ["race_no_winner", "constructor", "<b>x</b>"]) assert.equal(await pageWith({ err }), quiet);

  const add = (fields: Record<string, string>) =>
    invoicing.addLineAction(null, form({ invoiceId: o.draftId, kind: "fee", description: "Extra", amountEur: "12,50", vat: "2100", ...fields }));
  assert.match(await redirectOf(add({})), /ok=line-added$/);
  assert.match(await redirectOf(everyAction(o)["remove an invoice line"]!()), /ok=line-removed$/);
  const lines = await db.select().from(invoiceLines);
  assert.deepEqual(lines.map((line) => [line.description, line.amountCents]), [["Extra", 1250]]);
  const wrong = await add({ kind: "hours", description: "", amountEur: "12.5.0", vat: "0" });
  for (const field of ["Soort: ", "Omschrijving: ", "Bedrag: ", "Btw: "]) assert.ok(wrong.includes(field), wrong);
  assert.match(await add({ amountEur: "-5" }), /Een negatief bedrag hoort bij een korting/);
  assert.deepEqual(await db.select().from(invoiceLines), lines);
});

test("approving a chef invoice and paying it are separate rights", async () => {
  const o = await office();
  await signIn({ role: "administratie", grants: ["cockpit.read", "payroll.read", "payroll.write"] });
  assert.doesNotMatch(await redirectOf(everyAction(o)["approve a chef invoice"]!()), /error/);
  assert.equal(await redirectOf(everyAction(o)["mark a chef invoice paid"]!()), "/admin");
  const [, approved] = (await books()).chefInvoices;
  assert.equal(approved!.status, "approved");
  assert.doesNotMatch(show(await ChefInvoicesPage(props({}))), /Markeer betaald/);
});

test("deciding on a claim is for who may pay, and correcting hours for who may approve them", async () => {
  const owner = await signIn({ role: "owner" });
  const { hours, chef } = await makeWorkedJob();
  const [claim] = await db.insert(chefExpenseClaims).values({ chefId: chef.id, category: "ov", amountCents: 900 }).returning();
  const decide = actionOn(await ChefRequestsPage(props({})), "decideExpense");
  const correct = actionOn(await HoursDetailPage({ params: Promise.resolve({ id: hours.id }), ...props({}) }), "correctHours");
  // The pages were open when these two rights were taken away; reading and the rights next to them stay.
  await db.insert(userPermissions).values([
    { userId: owner.id, resource: "payroll", action: "write", effect: "revoke" },
    { userId: owner.id, resource: "hours", action: "approve", effect: "revoke" },
  ]);
  const home = "/admin/business";
  assert.equal(await redirectOf(decide(null, form({ id: claim!.id, decision: "approved" }))), home);
  assert.equal(await redirectOf(correct(null, form({ hoursId: hours.id, step: "preview" }))), home);
  assert.equal((await db.select().from(chefExpenseClaims))[0]!.status, "pending");
  assert.deepEqual(await db.select().from(shiftHourCorrections), []);
});

test("money stays put while viewing as somebody else", async () => {
  const o = await office();
  const me = await signIn({ role: "owner" });
  const before = await books();
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  for (const [name, act] of Object.entries(everyAction(o))) {
    await assert.rejects(act(), /IMPERSONATION_DESTRUCTIVE_BLOCKED/, name);
  }
  assert.deepEqual(await books(), before);
});
