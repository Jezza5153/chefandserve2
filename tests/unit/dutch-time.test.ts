/** The clock of the Netherlands, on a server in UTC and in a browser anywhere. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  addDaysToKey,
  amsterdamDayKey,
  amsterdamMidnightUtc,
  dutchInputValue,
  formatDutchDateTime,
  formatDutchDay,
  formatDutchRange,
  formatDutchTime,
  getAmsterdamWeekRange,
  getDutchDayRange,
  getDutchMonthRange,
  getDutchYearRange,
  isoWeekOfKey,
  parseDutchDateTime,
  shiftMonthKey,
} from "@/lib/dutch-time";

const at = (date: string, time?: string) => parseDutchDateTime(date, time)?.toISOString() ?? null;
const hours = (p: { startUtc: Date; endUtc: Date }) => (p.endUtc.getTime() - p.startUtc.getTime()) / 3600_000;

afterEach(() => {
  process.env.TZ = "UTC";
});

/** Run the same check on a server in UTC and on devices in other zones. */
function everywhere(check: () => void) {
  for (const [zone, offset] of [["UTC", 0], ["America/New_York", 300], ["Asia/Tokyo", -540]] as const) {
    process.env.TZ = zone;
    assert.equal(new Date("2027-01-15T12:00:00Z").getTimezoneOffset(), offset, `zone ${zone} is in use`);
    check();
  }
}

test("a typed time is Dutch time, in summer and in winter", () => {
  everywhere(() => {
    assert.equal(at("2027-06-15", "18:00"), "2027-06-15T16:00:00.000Z");
    assert.equal(at("2027-01-15", "18:00"), "2027-01-15T17:00:00.000Z");
    assert.equal(at("2027-06-15T18:00"), "2027-06-15T16:00:00.000Z");
    assert.equal(at("2027-06-15T18:00:30"), "2027-06-15T16:00:30.000Z");
    assert.equal(at("2027-01-01", "00:00"), "2026-12-31T23:00:00.000Z");
  });
});

test("the night the clock goes forward: a skipped time moves forward", () => {
  everywhere(() => {
    assert.equal(at("2027-03-28", "01:59"), "2027-03-28T00:59:00.000Z");
    assert.equal(at("2027-03-28", "02:30"), "2027-03-28T01:30:00.000Z");
    assert.equal(formatDutchTime(parseDutchDateTime("2027-03-28", "02:30")!), "03:30");
    assert.equal(at("2027-03-28", "03:00"), "2027-03-28T01:00:00.000Z");
    assert.equal(at("2027-03-28", "23:00"), "2027-03-28T21:00:00.000Z");
    assert.equal(at("2027-03-29", "00:30"), "2027-03-28T22:30:00.000Z");
  });
});

test("the night the clock goes back: a time that comes twice is the first one", () => {
  everywhere(() => {
    assert.equal(at("2027-10-31", "01:59"), "2027-10-30T23:59:00.000Z");
    assert.equal(at("2027-10-31", "02:30"), "2027-10-31T00:30:00.000Z");
    assert.equal(at("2027-10-31", "03:00"), "2027-10-31T02:00:00.000Z");
    assert.equal(at("2027-10-30", "23:00"), "2027-10-30T21:00:00.000Z");
    assert.equal(at("2027-11-01", "00:30"), "2027-10-31T23:30:00.000Z");
  });
});

test("what is typed comes back in the same field, every hour of a year", () => {
  for (let ms = Date.UTC(2027, 0, 1, 0, 15); ms < Date.UTC(2028, 0, 1); ms += 3600_000) {
    const field = dutchInputValue(new Date(ms));
    const back = parseDutchDateTime(field)!;
    assert.equal(dutchInputValue(back), field);
    // Only the second of the two hours that read the same lands on the first.
    if (field.startsWith("2027-10-31T02")) assert.equal(back.toISOString(), "2027-10-31T00:15:00.000Z");
    else assert.equal(back.getTime(), ms);
  }
});

test("what is no date or time is refused", () => {
  for (const wrong of ["", "morgen", "2027-06-15", "2027-02-30T10:00", "2027-13-01T10:00", "2027-06-15T24:00", "2027-06-15T10:61", "2027-06-15T18:00Z"]) {
    assert.equal(at(wrong), null, wrong);
  }
  assert.equal(at("2027-06-15", ""), null);
  assert.equal(at("", "10:00"), null);
});

test("a moment reads as the Dutch day and time", () => {
  everywhere(() => {
    const evening = "2027-06-15T22:30:00Z"; // half past midnight on the 16th
    assert.equal(amsterdamDayKey(evening), "2027-06-16");
    assert.equal(formatDutchTime(evening), "00:30");
    assert.equal(formatDutchDay(evening), "wo 16 jun");
    assert.equal(formatDutchDay(evening, { day: "numeric", month: "long", year: "numeric" }), "16 juni 2027");
    assert.equal(formatDutchDateTime(evening), "wo 16 jun, 00:30");
    assert.equal(formatDutchDay("2027-06-16"), "wo 16 jun");
    assert.equal(formatDutchDay("2027-01-01", { day: "numeric", month: "long" }, "en-GB"), "1 January");
  });
});

test("a shift past midnight reads as one evening; longer than a day shows both days", () => {
  const start = parseDutchDateTime("2027-06-12", "17:00")!;
  assert.equal(formatDutchRange(start, parseDutchDateTime("2027-06-13", "01:00")!), "za 12 jun · 17:00–01:00");
  assert.equal(formatDutchRange(start, parseDutchDateTime("2027-06-14", "17:00")!), "za 12 jun, 17:00 – ma 14 jun, 17:00");
});

test("a day is 23 or 25 hours long when the clock changes", () => {
  everywhere(() => {
    assert.equal(hours(getDutchDayRange("2027-03-28")), 23);
    assert.equal(hours(getDutchDayRange("2027-10-31")), 25);
    assert.equal(hours(getDutchDayRange("2027-06-15")), 24);
    assert.equal(hours(getAmsterdamWeekRange("2027-03-28")), 7 * 24 - 1);
    assert.equal(hours(getDutchMonthRange("2027-10-05")), 31 * 24 + 1);
    assert.equal(amsterdamMidnightUtc("2027-03-28").toISOString(), "2027-03-27T23:00:00.000Z");
    assert.equal(amsterdamMidnightUtc("2027-03-29").toISOString(), "2027-03-28T22:00:00.000Z");
  });
});

test("just after midnight on 1 January everything starts anew, except the week", () => {
  everywhere(() => {
    const newYear = new Date("2026-12-31T23:05:00Z"); // 00:05 in the Netherlands
    assert.equal(getDutchDayRange(newYear).startKey, "2027-01-01");
    const month = getDutchMonthRange(newYear);
    assert.deepEqual([month.startKey, month.endKey], ["2027-01-01", "2027-01-31"]);
    const year = getDutchYearRange(newYear);
    assert.deepEqual([year.startKey, year.endKey], ["2027-01-01", "2027-12-31"]);
    assert.equal(year.startUtc.toISOString(), "2026-12-31T23:00:00.000Z");
    const week = getAmsterdamWeekRange(newYear);
    assert.deepEqual([week.startKey, week.endKey], ["2026-12-28", "2027-01-03"]);
    assert.equal(getDutchYearRange(new Date("2026-12-31T22:55:00Z")).startKey, "2026-01-01");
  });
});

test("week numbers and months over the turn of the year", () => {
  assert.equal(isoWeekOfKey("2026-12-31"), 53);
  assert.equal(isoWeekOfKey("2027-01-03"), 53);
  assert.equal(isoWeekOfKey("2027-01-04"), 1);
  assert.equal(isoWeekOfKey("2024-12-30"), 1);
  assert.equal(shiftMonthKey("2027-01", -1), "2026-12-01");
  assert.equal(shiftMonthKey("2026-11", 14), "2028-01-01");
  assert.equal(addDaysToKey("2027-03-01", -1), "2027-02-28");
  assert.equal(addDaysToKey("2026-12-31", 1), "2027-01-01");
});
