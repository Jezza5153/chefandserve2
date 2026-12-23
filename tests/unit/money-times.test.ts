/** Money that depends on the clock: surcharges, days overdue and the bank file, in Dutch time. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { dagenTeLaat } from "@/lib/domain/invoice-aging";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { bouwSepaBestand, isGeldigIban } from "@/lib/sepa";
import { berekenToeslagen, type ToeslagRegel } from "@/lib/surcharges";

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;

const rule = (v: Partial<ToeslagRegel>): ToeslagRegel => ({
  id: v.code ?? "nacht",
  code: "nacht",
  label: "Nacht",
  kind: "time_window",
  startMinuteOfDay: null,
  endMinuteOfDay: null,
  weekdays: null,
  leadTimeHours: null,
  clientPctBps: 2500,
  chefPctBps: 2500,
  priority: 1,
  ...v,
});
const night = rule({ startMinuteOfDay: 0, endMinuteOfDay: 6 * 60 });
const evening = rule({ code: "avond", startMinuteOfDay: 20 * 60, endMinuteOfDay: 24 * 60 });
const sunday = rule({ code: "zondag", kind: "weekday", weekdays: [7], priority: 2 });
const holiday = rule({ code: "feestdag", kind: "holiday", priority: 3 });

/** Hours per rule, and what the client pays on top of 50 euro an hour. */
function surcharges(from: [string, string], to: [string, string], rules: ToeslagRegel[]) {
  const found = berekenToeslagen({
    van: dutch(...from),
    tot: dutch(...to),
    pauzeMinuten: 0,
    baseClientRateCents: 5000,
    baseChefRateCents: 3000,
    leadTimeHours: null,
    regels: rules,
  });
  return Object.fromEntries(found.map((f) => [f.code, [f.minuten / 60, f.clientAmountCents]]));
}

test("night hours are the hours on the Dutch clock, also in the nights it changes", () => {
  assert.deepEqual(surcharges(["2027-06-12", "22:00"], ["2027-06-13", "08:00"], [night]), { nacht: [6, 7500] });
  // From 00:00 to 06:00 is five hours of work when the clock goes forward, and seven when it goes back.
  assert.deepEqual(surcharges(["2027-03-27", "22:00"], ["2027-03-28", "08:00"], [night]), { nacht: [5, 6250] });
  assert.deepEqual(surcharges(["2027-10-30", "22:00"], ["2027-10-31", "08:00"], [night]), { nacht: [7, 8750] });
  // A shift that starts after the change.
  assert.deepEqual(surcharges(["2027-10-31", "05:00"], ["2027-10-31", "09:00"], [night]), { nacht: [1, 1250] });
  assert.deepEqual(surcharges(["2027-03-28", "05:00"], ["2027-03-28", "09:00"], [night]), { nacht: [1, 1250] });
});

test("an evening on the day the clock changes starts at eight, not at seven or nine", () => {
  for (const day of ["2027-03-28", "2027-10-31", "2027-06-13", "2027-01-17"]) {
    assert.deepEqual(surcharges([day, "17:00"], [day, "23:00"], [evening]), { avond: [3, 3750] }, day);
  }
});

test("Sunday and a holiday start at Dutch midnight, in the middle of a shift", () => {
  const rules = [evening, night, sunday, holiday];
  assert.deepEqual(surcharges(["2027-06-12", "18:00"], ["2027-06-13", "02:00"], rules), {
    avond: [4, 5000],
    zondag: [2, 2500],
  });
  assert.deepEqual(surcharges(["2027-03-27", "22:00"], ["2027-03-29", "02:00"], rules), {
    avond: [2, 2500],
    zondag: [23, 28_750],
    feestdag: [2, 2500], // Easter Monday
  });
  assert.deepEqual(surcharges(["2026-12-31", "20:00"], ["2027-01-01", "04:00"], rules), {
    avond: [4, 5000],
    feestdag: [4, 5000],
  });
});

test("an invoice is a day overdue from Dutch midnight on, and not an hour earlier", () => {
  const due = new Date("2027-06-30");
  assert.equal(dagenTeLaat(due, dutch("2027-06-30", "23:30")), 0);
  assert.equal(dagenTeLaat(due, dutch("2027-07-01", "00:30")), 1);
  assert.equal(dagenTeLaat("2027-03-01", dutch("2027-04-01", "00:15")), 31);
  assert.equal(dagenTeLaat("2027-07-02", dutch("2027-07-01", "00:30")), -1);
});

test("the bank file says when it was made in Dutch time", () => {
  const file = bouwSepaBestand({
    berichtId: "BET-2027-0001",
    opdrachtgeverNaam: "Chef & Serve",
    opdrachtgeverIban: "NL91ABNA0417164300",
    uitvoerDatum: "2027-01-01",
    aangemaaktOp: new Date("2026-12-31T23:30:15.500Z"),
    betalingen: [{ id: "a", naam: "Chef", iban: "NL91ABNA0417164300", bedragCents: 100, omschrijving: "December" }],
  });
  assert.ok(file.ok);
  assert.match(file.xml, /<CreDtTm>2027-01-01T00:30:15<\/CreDtTm>/);
  assert.match(file.xml, /<ReqdExctnDt>2027-01-01<\/ReqdExctnDt>/);
});

test("an account number has the length of its country, not only the right check digits", () => {
  for (const iban of ["NL91 ABNA 0417 1643 00", "de89370400440532013000", "BE68539007547034"]) assert.equal(isGeldigIban(iban), true, iban);
  // One digit short and one digit long, both with check digits that are right.
  for (const iban of ["NL26TEST012345678", "NL29TEST01234567890", "NL92ABNA0417164300"]) assert.equal(isGeldigIban(iban), false, iban);
});
