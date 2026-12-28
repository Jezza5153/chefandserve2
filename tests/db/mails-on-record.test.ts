/** Mails in the name of the owner and mails to an account: who gets a copy, and what is on record. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { emailMessages, users } from "@/lib/db/schema";
import { requestRecovery } from "@/lib/domain/recovery";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser } from "../_support/factories";
import { mails } from "../_support/preload";
import { actor, ask, run } from "./_tools";

useDatabase();

const OWNER = "nieuw-adres@test.invalid";
/** The owner has changed the login address in the app; the setting still holds the old one. */
async function owner() {
  const ctx = await actor();
  await db.update(users).set({ email: OWNER }).where(eq(users.id, ctx.actor.requestedByUserId));
  return ctx;
}
const text = { subject: "Morgen", body: "Tot morgen." };
const onRecord = async () =>
  (await db.select().from(emailMessages)).map((m) => [m.toEmail, m.template, m.entityType, m.entityId]).sort();

test("a mail the assistant sends to a chef or client: copy and answers to the owner's own address, on record with who it is", async () => {
  const ctx = await owner();
  const chef = await makeChef({ email: "chef@test.invalid" });
  const client = await makeClient({ email: "hotel@test.invalid" });
  await ask("email.send_to_chef", { chefId: chef.id, ...text }, ctx);
  await ask("email.send_to_client", { clientId: client.id, ...text }, ctx);
  assert.deepEqual(mails.map((m) => [m.to, m.cc, m.reply_to]), [
    [["chef@test.invalid"], [OWNER], OWNER],
    [["hotel@test.invalid"], [OWNER], OWNER],
  ]);
  assert.deepEqual(await onRecord(), [
    ["chef@test.invalid", "OwnerMessageEmail", "chefs", chef.id],
    ["hotel@test.invalid", "OwnerMessageEmail", "clients", client.id],
    [OWNER, "OwnerMessageEmail", "chefs", chef.id],
    [OWNER, "OwnerMessageEmail", "clients", client.id],
  ].sort());
});

test("a mail to the owner himself goes there once", async () => {
  const ctx = await owner();
  const to = OWNER.replace("nieuw", "Nieuw");
  await ask("email.send", { to, ...text }, ctx);
  assert.deepEqual(mails.map((m) => [m.to, m.cc]), [[[to], undefined]]);
});

test("a mail that cannot go to the person says so when asked", async (t: TestContext) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  const ctx = await owner();
  type Status = { messages: { status: string; probleem: string | null }[] };
  const status = () => ask<Status>("email.status", { toEmail: "gast@kitchen.example" }, ctx);

  assert.notEqual((await run("email.send", { to: "gast@kitchen.example", ...text }, ctx)).status, "ok");
  const held = await status();
  assert.equal(held.data.messages[0]!.status, "niet naar de ontvanger gestuurd");
  assert.match(held.data.messages[0]!.probleem!, /Mail staat uit/);
  assert.match(held.summary, /⚠ 1 niet goed aangekomen/);
});

test("a mail to set a new password is on record with whose account it is", async () => {
  const user = await makeUser({ kind: "internal", status: "active", passwordHash: "x", totpEnabled: true });
  await requestRecovery({ email: user.email, intent: "password", origin: "https://app.test.invalid" });
  assert.equal(mails.length, 1);
  const [row] = await db.select().from(emailMessages);
  assert.deepEqual([row!.template, row!.entityType, row!.entityId, row!.userId], ["RecoveryEmail", "users", user.id, user.id]);
});
