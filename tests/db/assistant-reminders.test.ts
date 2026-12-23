/** A task on somebody's own list, through the assistant. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { actor, ask, refusal } from "./_tools";

useDatabase();

test("a task is for today or later; a day that is over or does not exist is refused in words", async (t) => {
  // Ten past midnight in the Netherlands: in UTC it is still the 21st.
  t.mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime("2026-12-22", "00:10")! });
  const ctx = await actor();
  const add = (dueAt?: string) => ["reminders.create", { body: "Offerte nakijken", dueAt }, ctx] as const;

  assert.match(await refusal(...add("2026-12-21")), /21 december 2026 is al voorbij, het is vandaag 22 december 2026/);
  assert.match(await refusal(...add("2025-12-24T09:00")), /24 december 2025 is al voorbij/);
  assert.match(await refusal(...add("2027-02-30")), /geen bestaande datum/);
  assert.match(await refusal(...add("morgen")), /"morgen" is geen bestaande datum/);

  for (const dueAt of ["2026-12-22", "2026-12-22T00:05", "2027-01-04T09:00", undefined, ""]) await ask(...add(dueAt));
  const { data } = await ask<{ reminders: { dueAt: string | null }[] }>("reminders.list", {}, ctx);
  assert.deepEqual(data.reminders.map((r) => r.dueAt), ["2026-12-22", "2026-12-22T00:05", "2027-01-04T09:00", null, null]);
});
