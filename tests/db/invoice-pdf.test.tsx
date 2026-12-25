/** The invoice as a file: the same words as the page and the mail, kept once, and only for who it is for. */
import { store } from "./_invoice-store";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { desc, eq } from "drizzle-orm";

import ClientInvoicePage from "@/app/(client)/client/invoices/[id]/page";
import InvoicePage from "@/app/(admin)/admin/business/invoices/[id]/page";
import { GET as pdfRoute } from "@/app/api/invoice/[id]/pdf/route";
import { GET as emailExample } from "@/app/api/admin/emails/[template]/route";
import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, errorLog, invoiceLines, invoices, shiftHours } from "@/lib/db/schema";
import { sendInvoice, viewOfInvoice } from "@/lib/domain/invoice-issue";
import { MAX_ORDER_NUMBER } from "@/lib/domain/invoice-lines";
import { invoicePdf, pdfText } from "@/lib/domain/invoice-pdf";
import { generateInvoiceForPeriod } from "@/lib/domain/invoicing";
import { env } from "@/lib/env";
import { invoiceTotals } from "@/lib/invoice-totals";
import { invoiceView, type InvoiceView } from "@/lib/invoice-view";

import { useDatabase } from "../_support/db";
import { makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { fillCompany } from "./_company";
import { makeWorkedJob, read, show, textOf } from "./_hours";

useDatabase();
beforeEach(() => {
  store.files.clear();
  store.down = false;
  env.CLIENT_INVOICE_DETAILS_ENABLED = "true";
});

const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const open = (id: string) => pdfRoute(new Request("https://app.test.invalid"), { params: Promise.resolve({ id }) });
const bytesOf = async (answer: Response) => new Uint8Array(await answer.arrayBuffer());
const clientPage = (id: string) => ClientInvoicePage({ params: Promise.resolve({ id }) });
const officePage = (id: string) => InvoicePage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });

/** The words in a PDF, and whether they are all there. */
async function textIn(bytes: Uint8Array) {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const { text, totalPages } = await extractText(await getDocumentProxy(bytes.slice()), { mergePages: true });
  return { text: text.replace(/\s+/g, " "), totalPages };
}
const squeeze = (text: string) => pdfText(text).replace(/\s+/g, "");
function wordsOf(view: InvoiceView): string[] {
  const facts = [...view.facts, ...view.totals, view.total, ...view.payment].flatMap((fact) => [fact.label, fact.value]);
  const lines = view.lines.flatMap((line) => [line.what, line.date, line.hours, line.price, line.amount, line.vat]);
  const parties = [view.seller, view.billTo].flatMap((party) => (party ? [party.name, ...party.lines] : []));
  return [view.heading, ...facts, ...lines, ...parties, view.note].filter(Boolean);
}

/** A draft for one job in October: 360 euro for the client, 224 euro for the chef. */
async function makeDraft() {
  const job = await makeWorkedJob();
  await fillCompany();
  await db
    .update(clients)
    .set({ address: "Kade 2", city: "Teststad", kvk: "87654321", billingEmail: "facturen@test.invalid" })
    .where(eq(clients.id, job.client.id));
  await db.update(chefs).set({ fullName: "Işıl Yıldız-Łoś" }).where(eq(chefs.id, job.chef.id));
  const actor = await makeUser();
  const made = await generateInvoiceForPeriod({
    clientId: job.client.id, periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31"), actorUserId: actor.id,
  });
  assert.ok(made.ok && made.status === "created", JSON.stringify(made));
  const send = async () => {
    const sent = await sendInvoice({ invoiceId: made.invoiceId, actorUserId: actor.id, seenSentAt: (await row(made.invoiceId)).sentAt });
    assert.ok(sent.ok, JSON.stringify(sent));
  };
  return { ...job, id: made.invoiceId, send };
}

test("the page of the office, the page of the client, the mail and the PDF say the same, and never what the chef earns", async () => {
  const job = await makeDraft();
  await job.send();
  await job.asClient();
  const view = await viewOfInvoice(await row(job.id));

  const answer = await open(job.id);
  assert.equal(answer.headers.get("content-type"), "application/pdf");
  assert.equal(answer.headers.get("cache-control"), "no-store");
  const bytes = await bytesOf(answer);
  assert.equal(Buffer.from(bytes.slice(0, 4)).toString(), "%PDF");
  const { text } = await textIn(bytes);
  for (const words of wordsOf(view)) assert.ok(squeeze(text).includes(squeeze(words)), `the PDF misses ${words} in ${text}`);

  const mail = mails[0]!;
  const portal = show(await clientPage(job.id));
  await signIn({ role: "owner" });
  const texts = { mail: textOf(mail.html), portal: textOf(portal), office: await read(await officePage(job.id)) };
  for (const [place, said] of Object.entries(texts)) {
    for (const line of view.lines) assert.ok(said.includes(textOf(line.detail)), `${place} misses ${line.detail}`);
    for (const fact of [...view.facts, ...view.totals, view.total, ...view.payment]) {
      assert.ok(said.includes(textOf(fact.value)), `${place} misses ${fact.label} ${fact.value} in ${said}`);
    }
  }
  // 28 euro an hour is what the chef gets.
  for (const said of [text, ...Object.values(texts)]) assert.doesNotMatch(said, /28,00|224,00|136,00/);
});

test("the mail carries the PDF that is kept, and later downloads give that same file", async () => {
  const job = await makeDraft();
  await job.send();
  const { number, pdfR2Key } = await row(job.id);
  assert.equal(pdfR2Key, `invoices/${job.id}/${number}.pdf`);
  const kept = store.files.get(pdfR2Key!)!;
  const [attached] = (mails[0] as unknown as { attachments: { filename: string; content: string }[] }).attachments;
  assert.equal(attached!.filename, `factuur-${number}.pdf`);
  assert.deepEqual(new Uint8Array(Buffer.from(attached!.content, "base64")), kept);

  // Whatever changes afterwards, also how an invoice looks: this file is the invoice.
  const asKept = new TextEncoder().encode("%PDF as it was sent");
  store.files.set(pdfR2Key!, asKept);
  await fillCompany({ iban: "BE68539007547034" });
  await db.update(clients).set({ companyName: "Verhuisd" }).where(eq(clients.id, job.client.id));
  await db.update(shiftHours).set({ workedMinutes: 60 }).where(eq(shiftHours.id, job.hours.id));
  const user = await job.asClient();
  assert.deepEqual(await bytesOf(await open(job.id)), asKept);
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "invoices.downloaded")).orderBy(desc(auditLog.createdAt));
  assert.deepEqual([line!.userId, line!.resourceId], [user.id, job.id]);
});

test("a storage that is down does not hold up the invoice, and is written down", async () => {
  const job = await makeDraft();
  store.down = true;
  await job.send();
  assert.equal((await row(job.id)).pdfR2Key, null);
  await job.asClient();
  assert.equal((await open(job.id)).status, 200);
  const logged = await db.select().from(errorLog);
  assert.ok(logged.length > 0 && logged.every((entry) => entry.severity === "warning"));

  store.down = false;
  const first = await bytesOf(await open(job.id));
  assert.equal(store.files.size, 1);
  // Kept now, but out of reach: a new one, with the same content.
  store.down = true;
  assert.deepEqual(await bytesOf(await open(job.id)), first);
});

test("only the client it is for gets it, once it is sent and the switch is on", async () => {
  const job = await makeDraft();
  const other = await makeWorkedJob();
  const statusFor = async () => (await open(job.id)).status;

  await job.asClient();
  assert.equal(await statusFor(), 404, "a draft is for the office");
  await job.send();
  await job.asClient();
  assert.equal(await statusFor(), 200);
  assert.match(show(await clientPage(job.id)), new RegExp(`/api/invoice/${job.id}/pdf`));
  await db.update(invoices).set({ status: "void" }).where(eq(invoices.id, job.id));
  assert.equal(await statusFor(), 404);
  await db.update(invoices).set({ status: "paid" }).where(eq(invoices.id, job.id));
  assert.equal(await statusFor(), 200);

  env.CLIENT_INVOICE_DETAILS_ENABLED = "";
  assert.equal(await statusFor(), 404);
  const before = show(await clientPage(job.id));
  assert.doesNotMatch(before, /\/pdf|IBAN|Test Koks|45,00/);
  assert.match(textOf(before), /€ 360,00.* € 435,60/);
  env.CLIENT_INVOICE_DETAILS_ENABLED = "true";

  process.env.AVG_CONSENT_ENFORCED = "true";
  assert.equal(await statusFor(), 403, "has not agreed to the privacy text yet");
  delete process.env.AVG_CONSENT_ENFORCED;

  await other.asClient();
  assert.equal(await statusFor(), 404, "another client");
  await other.asChef();
  assert.equal(await statusFor(), 404, "a chef");
  await signIn({ role: "planner", grants: ["shifts.read"] });
  assert.equal(await statusFor(), 404, "an office role without invoices");
  await signIn({ role: "boekhouder", grants: ["invoices.read"] });
  assert.equal(await statusFor(), 200);
  for (const id of ["nietbestaand", crypto.randomUUID()]) assert.equal((await open(id)).status, 404);
});

test("a draft is made new every time, says CONCEPT, and is not kept", async () => {
  const job = await makeDraft();
  await signIn({ role: "owner" });
  const draft = async () => (await textIn(await bytesOf(await open(job.id)))).text;
  assert.match(await draft(), /CONCEPT/);
  await db.update(clients).set({ companyName: "Hotel Nieuw" }).where(eq(clients.id, job.client.id));
  assert.match(await draft(), /Hotel Nieuw/);
  assert.equal(store.files.size, 0);
  assert.equal((await row(job.id)).pdfR2Key, null);
});

test("an invoice from before our details were kept on it has no PDF, and no button to one", async () => {
  const job = await makeDraft();
  await db.update(invoices).set({ status: "sent", number: "2026-0007", sentAt: new Date() }).where(eq(invoices.id, job.id));
  await job.asClient();
  assert.equal((await open(job.id)).status, 404);
  assert.doesNotMatch(show(await clientPage(job.id)), /\/pdf/);
  assert.equal(await invoicePdf(crypto.randomUUID()), null);
});

test("a long invoice goes on, with the heads of the columns and the page number on every page", async () => {
  const { InvoiceDocument } = await import("@/lib/domain/invoice-pdf");
  const { renderToBuffer } = await import("@react-pdf/renderer");
  const job = await makeDraft();
  await job.send();
  const invoice = await row(job.id);
  const one = { kind: "hours" as const, description: "Naam — Souschef op 12 oktober 2026", shiftDate: new Date("2026-10-12"), workedMinutes: 480, rateCents: 4500, amountCents: 36_000, vatRateBps: 2100, vatNote: null };
  const lines = Array.from({ length: 80 }, (_, i) => ({ ...one, id: String(i) }));
  const view = invoiceView(invoice, lines);
  const bytes = new Uint8Array(await renderToBuffer(<InvoiceDocument view={view} madeAt={invoice.issuedAt!} />));
  const { text, totalPages } = await textIn(bytes);
  assert.ok(totalPages > 1);
  // The heads have space between their letters.
  assert.equal(squeeze(text).match(/omschrijvingdatumurenprijsbedrag/gi)?.length, totalPages, text);
  assert.match(text, new RegExp(`pagina ${totalPages} van ${totalPages}`));
});

test("whatever somebody typed, all of it is in its own column: long order numbers, an address in lines, thirty lines and every VAT rate", async () => {
  const { InvoiceDocument } = await import("@/lib/domain/invoice-pdf");
  const { renderToBuffer } = await import("@react-pdf/renderer");
  const { getDocumentProxy } = await import("unpdf");
  const job = await makeDraft();
  await job.send();
  const invoice = await row(job.id);
  const orderNumber = `KST-2026-${"W".repeat(40)}-0000004711`;
  assert.equal(orderNumber.length, MAX_ORDER_NUMBER);
  const one = { kind: "expense" as const, shiftDate: null, workedMinutes: null, rateCents: null, amountCents: 1_250, vatNote: null };
  const lines = [
    { ...one, id: "a", description: `Naam — Souschef, ordernummer ${orderNumber}`, vatRateBps: 2100 },
    { ...one, id: "b", description: "Parkeren\r\nbij de achterdeur", vatRateBps: 900 },
    { ...one, id: "c", description: "Verlegd", vatRateBps: 0, vatNote: "reverse_charged" as const },
    { ...one, id: "d", description: "Vrijgesteld", vatRateBps: 0, vatNote: "exempt" as const },
    { ...one, id: "e", description: "Naam, ordernummer BANQUETINGORGANIZATION", vatRateBps: 2100 },
    ...Array.from({ length: 25 }, (_, i) => ({ ...one, id: String(i), description: `Regel ${i} ${"W".repeat(90)}`, vatRateBps: 2100 })),
  ];
  const long = "Hotel en Restaurant ".repeat(10);
  const view = invoiceView(
    { ...invoice, ...invoiceTotals(lines), clientReference: orderNumber, billToName: long, billToAddress: "Postbus 1\r\n1234 AB Teststad", seller: { ...invoice.seller!, legalName: long } },
    lines,
  );
  const doc = await getDocumentProxy(new Uint8Array(await renderToBuffer(<InvoiceDocument view={view} madeAt={invoice.issuedAt!} />)));
  let text = "";
  for (let n = 1; n <= doc.numPages; n++) {
    const { items } = await (await doc.getPage(n)).getTextContent();
    const words = (items as { str: string; transform: number[]; width: number }[])
      .filter(({ str }) => str.trim())
      .map(({ str, transform, width }) => ({ str, left: transform[4]!, right: transform[4]! + width, y: transform[5]! }));
    for (const word of words) {
      assert.ok(word.left >= 35 && word.right <= 561 && word.y >= 15 && word.y <= 830, `${JSON.stringify(word)} on page ${n}`);
      const over = words.find((w) => w !== word && Math.abs(w.y - word.y) < 3 && w.left >= word.left && w.left < word.right - 1);
      assert.equal(over, undefined, `"${word.str}" runs into it on page ${n}`);
      text += word.str;
    }
  }
  assert.doesNotMatch(text, /\?/);
  for (const words of wordsOf(view)) assert.ok(squeeze(text).includes(squeeze(words)), `the PDF misses ${words}`);
});

test("with the switch off an invoice with two VAT rates does not name one of them for all", async () => {
  const job = await makeDraft();
  await job.send();
  await job.asClient();
  env.CLIENT_INVOICE_DETAILS_ENABLED = "";
  assert.match(textOf(show(await clientPage(job.id))), /Btw 21% € 75,60/);
  await db.insert(invoiceLines).values({ invoiceId: job.id, kind: "expense", description: "Maaltijden", amountCents: 1_055, vatRateBps: 900 });
  assert.match(textOf(show(await clientPage(job.id))), /Btw € /);
});

test("the example of the mail for the office shows a whole invoice", async () => {
  await signIn({ role: "super_admin" });
  const answer = await emailExample(new Request("https://app.test.invalid"), { params: Promise.resolve({ template: "invoice" }) });
  assert.equal(answer.status, 200);
  assert.match(textOf(await answer.text()), /Factuur 2026-0012 Hallo, .*Ordernummer PO-4711.*Nachttoeslag 50% – .* Totaal € 474,78 /);
});

test("letters the font does not have become the plain ones, never strange signs", () => {
  assert.equal(pdfText("Işıl Yıldız-Łoś, Đorđe Čapek, café — € 5 “x” ’s"), "Isil Yildiz-Los, Dorde Capek, café — € 5 “x” ’s");
  assert.equal(pdfText("8:00 → 7:30 李"), "8:00 > 7:30 ?");
  assert.equal(pdfText("Postbus 1\r\nTeststad\tNL, \u200bco\u00adde 1\u20112"), "Postbus 1\nTeststad NL, code 1-2");
});
