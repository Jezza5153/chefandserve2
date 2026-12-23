/** The amounts a chef types: on an invoice, a declaration, holiday money and a proposed rate. */
import "./_storage";

import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import OfficeInvoicesPage from "@/app/(admin)/admin/business/chef-invoices/page";
import DeclaratiesPage from "@/app/(chef)/chef/declaraties/page";
import FacturenPage from "@/app/(chef)/chef/facturen/page";
import ProfilePage from "@/app/(chef)/chef/profile/page";
import { db } from "@/lib/db/client";
import { chefExpenseClaims, chefInvoices, chefs, chefVacationRequests, notifications, profileChangeRequests } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { getR2 } from "@/lib/r2";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";
import { actionOn, form } from "./_hours";

useDatabase();

const query = (q = {}) => ({ searchParams: Promise.resolve(q) }) as never;
const zzp = { employmentType: "zzp" as const };
/** Sends invoices and gets holiday pay too. */
const both = { employmentType: "both" as const };

/** The three forms with one amount: how to fill one in, and what is stored. */
const FORMS = {
  invoice: {
    page: FacturenPage,
    action: "submitInvoice",
    fields: {},
    done: "/chef/facturen?ok=submitted",
    none: /hoger is dan nul/,
    tooMuch: /hoger dan je hier kunt aanvragen.*Bel dan kantoor/,
    stored: async () => (await db.select().from(chefInvoices)).map((r) => r.amountCents),
  },
  expense: {
    page: DeclaratiesPage,
    action: "submitExpense",
    fields: { category: "parkeren" },
    done: "/chef/declaraties?ok=expense",
    none: /hoger is dan nul/,
    tooMuch: /hoger dan je hier kunt aanvragen.*Bel dan kantoor/,
    stored: async () => (await db.select().from(chefExpenseClaims)).map((r) => r.amountCents),
  },
  holiday: {
    page: DeclaratiesPage,
    action: "submitVacation",
    fields: { note: "Graag deze maand" },
    done: "/chef/declaraties?ok=vacation",
    none: /hoger is dan nul/,
    tooMuch: /hoger dan je hier kunt aanvragen.*Bel dan kantoor/,
    stored: async () => (await db.select().from(chefVacationRequests)).map((r) => r.amountCents),
  },
};

for (const [name, { page, action, fields, done, none, tooMuch, stored }] of Object.entries(FORMS)) {
  // Each amount is an invoice of its own: the same invoice sent twice on one day is stored once.
  const send = async (amountEuro: string) =>
    actionOn(await page(query()), action)(null, form({ ...fields, reference: `2026-14 ${amountEuro}`, amountEuro }));

  test(`${name}: an amount is stored as it was typed`, async () => {
    await chefLogin(both);
    const typed = { "1.250,00": 125_000, "1250": 125_000, "42,50": 4_250, "€ 42.50": 4_250, "1.250": 125_000, "0,29": 29 };
    for (const text of Object.keys(typed)) assert.equal(await redirectOf(send(text)), done, text);
    assert.deepEqual((await stored()).sort(), Object.values(typed).sort());
  });

  test(`${name}: what is no amount is refused with a sentence, and nothing is stored or told`, async () => {
    await chefLogin(both);
    const refused = {
      "veertig": /geen bedrag/,
      "12,50 euro per stuk": /geen bedrag/,
      "1.25.00": /punten en komma's/,
      "42,505": /twee cijfers/,
      "-5": /onder nul/,
      "0": none,
      "": none,
      "900.000": tooMuch,
    };
    for (const [text, sentence] of Object.entries(refused)) assert.match(String(await send(text)), sentence, text);
    assert.deepEqual(await stored(), []);
    assert.equal((await db.select().from(notifications)).length, 0);
  });
}

test("a chef who is paid through payroll cannot send an invoice, also not from a page that was still open", async () => {
  const { chef } = await chefLogin(zzp);
  const page = await FacturenPage(query());
  await db.update(chefs).set({ employmentType: "payroll" }).where(eq(chefs.id, chef.id));
  assert.match(String(await actionOn(page, "submitInvoice")(null, form({ amountEuro: "100" }))), /Facturen zijn voor ZZP/);
  assert.equal((await db.select().from(chefInvoices)).length, 0);
});

test("a freelancer is not offered holiday pay, and a page that was still open cannot ask for it", async (t) => {
  const { chef } = await chefLogin(both);
  const open = await DeclaratiesPage(query());
  assert.match(words(await show(open)), /Vakantiegeld/);
  await db.update(chefs).set({ employmentType: "zzp" }).where(eq(chefs.id, chef.id));
  assert.match(String(await actionOn(open, "submitVacation")(null, form({ amountEuro: "100" }))), /alleen voor wie via payroll werkt/);
  assert.equal((await db.select().from(chefVacationRequests)).length, 0);
  assert.equal((await db.select().from(notifications)).length, 0);

  const page = async () => words(await show(await DeclaratiesPage(query())));
  assert.match(await page(), /Kosten declareren .*Zet hem dan op je factuur/);
  assert.doesNotMatch(await page(), /[Vv]akantie/);
  Object.assign(env, { I18N_ENABLED: "true" });
  t.after(() => void Object.assign(env, { I18N_ENABLED: undefined }));
  cookieJar.set("cs_locale", "en");
  assert.match(await page(), /Claim expenses .*put it on your invoice/);
  assert.doesNotMatch(await page(), /[Hh]oliday|[Vv]akantie/);
});

test("a photo cannot go along with an invoice", async (t) => {
  await chefLogin(zzp);
  t.mock.method(getR2()!.client, "send", async () => ({}));
  const upload = actionOn(await FacturenPage(query()), "requestInvoiceUpload") as unknown as (file: object) => Promise<{ ok: boolean; error?: string }>;
  const file = { filename: "factuur.jpg", mimeType: "image/jpeg", sizeBytes: 9 };
  assert.match((await upload(file)).error!, /Kies een PDF/);
  assert.equal((await upload({ ...file, filename: "factuur.pdf", mimeType: "application/pdf" })).ok, true);
});

test("a file goes along only when it is the chef's own", async () => {
  const { chef } = await chefLogin(zzp);
  const own = (what: string) => `chefs/${chef.id}/${what}/1/bestand.pdf`;
  const other = "chefs/00000000-0000-4000-8000-000000000000/expenses/1/bestand.pdf";
  const expense = actionOn(await DeclaratiesPage(query()), "submitExpense");
  const invoice = actionOn(await FacturenPage(query()), "submitInvoice");
  for (const key of [own("expenses"), other]) await redirectOf(expense(null, form({ amountEuro: "5", receiptR2Key: key })));
  for (const key of [own("invoices"), other]) await redirectOf(invoice(null, form({ amountEuro: "5", invoiceR2Key: key })));
  const claims = await db.select().from(chefExpenseClaims).orderBy(chefExpenseClaims.createdAt);
  const invoices = await db.select().from(chefInvoices).orderBy(chefInvoices.createdAt);
  assert.deepEqual(claims.map((c) => c.receiptR2Key), [own("expenses"), null]);
  assert.deepEqual(invoices.map((i) => i.invoiceR2Key), [own("invoices"), null]);
});

test("the office reads the same amount as the chef typed", async () => {
  await chefLogin(zzp);
  await redirectOf(actionOn(await FacturenPage(query()), "submitInvoice")(null, form({ amountEuro: "1.250,00" })));
  assert.match(words(await show(await FacturenPage(query()), "/chef/facturen")), /€ 1\.250,00/);
  await signIn({ role: "owner" });
  assert.match(words(await show(await OfficeInvoicesPage(query()), "/admin/business/chef-invoices")), /€ 1\.250,00/);
});

test("a chef who reads English gets the sentence in English", async (t) => {
  Object.assign(env, { I18N_ENABLED: "true" });
  t.after(() => void Object.assign(env, { I18N_ENABLED: undefined }));
  await chefLogin(zzp);
  cookieJar.set("cs_locale", "en");
  const send = async (amountEuro: string) => String(await actionOn(await FacturenPage(query()), "submitInvoice")(null, form({ amountEuro })));
  assert.match(await send("forty"), /This is not an amount/);
  assert.match(await send("0"), /above zero/);
  assert.match(await send("900.000"), /higher than you can ask for here/);
});

test("a proposed rate keeps its cents, and a wrong one says which field", async () => {
  await chefLogin({ hourlyRateMinCents: 4_250, hourlyRateMaxCents: 5_000 });
  const page = await ProfilePage(query());
  assert.match(words(await show(page, "/chef/profile")), /€ 42,50 – € 50,00/);

  const ask = (hourlyRateMin: string, hourlyRateMax: string) =>
    actionOn(page, "requestChange")(form({ field: "hourlyRate", reason: "Meer ervaring", hourlyRateMin, hourlyRateMax }));
  assert.match(String(await ask("42,505", "50")), /^Min \(€\/uur\): .*twee cijfers/);
  assert.match(String(await ask("42,50", "vijftig")), /^Max \(€\/uur\): .*geen bedrag/);
  assert.match(String(await ask("42,50", "")), /Vul alle velden in/);
  assert.match(String(await ask("50", "42,50")), /max moet groter/);
  assert.equal((await db.select().from(profileChangeRequests)).length, 0);
  assert.equal(mails.length, 0);

  assert.equal(await redirectOf(ask("42,50", "52,75")), "/chef/profile?ok=requested");
  const [request] = await db.select().from(profileChangeRequests);
  assert.deepEqual(request!.proposedValue, { min: 4_250, max: 5_275 });
});
