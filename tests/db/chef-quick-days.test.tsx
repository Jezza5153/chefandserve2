/** The buttons "Vandaag", "Morgen", "Dit weekend" and "Deze week" block the days a chef means by them. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { and, eq } from "drizzle-orm";

import ChefAvailabilityPage from "@/app/(chef)/chef/availability/page";
import { db } from "@/lib/db/client";
import { chefAvailability } from "@/lib/db/schema";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { nl } from "@/lib/i18n/dictionaries/nl";

import { useDatabase } from "../_support/db";
import { actionOf, chefLogin } from "./_chef-portal";

useDatabase();

/** The days that are blocked after one press on a button, at this Dutch time. */
async function press(t: TestContext, moment: string, scope: keyof typeof nl.availability.quick): Promise<string[]> {
  t.mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime(moment)! });
  const { chef } = await chefLogin();
  const page = await ChefAvailabilityPage({ searchParams: Promise.resolve({}) });
  const data = new FormData();
  data.set("scope", scope);
  await actionOf(page, { button: nl.availability.quick[scope] })(data);
  t.mock.timers.reset();
  const rows = await db
    .select()
    .from(chefAvailability)
    .where(and(eq(chefAvailability.chefId, chef.id), eq(chefAvailability.available, false)))
    .orderBy(chefAvailability.date);
  return rows.map((r) => r.date.toISOString().slice(0, 10));
}

test("just after midnight today is the new day, also on New Year's Day", async (t) => {
  assert.deepEqual(await press(t, "2028-01-01T00:15", "today"), ["2028-01-01"]);
  assert.deepEqual(await press(t, "2027-12-31T23:45", "tomorrow"), ["2028-01-01"]);
});

test("this weekend is the Saturday and Sunday that are coming, or what is left of them", async (t) => {
  assert.deepEqual(await press(t, "2027-10-25T00:15", "weekend"), ["2027-10-30", "2027-10-31"]);
  assert.deepEqual(await press(t, "2027-10-30T00:15", "weekend"), ["2027-10-30", "2027-10-31"]);
  assert.deepEqual(await press(t, "2027-10-31T23:45", "weekend"), ["2027-10-31"]);
});

test("this week runs through Sunday, also when the clock changes in it", async (t) => {
  assert.deepEqual(await press(t, "2027-03-26T00:15", "week"), ["2027-03-26", "2027-03-27", "2027-03-28"]);
  assert.deepEqual(await press(t, "2027-03-28T23:45", "week"), ["2027-03-28"]);
});
