/** The worker that reminds a client after five days, run the way Railway runs it. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { businessSettings, clientContacts } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { mails, stubModule } from "../_support/preload";
import { makeWorkedJob, textOf } from "./_hours";

useDatabase();
// The worker reads a local settings file when it starts.
stubModule("dotenv", { config: () => ({}) });

test("the reminder goes to the contact for hours, else to the client, and holds no amount", async (t) => {
  await db.insert(businessSettings).values({ key: "hours_reminders", value: { enabled: true } });
  const sixDaysAgo = new Date(Date.now() - 6 * 24 * 3600_000);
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

  const done = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  // `require`, because stand-ins do not reach modules loaded with `import()`.
  createRequire(join(process.cwd(), "workers/_"))("./hours-reminders");
  assert.equal(await done, 0);

  assert.deepEqual(mails.map((m) => m.to), [["hours@test.invalid"], [without.client.email]]);
  for (const mail of mails) assert.doesNotMatch(textOf(mail.html), /€|224,00|360,00/);
});
