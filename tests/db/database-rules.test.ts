/** Rules the database keeps by itself, whatever the code does: migration 0090. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeShift, makeUser } from "../_support/factories";

useDatabase();

const file = readFileSync("drizzle/0090_one_login_sane_shifts.sql", "utf8");
const migrate = async () => {
  for (const step of file.split("--> statement-breakpoint")) await db.execute(sql.raw(step));
};
const checks = [...file.matchAll(/^--   (SELECT[\s\S]*?;)$/gm)].map((m) => m[1]!.replace(/^--/gm, ""));
const found = async () => {
  const answers = [];
  for (const check of checks) answers.push((await db.execute(sql.raw(check))).rows.length);
  return answers;
};
const breaks = (rule: string) => (e: Error) => `${e.message} ${(e.cause as Error | undefined)?.message}`.includes(rule);

test("a login opens one chef, and one client", async () => {
  const { id: userId } = await makeUser();
  const chef = await makeChef({ userId });
  const client = await makeClient({ userId });
  await assert.rejects(makeChef({ userId }), breaks("chefs_one_login_unique"));
  await assert.rejects(makeClient({ userId }), breaks("clients_one_login_unique"));

  // Somebody who left keeps their record; the login can go to a new one.
  await db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, chef.id));
  await db.update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id));
  await makeChef({ userId });
  await makeClient({ userId });
});

test("chefs and clients without a login can be as many as there are", async () => {
  for (let n = 0; n < 2; n++) {
    await makeChef();
    await makeClient();
  }
});

test("a shift ends after it starts, and asks for somebody", async () => {
  const { id: clientId } = await makeClient();
  const startsAt = new Date("2027-01-15T16:00:00Z");
  for (const endsAt of [startsAt, new Date("2027-01-15T15:00:00Z")]) {
    await assert.rejects(makeShift({ clientId, startsAt, endsAt }), breaks("shifts_end_after_start"));
  }
  await assert.rejects(makeShift({ clientId, headcount: 0 }), breaks("shifts_headcount_positive"));
});

test("the checks before the migration find what would stop it, and it can run twice", async () => {
  assert.equal(checks.length, 2);
  await db.execute(sql`DROP INDEX chefs_one_login_unique, clients_one_login_unique`);
  await db.execute(sql`ALTER TABLE shifts DROP CONSTRAINT shifts_end_after_start, DROP CONSTRAINT shifts_headcount_positive`);
  const { id: userId } = await makeUser();
  const [, second] = [await makeChef({ userId }), await makeChef({ userId })];
  const { id: clientId } = await makeClient();
  await makeShift({ clientId, headcount: 0 });
  assert.deepEqual(await found(), [1, 1]);
  await assert.rejects(migrate(), breaks("chefs_one_login_unique"));

  await db.update(chefs).set({ userId: null }).where(eq(chefs.id, second.id));
  await db.execute(sql`UPDATE shifts SET headcount = 1`);
  assert.deepEqual(await found(), [0, 0]);
  await migrate();
  await migrate();
  await assert.rejects(makeShift({ clientId, headcount: 0 }), breaks("shifts_headcount_positive"));
});
