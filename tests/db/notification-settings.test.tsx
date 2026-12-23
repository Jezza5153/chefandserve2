/** The switches for messages, on every road: a mailbox of the office, the page of the admin and the client portal. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import RoutesPage from "@/app/(admin)/admin/system/notifications/page";
import ClientPage from "@/app/(client)/client/notifications/page";
import { db } from "@/lib/db/client";
import { inboxAccess, inboxes, notificationPrefs, notificationRoutes, notifications, roles, userRoles } from "@/lib/db/schema";
import { CLIENT_NOTIFICATION_PREFS, resolveRecipients } from "@/lib/domain/client-recipients";
import { processInboundEmail } from "@/lib/domain/inbound";
import { setPrefs } from "@/lib/integrations/prefs";
import { EVENT_LABELS, invalidateCache } from "@/lib/notifications";
import { VIEW_AS_ACTOR, VIEW_AS_TARGET } from "@/lib/viewing-as";

import { useDatabase } from "../_support/db";
import { makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();
beforeEach(() => invalidateCache());

async function colleague(role?: string) {
  const user = await makeUser({ status: "active" });
  if (role) {
    await db.insert(roles).values({ key: role, label: role }).onConflictDoNothing();
    const [row] = await db.select().from(roles).where(eq(roles.key, role));
    await db.insert(userRoles).values({ userId: user.id, roleId: row!.id });
  }
  return user;
}

/* ----- mail to a mailbox of the office -------------------------------------- */

const BOX = "planning@test.invalid";
async function mailbox(...members: { id: string }[]) {
  const [box] = await db.insert(inboxes).values({ address: BOX, label: "Planning" }).returning();
  if (members.length > 0) await db.insert(inboxAccess).values(members.map(({ id }) => ({ inboxId: box!.id, userId: id })));
}
const off = ({ id }: { id: string }) => setPrefs(id, { inbound_message: false });

let mail = 0;
/** An urgent mail to the mailbox: who hears it, and what they read. */
async function told() {
  await db.delete(notifications);
  const res = await processInboundEmail({ fromRaw: "gast@test.invalid", to: BOX, subject: "Spoed: kok nodig", providerMessageId: `mail-${mail++}` });
  const got = await db.select().from(notifications);
  assert.equal(res.notified, got.length > 0);
  return new Map(got.map((bell) => [bell.userId, bell.title]));
}
const people = (...who: { id: string }[]) => who.map(({ id }) => id).sort();
const ids = (told: Map<string, string>) => [...told.keys()].sort();

test("mail to a mailbox goes to the people in it who have that on", async () => {
  const [owner, a, b] = [await colleague("owner"), await colleague(), await colleague()];
  await mailbox(a, b);
  assert.deepEqual(ids(await told()), people(a, b));
  await off(a);
  assert.deepEqual(ids(await told()), people(b));
  await setPrefs(a.id, { inbound_message: true });
  await off(owner);
  assert.deepEqual(ids(await told()), people(a, b), "not in this mailbox, so the owner changes nothing here");
});

test("everybody in the mailbox has it off: the owners hear that there is mail, also with their own switch off", async () => {
  const [first, second, a, b] = [await colleague("owner"), await colleague("owner"), await colleague(), await colleague()];
  await mailbox(a, b);
  await off(a);
  await off(b);
  const heard = await told();
  assert.deepEqual(ids(heard), people(first, second));
  for (const title of heard.values()) assert.doesNotMatch(title, /gast/, "whose mail it is, is for who may read this mailbox");

  await off(first);
  assert.deepEqual(ids(await told()), people(second));
  await off(second);
  assert.deepEqual(ids(await told()), people(first, second));
});

test("no owner who can take over: the people of the mailbox still hear it", async () => {
  const a = await colleague();
  await mailbox(a);
  await off(a);
  assert.deepEqual(ids(await told()), people(a));
});

test("a mailbox without people follows what admin set, and there the switches count too", async () => {
  const [owner, chosen] = [await colleague("owner"), await colleague()];
  await mailbox();
  await db.insert(notificationRoutes).values({ event: "inbound_message", recipients: [chosen.email] });
  assert.deepEqual(ids(await told()), people(chosen));
  await off(chosen);
  assert.deepEqual(ids(await told()), people(owner));
});

/* ----- the page where admin chooses who hears what --------------------------- */

test("the admin page explains why somebody who was chosen is not in 'Krijgt het nu'", async () => {
  await signIn({ role: "super_admin" });
  const [owner, chosen] = [await colleague("owner"), await colleague()];
  await db.insert(notificationRoutes).values({ event: "hours_signed", recipients: [chosen.email] });
  await setPrefs(chosen.id, { hours_signed: false });

  const [introduction, ...forms] = (await show(await RoutesPage({ searchParams: Promise.resolve({}) }), "/admin/system/notifications")).split("<form");
  const form = forms.find((f) => f.includes('value="hours_signed"'))!;
  assert.match(form, new RegExp(` value="${chosen.email}"`));
  assert.match(words(form), new RegExp(`Krijgt het nu: ${owner.email}\\.`));

  const text = words(introduction!);
  assert.match(text, /Iedereen kan een bericht voor zichzelf uitzetten/);
  assert.match(text, /niet bij (?:'|&#x27;)Krijgt het nu(?:'|&#x27;), ook niet als je hem of haar hier koos/);
  assert.match(text, /Heeft niemand in de lijst het nog aan staan, dan krijgen de eigenaren het/);
  const fixed = text.split("Dit kan niemand voor zichzelf uitzetten:")[1]!;
  const named = Object.entries(EVENT_LABELS).filter(([, label]) => fixed.includes(label)).map(([event]) => event);
  assert.deepEqual(named.sort(), ["error_critical", "privacy_request"]);
});

/* ----- the switches of a client ---------------------------------------------- */

const EVENTS = CLIENT_NOTIFICATION_PREFS.map(({ event }) => event);
const stored = async (id: string) => (await db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, id)))[0];

/** The page as it stands open in a tab. */
async function tab(query: { ok?: string; err?: string } = {}) {
  const page = await ClientPage({ searchParams: Promise.resolve(query) });
  const html = await show(page, "/client/notifications");
  const ticked = (event: string) => / checked=""/.test(html.match(new RegExp(`<input[^>]*name="pref_${event}"[^>]*>`))![0]);
  const on = EVENTS.filter(ticked) as string[];
  const send = (form: FormData) => redirectOf(actionOf(page, { prop: "saveAction" })(form));
  return {
    on,
    text: words(html),
    /** Save with these boxes different from how they stood. */
    save: (...flipped: string[]) => {
      const form = new FormData();
      for (const event of EVENTS) if (on.includes(event) !== flipped.includes(event)) form.set(`pref_${event}`, "on");
      return send(form);
    },
    send,
  };
}

test("a client has the page open twice: what was changed in each of them stays", async () => {
  const user = await signIn({ user: { kind: "client" } });
  const client = await makeClient({ userId: user.id });
  const [one, two, three] = EVENTS;
  const [first, second] = [await tab(), await tab()];
  assert.deepEqual(first.on, EVENTS);

  assert.equal(await first.save(one!), "/client/notifications?ok=saved");
  assert.match((await tab({ ok: "saved" })).text, /Je mail-voorkeuren zijn opgeslagen/);
  await second.save(two!);
  assert.deepEqual((await stored(user.id))!.prefs, { [one!]: false, [two!]: false });
  assert.deepEqual((await tab()).on, EVENTS.slice(2));
  for (const event of [one!, two!]) assert.deepEqual(await resolveRecipients(client.id, event), { to: [], because: "switched_off", roles: [] });
  assert.equal((await resolveRecipients(client.id, three!)).to.length, 1);

  // And on again, while an older tab that still shows it as on saves something else.
  await (await tab()).save(one!);
  await first.save(three!);
  assert.deepEqual((await tab()).on, EVENTS.filter((event) => event !== two && event !== three));
});

test("saved at the same moment: all count, and what is not on this page stays", async () => {
  const user = await signIn({ user: { kind: "client" } });
  await setPrefs(user.id, { "push:shift_proposed": false });
  const tabs = await Promise.all(EVENTS.map(() => tab()));
  await Promise.all(tabs.map((open, i) => open.save(EVENTS[i]!)));
  assert.deepEqual((await stored(user.id))!.prefs, { "push:shift_proposed": false, ...Object.fromEntries(EVENTS.map((event) => [event, false])) });
});

test("saving without a change writes nothing, and a made-up name or somebody else is left alone", async () => {
  const other = await makeUser({ kind: "client", status: "active" });
  const user = await signIn({ user: { kind: "client" } });
  const open = await tab();
  await open.save();
  assert.equal(await stored(user.id), undefined);

  const form = new FormData();
  for (const event of EVENTS.slice(1)) form.set(`pref_${event}`, "on");
  form.set("pref_invoice_sent", "on");
  form.set("userId", other.id);
  await open.send(form);
  assert.deepEqual((await stored(user.id))!.prefs, { [EVENTS[0]!]: false });
  assert.equal(await stored(other.id), undefined);
});

test("looking along as a client changes none of their switches, and says so", async () => {
  const user = await signIn({ user: { kind: "client" } });
  const open = await tab();
  cookieJar.set(VIEW_AS_ACTOR, (await signIn({ role: "super_admin", grants: [] })).id);
  cookieJar.set(VIEW_AS_TARGET, user.id);
  assert.equal(await open.save(EVENTS[0]!), "/client/notifications?err=viewing_as");
  assert.equal(await stored(user.id), undefined);
  assert.match((await tab({ err: "viewing_as" })).text, /Er is niets veranderd: dit kan niet terwijl je met iemand meekijkt/);
});
