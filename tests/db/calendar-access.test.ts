/** The calendar of a client and of the office: open for as long as the login works. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { GET as officeFeed } from "@/app/admin/business/calendar.ics/route";
import { GET as clientFeed } from "@/app/client/calendar.ics/route";
import { deriveCalendarToken } from "@/lib/calendar/ics";
import { db } from "@/lib/db/client";
import { clients, shifts, users } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeJob, signIn } from "../_support/factories";

useDatabase();

const secret = "a-secret-for-this-test-only-000000";
const read = (feed: typeof clientFeed, userId: string) =>
  feed(new Request(`http://localhost/calendar.ics?token=${encodeURIComponent(deriveCalendarToken({ userId, secret }))}`));
const soon = () => new Date(Date.now() + 86_400_000);

for (const [who, feed, login] of [
  ["a client", clientFeed, { user: { kind: "client", calendarTokenSecret: secret } }],
  ["the office", officeFeed, { role: "owner", user: { calendarTokenSecret: secret } }],
] as const) {
  test(`the calendar of ${who} closes together with the login`, async () => {
    const user = await signIn(login as Parameters<typeof signIn>[0]);
    const { client } = await makeJob({ shift: { startsAt: soon(), endsAt: new Date(soon().getTime() + 3600_000) }, placement: { status: "confirmed" } });
    await db.update(clients).set({ userId: user.id }).where(eq(clients.id, client.id));
    const open = await read(feed, user.id);
    assert.equal(open.status, 200);
    assert.match(await open.text(), /BEGIN:VEVENT/);

    await db.update(users).set({ status: "disabled" }).where(eq(users.id, user.id));
    const closed = await read(feed, user.id);
    assert.equal(closed.status, 401);
    assert.doesNotMatch(await closed.text(), /VEVENT/);
  });
}

test("the calendar of the office is for the office only, also with a link that works", async () => {
  for (const kind of ["chef", "client"] as const) {
    const user = await signIn({ user: { kind, calendarTokenSecret: secret } });
    const answer = await read(officeFeed, user.id);
    assert.equal(answer.status, 403);
    assert.doesNotMatch(await answer.text(), /VEVENT|VCALENDAR/);
  }
});

test("a shift without a place of its own is at the address of the client", async () => {
  const user = await signIn({ user: { kind: "client", calendarTokenSecret: secret } });
  const { client, shift } = await makeJob({ shift: { location: null }, placement: { status: "confirmed" } });
  await db.update(clients).set({ userId: user.id, address: "Dorpsstraat 1", city: "Amsterdam" }).where(eq(clients.id, client.id));
  const place = async () => (await (await read(clientFeed, user.id)).text()).replaceAll("\r\n ", "").match(/LOCATION:(.*)\r/)?.[1];
  assert.match((await place())!, /Dorpsstraat 1.*Amsterdam/);
  await db.update(shifts).set({ location: "Achterom 2" }).where(eq(shifts.id, shift.id));
  assert.match((await place())!, /^Achterom 2/);
});

test("the office reads in the title that a shift is cancelled", async () => {
  const user = await signIn({ role: "owner", user: { calendarTokenSecret: secret } });
  const startsAt = soon();
  await makeJob({ shift: { status: "cancelled", startsAt, endsAt: new Date(startsAt.getTime() + 3600_000) } });
  await db.update(clients).set({ companyName: "Hotel Zee" });
  const text = (await (await read(officeFeed, user.id)).text()).replaceAll("\r\n ", "");
  assert.match(text, /\r\nSUMMARY:Geannuleerd: Sous-chef - Hotel Zee\r\n/);
  assert.match(text, /STATUS:CANCELLED/);
});
