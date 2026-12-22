/** The calendar feeds that a chef and a client subscribe to on their phone. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { GET as chefFeed } from "@/app/chef/calendar.ics/route";
import { GET as clientFeed } from "@/app/client/calendar.ics/route";
import { deriveCalendarToken } from "@/lib/calendar/ics";
import { db } from "@/lib/db/client";
import { chefs, clients, shifts } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeJob, makeUser } from "../_support/factories";

useDatabase();

async function feeds() {
  const job = await makeJob({ shift: { roleNeeded: "sous_chef" }, placement: { status: "confirmed" } });
  const read = async (feed: typeof chefFeed, table: typeof chefs | typeof clients, id: string) => {
    const user = await makeUser({ calendarTokenSecret: "a-secret-for-this-test-only-000000" });
    await db.update(table).set({ userId: user.id }).where(eq(table.id, id));
    const token = deriveCalendarToken({ userId: user.id, secret: user.calendarTokenSecret! });
    const res = await feed(new Request(`http://localhost/calendar.ics?token=${encodeURIComponent(token)}`));
    assert.equal(res.status, 200);
    return (await res.text()).replaceAll("\r\n ", "");
  };
  return { job, chef: () => read(chefFeed, chefs, job.chef.id), client: () => read(clientFeed, clients, job.client.id) };
}

test("both calendars name the function and the status in words", async () => {
  const { chef, client } = await feeds();
  for (const text of [await chef(), await client()]) {
    assert.match(text, /SUMMARY:Sous[ -]chef/i);
    assert.doesNotMatch(text, /sous_chef|confirmed\b/);
    assert.match(text, /STATUS:CONFIRMED/);
  }
});

test("a cancelled shift is cancelled in both calendars", async () => {
  const { job, chef, client } = await feeds();
  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, job.shift.id));
  for (const text of [await chef(), await client()]) assert.match(text, /STATUS:CANCELLED/);
});
