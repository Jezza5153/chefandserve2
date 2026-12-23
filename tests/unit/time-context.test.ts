/** What the assistant is told about now: the Dutch day, time and week, wherever the server runs. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { timeContextBlock } from "@/lib/ai/runtime/time-context";

test("now is Dutch time, in summer and in winter", () => {
  assert.equal(timeContextBlock(new Date("2026-06-10T12:32:00Z")), "Het is nu woensdag 10 juni 2026, 14:32 uur (Amsterdam, week 24).");
  assert.equal(timeContextBlock(new Date("2026-12-22T19:05:00Z")), "Het is nu dinsdag 22 december 2026, 20:05 uur (Amsterdam, week 52).");
});

test("just after midnight the day and the week are the new ones", () => {
  // Sunday evening in UTC, Monday in the Netherlands.
  assert.equal(timeContextBlock(new Date("2026-06-14T22:10:00Z")), "Het is nu maandag 15 juni 2026, 00:10 uur (Amsterdam, week 25).");
  // 1 January 2027 is a Friday, so it still belongs to the last week of 2026.
  assert.equal(timeContextBlock(new Date("2026-12-31T23:30:00Z")), "Het is nu vrijdag 1 januari 2027, 00:30 uur (Amsterdam, week 53).");
});
