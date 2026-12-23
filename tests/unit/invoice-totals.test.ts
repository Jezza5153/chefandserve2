/** What an invoice adds up to, worked out by hand in the comments. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { invoiceTotals, totalsForRow, type InvoiceAmount } from "@/lib/invoice-totals";

const line = (amountCents: number, vatRateBps = 2100, vatNote: InvoiceAmount["vatNote"] = null) => ({ amountCents, vatRateBps, vatNote });
const reversed = (lines: InvoiceAmount[]) => lines.map((l) => ({ ...l, amountCents: -l.amountCents }));

test("VAT is worked out once per rate, not per line", () => {
  // Ten shifts of 6:40 at 33.80 are 225.33 each: 2,253.30. 21% of that is 473.193. Per line it would be 473.20.
  const { perRate, ...totals } = invoiceTotals(Array.from({ length: 10 }, () => line(22_533)));
  assert.deepEqual(totals, { subtotalCents: 225_330, vatCents: 47_319, totalCents: 272_649 });
  assert.deepEqual(perRate, [{ vatRateBps: 2100, vatNote: null, baseCents: 225_330, vatCents: 47_319 }]);
});

test("every rate has its own line, and the two reasons for no VAT stay apart", () => {
  const totals = invoiceTotals([
    line(5_000, 0, "exempt"), line(1_055, 900), line(10_000), line(2_000, 0, "reverse_charged"), line(-1_000), line(1_000, 900),
  ]);
  assert.deepEqual(totals.perRate, [
    { vatRateBps: 2100, vatNote: null, baseCents: 9_000, vatCents: 1_890 },
    // 9% of 20.55 is 1.8495.
    { vatRateBps: 900, vatNote: null, baseCents: 2_055, vatCents: 185 },
    { vatRateBps: 0, vatNote: "exempt", baseCents: 5_000, vatCents: 0 },
    { vatRateBps: 0, vatNote: "reverse_charged", baseCents: 2_000, vatCents: 0 },
  ]);
  assert.deepEqual([totals.subtotalCents, totals.vatCents, totals.totalCents], [18_055, 2_075, 20_130]);
});

test("taking everything back is the exact mirror, also when half a cent is rounded", () => {
  // 21% of 22.50 is 4.725, 9% of 0.50 is 0.045.
  for (const lines of [[line(2_250)], [line(50, 900), line(2_250)], Array.from({ length: 7 }, () => line(22_533))]) {
    const [charged, credited] = [invoiceTotals(lines), invoiceTotals(reversed(lines))];
    assert.equal(credited.vatCents, -charged.vatCents);
    assert.equal(credited.totalCents, -charged.totalCents);
  }
  assert.equal(invoiceTotals([line(2_250)]).vatCents, 473);
});

test("nothing to bill is zero, and never minus zero", () => {
  assert.deepEqual(invoiceTotals([]), { subtotalCents: 0, vatCents: 0, totalCents: 0, perRate: [] });
  assert.ok(Object.is(invoiceTotals([line(-2)]).vatCents, 0));
  assert.deepEqual(totalsForRow([]), { subtotalCents: 0, vatCents: 0, totalCents: 0, vatRateBps: 2100 });
});

test("the row of an invoice names the rate with the most money", () => {
  assert.equal(totalsForRow([line(1_000), line(5_000, 900), line(1_000)]).vatRateBps, 900);
  assert.equal(totalsForRow([line(-6_000), line(5_000, 900)]).vatRateBps, 2100);
});
