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
import { auditLog, chefs, clientContacts, clients, errorLog, placements, shifts, users } from "@/lib/db/schema";
import { onsiteContact } from "@/lib/domain/onsite-contact";
import { disablePortalUser } from "@/lib/domain/portal-invites";
import { publishDraftsForPeriod } from "@/lib/domain/roster-publish";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeJob, makeUser, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { show } from "./_chef-portal";

useDatabase();

async function feeds() {
  const job = await makeJob({ shift: { roleNeeded: "sous_chef" }, placement: { status: "confirmed" } });
  const read = async (feed: typeof chefFeed, table: typeof chefs | typeof clients, id: string, query = "") => {
    const user = await makeUser({ calendarTokenSecret: "a-secret-for-this-test-only-000000" });
    await db.update(table).set({ userId: user.id }).where(eq(table.id, id));
    const token = deriveCalendarToken({ userId: user.id, secret: user.calendarTokenSecret! });
    const res = await feed(new Request(`http://localhost/calendar.ics?token=${encodeURIComponent(token)}${query}`));
    assert.equal(res.status, 200);
    return (await res.text()).replaceAll("\r\n ", "");
  };
  return {
    job,
    chef: (query?: string) => read(chefFeed, chefs, job.chef.id, query),
    client: () => read(clientFeed, clients, job.client.id),
  };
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

test("a calendar holds the bookings of its reader only, and nothing the office is still puzzling with", async () => {
  const { job, chef, client } = await feeds();
  const other = await makeJob({ placement: { status: "confirmed" } });
  for (const text of [await chef(), await client()]) {
    assert.ok(text.includes(job.placement.id));
    assert.ok(!text.includes(other.placement.id));
  }
  await db.update(placements).set({ status: "draft" }).where(eq(placements.id, job.placement.id));
  for (const text of [await chef(), await client()]) assert.doesNotMatch(text, /VEVENT/);
});

/** Where the shift of `feeds` and the booking on it stand. */
type Stand = { shift?: typeof shifts.$inferSelect.status; placement: typeof placements.$inferSelect.status };
const now = async ({ shift = "filled", placement }: Stand) => {
  await db.update(shifts).set({ status: shift });
  await db.update(placements).set({ status: placement });
};
const line = (text: string, name: string) => text.match(new RegExp(`\\r\\n${name}:(.*)\\r\\n`))?.[1] ?? "";

test("the calendar of the chef names the person of the page, only after a yes and while the shift stands", async () => {
  const { job, chef } = await feeds();
  await db.update(clients).set({
    companyName: "Hotel Zee", contactName: "Test Kantoor", phone: "+31000000001", address: "Kade 1", arrivalInstructions: "Zijdeur, code 1234",
  });
  await db.insert(clientContacts).values({ clientId: job.client.id, role: "onsite", name: "Test Vloer", email: "vloer@test.invalid", phone: "+31000000002" });

  for (const placement of ["accepted", "confirmed"] as const) {
    await now({ placement });
    const text = await chef();
    const person = (await onsiteContact(job.placement.id))!;
    assert.equal(person.name, "Test Vloer");
    assert.equal(line(text, "DESCRIPTION"), `Klant: Hotel Zee · Vraag naar ${person.name} · ${person.phone}`);
    assert.equal(line(text, "LOCATION"), "Kade 1");
    assert.doesNotMatch(text, /Kantoor|000001|Zijdeur|1234/);
  }
  const none: Stand[] = [
    { placement: "proposed" }, { placement: "rejected" }, { placement: "cancelled" }, { placement: "no_show" },
    { placement: "completed" }, { placement: "confirmed", shift: "cancelled" }, { placement: "accepted", shift: "cancelled" },
  ];
  for (const stand of none) {
    await now(stand);
    const text = await chef();
    assert.equal(line(text, "DESCRIPTION"), "Klant: Hotel Zee", JSON.stringify(stand));
    assert.doesNotMatch(text, /Test |\+31/, JSON.stringify(stand));
  }
});

test("a contact that changes after the yes changes in the calendar of the chef too", async () => {
  const { job, chef } = await feeds();
  await db.update(clients).set({ companyName: "Hotel Zee", contactName: "Test Eerst", phone: "+31000000001" });
  assert.equal(line(await chef(), "DESCRIPTION"), "Klant: Hotel Zee · Vraag naar Test Eerst · +31000000001");
  await db.update(shifts).set({ onsiteContactName: "Test Later", onsiteContactPhone: "+31000000003" }).where(eq(shifts.id, job.shift.id));
  const text = await chef();
  assert.equal(line(text, "DESCRIPTION"), "Klant: Hotel Zee · Vraag naar Test Later · +31000000003");
  assert.doesNotMatch(text, /Eerst|000001/);
});

test("without a person the calendar of the chef has the number of the client only", async () => {
  const { chef } = await feeds();
  await db.update(clients).set({ companyName: "Hotel Zee", phone: "+31000000001" });
  assert.equal(line(await chef(), "DESCRIPTION"), "Klant: Hotel Zee · +31000000001");
});

test("a booking that is off says so in the title of both calendars, without an address or a chef", async () => {
  const { chef, client } = await feeds();
  await db.update(clients).set({ companyName: "Hotel Zee", address: "Kade 1" });
  await db.update(chefs).set({ fullName: "Test Chef" });
  const off: [Stand, string, string][] = [
    [{ placement: "confirmed", shift: "cancelled" }, "Geannuleerd: Sous-chef bij Hotel Zee", "Geannuleerd: Sous-chef"],
    [{ placement: "cancelled" }, "Geannuleerd: Sous-chef bij Hotel Zee", "Chef valt uit: Sous-chef"],
    [{ placement: "rejected" }, "Afgewezen: Sous-chef bij Hotel Zee", "Chef niet beschikbaar: Sous-chef"],
    [{ placement: "no_show" }, "No-show: Sous-chef bij Hotel Zee", "Chef niet verschenen: Sous-chef"],
  ];
  for (const [stand, forChef, forClient] of off) {
    await now(stand);
    const [a, b] = [await chef(), await client()];
    assert.equal(line(a, "SUMMARY"), forChef);
    assert.equal(line(b, "SUMMARY"), forClient);
    for (const text of [a, b]) {
      assert.match(text, /STATUS:CANCELLED/);
      assert.equal(line(text, "LOCATION"), "");
    }
    assert.doesNotMatch(b, /Test Chef/);
  }
});

test("the client reads the name of a chef in the calendar once that chef said yes", async () => {
  const { client } = await feeds();
  await db.update(chefs).set({ fullName: "Test Chef" });
  await now({ placement: "proposed" });
  const waiting = await client();
  assert.match(waiting, /STATUS:TENTATIVE/);
  assert.equal(line(waiting, "SUMMARY"), "Sous-chef: Chef voorgesteld");
  assert.doesNotMatch(waiting, /Test Chef/);
  for (const placement of ["accepted", "confirmed", "completed"] as const) {
    await now({ placement });
    assert.equal(line(await client(), "SUMMARY"), "Sous-chef: Test Chef");
  }
});

test("the calendar file in the week mail names nobody who still has to say yes", async () => {
  const actor = await makeUser();
  const { shift, client } = await makeJob({ shift: { status: "open", roleNeeded: "sous_chef" }, placement: { status: "draft" } });
  await db.update(chefs).set({ fullName: "Test Chef" });
  await db.update(clients).set({ email: "klant@test.invalid" }).where(eq(clients.id, client.id));
  mails.length = 0;
  const day = 86_400_000;
  await publishDraftsForPeriod({
    startUtc: new Date(shift.startsAt.getTime() - day),
    endUtc: new Date(shift.startsAt.getTime() + day),
    actorUserId: actor.id,
  });
  const mail = mails.find((sent) => sent.to.includes("klant@test.invalid"));
  const file = mail!.attachments!.find(({ filename }) => filename === "planning-week.ics")!;
  const text = Buffer.from(file.content, "base64").toString("utf8").replaceAll("\r\n ", "");
  assert.equal(line(text, "SUMMARY"), "Sous-chef: Chef voorgesteld");
  assert.doesNotMatch(text, /Test Chef/);
});

test("a chef who reads English copies a link with an English calendar behind it", async (t) => {
  const flags = env as Record<string, unknown>;
  t.after(() => {
    delete flags.I18N_ENABLED;
    cookieJar.clear();
  });
  flags.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
  await signIn({ user: { kind: "chef" } });
  const html = await show(await ChefCalendarPage(), "/chef/calendar");
  assert.match(html, /<input id="ics-url"[^>]*value="[^"]*&amp;lang=en"/);
  assert.match(html, /href="webcal:[^"]*&amp;lang=en"/);

  const { chef } = await feeds();
  await db.update(clients).set({ companyName: "Hotel Zee", contactName: "Test Vloer" });
  assert.equal(line(await chef("&lang=en"), "DESCRIPTION"), "Client: Hotel Zee · Ask for Test Vloer");
  assert.equal(line(await chef("&lang=en"), "SUMMARY"), "Sous-chef at Hotel Zee");
  await db.update(clients).set({ address: "Kade 1", city: "Ede" });
  await db.update(shifts).set({ location: null, city: "Zwolle" });
  assert.equal(line(await chef("&lang=en"), "LOCATION"), "Zwolle\\, address not known yet");
  assert.equal(line(await chef(), "LOCATION"), "Zwolle\\, adres nog niet bekend");
  await now({ placement: "confirmed", shift: "cancelled" });
  assert.equal(line(await chef("&lang=en"), "SUMMARY"), "Cancelled: Sous-chef at Hotel Zee");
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
