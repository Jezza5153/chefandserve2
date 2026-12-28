/** What counts in days is counted in Dutch days, whatever the clock of the machine says. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChefMetricsDaily, ClientMetricsDaily } from "@/lib/db/schema";
import { buildChefTrends } from "@/lib/domain/chef-trends";
import { buildClientTrends } from "@/lib/domain/client-history";
import { nextOccurrence, wholeYearsSince } from "@/lib/domain/people-moments";
import { getOnboardingReadiness } from "@/lib/domain/profile-completeness";
import { computeRosterDayAxis, dagdeelOf, detectOverlaps } from "@/lib/domain/roster-intel";
import {
  amsterdamCalendarDayUTC,
  daysBetweenKeys,
  getDutchPeriod,
  parseDutchDateTime,
  skippedTimeMessage,
} from "@/lib/dutch-time";
import type { FieldDTO } from "@/lib/forms/types";
import { validateField } from "@/lib/forms/validation";
import { formatIsoDate, previewDates } from "@/lib/shift-template-format";

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
/** Just after midnight on Friday 2 July 2027, when it is still 1 July in UTC. */
const FRIDAY_NIGHT = dutch("2027-07-02", "00:30");

test("a time the clock skips is refused with what to type instead", () => {
  const sentence = /^02:30 bestaat niet op 28 maart: .* Kies een tijd vóór 02:00 of vanaf 03:00\.$/;
  assert.match(skippedTimeMessage("2027-03-28", "02:30")!, sentence);
  assert.match(skippedTimeMessage("2027-03-28T02:30")!, sentence);
  for (const [day, time] of [
    ["2027-03-28", "01:59"],
    ["2027-03-28", "03:00"],
    ["2027-03-27", "02:30"],
    ["2027-10-31", "02:30"], // comes twice, so it exists
    ["2027-02-30", "10:00"], // no date at all, which is for the form itself to say
    ["", ""],
  ] as const) {
    assert.equal(skippedTimeMessage(day, time), null, `${day} ${time}`);
  }
});

test("a period runs through its last day, also when a day is 23 or 25 hours long", () => {
  const hours = (from: string, to: string) => {
    const period = getDutchPeriod(from, to);
    return (period.endUtc.getTime() - period.startUtc.getTime()) / 3_600_000;
  };
  assert.deepEqual([hours("2027-06-05", "2027-06-05"), hours("2027-06-01", "2027-06-30")], [24, 720]);
  assert.deepEqual([hours("2027-03-28", "2027-03-28"), hours("2027-10-01", "2027-10-31")], [23, 745]);
  assert.equal(daysBetweenKeys("2027-03-27", "2027-03-29"), 2);
  assert.equal(daysBetweenKeys("2027-01-01", "2026-12-31"), -1);
  assert.equal(amsterdamCalendarDayUTC(FRIDAY_NIGHT).toISOString(), "2027-07-02T00:00:00.000Z");
});

test("the dates a template will make start with today in the Netherlands", () => {
  assert.deepEqual(previewDates(5, 14, new Set(["2027-07-09"]), FRIDAY_NIGHT), ["2027-07-02", "2027-07-16"]);
  assert.deepEqual(previewDates(4, 6, new Set(), FRIDAY_NIGHT), ["2027-07-08"], "Thursday is over");
  // Over the night the clock changes, and over New Year.
  assert.deepEqual(previewDates(0, 14, new Set(), dutch("2027-03-21", "23:30")), ["2027-03-21", "2027-03-28", "2027-04-04"]);
  assert.deepEqual(previewDates(5, 7, new Set(), dutch("2026-12-31", "23:30")), ["2027-01-01"]);
  assert.equal(formatIsoDate("2027-07-02"), "vrijdag 2 juli");
});

const dateField = (validation: FieldDTO["validation"]) => ({ type: "date", required: true, validation }) as FieldDTO;

test("today can be filled in on a form from Dutch midnight on", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FRIDAY_NIGHT });
  const past = dateField({ notFuture: true });
  const future = dateField({ notPast: true });
  assert.deepEqual([validateField(past, "2027-07-02"), validateField(future, "2027-07-02")], [null, null]);
  assert.match(validateField(past, "2027-07-03")!, /niet in de toekomst/);
  assert.match(validateField(future, "2027-07-01")!, /niet in het verleden/);
  assert.equal(validateField(past, "2027-02-30"), "Ongeldige datum.");
});

test("an identity document is valid through the day that is printed on it", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: dutch("2027-07-02", "23:30") });
  const of = (idExpiresAt: string) => {
    const { idExpired, idExpiringSoon } = getOnboardingReadiness({ idExpiresAt });
    return idExpired ? "expired" : idExpiringSoon ? "soon" : "fine";
  };
  assert.deepEqual(["2027-07-01", "2027-07-02", "2027-08-31", "2027-09-01"].map(of), ["expired", "soon", "soon", "fine"]);
});

test("a chef's last working day and the length of the history are counted in Dutch days", () => {
  const worked = [{ snapshotDate: "2027-06-18", completedShifts: 1, hoursWorkedMinutes: 480 }] as ChefMetricsDaily[];
  const chef = buildChefTrends(worked, FRIDAY_NIGHT);
  assert.deepEqual([chef.daysSinceLastWorked, chef.hasEnoughHistory], [14, true]);
  assert.equal(buildChefTrends(worked, dutch("2027-07-01", "23:30")).hasEnoughHistory, false);
  const client = [{ snapshotDate: "2027-06-18" }] as ClientMetricsDaily[];
  assert.equal(buildClientTrends(client, FRIDAY_NIGHT).hasEnoughHistory, true);
});

test("the next birthday and the years with us, around New Year and in a leap year", () => {
  assert.deepEqual(nextOccurrence("1990-01-05", "2026-12-30"), { inDays: 6, year: 2027 });
  assert.deepEqual(nextOccurrence("1990-12-30", "2026-12-30"), { inDays: 0, year: 2026 });
  assert.deepEqual(nextOccurrence("1992-02-29", "2027-02-28"), { inDays: 0, year: 2027 });
  assert.deepEqual(nextOccurrence("1992-02-29", "2027-03-01"), { inDays: 365, year: 2028 });
  assert.equal(wholeYearsSince("2024-07-02", "2027-07-01"), 2);
  assert.equal(wholeYearsSince("2024-07-02", "2027-07-02"), 3);
});

test("the roster reads times from the Dutch clock", () => {
  const shift = (from: string, to: string) => ({ startsAt: dutch("2027-07-02", from), endsAt: dutch("2027-07-02", to) });
  assert.deepEqual([dagdeelOf(FRIDAY_NIGHT), dagdeelOf(dutch("2027-07-02", "17:00"))], ["ontbijt", "diner"]);
  assert.deepEqual(computeRosterDayAxis([shift("07:30", "16:00"), shift("12:00", "21:15")]), { startHour: 7, endHour: 22 });
  const [overlap] = detectOverlaps([
    { chefId: "a", chefName: "Chef", shiftId: "1", ...shift("10:00", "15:00") },
    { chefId: "a", chefName: "Chef", shiftId: "2", ...shift("14:00", "18:00") },
  ]);
  assert.deepEqual([overlap!.from, overlap!.to], ["14:00", "15:00"]);
});
