/** The calendar feeds that a chef and a client subscribe to on their phone. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { GET as chefFeed } from "@/app/chef/calendar.ics/route";
import ChefCalendarPage from "@/app/(chef)/chef/calendar/page";
import ClientCalendarPage from "@/app/(client)/client/calendar/page";
import { GET as clientFeed } from "@/app/client/calendar.ics/route";
import { deriveCalendarToken } from "@/lib/calendar/ics";
import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, errorLog, shifts, users } from "@/lib/db/schema";
import { disablePortalUser } from "@/lib/domain/portal-invites";

import { useDatabase } from "../_support/db";
import { makeJob, makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { show } from "./_chef-portal";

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

test("an address of several parts stays one line in the calendar of the chef", async () => {
  const { job, chef } = await feeds();
  await db.update(shifts).set({ location: "Dorpsstraat 1; achteringang\r\n1000 AA Amsterdam" }).where(eq(shifts.id, job.shift.id));
  const text = await chef();
  assert.match(text, /\r\nLOCATION:Dorpsstraat 1\\; achteringang\\, 1000 AA Amsterdam\r\n/);
  assert.doesNotMatch(text, /[^\r]\n|\r[^\n]/);
});

test("the calendar of a chef closes together with his access to the portal", async () => {
  const { chef } = await feeds();
  await chef();
  const [user] = await db.select().from(users).where(eq(users.id, (await db.select().from(chefs))[0]!.userId!));
  const ask = async () => {
    const token = deriveCalendarToken({ userId: user!.id, secret: user!.calendarTokenSecret! });
    return chefFeed(new Request(`http://localhost/calendar.ics?token=${encodeURIComponent(token)}`));
  };
  assert.equal((await ask()).status, 200);
  await disablePortalUser(user!.id, (await makeUser()).id);
  const closed = await ask();
  assert.notEqual(closed.status, 200);
  assert.doesNotMatch(await closed.text(), /VEVENT/);
});

test("a cancelled shift is cancelled in both calendars", async () => {
  const { job, chef, client } = await feeds();
  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, job.shift.id));
  for (const text of [await chef(), await client()]) assert.match(text, /STATUS:CANCELLED/);
});

for (const [who, page, path] of [
  ["chef", ChefCalendarPage, "/chef/calendar"],
  ["client", ClientCalendarPage, "/client/calendar"],
] as const) {
  test(`one tap on the page of the ${who} opens the feed in the calendar of the phone`, async () => {
    const user = await signIn({ user: { kind: who } });
    const html = await show(await page(), path);
    const link = html.match(/<a href="(webcal:[^"]+)"[^>]*class="[^"]*min-h-11[^"]*"[^>]*>Openen in je agenda</)![1]!;
    const { secret } = (await db.select({ secret: users.calendarTokenSecret }).from(users).where(eq(users.id, user.id)))[0]!;
    assert.equal(
      link.replaceAll("&amp;", "&"),
      `webcal://app.test.invalid${path}.ics?token=${deriveCalendarToken({ userId: user.id, secret: secret! })}`,
    );
    // The address opens the agenda without a login: it stands on this page only.
    const written = JSON.stringify([await db.select().from(auditLog), await db.select().from(errorLog), mails]);
    assert.ok(!written.includes(secret!) && !written.includes("token="));
  });
}
