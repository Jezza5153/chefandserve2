/** On which days the bank moves money. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { isBankDay, nextBankDay } from "@/lib/bank-days";
import { addDaysToKey, weekdayOfKey } from "@/lib/dutch-time";

/** The working days of a year on which the bank is closed, by the calendar of the European payment system. */
const CLOSED: Record<string, string[]> = {
  2026: ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-12-25"],
  2027: ["2027-01-01", "2027-03-26", "2027-03-29"],
  2028: ["2028-04-14", "2028-04-17", "2028-05-01", "2028-12-25", "2028-12-26"],
};

test("the bank works on every weekday, except on its own closing days", () => {
  for (const [year, closed] of Object.entries(CLOSED)) {
    const found: string[] = [];
    for (let day = `${year}-01-01`; day.startsWith(year); day = addDaysToKey(day, 1)) {
      const weekend = [0, 6].includes(weekdayOfKey(day));
      if (weekend) assert.equal(isBankDay(day), false, day);
      else if (!isBankDay(day)) found.push(day);
    }
    assert.deepEqual(found, closed, year);
  }
});

test("a Dutch holiday is not always a closing day of the bank", () => {
  // King's Day, Ascension Day, Whit Monday and Liberation Day.
  for (const day of ["2026-04-27", "2026-05-14", "2026-05-25", "2026-05-05"]) assert.equal(isBankDay(day), true, day);
});

test("the next day the bank works steps over Easter, Christmas and New Year", () => {
  const next: Record<string, string> = {
    "2026-12-22": "2026-12-22",
    "2026-12-25": "2026-12-28",
    "2026-12-26": "2026-12-28",
    "2027-01-01": "2027-01-04",
    "2027-03-26": "2027-03-30",
    "2028-12-23": "2028-12-27",
    "2027-12-31": "2027-12-31",
  };
  for (const [day, expected] of Object.entries(next)) assert.equal(nextBankDay(day), expected, day);
});
