/** What the working time law says about one more shift. The dates are in 2027; 1 March is a Monday. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { workingTimeFindings, type Slot } from "@/lib/domain/working-time";
import { parseDutchDateTime } from "@/lib/dutch-time";

/** "03-01 10:00-18:00", Dutch clock. An end before the start is the next day. */
function slot(text: string): Slot {
  const [, day, from, to] = text.match(/^(\d\d-\d\d) (\d\d:\d\d)-(\d\d:\d\d)$/)!;
  const startsAt = parseDutchDateTime(`2027-${day}T${from}`)!;
  let endsAt = parseDutchDateTime(`2027-${day}T${to}`)!;
  if (endsAt <= startsAt) {
    const next = new Date(Date.UTC(2027, Number(day!.slice(0, 2)) - 1, Number(day!.slice(3)) + 1));
    endsAt = parseDutchDateTime(`${next.toISOString().slice(0, 10)}T${to}`)!;
  }
  return { startsAt, endsAt };
}
const look = (others: string[], added: string) => workingTimeFindings(others.map(slot), slot(added));
/** The kinds that are found; "!" is over a hard limit of the law. */
const kinds = (others: string[], added: string) =>
  look(others, added).map((f) => f.kind + (f.overLimit ? "!" : ""));

const days = (from: number, to: number, hours: string) =>
  Array.from({ length: to - from + 1 }, (_, i) => `03-${String(from + i).padStart(2, "0")} ${hours}`);

const TABLE: [string, others: string[], added: string, expected: string[]][] = [
  ["one shift alone", [], "03-01 10:00-18:00", []],
  ["11 hours of rest", ["03-01 10:00-23:00"], "03-02 10:00-18:00", []],
  ["10 hours and 59 minutes of rest", ["03-01 14:00-23:01"], "03-02 10:00-18:00", ["rest"]],
  ["8 hours of rest", ["03-01 15:00-23:00"], "03-02 07:00-12:00", ["rest"]],
  ["less than 8 hours of rest", ["03-01 15:00-23:00"], "03-02 06:30-12:00", ["rest!"]],
  ["01:00 to 10:00 is 9 hours", ["03-01 17:00-01:00"], "03-02 10:00-15:00", ["rest"]],
  ["the new shift comes before the other", ["03-02 07:00-15:00"], "03-01 14:00-22:00", ["rest"]],
  [
    "a second short rest five days later",
    ["03-01 14:00-23:00", "03-02 08:00-15:00", "03-06 14:00-23:00"],
    "03-07 08:00-15:00",
    ["rest!"],
  ],
  [
    "a second short rest seven days later",
    ["03-01 14:00-23:00", "03-02 08:00-15:00", "03-08 14:00-23:00"],
    "03-09 08:00-15:00",
    ["rest"],
  ],
  [
    "a short rest between two other shifts is not about the new one",
    ["03-01 14:00-23:00", "03-02 08:00-15:00"],
    "03-04 10:00-18:00",
    [],
  ],
  ["lunch and dinner on one day, with a night of 11 hours", ["03-01 10:00-15:00"], "03-01 17:00-23:00", []],
  ["lunch and dinner with a night of 9 hours left", ["03-01 09:00-14:00"], "03-01 18:00-23:59", ["rest"]],
  ["a third shift in the short night after two", ["03-01 22:00-06:00", "03-02 13:00-20:00"], "03-03 03:00-08:00", ["rest!"]],
  ["9 hours of rest after a day of 15 hours", ["03-01 10:00-01:00"], "03-02 10:00-18:00", ["rest"]],
  ["a day of 15 hours, 10 hours before another shift", ["03-02 09:00-17:00"], "03-01 08:00-23:00", ["rest", "long_day!"]],
  ["11 hours of rest after a day of 15 hours", ["03-01 08:00-23:00"], "03-02 10:00-18:00", []],
  ["08:00 to 21:00 is 12:15 of work", [], "03-01 08:00-21:00", ["long_day!"]],
  ["08:00 to 20:30 is 11:45 of work", [], "03-01 08:00-20:30", []],
  ["exactly 12 hours of work", [], "03-01 08:00-20:45", []],
  ["two shifts on one day, 12:30 of work", ["03-01 08:00-14:00"], "03-01 15:30-22:00", ["rest", "long_day!"]],
  ["exactly 60 hours in a week", days(1, 4, "08:00-20:45"), "03-05 08:00-20:45", []],
  ["60 hours and a half in a week", days(1, 5, "08:00-20:45"), "03-07 10:00-10:30", ["long_week!"]],
  ["a night from Sunday to Monday counts for the week it starts", days(1, 5, "09:00-20:00"), "03-08 00:30-08:00", []],
  ["a night that starts on Sunday evening does count", days(1, 5, "09:00-20:00"), "03-07 23:00-08:30", ["long_week!"]],
  ["seven days in a row", days(1, 6, "10:00-16:00"), "03-07 10:00-16:00", ["weekly_rest"]],
  ["six days in a row", days(1, 5, "10:00-16:00"), "03-06 10:00-16:00", []],
  // The clock goes forward in the night to 28 March and back in the night to 31 October.
  ["23:00 to 10:00 is 10 hours when the clock goes forward", ["03-27 15:00-23:00"], "03-28 10:00-15:00", ["rest"]],
  ["22:00 to 08:00 is 11 hours when the clock goes back", ["10-30 14:00-22:00"], "10-31 08:00-13:00", []],
  ["19:00 to 07:00 is 12:15 of work when the clock goes back", [], "10-30 19:00-07:00", ["long_day!"]],
  ["19:00 to 08:30 is 11:45 of work when the clock goes forward", [], "03-27 19:00-08:30", []],
];

for (const [name, others, added, expected] of TABLE) {
  test(name, () => assert.deepEqual(kinds(others, added), expected));
}

test("the order in which the other shifts come does not matter", () => {
  const others = days(1, 6, "10:00-16:00");
  assert.deepEqual(kinds([...others].reverse(), "03-07 10:00-16:00"), kinds(others, "03-07 10:00-16:00"));
});

test("the office reads what is wrong, what is allowed and what it can do", () => {
  const [rest] = look(["03-01 15:00-23:00"], "03-02 06:30-12:00");
  assert.equal(
    rest!.label,
    "heeft maar 7 uur en 30 min rust in de 24 uur vanaf ma 1 mrt, 15:00, minstens 8 is nodig " +
      "(volgens dit systeem): schuif een tijd of kies een andere chef",
  );
  const [long] = look([], "03-01 08:00-21:00");
  assert.match(long!.label, /12 uur en 15 min op één werkdag, hoogstens 12 mag \(volgens dit systeem\): kort de dienst in/);
  const all = [
    ...look(days(1, 5, "09:00-19:45"), "03-06 09:00-20:30"),
    ...look(days(1, 6, "10:00-16:00"), "03-07 10:00-16:00"),
  ];
  assert.equal(all.length, 2);
  for (const f of all) assert.match(f.label, /volgens dit systeem\): .*andere chef$/);
});
