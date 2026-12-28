/** "Deze dagen kan ik werken" on /chef/availability: what is saved and what the chef is told. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import ChefAvailabilityPage from "@/app/(chef)/chef/availability/page";
import { db } from "@/lib/db/client";
import { auditLog, chefAvailability } from "@/lib/db/schema";
import { nl } from "@/lib/i18n/dictionaries/nl";
import { amsterdamCalendarDayUTC } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { redirectOf } from "../_support/factories";
import { transaction } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";

useDatabase();

const day = (n: number) => new Date(amsterdamCalendarDayUTC(new Date()).getTime() + n * 86_400_000);
const iso = (n: number) => day(n).toISOString().slice(0, 10);

const page = (query: { error?: string } = {}) => ChefAvailabilityPage({ searchParams: Promise.resolve(query) });

/** Tick these days, press the button, and open the page the chef lands on. */
async function confirm(...days: string[]): Promise<string> {
  const data = new FormData();
  for (const d of days) data.append("days", d);
  const url = new URL(await redirectOf(actionOf(await page(), { button: nl.availability.confirmCta })(data)), "http://x");
  assert.equal(url.pathname, "/chef/availability");
  return words(await show(await page(Object.fromEntries(url.searchParams))));
}

const saved = async (chefId: string) =>
  (await db.select().from(chefAvailability).where(eq(chefAvailability.chefId, chefId)).orderBy(chefAvailability.date)).map(
    (r) => [r.date.toISOString().slice(0, 10), r.available],
  );

test("a chef confirms days and reads that it worked", async () => {
  const { user, chef } = await chefLogin();
  const text = await confirm(iso(0), iso(2));
  assert.deepEqual(await saved(chef.id), [
    [iso(0), true],
    [iso(2), true],
  ]);
  assert.ok(text.includes(nl.availability.confirmSaved));
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "chef.availability_confirmed"));
  assert.equal(line!.userId, user.id);
  assert.equal(line!.resourceId, chef.id);
});

test("unticking a day takes the promise back", async () => {
  const { chef } = await chefLogin();
  await confirm(iso(1), iso(2));
  await confirm(iso(2));
  assert.deepEqual(await saved(chef.id), [[iso(2), true]]);
});

test("a blocked day stays blocked, and only the next seven days count", async () => {
  const { chef } = await chefLogin();
  await db.insert(chefAvailability).values({ chefId: chef.id, date: day(3), available: false });
  await confirm(iso(3), iso(4), iso(-1), iso(7), "geen datum");
  assert.deepEqual(await saved(chef.id), [
    [iso(3), false],
    [iso(4), true],
  ]);
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "chef.availability_confirmed"));
  assert.deepEqual(line!.after, { days: [iso(4)] });
});

test("pressing the button without a day says what to do first", async () => {
  await chefLogin();
  assert.ok((await confirm()).includes(nl.availability.confirmErrors.no_days));
});

test("when saving fails nothing is saved and the chef reads it on the page", async (t) => {
  const { chef } = await chefLogin();
  await confirm(iso(1));
  const run = transaction.run;
  t.after(() => void (transaction.run = run));
  transaction.run = (fn) =>
    run(async (tx) => {
      await fn(tx);
      throw new Error("connection lost");
    });
  t.mock.method(console, "error", () => undefined);
  const text = await confirm(iso(2));
  assert.ok(text.includes(nl.availability.confirmErrors.failed));
  assert.ok(!text.includes(nl.availability.confirmSaved));
  assert.doesNotMatch(text, /connection lost/);
  assert.deepEqual(await saved(chef.id), [[iso(1), true]]);
});
