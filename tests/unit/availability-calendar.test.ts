/** Choosing days in the availability calendar, with taps on a phone or Shift-click on a computer. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { readTap, type Period } from "@/app/(chef)/chef/availability/_components/pick-days";

/** Tap days one after another, the way the calendar handles them. */
function tapAll(taps: { day: string; shift?: boolean }[], period: Period | null = null) {
  let last;
  for (const { day, shift = false } of taps) {
    last = readTap(day, period, shift);
    period = last.kind === "from" ? { from: last.day } : null;
  }
  return last;
}
const holiday = { kind: "block", days: ["2026-10-24", "2026-10-25", "2026-10-26"] };

test("after 'Periode blokkeren' two taps block every day from the first to the last", () => {
  assert.deepEqual(tapAll([{ day: "2026-10-24" }, { day: "2026-10-26" }], { from: null }), holiday);
});

test("the last day may be tapped first", () => {
  assert.deepEqual(tapAll([{ day: "2026-10-26" }, { day: "2026-10-24" }], { from: null }), holiday);
});

test("tapping the same day twice blocks that one day", () => {
  assert.deepEqual(tapAll([{ day: "2026-10-24" }, { day: "2026-10-24" }], { from: null }), {
    kind: "block",
    days: ["2026-10-24"],
  });
});

test("Shift-click on two days does the same on a computer", () => {
  const shift = true;
  assert.deepEqual(tapAll([{ day: "2026-10-24", shift }, { day: "2026-10-26", shift }]), holiday);
});

test("a single tap still switches one day", () => {
  assert.deepEqual(tapAll([{ day: "2026-10-24" }]), { kind: "flip", day: "2026-10-24" });
});
