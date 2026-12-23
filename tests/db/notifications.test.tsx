/** The bell and the list behind it. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";
import { isValidElement, type ReactElement, type ReactNode } from "react";

import { NotificationsPage } from "@/components/NotificationsPage";
import { db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";
import { getUnreadCount, listRecent, markRead } from "@/lib/integrations";

import { useDatabase } from "../_support/db";
import { makeUser } from "../_support/factories";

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
