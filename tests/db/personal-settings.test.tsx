/** /admin/account/instellingen: what somebody hears, and what their own switches do. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { newPageView } from "./_request-cache";

import { eq } from "drizzle-orm";

import SettingsPage from "@/app/(admin)/admin/account/instellingen/page";
import { db } from "@/lib/db/client";
import { inboxAccess, inboxes, notificationPrefs, notificationRoutes, notifications, roles, userRoles, userSettings } from "@/lib/db/schema";
import { createExpenseClaim } from "@/lib/domain/chef-requests";
import { submitContactMessage } from "@/lib/domain/contact-messages";
import { createPrivacyRequest } from "@/lib/domain/privacy";
import { getRosterSettings, saveRosterSettings } from "@/lib/domain/user-settings";
import { setPrefs, shouldSendToUser } from "@/lib/integrations/prefs";
import {
  EVENT_LABELS,
  invalidateCache,
  officeUserIds,
  recipientsFor,
  recipientsForForm,
  type NotificationEvent,
} from "@/lib/notifications";
import { VIEW_AS_ACTOR, VIEW_AS_TARGET } from "@/lib/viewing-as";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, mails } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();
beforeEach(() => invalidateCache());

const PAGE = "/admin/account/instellingen";
type Person = Awaited<ReturnType<typeof signIn>>;

/** A colleague who is not logged in. */
async function withRole(key: string) {
  const user = await makeUser({ status: "active" });
  await db.insert(roles).values({ key, label: key }).onConflictDoNothing();
  const [role] = await db.select().from(roles).where(eq(roles.key, key));
  await db.insert(userRoles).values({ userId: user.id, roleId: role!.id });
  return user;
}

/** Two owners. The first one is logged in, `loginAs` hands the keyboard over. */
async function twoOwners() {
  const a = await signIn({ role: "owner" });
  const session = login.session as { user: object };
  const b = await withRole("owner");
  const loginAs = ({ id, email }: Person) => void (login.session = { ...session, user: { ...session.user, id, email } });
  return { a, b, loginAs };
}

/** The page as it is opened now: what it says about each event, and its own save button. */
async function open(query: { ok?: string; err?: string } = {}) {
  newPageView();
  const page = await SettingsPage({ searchParams: Promise.resolve(query) });
  const html = await show(page, PAGE);
  const [on, off] = html.split("Dit krijg je niet");
  const rows = new Map(
    [...on!.matchAll(/<label[^>]*>(?:(?!<\/label>).)*name="ev_(\w+)"(?:(?!<\/label>).)*<\/label>/g)].map(([row, event]) => [
      event as NotificationEvent,
      { text: words(row).trim(), checked: / checked=""/.test(row), fixed: / disabled=""/.test(row) },
    ]),
  );
  return {
    text: words(html),
    rows,
    notMine: words(off ?? ""),
    /** Press save with these boxes different from how they stood. */
    save: async (...flipped: NotificationEvent[]) => {
      const form = new FormData();
      for (const [event, { checked, fixed }] of rows) if (!fixed && checked !== flipped.includes(event)) form.set(`ev_${event}`, "on");
      return redirectOf(actionOf(page, { button: "Meldingen opslaan" })(form));
    },
    /** A form somebody made up themselves. */
    send: (form: FormData) => redirectOf(actionOf(page, { button: "Meldingen opslaan" })(form)),
  };
}

const message = () => submitContactMessage({ name: "Test", email: "gast@test.invalid", message: "Bel mij" });
const toOffice = () => mails.flatMap((m) => m.to).filter((to) => to !== "gast@test.invalid");

test("one owner switches two events off: the mail and the bell go to the other one", async () => {
  const { a, b } = await twoOwners();
  assert.equal(await (await open()).save("client_submission_received", "chef_request"), `${PAGE}?ok=meldingen`);
  assert.match((await open({ ok: "meldingen" })).text, /Meldingen opgeslagen/);

  await message();
  assert.deepEqual(toOffice(), [b.email]);
  const chef = await makeChef();
  await createExpenseClaim({ chefId: chef.id, requestedBy: a.id, category: "parkeren", amountCents: 500 });
  assert.deepEqual((await db.select().from(notifications)).map((n) => n.userId), [b.id]);

  const { checked, text } = (await open()).rows.get("client_submission_received")!;
  assert.equal(checked, false);
  assert.doesNotMatch(text, /ook als je het uitzet/);
});

test("both switch it off: both hear it, and the page says why", async () => {
  const { a, b, loginAs } = await twoOwners();
  const alone = /Niemand anders heeft dit aan staan. Daarom krijg je het ook als je het uitzet/;
  assert.doesNotMatch((await open()).text, alone);
  await (await open()).save("client_submission_received");
  loginAs(b);
  assert.match((await open()).rows.get("client_submission_received")!.text, alone, "before the last one switches it off");
  await (await open()).save("client_submission_received");

  await message();
  assert.deepEqual(toOffice().sort(), [a.email, b.email].sort());
  loginAs(a);
  const row = (await open()).rows.get("client_submission_received")!;
  assert.equal(row.checked, false);
  assert.match(row.text, alone);
});

test("two tabs: each saves only what was changed there", async () => {
  const { a } = await twoOwners();
  const [first, second] = [await open(), await open()];
  await first.save("hours_signed");
  await second.save("weekly_digest");
  let { rows } = await open();
  assert.deepEqual([rows.get("hours_signed")!.checked, rows.get("weekly_digest")!.checked], [false, false]);

  const [third, fourth] = [await open(), await open()];
  await third.save("hours_signed");
  await fourth.save();
  ({ rows } = await open());
  assert.deepEqual([rows.get("hours_signed")!.checked, rows.get("weekly_digest")!.checked], [true, false]);

  const [saved] = await db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, a.id));
  assert.deepEqual(saved!.prefs, { hours_signed: true, weekly_digest: false });
});

test("switches saved at the same moment all count, and other choices of this person stay", async () => {
  const { id } = await makeUser();
  await setPrefs(id, { "push:shift_proposed": false });
  await Promise.all([setPrefs(id, { hours_signed: false }), setPrefs(id, { weekly_digest: false }), setPrefs(id, { chef_request: false })]);
  for (const key of ["push:shift_proposed", "hours_signed", "weekly_digest", "chef_request"]) {
    assert.equal(await shouldSendToUser(id, key), false, key);
  }
  assert.equal(await shouldSendToUser(id, "shift_alert"), true);
});

test("a privacy request and a fault stay on, with the reason, also when they were switched off before", async () => {
  const admin = await signIn({ role: "super_admin" });
  const before = { privacy_request: false, error_critical: false };
  await setPrefs(admin.id, before);
  const page = await open();
  for (const [event, why] of [["privacy_request", /binnen een maand/], ["error_critical", /andere berichten wegblijven/]] as const) {
    const row = page.rows.get(event)!;
    assert.deepEqual([row.checked, row.fixed], [true, true]);
    assert.match(row.text, new RegExp(`Dit kun je niet uitzetten: .*${why.source}`));
  }
  assert.equal([...page.rows.values()].filter((row) => row.fixed).length, 2);
  await page.save("shift_alert");
  const [saved] = await db.select().from(notificationPrefs);
  assert.deepEqual(saved!.prefs, { ...before, shift_alert: false });
  await createPrivacyRequest({ type: "access", originalChannel: "email", requesterEmail: "gast@test.invalid" });
  assert.deepEqual(toOffice(), [admin.email]);
});

test("the page follows who is chosen, for an event and for a form", async () => {
  const { b, loginAs } = await twoOwners();
  await db.insert(notificationRoutes).values([
    { event: "weekly_digest", recipients: [b.email] },
    { event: "hours_signed", recipients: [], enabled: false },
    { event: "client_submission_received", recipients: ["extern@test.invalid"] },
    { event: "form:contact", recipients: [b.email] },
  ]);
  let { rows, notMine } = await open();
  for (const event of ["weekly_digest", "hours_signed", "client_submission_received"] as const) {
    assert.equal(rows.has(event), false, event);
    assert.ok(notMine.includes(EVENT_LABELS[event]), event);
  }
  loginAs(b);
  ({ rows, notMine } = await open());
  assert.deepEqual([rows.has("weekly_digest"), rows.has("hours_signed"), rows.has("client_submission_received")], [true, false, true]);

  await (await open()).save("weekly_digest");
  assert.equal((await open()).rows.has("weekly_digest"), true, "it can be switched on again");
});

test("an address without an account gets the mail; what is only in the app still goes to the owners, and is on their page", async () => {
  const { a, b } = await twoOwners();
  const outside = ["extern@test.invalid"];
  await db.insert(notificationRoutes).values([
    { event: "chef_request", recipients: outside },
    { event: "client_submission_received", recipients: outside },
  ]);
  await createExpenseClaim({ chefId: (await makeChef()).id, requestedBy: a.id, category: "parkeren", amountCents: 500 });
  await message();
  assert.deepEqual((await db.select().from(notifications)).map((n) => n.userId).sort(), [a.id, b.id].sort());
  assert.deepEqual(toOffice(), outside);
  const { rows } = await open();
  assert.deepEqual([rows.has("chef_request"), rows.has("client_submission_received")], [true, false]);
});

test("chosen for one form only: the page names that form, not all the rest behind the same switch", async () => {
  const planner = await signIn({ role: "planner" });
  await withRole("owner");
  await db.insert(notificationRoutes).values({ event: "form:chef-apply", recipients: [planner.email] });
  assert.deepEqual(await recipientsForForm("chef-apply", "chef_submission_received"), [planner.email]);
  assert.equal((await recipientsFor("chef_submission_received")).includes(planner.email), false);
  const { rows, text } = await open();
  assert.match(rows.get("chef_submission_received")!.text, /^Formulier: Chef-aanmelding/);
  assert.equal(text.includes(EVENT_LABELS.chef_submission_received), false);
});

test("a planner sees only what planners hear, and the mail of a mailbox they are in", async () => {
  const planner = await signIn({ role: "planner" });
  await withRole("owner");
  const { rows, notMine } = await open();
  assert.deepEqual([...rows.keys()], ["shift_alert"]);
  assert.equal(rows.get("shift_alert")!.text, "In de app: een chef zegt ja of nee op een dienst, of zegt af");
  assert.equal((await officeUserIds("shift_alert")).includes(planner.id), false);
  assert.ok(notMine.includes(EVENT_LABELS.shift_alert), "the rest goes to the owners");
  const [box] = await db.insert(inboxes).values({ address: "planning@test.invalid", label: "Planning" }).returning();
  assert.deepEqual([...(await open()).rows.keys()], ["shift_alert"], "a mailbox of somebody else");
  await db.insert(inboxAccess).values({ inboxId: box!.id, userId: planner.id });
  const after = (await open()).rows;
  assert.deepEqual([...after.keys()], ["shift_alert", "inbound_message"]);
  assert.equal(after.get("inbound_message")!.text, "In de app: mail aan een mailbox waar je bij mag");
});

test("an owner who may also plan reads both", async () => {
  await signIn({ role: "owner" });
  const { text } = (await open()).rows.get("shift_alert")!;
  assert.ok(text.startsWith(EVENT_LABELS.shift_alert), text);
  assert.match(text, /Hier hoort ook bij: een chef zegt ja of nee op een dienst, of zegt af\./);
});

test("a form that names somebody else, or a message that is not on the page, changes nothing", async () => {
  const { a, b } = await twoOwners();
  await db.insert(notificationRoutes).values({ event: "weekly_digest", recipients: [b.email] });
  await setPrefs(a.id, { long_gone: false, weekly_digest: false });
  await setPrefs(b.id, { hours_signed: false });
  const page = await open();
  const form = new FormData();
  for (const [event, { checked }] of page.rows) if (checked) form.set(`ev_${event}`, "on");
  for (const key of ["id", "userId", "user_id"]) form.set(key, b.id);
  for (const event of ["weekly_digest", "long_gone", "privacy_request", "made_up"]) form.set(`ev_${event}`, "on");
  form.delete("ev_chef_request");
  assert.equal(await page.send(form), `${PAGE}?ok=meldingen`);
  const saved = new Map((await db.select().from(notificationPrefs)).map((row) => [row.userId, row.prefs]));
  assert.deepEqual(saved.get(a.id), { long_gone: false, weekly_digest: false, chef_request: false });
  assert.deepEqual(saved.get(b.id), { hours_signed: false });
});

test("nothing to hear: the page says so and has nothing to save", async () => {
  await signIn({ role: "forms", grants: ["account.settings"] });
  const { rows, text } = await open();
  assert.equal(rows.size, 0);
  assert.match(text, /Je krijgt nu geen berichten/);
  assert.doesNotMatch(text, /Meldingen opslaan/);
});

test("looking along as somebody else changes none of their switches", async () => {
  const { a, b, loginAs } = await twoOwners();
  const page = await open();
  cookieJar.set(VIEW_AS_ACTOR, (await signIn({ role: "super_admin", grants: [] })).id);
  cookieJar.set(VIEW_AS_TARGET, a.id);
  newPageView();
  assert.equal(await page.save("hours_signed"), `${PAGE}?err=viewing_as`);
  assert.equal((await db.select().from(notificationPrefs)).length, 0);
  cookieJar.clear();
  loginAs(b);
  assert.match((await open({ err: "viewing_as" })).text, /Er is niets veranderd: dit kan niet terwijl je met iemand meekijkt/);
});

test("roster settings saved at the same moment all count, and other settings stay", async () => {
  const { id: userId } = await makeUser();
  await db.insert(userSettings).values({ userId, prefs: { other: { a: 1 } } });
  await Promise.all([
    saveRosterSettings({ userId, patch: { criticalHours: 48 } }),
    saveRosterSettings({ userId, patch: { defaultView: "month", labels: { full: "Klaar" } } }),
  ]);
  const { criticalHours, defaultView, labels } = await getRosterSettings(userId);
  assert.deepEqual([criticalHours, defaultView, labels.full, labels.findChef], [48, "month", "Klaar", "Chef zoeken"]);
  await saveRosterSettings({ userId, patch: { labels: {} } });
  assert.equal((await getRosterSettings(userId)).labels.full, "Vol", "an emptied text goes back to ours");
  const [row] = await db.select().from(userSettings);
  assert.deepEqual((row!.prefs as { other: unknown }).other, { a: 1 });
});
