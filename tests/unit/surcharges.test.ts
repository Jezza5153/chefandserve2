/** What a surcharge is worth: whole minutes first, and never more of them than were paid. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseDutchDateTime } from "@/lib/dutch-time";
import { berekenToeslagen, nlFeestdagen, percentTekst, type ToeslagRegel } from "@/lib/surcharges";

const rule = (code: string, from: number, to: number, v: Partial<ToeslagRegel> = {}): ToeslagRegel => ({
  id: code,
  code,
  label: code,
  kind: "time_window",
  startMinuteOfDay: from,
  endMinuteOfDay: to,
  weekdays: null,
  leadTimeHours: null,
  clientPctBps: 5000,
  chefPctBps: 5000,
  priority: 1,
  ...v,
});
const night = rule("night", 0, 360);

/** Minutes, cents for the client and cents for the chef, per rule. */
function worth(from: string, to: string, breakMinutes: number, rules: ToeslagRegel[], leadTimeHours: number | null = null) {
  const at = (moment: string) => parseDutchDateTime(...(moment.split(" ") as [string, string]))!;
  const found = berekenToeslagen({
    van: at(from),
    tot: at(to),
    pauzeMinuten: breakMinutes,
    baseClientRateCents: 4500,
    baseChefRateCents: 2800,
    leadTimeHours,
    regels: rules,
  });
  return Object.fromEntries(found.map((f) => [f.code, [f.minuten, f.clientAmountCents, f.chefAmountCents]]));
}

test("the price is that of the whole minutes that are stored", () => {
  // Two of the eight hours are at night. Less their part of the break: 112.5, so 113 minutes.
  assert.deepEqual(worth("2026-07-28 18:00", "2026-07-29 02:00", 30, [night]), { night: [113, 4238, 2637] });
  assert.deepEqual(worth("2026-07-28 18:00", "2026-07-29 02:00", 0, [night]), { night: [120, 4500, 2800] });
});

test("two rules together never hold more minutes than were paid", () => {
  // Both halves come to 224.5 minutes of 449 paid. Rounded each by itself that would be 450.
  const early = rule("early", 0, 1080);
  const late = rule("late", 1080, 1440);
  const found = worth("2026-07-28 14:00", "2026-07-28 22:00", 31, [early, late]);
  assert.deepEqual(found, { early: [225, 8438, 5250], late: [224, 8400, 5227] });
});

test("a break as long as the shift leaves nothing to add", () => {
  assert.deepEqual(worth("2026-07-28 00:00", "2026-07-28 01:00", 60, [night]), {});
  assert.deepEqual(worth("2026-07-28 00:00", "2026-07-28 01:00", 90, [night]), {});
});

test("in the nights the clock changes, the hours really worked count, less the break", () => {
  // From 22:00 to 08:00 is nine hours in March and eleven in October; five and seven of them at night.
  assert.deepEqual(worth("2027-03-27 22:00", "2027-03-28 08:00", 54, [night]), { night: [270, 10125, 6300] });
  assert.deepEqual(worth("2027-10-30 22:00", "2027-10-31 08:00", 66, [night]), { night: [378, 14175, 8820] });
});

test("short notice is less than the hours in the rule, to the minute", () => {
  const rush = rule("rush", 0, 0, { kind: "spoed", startMinuteOfDay: null, endMinuteOfDay: null, leadTimeHours: 24 });
  const booked = (hoursBefore: number | null) => Object.keys(worth("2026-07-28 10:00", "2026-07-28 18:00", 0, [rush], hoursBefore));
  assert.deepEqual([23.6, 24, null].map(booked), [["rush"], [], []]);
});

test("without a rule, or with a rule of nothing, there is no surcharge", () => {
  assert.deepEqual(worth("2026-07-28 18:00", "2026-07-29 02:00", 30, []), {});
  assert.deepEqual(worth("2026-07-28 18:00", "2026-07-29 02:00", 30, [rule("free", 0, 360, { clientPctBps: 0, chefPctBps: 0 })]), {});
});

test("a window over midnight counts on both sides of it, and a few minutes are worth a few cents", () => {
  const late = rule("late", 1320, 360);
  assert.deepEqual(worth("2026-07-28 21:00", "2026-07-29 07:00", 0, [late]), { late: [480, 18_000, 11_200] });
  assert.deepEqual(worth("2026-07-28 23:57", "2026-07-29 00:04", 0, [late]), { late: [7, 263, 163] });
});

test("one rule counts per minute: the highest priority, and the first in the list when they are equal", () => {
  const sunday = (priority: number) =>
    rule("sunday", 0, 0, { kind: "weekday", weekdays: [7], startMinuteOfDay: null, endMinuteOfDay: null, clientPctBps: 10_000, chefPctBps: 10_000, priority });
  // Saturday 22:00 to Sunday 08:00: six hours at night, two more on Sunday.
  const shift = ["2026-08-01 22:00", "2026-08-02 08:00", 0] as const;
  assert.deepEqual(worth(...shift, [night, sunday(2)]), { sunday: [480, 36_000, 22_400] });
  assert.deepEqual(worth(...shift, [night, sunday(1)]), { night: [360, 13_500, 8400], sunday: [120, 9000, 5600] });
});

test("the public holidays are the ones the office page names", () => {
  assert.deepEqual([...nlFeestdagen(2027)].sort(), [
    "2027-01-01", "2027-03-29", "2027-04-27", "2027-05-06", "2027-05-17", "2027-12-25", "2027-12-26",
  ]);
  // King's day moves to Saturday when the 27th is a Sunday.
  assert.ok(nlFeestdagen(2025).has("2025-04-26") && !nlFeestdagen(2025).has("2025-04-27"));
});

test("a percentage is shown as it was typed", () => {
  assert.deepEqual([5000, 1250, 1225, 0].map(percentTekst), ["50%", "12,5%", "12,25%", "0%"]);
});
