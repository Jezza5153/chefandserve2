/** Mail that comes in: read, marked as urgent when it cannot wait, and put before the right people. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { POST as mailArrives } from "@/app/api/webhooks/resend-inbound/route";
import { db } from "@/lib/db/client";
import { inboundMessages, inboxAccess, inboxes, notifications, roles, userRoles, users } from "@/lib/db/schema";
import { processInboundEmail } from "@/lib/domain/inbound";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser, signIn } from "../_support/factories";

useDatabase();

const bells = () => db.select().from(notifications);

/** A mail as the mail service delivers it, signed. */
async function arrives(data: Record<string, unknown>) {
  process.env.RESEND_INBOUND_SECRET = "whsec_dGVzdA==";
  const body = JSON.stringify({ type: "email.received", data: { to: ["planning@test.invalid"], ...data } });
  const signature = createHmac("sha256", Buffer.from("dGVzdA==", "base64")).update(`1.2.${body}`).digest("base64");
  const headers = { "svix-id": "1", "svix-timestamp": "2", "svix-signature": `v1,${signature}` };
  const answer = await mailArrives(new Request("https://app.test.invalid", { method: "POST", body, headers }));
  delete process.env.RESEND_INBOUND_SECRET;
  assert.equal(answer.status, 200);
  return (await db.select().from(inboundMessages))[0]!;
}

test("a chef who is ill: urgent, and every owner sees it", async () => {
  const first = await signIn({ role: "owner" });
  const second = await makeUser({ status: "active" });
  const [role] = await db.select().from(roles);
  await db.insert(userRoles).values({ userId: second.id, roleId: role!.id });
  const chef = await makeChef();

  const res = await processInboundEmail({
    fromRaw: `${chef.fullName} <${chef.email}>`,
    to: "planning@test.invalid",
    subject: "Vanavond",
    bodyText: "Goedemorgen, ik ben ziek en kan niet werken.",
  });
  assert.equal(res.category, "urgent");
  const got = await bells();
  assert.deepEqual(got.map((b) => b.userId).sort(), [first.id, second.id].sort());
  assert.match(got[0]!.title, /Spoed van Chef/);
});

test("an answer to an old sick report is not urgent, also in an HTML mail", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const row = await arrives({
    from: chef.email,
    subject: "Re: Ziekmelding",
    message_id: "m1",
    html:
      "<html><head><style>p{color:red}</style></head><body><p>Ik ben er zaterdag weer&nbsp;bij.</p>" +
      '<div class="gmail_quote"><div>Op ma 14 dec 2026 om 08:12 schreef Kantoor &lt;info@test.invalid&gt;:<br></div>' +
      "<blockquote><p>Je bent dus ziek, beterschap.</p></blockquote></div></body></html>",
  });
  assert.equal(row.category, "question");
  assert.match(row.bodyPreview!, /^Ik ben er zaterdag weer bij\.\n/);
});

test("words split by the marks of an HTML mail are still read", async () => {
  const row = await arrives({
    from: "iemand@test.invalid",
    subject: "Zaterdag",
    message_id: "m2",
    html: "<div>Ik kan&nbsp;<b>niet</b> komen,</div><div>sorry.</div>",
  });
  assert.equal(row.category, "urgent");
});

test("an apostrophe written as a code of an HTML mail is read as one", async () => {
  for (const code of ["&#39;", "&rsquo;", "&#8217;"]) {
    await db.delete(inboundMessages);
    const row = await arrives({ from: "iemand@test.invalid", subject: "Tonight", html: `<p>I can${code}t make it</p>` });
    assert.equal(row.category, "urgent", code);
  }
});

test("an unknown sender who asks for a hospital cook gets no alarm", async () => {
  await signIn({ role: "owner" });
  const res = await processInboundEmail({ fromRaw: "hr@test.invalid", subject: "ziekenhuis Oost zoekt een kok" });
  assert.equal(res.category, "other");
  assert.equal((await bells()).length, 0);
});

test("the people of the inbox get it; when they have all left, the owners do", async () => {
  const owner = await signIn({ role: "owner" });
  const planner = await makeUser({ status: "active" });
  const [box] = await db.insert(inboxes).values({ address: "planning@test.invalid", label: "Planning" }).returning();
  await db.insert(inboxAccess).values({ inboxId: box!.id, userId: planner.id });
  const mail = { fromRaw: "gast@test.invalid", to: "planning@test.invalid", subject: "Spoed" };

  await processInboundEmail({ ...mail, providerMessageId: "a" });
  assert.deepEqual((await bells()).map((b) => b.userId), [planner.id]);

  await db.update(users).set({ status: "disabled" }).where(eq(users.id, planner.id));
  await processInboundEmail({ ...mail, providerMessageId: "b" });
  assert.deepEqual((await bells()).map((b) => b.userId).sort(), [planner.id, owner.id].sort());
});
