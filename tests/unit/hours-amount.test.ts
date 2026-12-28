/** Hours × rate in cents: one exact calculation, and what was written down with another rounding stays. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { computeChefAmountCents, hoursCentsAsWritten } from "@/lib/hours-labels";

/** In whole numbers only: minutes × cents, divided by 60, half a cent up. */
const exact = (minutes: number, rate: number) => Number((2n * BigInt(minutes) * BigInt(rate) + 60n) / 120n);
/** Hours first, as a number with an end: 65 minutes is 1,0833… hour. */
const hoursFirst = (minutes: number, rate: number) => Math.round((minutes / 60) * rate);

/** Every minute from 1 to 900, at rates that end on every cent. */
function* work() {
  for (let minutes = 1; minutes <= 900; minutes++) {
    for (const euros of [16, 28, 33, 45, 112]) {
      for (let cent = 0; cent < 100; cent++) yield { minutes, rate: euros * 100 + cent };
    }
  }
}

test("half a cent goes up, for every minute and every rate", () => {
  assert.equal(computeChefAmountCents(65, 1_650), 1_788);
  assert.equal(computeChefAmountCents(130, 3_375), 7_313);
  assert.equal(computeChefAmountCents(0, 3_375), 0);
  let otherwise = 0;
  for (const { minutes, rate } of work()) {
    const cents = computeChefAmountCents(minutes, rate);
    if (cents !== exact(minutes, rate)) assert.fail(`${minutes} min at ${rate}: ${cents}`);
    if (hoursFirst(minutes, rate) !== cents) otherwise++;
  }
  assert.ok(otherwise > 100, "these rows tell the two calculations apart");
});

test("an amount that was written down with half a cent less stays what it is, and nothing else does", () => {
  for (const { minutes, rate } of work()) {
    const cents = exact(minutes, rate);
    const written = hoursFirst(minutes, rate);
    if (hoursCentsAsWritten(minutes, rate, written) !== written) assert.fail(`${minutes} min at ${rate} was ${written}`);
    if (hoursCentsAsWritten(minutes, rate, null) !== cents) assert.fail(`${minutes} min at ${rate} is on nothing yet`);
    for (const other of [cents - 2, cents + 1, 0]) {
      if (hoursCentsAsWritten(minutes, rate, other) !== cents) assert.fail(`${minutes} min at ${rate} is not ${other}`);
    }
  }
  // No half cent here, so a cent less is no rounding.
  assert.equal(hoursCentsAsWritten(60, 2_800, 2_799), 2_800);
});
