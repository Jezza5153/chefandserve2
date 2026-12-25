import assert from "node:assert/strict";
import { test } from "node:test";

import { minimumWageOn } from "@/lib/money";

test("the minimum wage changes at midnight Dutch time", () => {
  assert.equal(minimumWageOn(new Date("2026-12-31T22:59:00Z")), 14.99);
  assert.equal(minimumWageOn(new Date("2026-12-31T23:00:00Z")), 15.29);
  assert.equal(minimumWageOn(new Date("2027-06-30T12:00:00Z")), 15.29);
});
