/** The worker that reminds a client after five days, run the way Railway runs it. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { businessSettings, clientContacts, clients, notificationPrefs } from "@/lib/db/schema";
import { recipientsForClient } from "@/lib/domain/client-recipients";

import { useDatabase } from "../_support/db";
import { makeUser } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";
import { makeWorkedJob, textOf } from "./_hours";

useDatabase();
// The worker reads a local settings file when it starts.
stubModule("dotenv", { config: () => ({}) });

const sixDaysAgo = new Date(Date.now() - 6 * 24 * 3600_000);

async function runWorker(t: TestContext): Promise<number> {
  await db.insert(businessSettings).values({ key: "hours_reminders", value: { enabled: true } });
  const done = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  // `require`, because stand-ins do not reach modules loaded with `import()`.
  const load = createRequire(join(process.cwd(), "workers/_"));
  delete load.cache[load.resolve("./hours-reminders")];
  load("./hours-reminders");
  return done;
}

test("the reminder goes to the contact for hours, else to the client, and holds no amount", async (t) => {
  const [withContact, without] = [
    await makeWorkedJob({ status: "submitted", submittedAt: sixDaysAgo }),
    await makeWorkedJob({ status: "submitted", submittedAt: new Date(sixDaysAgo.getTime() + 1000) }),
  ];
  await db.insert(clientContacts).values([
    { clientId: withContact.client.id, name: "Uren", email: "hours@test.invalid", role: "hours_approval" },
    { clientId: withContact.client.id, name: "Planning", email: "planning@test.invalid", role: "planning" },
    {
      clientId: without.client.id,
      name: "Uren",
      email: "silent@test.invalid",
      role: "hours_approval",
      receivesNotifications: false,
    },
  ]);

  assert.equal(await runWorker(t), 0);

  assert.deepEqual(mails.map((m) => m.to), [["hours@test.invalid"], [without.client.email]]);
  for (const mail of mails) assert.doesNotMatch(textOf(mail.html), /€|224,00|360,00/);
});

test("the reminder goes to the same addresses as the first mail, whatever is filled in", async (t) => {
  type Case = { contact?: string; off?: true; email?: string; billingEmail?: string; muted?: boolean };
  const cases: [Case, string[]][] = [
    [{ email: "main1@test.invalid", billingEmail: "bill1@test.invalid" }, ["main1@test.invalid"]],
    [{ contact: " Hours2@Test.invalid ", email: "main2@test.invalid" }, ["hours2@test.invalid"]],
    [{ contact: "hours3@test.invalid", off: true, email: "main3@test.invalid" }, ["main3@test.invalid"]],
    [{ contact: " ", email: "main4@test.invalid" }, ["main4@test.invalid"]],
    [{ contact: "onbekend", email: "", billingEmail: "bill5@test.invalid" }, ["bill5@test.invalid"]],
    [{ email: "  ", billingEmail: " Bill6@test.invalid" }, ["bill6@test.invalid"]],
    [{ contact: "uren@", email: "a7@test.invalid, B7@test.invalid;a7@test.invalid" }, ["a7@test.invalid", "b7@test.invalid"]],
    [{ contact: "Uren Test <hours8@test.invalid>", email: "main8@test.invalid" }, ["hours8@test.invalid"]],
    [{ contact: "hours9@test.invalid", email: "main9@test.invalid", muted: true }, []],
    [{ email: "main10@test.invalid", muted: false }, ["main10@test.invalid"]],
    [{}, []],
  ];
  for (const [i, [{ contact, off, email = null, billingEmail = null, muted }, expected]] of cases.entries()) {
    const { client } = await makeWorkedJob({ status: "submitted", submittedAt: new Date(sixDaysAgo.getTime() + i * 1000) });
    const userId = muted === undefined ? null : (await makeUser({ kind: "client" })).id;
    if (userId) await db.insert(notificationPrefs).values({ userId, prefs: { hours_ready_to_sign: !muted } });
    await db.update(clients).set({ email, billingEmail, userId }).where(eq(clients.id, client.id));
    if (contact !== undefined) {
      await db
        .insert(clientContacts)
        .values({ clientId: client.id, name: "Uren", email: contact, role: "hours_approval", receivesNotifications: !off });
    }
    assert.deepEqual(await recipientsForClient(client.id, "hours_ready_to_sign"), expected, `client ${i + 1} on the page`);
  }

  assert.equal(await runWorker(t), 0);
  assert.deepEqual(mails.map((m) => m.to), cases.map(([, expected]) => expected).filter((to) => to.length > 0));
});
