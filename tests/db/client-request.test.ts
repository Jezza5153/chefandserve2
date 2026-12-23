/** A client asks for a chef in the portal: the office hears it, by mail and in the app. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq, sql } from "drizzle-orm";

import ClientRequestPage from "@/app/(client)/client/request/page";
import { db } from "@/lib/db/client";
import { clientSubmissions, emailMessages, errorLog, notificationRoutes, notifications } from "@/lib/db/schema";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeClient, redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { actionOn, form, textOf } from "./_hours";

useDatabase();
afterEach(() => {
  delete mailService.refuse;
  invalidateCache();
});

async function ask(more: Record<string, string> = {}, ownerStatus: "active" | "disabled" = "active") {
  const owner = await signIn({ role: "owner", user: { status: ownerStatus } });
  const user = await signIn({ role: "client_user", grants: [], user: { kind: "client" } });
  const client = await makeClient({ userId: user.id });
  const page = await ClientRequestPage({ searchParams: Promise.resolve({}) });
  const send = actionOn(page, "submitPortalRequest");
  const fields = { roleNeeded: "sous_chef", startDate: "2027-03-01", notes: "Graag met ervaring", ...more };
  const to = await redirectOf(send(null, form(fields)));
  const requests = await db.select().from(clientSubmissions).where(eq(clientSubmissions.clientId, client.id));
  assert.equal(to, `/client/request?ok=${requests.length}`);
  const bells = await db.select().from(notifications).where(eq(notifications.userId, owner.id));
  return { client, request: requests[0]!, requests, bells };
}

test("a request is mailed to the office and the mail is on record", async () => {
  const { request } = await ask();
  assert.equal(mails.length, 1);
  assert.match(textOf(mails[0]!.html), /Rol: Sous-chef.*2027-03-01.*Graag met ervaring/);
  const [record] = await db.select().from(emailMessages);
  assert.equal(record!.entityId, request.id);
});

test("the office also hears it in the app: who asks, for what and when", async () => {
  const { client, request, bells } = await ask({ headcount: "2", endDate: "2027-03-03" });
  assert.equal(bells.length, 1);
  assert.equal(bells[0]!.title, `${client.companyName} vraagt personeel aan`);
  assert.equal(bells[0]!.body, "2 × Sous-chef, maandag 1 maart 2027 t/m woensdag 3 maart 2027");
  assert.equal(bells[0]!.actionUrl, `/admin/business/inbox/client/${request.id}`);
});

test("a request that repeats is one message, and opens the list with all of its days", async () => {
  const { requests, bells } = await ask({ repeat: "on", repeatFreq: "weekly", repeatUntil: "2027-03-15" });
  assert.equal(requests.length, 3);
  assert.deepEqual(bells.map((b) => [b.body, b.actionUrl]), [
    ["1 × Sous-chef, 3 keer vanaf maandag 1 maart 2027", "/admin/business/inbox"],
  ]);
});

test("a route that is switched off stays silent, and the request is kept", async () => {
  await db.insert(notificationRoutes).values({ event: "client_portal_request", enabled: false });
  invalidateCache();
  const { requests, bells } = await ask();
  assert.equal(requests.length, 1);
  assert.ok(!bells.some((b) => b.type === "client_portal_request"));
});

test("when nobody of the office is active, the request is kept and it does not pass unseen", async (t) => {
  t.mock.method(console, "error", () => {});
  const { requests, bells } = await ask({}, "disabled");
  assert.equal(requests.length, 1);
  assert.equal(bells.length, 0);
  assert.deepEqual(mails.map((m) => m.to), [["owner@test.invalid"]]);
  assert.ok((await db.select().from(errorLog)).some((e) => /Niemand op kantoor krijgt bericht/.test(e.message)));
});

test("when the people of the office cannot be looked up, the request is kept and the owner hears it in the app", async (t) => {
  t.mock.method(console, "error", () => {});
  await db.execute(sql`alter table notification_routes rename to notification_routes_away`);
  t.after(() => db.execute(sql`alter table notification_routes_away rename to notification_routes`));
  const { requests, bells } = await ask();
  assert.equal(requests.length, 1);
  assert.deepEqual(bells.map((b) => b.type), ["lead.mail_failed"]);
});

test("when the mail is refused, the request is kept and the owner hears it in the app, once", async () => {
  mailService.refuse = "daily quota";
  const { request, bells } = await ask();
  assert.equal(request.status, "triaged");
  assert.deepEqual(bells.map((b) => [b.type, b.actionUrl]), [
    ["client_portal_request", `/admin/business/inbox/client/${request.id}`],
  ]);
  assert.ok((await db.select().from(errorLog)).some((e) => /klant-aanvraag niet verstuurd/.test(e.message)));
});
