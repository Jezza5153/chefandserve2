/** The bell and the own settings of a planner: their own messages, and links only to pages that open. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { newPageView } from "./_request-cache";

import AdminLayout from "@/app/(admin)/layout";
import SettingsPage from "@/app/(admin)/admin/account/instellingen/page";
import NotificationsPage from "@/app/(admin)/admin/notifications/page";
import { db } from "@/lib/db/client";
import { notifications, permissions, rolePermissions, roles, userPermissions, userRoles, userSettings } from "@/lib/db/schema";
import { createNotification } from "@/lib/integrations";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { login } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

const list = async () => {
  newPageView();
  return show(await NotificationsPage(), "/admin/notifications");
};
const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]!);

test("the bell of a planner counts their own unread messages, not those of an owner", async () => {
  const owner = await makeUser();
  await createNotification({ userId: owner.id, type: "test", title: "Voor de eigenaar" });
  const planner = await signIn({ role: "planner" });
  for (const title of ["Chef zegt ja", "Chef zegt nee"]) await createNotification({ userId: planner.id, type: "test", title });

  newPageView();
  const frame = await show(await AdminLayout({ children: null }), "/admin/planning");
  assert.match(frame, /aria-label="Meldingen — 2 ongelezen"/);
  assert.ok(links(frame).includes("/admin/notifications"));

  const page = words(await list());
  assert.match(page, /2 nieuw/);
  assert.match(page, /Chef zegt ja/);
  assert.doesNotMatch(page, /Voor de eigenaar/);
});

test("a message about a page the reader may not open is text, and says why", async () => {
  const planner = await signIn({ role: "planner" });
  const messages = [
    ["Dienst blijft open", "/admin/business/shifts/7f0c#chefs"],
    ["Gegevens van een klant klaar", "/admin/business/clients/7f0c"],
    ["Uren wachten", "/admin/business/hours"],
    ["Zonder pagina", undefined],
  ] as const;
  for (const [title, actionUrl] of messages) await createNotification({ userId: planner.id, type: "test", title, actionUrl });

  for (const state of ["unread", "read"]) {
    const html = await list();
    assert.deepEqual(links(html), ["/admin/business/shifts/7f0c#chefs"], state);
    for (const [title] of messages) assert.ok(html.includes(title), `${title}, ${state}`);
    assert.equal(html.match(/Je hebt geen toegang tot de pagina hierbij/g)?.length, 2, state);
    await db.update(notifications).set({ readAt: new Date() });
  }
});

test("an owner opens those pages, but not the technical ones", async () => {
  const owner = await signIn({ role: "owner" });
  for (const actionUrl of ["/admin/business/clients/7f0c", "/admin/business", "/admin/system"]) {
    await createNotification({ userId: owner.id, type: "test", title: actionUrl, actionUrl });
  }
  assert.deepEqual(links(await list()).sort(), ["/admin/business", "/admin/business/clients/7f0c"]);
});

test("a right that is taken away closes the link at once, and a second role opens more", async () => {
  const planner = await signIn({ role: "planner" });
  const [shift, client] = ["/admin/business/shifts/7f0c", "/admin/business/clients/7f0c"];
  for (const actionUrl of [shift, client]) await createNotification({ userId: planner.id, type: "test", title: actionUrl, actionUrl });
  assert.deepEqual(links(await list()), [shift]);

  await db.insert(userPermissions).values({ userId: planner.id, resource: "shifts", action: "write", effect: "revoke" });
  assert.deepEqual(links(await list()), []);

  const [role] = await db.insert(roles).values({ key: "relatiebeheer", label: "Relatiebeheer" }).returning();
  const [right] = await db.insert(permissions).values({ resource: "clients", action: "write" }).returning();
  await db.insert(rolePermissions).values({ roleId: role!.id, permissionId: right!.id });
  await db.insert(userRoles).values({ userId: planner.id, roleId: role!.id });
  const { user } = login.session as { user: { roles: string[] } };
  user.roles = ["planner", "relatiebeheer"];
  assert.deepEqual(links(await list()), [client]);
});

test("a planner marks only their own messages as read", async () => {
  const owner = await makeUser();
  await createNotification({ userId: owner.id, type: "test", title: "Voor de eigenaar" });
  const planner = await signIn({ role: "planner" });
  await createNotification({ userId: planner.id, type: "test", title: "Voor de planner" });
  const rows = await db.select().from(notifications);

  newPageView();
  const page = await NotificationsPage();
  for (const row of rows) {
    const form = new FormData();
    form.set("notificationId", row.id);
    await actionOf([page], { prop: "markReadAction" })(form);
  }
  await actionOf([page], { prop: "markAllReadAction" })(new FormData());
  const read = (await db.select().from(notifications)).filter((row) => row.readAt);
  assert.deepEqual(read.map((row) => row.title), ["Voor de planner"]);
});

test("a planner changes their own settings and nobody else's", async () => {
  const other = await makeUser();
  await db.insert(userSettings).values({ userId: other.id, prefs: {} });
  const planner = await signIn({ role: "planner" });
  newPageView();
  const page = await SettingsPage({ searchParams: Promise.resolve({}) });
  const form = new FormData();
  form.set("criticalHours", "48");
  assert.equal(await redirectOf(actionOf(page, { button: "Rooster opslaan" })(form)), "/admin/account/instellingen?ok=rooster");
  const kept = new Map((await db.select().from(userSettings)).map((row) => [row.userId, JSON.stringify(row.prefs)]));
  assert.match(kept.get(planner.id)!, /"criticalHours":48/);
  assert.equal(kept.get(other.id), "{}");
});

test("without the right the page stays closed", async () => {
  await signIn({ role: "planner", grants: ["shifts.write"] });
  for (const open of [() => NotificationsPage(), () => SettingsPage({ searchParams: Promise.resolve({}) })]) {
    newPageView();
    assert.equal(await redirectOf(open()), "/admin/planning");
  }
  login.session = null;
  newPageView();
  assert.match(await redirectOf(NotificationsPage()), /^\/login/);
});
