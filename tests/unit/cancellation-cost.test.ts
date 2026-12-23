/** What cancelling costs a client: the sum, and the words. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { clientCancellationPercent } from "@/lib/company-rules";
import {
  cancellationCost,
  cancellationCostText,
  costChangedText,
  readShownCost,
  shownCostText,
} from "@/lib/domain/cancellation-cost";

const HOUR = 3600_000;
const START = new Date("2026-12-18T09:00:00Z"); // Friday 10:00 in Amsterdam
const cost = (hoursBefore: number, ratesCents: (number | null)[], minutes = 480, startsAt = START) =>
  cancellationCost({
    startsAt,
    endsAt: new Date(startsAt.getTime() + minutes * 60_000),
    ratesCents,
    now: new Date(startsAt.getTime() - hoursBefore * HOUR),
  });
const amount = (hoursBefore: number, ratesCents: (number | null)[], minutes?: number) => {
  const { percent, cents } = cost(hoursBefore, ratesCents, minutes);
  return [percent, cents];
};
const text = (...args: Parameters<typeof cost>) => cancellationCostText(cost(...args)).replace(/\u00a0/g, " ");

test("half of the planned hours from 48 hours before the start, all of them from 24 hours", () => {
  assert.deepEqual(amount(60, [4500]), [0, 0]);
  assert.deepEqual(amount(48, [4500]), [50, 18000]);
  assert.deepEqual(amount(30, [4500]), [50, 18000]);
  assert.deepEqual(amount(24, [4500]), [50, 18000]);
  assert.deepEqual(amount(23.5, [4500]), [100, 36000]);
});

test("every confirmed chef counts, each with their own rate", () => {
  assert.deepEqual(amount(30, [4525], 450), [50, 16969]); // 7,5 x 45,25 = 339,375
  assert.deepEqual(amount(20, [4525], 450), [100, 33938]);
  assert.deepEqual(amount(30, [4525, 4525], 450), [50, 33938]);
  assert.deepEqual(amount(20, [4000, 5000]), [100, 72000]);
  // Whole cents per chef: half of 45,25 is 22,63.
  assert.deepEqual(amount(30, [4525], 60), [50, 2263]);
  assert.deepEqual(amount(30, [4525, 4525], 60), [50, 4526]);
});

test("a rate that nobody knows gives a percentage without an amount, never nothing to pay", () => {
  for (const unknown of [null, 0]) {
    assert.deepEqual(amount(30, [unknown]), [50, null]);
    assert.deepEqual(amount(30, [4500, unknown]), [50, null]);
  }
});

test("no confirmed chef: the office says whether there are costs", () => {
  assert.deepEqual(amount(20, []), [null, null]);
  assert.deepEqual(amount(60, []), [0, 0]);
});

test("the hours are real hours, also over midnight and when the clock changes", () => {
  const night = cancellationCost({
    startsAt: new Date("2026-12-18T21:00:00Z"),
    endsAt: new Date("2026-12-19T03:00:00Z"),
    ratesCents: [4500],
    now: new Date("2026-12-18T12:00:00Z"),
  });
  assert.equal(night.cents, 27000);
  // The clock goes forward on 28 March: Friday 10:00 to Sunday 10:00 is 47 hours.
  const spring = cancellationCost({
    startsAt: new Date("2027-03-28T08:00:00Z"),
    endsAt: new Date("2027-03-28T16:00:00Z"),
    ratesCents: [4500],
    now: new Date("2027-03-26T09:00:00Z"),
  });
  assert.equal(spring.percent, 50);
});

test("the client reads the sum behind the amount and when it changes", () => {
  assert.equal(text(60, [4500]), "Nu annuleren is kosteloos. Dat kan tot woensdag 16 december om 10:00.");
  assert.equal(
    text(30, [4500]),
    "Kosten als je nu annuleert: € 180,00, exclusief btw. Dat is 50% van 8 uur x € 45,00, voor 1 chef. " +
      "Vanaf donderdag 17 december om 10:00 is het 100%.",
  );
  assert.equal(
    text(20, [4525], 450),
    "Kosten als je nu annuleert: € 339,38, exclusief btw. Dat is 100% van 7 uur 30 min x € 45,25, voor 1 chef.",
  );
  assert.match(text(20, [4000, 5000]), /100% van het afgesproken tarief voor 8 uur, voor 2 chefs\.$/);
  assert.match(text(30, [null]), /50% van het afgesproken tarief\. Kantoor laat het bedrag weten/);
  assert.doesNotMatch(text(30, [null]), /€|kosteloos/);
  assert.match(text(20, []), /nog geen chef bevestigd/);
  assert.match(costChangedText(cost(20, [4500])), /nog niet verstuurd.*360,00.*opnieuw/);
});

test("the moments in the text are the moments of the rule", () => {
  const percentAt = (moment: string) => clientCancellationPercent(START, new Date(moment));
  assert.match(text(60, [4500]), /16 december om 10:00/);
  assert.deepEqual([percentAt("2026-12-16T08:59:00Z"), percentAt("2026-12-16T09:01:00Z")], [0, 50]);
  assert.match(text(30, [4500]), /17 december om 10:00/);
  assert.deepEqual([percentAt("2026-12-17T08:59:00Z"), percentAt("2026-12-17T09:01:00Z")], [50, 100]);
});

test("the office reads what the client was shown", () => {
  const shown = (percent: number | null, cents: number | null) => shownCostText({ percent, cents })?.replace(/\u00a0/g, " ") ?? null;
  assert.equal(shown(50, 18000), "50%, € 180,00 excl. btw");
  assert.equal(shown(50, null), "50%, zonder bedrag");
  assert.equal(shown(0, 0), "kosteloos");
  assert.equal(shown(null, null), null);
});

test("a form without an amount is not a form that showed zero", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return readShownCost(data);
  };
  assert.equal(form({}), undefined);
  assert.deepEqual(form({ shownPercent: "50", shownCents: "" }), { percent: 50, cents: null });
  assert.deepEqual(form({ shownPercent: "", shownCents: "" }), { percent: null, cents: null });
  assert.deepEqual(form({ shownPercent: "0", shownCents: "0" }), { percent: 0, cents: 0 });
});
