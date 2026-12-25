/** Somebody whose data was erased writes to us again through a form of the site. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import {
  chefSubmissions, clientSubmissions, formFields, forms, formSections, notificationRoutes, notifications, privacyErasureTombstones,
} from "@/lib/db/schema";
import { submitApplication } from "@/lib/domain/applications";
import { submitClientRequest } from "@/lib/domain/client-requests";
import { submitContactMessage } from "@/lib/domain/contact-messages";
import { isErasedResubmission, tombstoneHash } from "@/lib/domain/privacy-subject";
import { env } from "@/lib/env";
import { handleJotformWebhook } from "@/lib/intake/handler";
import { eventsOf, invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";

useDatabase();

const ADDRESS = "weg@test.invalid";
const forgotten = () => db.insert(privacyErasureTombstones).values({ hashedEmail: tombstoneHash(ADDRESS) });
async function publish(id: string, keys: ("full_name" | "company" | "email")[]) {
  await db.insert(forms).values({ id, slug: id, title: id, status: "published" });
  await db.insert(formSections).values({ id, formId: id, title: id });
  await db.insert(formFields).values(
    keys.map((key, sortOrder) => ({
      id: `${id}-${key}`, formId: id, sectionId: id, key, type: key === "email" ? ("email" as const) : ("text" as const), label: key, required: true, sortOrder,
    })),
  );
}
/** What the old application and request forms still send. */
const oldForm = (kind: "chef" | "client") => async (email: string) =>
  handleJotformWebhook(
    new Request(`https://app.test.invalid/api/intake/${kind}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ submissionID: "1", formID: "2", rawRequest: JSON.stringify({ q3_naam: "Sam Kok", q4_email: email }) }),
    }),
    kind,
  );
const contact = (email: string) => submitContactMessage({ name: "Sam Kok", email, message: "Bel mij" });
type Way = { table: typeof chefSubmissions | typeof clientSubmissions; send: (email: string) => Promise<{ ok: boolean }> };
const ways: Record<string, Way> = {
  "the request form": {
    table: clientSubmissions,
    send: async (email) => {
      await publish("client-request", ["full_name", "company", "email"]);
      return submitClientRequest({ values: { full_name: "Sam Kok", company: "Hotel Test", email } });
    },
  },
  "the contact form": { table: clientSubmissions, send: contact },
  "the application form": {
    table: chefSubmissions,
    send: async (email) => {
      await publish("chef-apply", ["full_name", "email"]);
      return submitApplication({ values: { full_name: "Sam Kok", email } });
    },
  },
  "the old application form": { table: chefSubmissions, send: oldForm("chef") },
  "the old request form": { table: clientSubmissions, send: oldForm("client") },
};

for (const [name, { table, send }] of Object.entries(ways)) {
  test(`${name}: kept apart, whoever handles privacy hears it, and nothing goes to the address`, async () => {
    invalidateCache();
    await forgotten();
    // The sender reads the same as anybody else.
    assert.ok((await send(` ${ADDRESS.toUpperCase()} `.trim())).ok);
    const [row] = await db.select().from(table);
    assert.ok(isErasedResubmission(row!.rejectedReason));
    assert.equal(row!.status, "triaged");
    assert.deepEqual(mails.map((m) => /^AVG:/.test(m.subject)), [true]);
    assert.ok(!mails.some((m) => m.to.includes(ADDRESS)));
    const kind = table === chefSubmissions ? "chef" : "client";
    assert.ok(mails[0]!.html.includes(`${env.NEXT_PUBLIC_APP_URL}/admin/business/inbox/${kind}/${row!.id}`), "a whole address to click");
  });

  test(`${name}: somebody else goes to the office as always`, async () => {
    invalidateCache();
    await forgotten();
    assert.ok((await send("anders@test.invalid")).ok);
    const [row] = await db.select().from(table);
    assert.deepEqual([row!.status, row!.rejectedReason], ["new", null]);
    assert.ok(mails.length > 0 && !mails.some((m) => /^AVG:/.test(m.subject)));
  });
}

test("an old form that comes in twice is kept once, and is told once", async () => {
  invalidateCache();
  await forgotten();
  for (let i = 0; i < 2; i++) assert.equal((await oldForm("chef")(ADDRESS)).status, 200);
  assert.equal(await db.$count(chefSubmissions), 1);
  assert.equal(mails.length, 1);
});

for (const [name, kind] of [
  ["the contact form", "client"],
  ["the application form", "chef"],
  ["the old request form", "client"],
] as const) {
  test(`${name}: when the mail about it does not leave, whoever handles privacy reads it in the app`, async (t) => {
    const { table, send } = ways[name]!;
    invalidateCache();
    const owner = await signIn({ role: "owner" });
    await forgotten();
    await send(ADDRESS);
    assert.equal((await db.select().from(notifications)).length, 0);

    for (const one of [clientSubmissions, chefSubmissions, forms]) await db.delete(one);
    mailService.refuse = "daily quota";
    t.after(() => void delete mailService.refuse);
    await send(ADDRESS);
    const [row] = await db.select().from(table);
    const [bell, ...more] = await db.select().from(notifications);
    assert.equal(more.length, 0);
    assert.deepEqual([bell!.userId, bell!.actionUrl], [owner.id, `/admin/business/inbox/${kind}/${row!.id}`]);
    // It says where to look, not who it is.
    assert.doesNotMatch(`${bell!.title} ${bell!.body}`, /Sam|Kok|@/);
  });
}

test("with the mail set to an address outside, the owner still reads it in the app, and their own settings show it", async (t) => {
  invalidateCache();
  t.after(() => invalidateCache());
  const owner = await signIn({ role: "owner" });
  await db.insert(notificationRoutes).values({ event: "privacy_request", recipients: ["privacy@bureau.test.invalid"], enabled: true });
  const shown = (await eventsOf(owner.id)).find((e) => e.event === "privacy_request")!;
  assert.deepEqual([shown.listed, shown.evenWhenOff], [true, true]);

  await forgotten();
  mailService.refuse = "daily quota";
  t.after(() => void delete mailService.refuse);
  await contact(ADDRESS);
  assert.deepEqual((await db.select().from(notifications)).map((n) => [n.userId, n.type]), [[owner.id, "privacy_request"]]);
});

test("with that message switched off for everybody, the owner still reads in the app that somebody came back", async (t) => {
  invalidateCache();
  t.after(() => invalidateCache());
  const owner = await signIn({ role: "owner" });
  await db.insert(notificationRoutes).values({ event: "privacy_request", recipients: [], enabled: false });
  await forgotten();
  await contact(ADDRESS);
  assert.equal(mails.length, 0);
  const [row] = await db.select().from(clientSubmissions);
  const told = await db.select().from(notifications);
  assert.deepEqual(told.map((n) => [n.userId, n.actionUrl]), [[owner.id, `/admin/business/inbox/client/${row!.id}`]]);
  assert.doesNotMatch(JSON.stringify(told), /Sam|Kok|weg@/);
});
