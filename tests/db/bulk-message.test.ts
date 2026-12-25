/** A message to a group of chefs: the count on screen is the number of chefs who really got it. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefs, emailMessages, notifications } from "@/lib/db/schema";
import { previewBulkMessage, sendBulkMessage } from "@/lib/domain/bulk-message";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser } from "../_support/factories";
import { mails, mailService } from "../_support/preload";

useDatabase();
beforeEach(() => void (process.env.BULK_MESSAGE_ENABLED = "true"));
afterEach(() => void delete process.env.BULK_MESSAGE_ENABLED);

async function twoChefs() {
  const actor = await makeUser();
  const login = await makeUser({ kind: "chef" });
  const withLogin = await makeChef({ city: "Amsterdam", userId: login.id });
  const without = await makeChef({ city: "Amsterdam" });
  const seen = await previewBulkMessage({ city: "Amsterdam" });
  const send = () =>
    sendBulkMessage({
      filter: { city: "Amsterdam" },
      onderwerp: "Spoed",
      bericht: "Wie kan vanavond werken?",
      verwachtAantal: seen.ontvangers.length,
      groep: seen.groep,
      actorUserId: actor.id,
    });
  return { withLogin, without, send };
}

test("everyone gets the mail, and a chef with a login also a message in the app", async () => {
  const { send } = await twoChefs();
  assert.deepEqual(await send(), { ok: true, verstuurd: 2, alleenInApp: 0, nietBereikt: [] });
  assert.equal(mails.length, 2);
  assert.equal((await db.select().from(notifications)).length, 1);
  assert.equal((await db.select().from(emailMessages)).length, 2);
});

test("a group of the same size with another chef in it gets nothing", async () => {
  const { without, send } = await twoChefs();
  await db.update(chefs).set({ city: "Utrecht" }).where(eq(chefs.id, without.id));
  const joined = await makeChef({ city: "Amsterdam" });
  assert.deepEqual(await send(), {
    ok: false,
    error: "Er is niets verstuurd: de groep is veranderd sinds je hem bekeek. Kijk hierboven wie het nu krijgt en verstuur dan opnieuw.",
  });
  assert.equal(mails.length, 0);
  assert.equal(await db.$count(notifications), 0);

  // The chefs of the screen again: then it goes out.
  await db.update(chefs).set({ city: "Utrecht" }).where(eq(chefs.id, joined.id));
  await db.update(chefs).set({ city: "Amsterdam" }).where(eq(chefs.id, without.id));
  assert.equal((await send()).ok, true);
  assert.equal(mails.length, 2);
});

test("a refused mail is not counted as sent, and result and log say who got nothing", async () => {
  const { without, send } = await twoChefs();
  mailService.refuse = "daily limit";
  assert.deepEqual(await send(), { ok: true, verstuurd: 1, alleenInApp: 1, nietBereikt: [without.id] });
  assert.deepEqual((await db.select().from(emailMessages)).map((m) => m.status), ["failed", "failed"]);
  const [row] = await db.select().from(auditLog);
  assert.deepEqual((row!.after as { nietBereikt: string[] }).nietBereikt, [without.id]);
});
