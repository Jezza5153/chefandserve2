/** From a request of a client to a shift: the form starts with their words, and one request gives one shift. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import InboxDetailPage from "@/app/(admin)/admin/business/inbox/[kind]/[id]/page";
import NewShiftPage from "@/app/(admin)/admin/business/shifts/new/page";
import { db } from "@/lib/db/client";
import { auditLog, clients, clientSubmissions, notifications, shifts } from "@/lib/db/schema";
import { dutchInputValue } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { formOn } from "./_browser-form";
import { actionOf, show, words } from "./_chef-portal";
import { whileWaitingFor } from "./_while-waiting";

useDatabase();

const ASKED = {
  startTime: "17:00",
  endTime: "01:00",
  breakMinutes: 30,
  onsiteContactName: "Chef Keuken",
  onsiteContactPhone: "06 00000002",
  clientReference: "PO 12",
};
let n = 0;
async function request(v: Partial<typeof clientSubmissions.$inferInsert> = {}, client?: typeof clients.$inferSelect) {
  const asker =
    client ??
    (await makeClient({ address: "Kade 1", city: "Utrecht", contactName: "Receptie", userId: (await makeUser({ kind: "client", status: "active" })).id }));
  const [row] = await db
    .insert(clientSubmissions)
    .values({
      externalId: `r-${++n}`,
      source: "client_portal",
      status: "triaged",
      clientId: asker.id,
      rawPayload: ASKED,
      dateNeeded: "2027-03-01",
      roleRequested: "sous_chef",
      headcount: 2,
      notes: "Graag met ervaring",
      ...v,
    })
    .returning();
  return { client: asker, id: row!.id };
}
const requestNow = async (id: string) => (await db.select().from(clientSubmissions).where(eq(clientSubmissions.id, id)))[0]!;

const open = (id: string) => NewShiftPage({ searchParams: Promise.resolve({ aanvraag: id }) });
const inbox = async (id: string) =>
  show(await InboxDetailPage({ params: Promise.resolve({ kind: "client", id }), searchParams: Promise.resolve({}) }));
type Page = Awaited<ReturnType<typeof open>>;
/** Press save on this page, with this typed over what stood there: a sentence, or where it goes. */
async function press(page: Page, typed: Record<string, string> = {}): Promise<string> {
  const form = formOn(await show(page));
  for (const [name, value] of Object.entries(typed)) form.set(name, value);
  const action = actionOf(page, { prop: "action" }) as unknown as (was: null, form: FormData) => Promise<string>;
  return action(null, form).catch((e) => redirectOf(Promise.reject(e)));
}

test("the form starts with what the client asked, and saving makes the shift and settles the request", async () => {
  const planner = await signIn({ role: "owner" });
  const { client, id } = await request();
  const html = await inbox(id);
  assert.match(words(html), /Tijden 17:00 – 01:00 \(loopt door tot de volgende dag\).*Pauze 30 minuten.*Melden bij Chef Keuken, 06 00000002.*Ordernummer klant PO 12/);
  assert.ok(html.replace(/&amp;/g, "&").includes(`/admin/business/shifts/new?clientId=${client.id}&aanvraag=${id}`));

  const page = await open(id);
  const text = words(await show(page));
  assert.match(text, /Wat de klant vroeg Datum maandag 1 maart 2027 .*17:00 – 01:00.*Pauze 30 minuten.*Graag met ervaring/);
  assert.doesNotMatch(text, /Nog niet bekend/);

  const url = await press(page);
  const [shift] = await db.select().from(shifts);
  assert.equal(new URL(url, "https://test.invalid").pathname, `/admin/business/shifts/${shift!.id}`);
  assert.deepEqual([dutchInputValue(shift!.startsAt), dutchInputValue(shift!.endsAt)], ["2027-03-01T17:00", "2027-03-02T01:00"]);
  const { roleNeeded, headcount, clientReference, onsiteContactName, onsiteContactPhone, location, city } = shift!;
  assert.deepEqual(
    { roleNeeded, headcount, clientReference, onsiteContactName, onsiteContactPhone, location, city },
    {
      roleNeeded: "sous_chef", headcount: 2, clientReference: "PO 12",
      onsiteContactName: "Chef Keuken", onsiteContactPhone: "06 00000002", location: "Kade 1", city: "Utrecht",
    },
  );
  const settled = await requestNow(id);
  assert.deepEqual([settled.status, settled.convertedToShiftId, settled.triagedBy], ["converted", shift!.id, planner.id]);
  const log = (await db.select().from(auditLog)).map((row) => `${row.action} ${row.resourceId}`).sort();
  assert.deepEqual(log, [`intake.fulfilled_by_shift ${id}`, `shifts.create ${shift!.id}`]);
  const [bell, ...more] = await db.select().from(notifications);
  assert.deepEqual([bell!.userId, bell!.actionUrl, more.length], [client.userId, `/client/shifts/${shift!.id}`, 0]);
});

test("a client without a login does not hear it from the portal, so the office reads that", async () => {
  await signIn({ role: "owner" });
  const query = async (client?: typeof clients.$inferSelect) =>
    new URL(await press(await open((await request({}, client)).id)), "https://test.invalid").searchParams;
  const knows = await query();
  assert.deepEqual([knows.has("told"), knows.has("missed")], [true, false]);
  const silent = await query(await makeClient({ address: "Kade 1" }));
  assert.deepEqual([silent.has("told"), silent.has("missed")], [false, true]);
});

test("however often somebody presses, one request gives one shift and one message", async () => {
  await signIn({ role: "owner" });
  const { id } = await request();
  const [first, second] = [await open(id), await open(id)];
  await Promise.all([press(first), press(first), press(second)]);
  assert.equal(await press(second), `/admin/business/shifts/new?aanvraag=${id}`);
  const made = await db.select().from(shifts);
  assert.equal(made.length, 1);
  assert.equal(await db.$count(notifications), 1);
  // The page leads to the shift that is there.
  const html = await show(await open(id));
  assert.match(words(html), /al een dienst gemaakt/);
  assert.ok(html.includes(`/admin/business/shifts/${made[0]!.id}`));
});

test("a colleague or the client who is just before wins, and no shift is made", async () => {
  await signIn({ role: "owner" });
  const wins = async (set: Partial<typeof clientSubmissions.$inferInsert>) => {
    const { id } = await request();
    const page = await open(id);
    return whileWaitingFor(
      "client_submissions",
      (tx) => tx.update(clientSubmissions).set(set).where(eq(clientSubmissions.id, id)),
      () => press(page),
    );
  };
  assert.match(await wins({ status: "cancelled_by_client" }), /De klant heeft deze aanvraag ingetrokken/);
  assert.match(await wins({ status: "rejected" }), /al verwerkt/);
  assert.equal(await db.$count(shifts), 0);
});

test("a shift that is made while the request stays open does not exist", async (t) => {
  await signIn({ role: "owner" });
  const { id } = await request();
  await db.execute(sql`ALTER TABLE client_submissions ADD CONSTRAINT test_stays_open CHECK (converted_to_shift_id IS NULL)`);
  t.after(() => db.execute(sql`ALTER TABLE client_submissions DROP CONSTRAINT test_stays_open`));
  await assert.rejects(press(await open(id)));
  assert.equal(await db.$count(shifts), 0);
  assert.equal((await requestNow(id)).status, "triaged");
  assert.equal(await db.$count(notifications), 0);
});

test("what the client did not know stays open and is asked, not filled in", async () => {
  await signIn({ role: "owner" });
  const gap = async (v: Parameters<typeof request>[0]) => {
    const { id } = await request(v);
    const page = await open(id);
    const html = await show(page);
    const form = formOn(html);
    const saved = await press(page);
    return {
      missing: words(html).match(/Nog niet bekend: ([^.]*)\. Vraag het de klant/)?.[1],
      times: [form.get("startsAt"), form.get("endsAt")],
      role: form.get("roleNeeded"),
      headcount: form.get("headcount"),
      saved,
    };
  };
  const noEnd = await gap({ rawPayload: { ...ASKED, endTime: null, breakMinutes: null } });
  assert.deepEqual([noEnd.missing, noEnd.times], ["de eindtijd, de pauze", ["2027-03-01T17:00", ""]]);
  assert.match(noEnd.saved, /Eindtijd/);
  // Without a start nobody can say on which day it ends.
  assert.deepEqual((await gap({ rawPayload: { ...ASKED, startTime: null } })).times, ["", ""]);
  // A time that does not exist in that night.
  const skipped = await gap({ dateNeeded: "2027-03-28", rawPayload: { ...ASKED, startTime: "02:30", endTime: "10:00" } });
  assert.deepEqual([skipped.missing, skipped.times], ["de begintijd", ["", ""]]);
  // From before the times were asked, and from the website, with a role that says nothing about the level.
  const old = await gap({ rawPayload: {}, source: "webhook", roleRequested: "chef", headcount: null });
  assert.deepEqual(
    [old.missing, old.times, old.role, old.headcount],
    ["de begintijd, de eindtijd, de rol, het aantal personen", ["", ""], "", ""],
  );
  const howMany = await gap({ headcount: null });
  assert.deepEqual([howMany.missing, howMany.headcount], ["het aantal personen", ""]);
  assert.match(howMany.saved, /Aantal/);
  assert.equal(await db.$count(shifts), 0);
});

test("a request where the client named an address of its own keeps that one", async () => {
  await signIn({ role: "owner" });
  const place = async (location: string, city: string) => {
    const client = await makeClient({ address: "Kade 1", city });
    const { id } = await request({ location }, client);
    await press(await open(id));
    const [shift] = await db.select().from(shifts).where(eq(shifts.clientId, client.id));
    return [shift!.location, shift!.city];
  };
  assert.deepEqual(await place("Plein 3, Haarlem", "Utrecht"), ["Plein 3, Haarlem", null]);
  assert.deepEqual(await place("Plein 3, Ede", "Ede"), ["Plein 3, Ede", "Ede"]);
  // The letters of the town are in the street: that does not make it that town.
  assert.deepEqual(await place("Breedestraat 5, Leiden", "Ede"), ["Breedestraat 5, Leiden", null]);
});

test("a request gives no shift for another client", async () => {
  await signIn({ role: "owner" });
  const { id } = await request();
  const other = await makeClient();
  assert.match(await press(await open(id), { clientId: other.id }), /aanvraag is van een andere klant/);
  assert.equal(await db.$count(shifts), 0);
  assert.equal((await requestNow(id)).status, "triaged");
});

test("a request that is settled, withdrawn, of nobody we have or for more days says why there is no form", async () => {
  await signIn({ role: "owner" });
  const why = async (v: Parameters<typeof request>[0]) => {
    const { id } = await request(v);
    const [html, there] = [await show(await open(id)), await inbox(id)];
    assert.ok(!html.includes('name="startsAt"'));
    assert.ok(!there.includes(`aanvraag=${id}`), "no button that leads nowhere");
    return { text: words(html), there: words(there) };
  };
  assert.match((await why({ status: "converted" })).text, /al verwerkt/);
  assert.match((await why({ status: "cancelled_by_client" })).text, /heeft deze aanvraag ingetrokken/);
  assert.match((await why({ clientId: null, companyName: "Bistro Nieuw" })).text, /hoort nog niet bij een klant/);
  const days = await why({ dateNeeded: "2027-03-01 t/m 2027-03-03" });
  assert.match(days.text, /meer dagen/);
  assert.match(days.there, /meer dagen\. Maak per dag zelf een dienst/);
  assert.match(words(await show(await open(crypto.randomUUID()))), /bestaat niet \(meer\)/);
  assert.match(words(await show(await open("1"))), /bestaat niet \(meer\)/);
});

test("the button is there for who may make shifts, and the form for who may settle requests too", async () => {
  await signIn({ role: "reader", grants: ["inbox.triage"] });
  const { id } = await request();
  assert.ok(!(await inbox(id)).includes(`aanvraag=${id}`));
  await signIn({ role: "super_admin", grants: [] });
  const page = await open(id);
  await signIn({ role: "maker", grants: ["shifts.write"] });
  assert.match(words(await show(await open(id))), /geen rechten om aanvragen te behandelen/);
  assert.doesNotMatch(await press(page), /\/admin\/business\/shifts/, "a page of a colleague does not settle it either");
  assert.equal(await db.$count(shifts), 0);
});

test("while looking along as somebody else no request is settled", async () => {
  const me = await signIn({ role: "owner" });
  const { id } = await request();
  const page = await open(id);
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  assert.match(await press(page), /niets opgeslagen.*met iemand meekijkt/);
  assert.equal(await db.$count(shifts), 0);
  assert.equal((await requestNow(id)).status, "triaged");
});
