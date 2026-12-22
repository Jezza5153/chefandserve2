/** A client asks for a chef in the portal: the office hears it, by mail or else in the app. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";

import ClientRequestPage from "@/app/(client)/client/request/page";
import { db } from "@/lib/db/client";
import { clientSubmissions, emailMessages, notifications } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeClient, redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { actionOn, form, textOf } from "./_hours";

useDatabase();
afterEach(() => void delete mailService.refuse);

async function ask() {
  const owner = await signIn({ role: "owner" });
  const user = await signIn({ role: "client_user", grants: [], user: { kind: "client" } });
  const client = await makeClient({ userId: user.id });
  const page = await ClientRequestPage({ searchParams: Promise.resolve({}) });
  const send = actionOn(page, "submitPortalRequest");
  const to = await redirectOf(send(form({ roleNeeded: "sous_chef", startDate: "2027-03-01", notes: "Graag met ervaring" })));
  assert.equal(to, "/client/request?ok=1");
  const [request] = await db.select().from(clientSubmissions).where(eq(clientSubmissions.clientId, client.id));
  const bells = await db.select().from(notifications).where(eq(notifications.userId, owner.id));
  return { request: request!, bells };
}

test("a request is mailed to the office and the mail is on record", async () => {
  const { request, bells } = await ask();
  assert.equal(mails.length, 1);
  assert.match(textOf(mails[0]!.html), /2027-03-01.*Graag met ervaring/);
  const [record] = await db.select().from(emailMessages);
  assert.equal(record!.entityId, request.id);
  assert.equal(bells.length, 0);
});

test("when the mail is refused, the request is kept and the owner hears it in the app", async () => {
  mailService.refuse = "daily quota";
  const { request, bells } = await ask();
  assert.equal(request.status, "triaged");
  assert.deepEqual(bells.map((b) => b.actionUrl), [`/admin/business/inbox/client/${request.id}`]);
});
