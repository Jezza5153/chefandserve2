/** The bell and the list behind it. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";
import { isValidElement, type ReactElement, type ReactNode } from "react";

import AdminNotificationsPage from "@/app/(admin)/admin/notifications/page";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { NotificationsPage } from "@/components/NotificationsPage";
import { db } from "@/lib/db/client";
import { notifications, users } from "@/lib/db/schema";
import { startImpersonation, stopImpersonation } from "@/lib/domain/impersonation";
import {
  createNotification,
  createNotificationsFanOut,
  getUnreadCount,
  listRecent,
  markAllRead,
  markRead,
  notifyUser,
} from "@/lib/integrations";

import { useDatabase } from "../_support/db";
import { makeUser, signIn } from "../_support/factories";
import { show, words } from "./_chef-portal";

useDatabase();

const add = (userId: string, title: string, more: Partial<typeof notifications.$inferInsert> = {}) =>
  db.insert(notifications).values({ userId, type: "test", title, ...more });

/** No browser here: walk through the page and press the link that leads to `href`. */
function press(node: ReactNode, href: string): boolean {
  if (Array.isArray(node)) return node.some((child) => press(child, href));
  if (!isValidElement<{ href?: string; onClick?: () => void; children?: ReactNode }>(node)) return false;
  if (node.props.href === href && node.props.onClick) {
    node.props.onClick();
    return true;
  }
  // A button of a form, which only renders for real.
  if (node.type === SubmitButton) return false;
  if (typeof node.type === "function") return press((node.type as (p: unknown) => ReactElement)(node.props), href);
  return press(node.props.children, href);
}

/** How many rows the database sends back for `run`. */
async function rowsFor(t: TestContext, run: () => Promise<unknown>) {
  let rows = 0;
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  globalThis.fetch = async (input, init) => {
    const answer = await real(input, init);
    rows += ((await answer.clone().json()) as { rows: unknown[] }).rows.length;
    return answer;
  };
  await run();
  globalThis.fetch = real;
  return rows;
}

test("the bell counts the unread notifications of this person, and the database does the counting", async (t) => {
  const [me, other] = [await makeUser(), await makeUser()];
  for (let i = 0; i < 30; i++) await add(me.id, `Melding ${i}`);
  await add(me.id, "Gelezen", { readAt: new Date() });
  await add(other.id, "Van een ander");

  let unread = -1;
  const rows = await rowsFor(t, async () => (unread = await getUnreadCount(me.id)));
  assert.deepEqual([unread, rows], [30, 1]);
  assert.equal(await getUnreadCount((await makeUser()).id), 0);
});

test("opening a notification by its text marks that one as read", async () => {
  const me = await makeUser();
  await add(me.id, "Nieuwe uren", { actionUrl: "/admin/business/hours" });
  await add(me.id, "Nieuwe aanvraag", { actionUrl: "/admin/business/inbox" });
  let marked: Promise<unknown> | undefined;
  const page = async () => (
    <NotificationsPage
      rows={await listRecent(me.id)}
      unreadCount={await getUnreadCount(me.id)}
      markReadAction={(form) => {
        marked = markRead({ notificationId: String(form.get("notificationId")), userId: me.id });
      }}
      markAllReadAction={() => assert.fail("only one was opened")}
    />
  );
  assert.ok(press(await page(), "/admin/business/hours"));
  assert.equal(await marked, true);
  const read = await db.select().from(notifications).where(sql`${notifications.readAt} is not null`);
  assert.deepEqual(read.map((n) => n.title), ["Nieuwe uren"]);

  marked = undefined;
  assert.ok(press(await page(), "/admin/business/hours"), "it can be opened again");
  assert.equal(marked, undefined, "and is not marked twice");
});

test("a page still opens when marking as read fails", async () => {
  const me = await makeUser();
  await add(me.id, "Nieuwe uren", { actionUrl: "/admin/business/hours" });
  const page = (
    <NotificationsPage
      rows={await listRecent(me.id)}
      unreadCount={1}
      markReadAction={() => Promise.reject(new Error("offline"))}
      markAllReadAction={() => {}}
    />
  );
  assert.ok(press(page, "/admin/business/hours"));
  await new Promise((resolve) => setImmediate(resolve));
});

/* ----- what is private to one person ------------------------------------------------------ */

const ASIDE = /Je kijkt met iemand mee\. Herinneringen aan de eigen taken en afspraken van die persoon staan hier niet bij\./;
const page = async () => words(await show(await AdminNotificationsPage(), "/admin/notifications"));

test("whoever looks along as somebody does not read, count or tick off the reminders of that person", async () => {
  const owner = await signIn({ role: "owner" });
  await add(owner.id, "Herinnering: Tandarts bellen", { type: "office_reminder" });
  await add(owner.id, "Nieuwe aanvraag", { type: "client_portal_request" });
  assert.match(await page(), /Tandarts bellen/);
  assert.doesNotMatch(await page(), ASIDE);

  const admin = await signIn({ role: "super_admin", grants: [] });
  await startImpersonation(owner.id, admin.id);
  const text = await page();
  assert.match(text, ASIDE);
  assert.match(text, /Nieuwe aanvraag/);
  assert.doesNotMatch(text, /Tandarts/);
  assert.equal(await getUnreadCount(owner.id), 1);
  assert.deepEqual((await listRecent(owner.id)).map((n) => n.title), ["Nieuwe aanvraag"]);

  const [reminder] = await db.select().from(notifications).where(eq(notifications.type, "office_reminder"));
  await markRead({ notificationId: reminder!.id, userId: owner.id });
  assert.equal(await markAllRead(owner.id), 1);
  await stopImpersonation();
  assert.deepEqual([await getUnreadCount(owner.id), (await listRecent(owner.id)).length], [1, 2], "still waiting for the owner");
});

test("looking along with an account that is closed meanwhile: the own reminders are there, and the page says nothing about looking along", async () => {
  const owner = await signIn({ role: "owner" });
  const admin = await signIn({ role: "super_admin", grants: [] });
  await add(admin.id, "Herinnering: Back-up nakijken", { type: "office_reminder" });
  await startImpersonation(owner.id, admin.id);
  assert.match(await page(), ASIDE);
  await db.update(users).set({ status: "disabled" }).where(eq(users.id, owner.id));
  const text = await page();
  assert.match(text, /Back-up nakijken/);
  assert.doesNotMatch(text, ASIDE);
  assert.equal(await getUnreadCount(admin.id), 1);
});

test("a message that cannot be stored is in the log with its kind and the person, without what it says", async (t) => {
  const { id: userId } = await makeUser();
  const said: unknown[] = [];
  t.mock.method(console, "error", (...parts: unknown[]) => void said.push(...parts));
  const message = { type: "office_reminder", title: "Herinnering: Tandarts bellen", body: "Op je lijstje gezet" };
  await db.execute(sql`alter table notifications rename to notifications_away`);
  try {
    assert.deepEqual(await createNotification({ ...message, userId }), { ok: false });
    await notifyUser({ ...message, userId, push: true });
    await createNotificationsFanOut([userId], message);
  } finally {
    await db.execute(sql`alter table notifications_away rename to notifications`);
  }
  assert.deepEqual(said, ["create", "create", "fan-out"].map((what) => `[notifications] ${what} failed: office_reminder for ${userId}`));
});
