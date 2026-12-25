/** The seven years of the tax rules start at the end of the Dutch calendar year. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { legalHolds, REGISTER, type Found } from "@/lib/domain/privacy-register";
import { formatDutchDay, parseDutchDateTime } from "@/lib/dutch-time";

const rule = REGISTER.find((r) => r.keep?.fiscal)!;
const keptUntil = (...made: (string | null)[]) =>
  legalHolds(
    made.map(
      (at): Found => ({ rule, name: "x", erase: 0, keep: 1, latest: at === null ? null : parseDutchDateTime(at) }),
    ),
  ).map((h) => h.retainUntil && formatDutchDay(h.retainUntil, { day: "numeric", month: "long", year: "numeric" }));

test("a record of just after New Year is kept from the end of the new year", () => {
  assert.deepEqual(keptUntil("2027-12-31T23:59"), ["31 december 2034"]);
  assert.deepEqual(keptUntil("2028-01-01T00:15"), ["31 december 2035"]);
});

test("records without a date follow the newest one, and without any date there is no end", () => {
  assert.deepEqual(keptUntil("2028-01-01T00:15", null), ["31 december 2035", "31 december 2035"]);
  assert.deepEqual(keptUntil(null), [null]);
});
