/** The nightly job about documents that run out: what a chef hears, once, and only when those messages are on. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, notifications } from "@/lib/db/schema";
import { addDaysToKey, amsterdamDayKey, formatDutchDay, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";

useDatabase();
stubModule("dotenv", { config: () => ({}) });
afterEach(() => void delete process.env.DOCUMENT_CHEF_MESSAGES_ENABLED);

const load = createRequire(join(process.cwd(), "workers/_"));
async function run(t: TestContext) {
  const exit = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  delete load.cache[load.resolve("./document-expiry")];
  load("./document-expiry");
  assert.equal(await exit, 0);
  await new Promise((resolve) => setImmediate(resolve));
}

const day = (n: number) => addDaysToKey(amsterdamDayKey(new Date()), n);
const inWords = (n: number) => formatDutchDay(day(n), { dateStyle: "long" });

async function chefWith(idExpiresAt: string | null, ...docs: [type: typeof chefDocuments.$inferInsert.type, last: number][]) {
  const user = await makeUser({ kind: "chef" });
  const chef = await makeChef({ userId: user.id, idExpiresAt });
  const rows = await db
    .insert(chefDocuments)
    .values(docs.map(([type, last]) => ({
      chefId: chef.id, type, filename: "J Jansen 123456782.pdf", r2Key: crypto.randomUUID(),
      status: "verified" as const, expiresAt: parseDutchDateTime(day(last), "12:00"),
    })))
    .returning();
  return {
    states: async () => (await db.select().from(chefDocuments).where(eq(chefDocuments.chefId, chef.id))).map((d) => d.status).sort(),
    told: async () =>
      (await db.select().from(notifications).where(eq(notifications.userId, user.id)).orderBy(notifications.createdAt))
        .map((n) => [n.title, n.body, n.actionUrl]),
    ids: rows.map((r) => r.id),
  };
}
const line = (last: number) => `Geldig tot en met ${inWords(last)}. Zet een nieuw exemplaar bij Mijn documenten.`;

test("with the messages off a document still runs out, and nobody hears about it", async (t) => {
  const chef = await chefWith(day(-1), ["id_document", -1], ["certificate", 0], ["certificate", 20]);
  await run(t);
  assert.deepEqual(await chef.states(), ["expired", "verified", "verified"]);
  assert.deepEqual(await chef.told(), []);
  assert.equal(mails.length, 0);
});

test("a chef hears the kind and the date, with the way to the own documents, and never the file name", async (t) => {
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const id = await chefWith(day(-1), ["id_document", -1]);
  const today = await chefWith(null, ["certificate", 0]);
  const soon = await chefWith(null, ["bank_card", 1], ["other", 30], ["certificate", 31]);
  await run(t);
  assert.deepEqual(await id.told(), [["Je ID-bewijs is verlopen", line(-1), "/chef/documenten"]]);
  assert.deepEqual(await today.states(), ["verified"], "the last day still counts");
  assert.deepEqual(await today.told(), [["Je certificaat verloopt vandaag", line(0), "/chef/documenten"]]);
  assert.deepEqual(await soon.told(), [
    ["De kopie van je bankpas verloopt binnen 1 dag", line(1), "/chef/documenten"],
    ["Een document van jou verloopt binnen 30 dagen", line(30), "/chef/documenten"],
  ]);
  const written = JSON.stringify([await db.select().from(notifications), await db.select().from(auditLog)]);
  assert.doesNotMatch(written, /Jansen|123456782|\.pdf/);

  await run(t);
  assert.equal((await soon.told()).length, 2, "once in thirty days");
  assert.equal((await id.told()).length, 1);
});

test("front and back of one ID are one message, also a day later", async (t) => {
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const soon = await chefWith(day(10), ["id_copy_front", 10], ["id_copy_back", 10]);
  const over = await chefWith(day(-1), ["id_copy_front", -1], ["id_copy_back", -1]);
  await run(t);
  await run(t);
  assert.deepEqual((await soon.told()).map(([title]) => title), ["Je ID-bewijs verloopt binnen 10 dagen"]);
  assert.deepEqual((await over.told()).map(([title]) => title), ["Je ID-bewijs is verlopen"]);
  assert.deepEqual(await over.states(), ["expired", "expired"]);
});

test("nothing is said about an ID that a newer one replaced", async (t) => {
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const chef = await chefWith(day(900), ["id_document", -1], ["id_document", 5], ["id_document", 900]);
  await run(t);
  assert.deepEqual(await chef.states(), ["expired", "verified", "verified"]);
  assert.deepEqual(await chef.told(), []);
});
