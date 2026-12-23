/** Somebody whose data was erased writes to us again through a form of the site. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { clientSubmissions, formFields, forms, formSections, notifications, privacyErasureTombstones } from "@/lib/db/schema";
import { submitClientRequest } from "@/lib/domain/client-requests";
import { submitContactMessage } from "@/lib/domain/contact-messages";
import { isErasedResubmission, tombstoneHash } from "@/lib/domain/privacy-subject";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";

useDatabase();

const ADDRESS = "weg@test.invalid";
const forgotten = () => db.insert(privacyErasureTombstones).values({ hashedEmail: tombstoneHash(ADDRESS) });
async function requestForm() {
  const id = "client-request";
  await db.insert(forms).values({ id, slug: id, title: id, status: "published" });
  await db.insert(formSections).values({ id, formId: id, title: id });
  await db.insert(formFields).values(
    (["full_name", "company", "email"] as const).map((key, sortOrder) => ({
      id: key, formId: id, sectionId: id, key, type: key === "email" ? ("email" as const) : ("text" as const), label: key, required: true, sortOrder,
    })),
  );
}
const ways = {
  "the request form": async (email: string) => {
    await requestForm();
    return submitClientRequest({ values: { full_name: "Sam Kok", company: "Hotel Test", email } });
  },
  "the contact form": (email: string) => submitContactMessage({ name: "Sam Kok", email, message: "Bel mij" }),
};

for (const [name, send] of Object.entries(ways)) {
  test(`${name}: kept apart, whoever handles privacy hears it, and nothing goes to the address`, async () => {
    invalidateCache();
    await forgotten();
    // The sender reads the same as anybody else.
    assert.ok((await send(` ${ADDRESS.toUpperCase()} `.trim())).ok);
    const [row] = await db.select().from(clientSubmissions);
    assert.ok(isErasedResubmission(row!.rejectedReason));
    assert.equal(row!.status, "triaged");
    assert.deepEqual(mails.map((m) => /^AVG:/.test(m.subject)), [true]);
    assert.ok(!mails.some((m) => m.to.includes(ADDRESS)));
  });

  test(`${name}: somebody else goes to the office as always`, async () => {
    invalidateCache();
    await forgotten();
    assert.ok((await send("anders@test.invalid")).ok);
    const [row] = await db.select().from(clientSubmissions);
    assert.deepEqual([row!.status, row!.rejectedReason], ["new", null]);
    assert.ok(mails.length > 0 && !mails.some((m) => /^AVG:/.test(m.subject)));
  });
}

test("when the mail about it does not leave, whoever handles privacy reads it in the app", async (t) => {
  invalidateCache();
  const owner = await signIn({ role: "owner" });
  await forgotten();
  await ways["the contact form"](ADDRESS);
  assert.equal((await db.select().from(notifications)).length, 0);

  mailService.refuse = "daily quota";
  t.after(() => void delete mailService.refuse);
  const sent = await ways["the contact form"](ADDRESS);
  const [bell, ...more] = await db.select().from(notifications);
  assert.equal(more.length, 0);
  assert.deepEqual([bell!.userId, bell!.actionUrl], [owner.id, `/admin/business/inbox/client/${sent.ok && sent.submissionId}`]);
  // It says where to look, not who it is.
  assert.doesNotMatch(`${bell!.title} ${bell!.body}`, /Sam|Kok|@/);
});
