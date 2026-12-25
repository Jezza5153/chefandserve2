/** What stands on an invoice. The page, the PDF and the mail draw this and nothing of their own. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { computeChefAmountCents } from "@/lib/hours-labels";
import { invoiceTotals } from "@/lib/invoice-totals";
import { invoiceView, surchargeText, type InvoiceToShow, type LineToShow } from "@/lib/invoice-view";

const day = new Date("2026-07-28");
const base = { vatRateBps: 2100, vatNote: null, shiftDate: day };
const LINES: LineToShow[] = [
  { ...base, id: "hours", kind: "hours", description: "Naam — Souschef op 28 juli 2026", workedMinutes: 450, rateCents: 4500, amountCents: 33_750 },
  { ...base, id: "night", kind: "surcharge", description: surchargeText({ label: "Nachttoeslag", clientPctBps: 5000 }, "Naam", "28 juli"), workedMinutes: 113, rateCents: 4500, amountCents: 4_238 },
  { ...base, id: "cost", kind: "expense", description: "Parkeren (Naam)", workedMinutes: null, rateCents: null, amountCents: 1_250 },
];
const INVOICE: InvoiceToShow = {
  ...invoiceTotals(LINES),
  number: "2026-0012",
  status: "sent",
  issuedAt: new Date("2026-08-01T09:00:00Z"),
  creditsInvoiceId: null,
  clientReference: "PO-4711",
  billToName: "Hotel Test",
  billToAddress: "Kade 2, Teststad",
  billToKvk: "87654321",
  billToBtw: "NL987654321B01",
  seller: {
    legalName: "Test Koks B.V.", street: "Proefstraat 1", postcode: "1234 AB", city: "Teststad",
    kvk: "12345678", btw: "NL123456789B01", iban: "NL13TEST0123456789", bic: "TESTNL2A", accountName: "Test Koks",
  },
  periodStart: new Date("2026-07-01"),
  periodEnd: new Date("2026-07-31"),
  issueDate: new Date("2026-08-01"),
  dueDate: new Date("2026-08-15"),
};
const space = (text: string) => text.replace(/\u00a0/g, " ");
/** Everything the view says, in one text. */
const words = (view: unknown): string =>
  typeof view === "string" ? space(view) : view && typeof view === "object" ? Object.values(view).map(words).join("\n") : "";

test("everything the law asks and a client needs to pay is on it", () => {
  const view = invoiceView(INVOICE, LINES);
  assert.equal(view.heading, "Factuur 2026-0012");
  const text = words(view);
  for (const detail of [
    // Who sells, who buys.
    "Test Koks B.V.", "Proefstraat 1", "1234 AB Teststad", "KvK-nummer 12345678", "Btw-nummer NL123456789B01",
    "Hotel Test", "Kade 2, Teststad", "KvK-nummer 87654321", "Btw-nummer NL987654321B01",
    // Number and dates.
    "2026-0012", "1 augustus 2026", "15 augustus 2026", "1 juli 2026 – 31 juli 2026", "PO-4711",
    // What, how much, at what price.
    "Naam — Souschef", "28 juli 2026", "7:30", "€ 45,00", "€ 337,50", "Parkeren (Naam)", "€ 12,50",
    // VAT, total, and how to pay.
    "Subtotaal (excl. btw)", "€ 392,38", "Btw 21% over € 392,38", "€ 82,40", "€ 474,78",
    "NL13TEST0123456789", "TESTNL2A", "Test Koks", "factuurnummer 2026-0012",
  ]) {
    assert.ok(text.includes(detail), `${detail} is missing in\n${text}`);
  }
  assert.equal(view.totalCents, 47_478);
});

test("hours times price is the amount on every line that has them", () => {
  const view = invoiceView(INVOICE, LINES);
  const [work, night, cost] = view.lines;
  // The date has its own column, so the text does not say it again.
  assert.equal(work!.what, "Naam — Souschef");
  assert.equal(night!.what, "Nachttoeslag 50% – Naam, 28 juli");
  assert.equal(space(work!.detail), "28 juli 2026 · 7:30 uur × € 45,00");
  assert.equal(space(night!.detail), "28 juli 2026 · 1:53 uur × 50% van € 45,00");
  assert.deepEqual([cost!.hours, cost!.price], ["", ""]);
  for (const line of [work!, night!]) {
    const [hours, minutes] = line.hours.split(":").map(Number);
    const percent = Number(/^(\d+)% van /.exec(line.price)?.[1] ?? 100);
    const rate = Number(space(line.price).replace(/^.*€ /, "").replace(",", "")) * (percent / 100);
    const amount = Number(space(line.amount).replace("€ ", "").replace(",", ""));
    assert.equal(computeChefAmountCents(hours! * 60 + minutes!, rate), amount);
  }
});

test("with two VAT rates each has its own row, and each line says which one it has", () => {
  const lines = [...LINES, { ...LINES[2]!, id: "meal", description: "Maaltijden", amountCents: 1_055, vatRateBps: 900 }];
  const view = invoiceView({ ...INVOICE, ...invoiceTotals(lines) }, lines);
  assert.deepEqual(view.totals.map((row) => [space(row.label), space(row.value)]), [
    ["Subtotaal (excl. btw)", "€ 402,93"],
    ["Btw 21% over € 392,38", "€ 82,40"],
    ["Btw 9% over € 10,55", "€ 0,95"],
  ]);
  assert.deepEqual(view.lines.map((line) => line.vat), ["Btw 21%", "Btw 21%", "Btw 21%", "Btw 9%"]);
  assert.deepEqual(invoiceView(INVOICE, LINES).lines.map((line) => line.vat), ["", "", ""]);
});

test("a line without VAT says why", () => {
  const lines = [{ ...LINES[0]!, vatRateBps: 0, vatNote: "reverse_charged" as const }];
  const text = words(invoiceView({ ...INVOICE, ...invoiceTotals(lines) }, lines));
  assert.match(text, /btw verlegd/i);
});

test("an issued invoice keeps the amounts it was sent with, also when they are a cent apart from its lines", () => {
  const view = invoiceView({ ...INVOICE, vatCents: 8241, totalCents: 47_479 }, LINES);
  assert.deepEqual(view.totals.map((row) => [row.label, space(row.value)]), [["Subtotaal (excl. btw)", "€ 392,38"], ["Btw", "€ 82,41"]]);
  assert.equal(space(view.total.value), "€ 474,79");
});

test("a draft has no number and no dates, and adds up its lines as they are now", () => {
  const view = invoiceView({ ...INVOICE, number: "concept-1234", status: "draft", issuedAt: null, totalCents: 0 }, LINES);
  assert.deepEqual([view.heading, view.isDraft, view.totalCents], ["Concept", true, 47_478]);
  assert.doesNotMatch(words(view), /concept-1234|augustus/);
  assert.match(words(view), /het factuurnummer/);
});

test("a credit invoice names the invoice it takes back, and asks for no payment", () => {
  const lines = LINES.map((line) => ({ ...line, amountCents: -line.amountCents }));
  const view = invoiceView(
    { ...INVOICE, ...invoiceTotals(lines), number: "2026-0013", status: "credit", creditsInvoiceId: "x" },
    lines,
    { number: "2026-0012", issueDate: INVOICE.issueDate },
  );
  assert.equal(view.heading, "Creditfactuur 2026-0013");
  assert.ok(view.facts.some((fact) => fact.value === "2026-0012 van 1 augustus 2026"));
  assert.ok(!view.facts.some((fact) => fact.label === "Vervaldatum"));
  assert.deepEqual(view.payment, []);
  assert.match(view.note, /trekken we af/);
  assert.equal(space(view.total.value), "€ -474,78");
});

test("an invoice from before our details were kept on it shows the rest", () => {
  const view = invoiceView({ ...INVOICE, seller: null, issuedAt: null }, LINES);
  assert.equal(view.seller, null);
  assert.deepEqual(view.payment.map((fact) => fact.label), ["Te voldoen vóór", "Onder vermelding van"]);
});
