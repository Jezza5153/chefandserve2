/** A chef whose ID ran out: the planning refuses, so the weekly round about missing data names it too. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { eq } from "drizzle-orm";

import { GET } from "@/app/api/cron/onboarding-nudge/route";
import { sweepChefOnboarding } from "@/lib/ai/read-model/onboarding";
import { db } from "@/lib/db/client";
import { chefDocuments, notifications } from "@/lib/db/schema";
import { assertChefsDeployable } from "@/lib/domain/chef-deployability-gate";
import { env } from "@/lib/env";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser, signIn } from "../_support/factories";

useDatabase();
const flags = env as Record<string, unknown>;
beforeEach(() => {
  invalidateCache();
  process.env.ONBOARDING_NUDGE_ENABLED = "true";
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
});
afterEach(() => {
  mock.timers.reset();
  delete process.env.ONBOARDING_NUDGE_ENABLED;
  for (const name of ["DOCUMENT_CHEF_MESSAGES_ENABLED", "DOCUMENT_REVIEW_REQUIRED"]) delete flags[name];
});

/** Everything is there; only the last day of the ID differs. */
const COMPLETE = {
  firstName: "Chef", surname: "Een", dateOfBirth: "1990-01-01", bsnEncrypted: "x", ibanEncrypted: "x",
  bankAccountHolderName: "Chef Een", idType: "passport", idNumberEncrypted: "x",
  street: "Straat", houseNumber: "1", postcode: "1011 AB", applyingAs: "chef", employmentType: "payroll",
} satisfies Parameters<typeof makeChef>[0];

async function chefWith(idExpiresAt: string, more: Parameters<typeof makeChef>[0] = {}) {
  const user = await makeUser({ kind: "chef", status: "active" });
  const chef = await makeChef({ ...COMPLETE, idExpiresAt, userId: user.id, ...more });
  for (const type of ["id_copy_front", "id_copy_back"] as const) {
    await db.insert(chefDocuments).values({ chefId: chef.id, type, status: "verified", filename: "a.pdf", r2Key: crypto.randomUUID() });
  }
  return { chef, user };
}
type Copy = Partial<typeof chefDocuments.$inferInsert> & Pick<typeof chefDocuments.$inferInsert, "type">;
/** A file that the chef sent: nobody looked at it, so it has no last day yet. */
const send = (chefId: string, ...copies: Copy[]) =>
  db.insert(chefDocuments).values(copies.map((copy) => ({ chefId, status: "uploaded" as const, filename: "a.pdf", r2Key: crypto.randomUUID(), ...copy })));
const bell = (userId: string) => db.select().from(notifications).where(eq(notifications.userId, userId));
const round = async () => assert.equal((await GET(cronRequest("onboarding-nudge"))).status, 200);

test("the list names the ID, only of a chef whose last day has passed", async () => {
  const { chef } = await chefWith("2020-01-01", { fullName: "Chef Verlopen" });
  await chefWith("2090-01-01");
  assert.deepEqual(
    (await sweepChefOnboarding()).map((s) => [s.chefId, s.missing, s.ready, s.idExpired]),
    [[chef.id, ["ID-vervaldatum", "ID-kopie"], false, true]],
  );
});

test("an ID counts on its last day, in Dutch time, for the list as for the planning", async () => {
  // Half past twelve at night here, and still the day before for the server.
  mock.timers.enable({ apis: ["Date"], now: new Date("2027-06-30T22:30:00Z") });
  const [yesterday, today, tomorrow] = [await chefWith("2027-06-30"), await chefWith("2027-07-01"), await chefWith("2027-07-02")];
  assert.deepEqual((await sweepChefOnboarding()).map((s) => s.chefId), [yesterday.chef.id]);
  const gate = await assertChefsDeployable([yesterday, today, tomorrow].map(({ chef }) => chef.id));
  assert.deepEqual([...gate.values()].map((g) => g.deployable), [false, true, true]);
});

test("the chef hears that the ID ran out and where to put a new one, and the office hears whose it is", async () => {
  const office = await signIn({ role: "owner" });
  const [ranOut, valid] = [await chefWith("2020-01-01", { fullName: "Chef Verlopen" }), await chefWith("2090-01-01")];
  await round();
  await round();
  assert.deepEqual(
    (await bell(ranOut.user.id)).map((n) => [n.title, n.actionUrl]),
    [["Je ID-bewijs is verlopen", "/chef/documenten"]],
  );
  assert.deepEqual(await bell(valid.user.id), []);
  const [summary, ...more] = await bell(office.id);
  assert.equal(more.length, 0);
  assert.match(summary!.body!, /Bij Chef Verlopen is het ID-bewijs verlopen\./);
});

test("with the messages about papers off, only the office hears it", async () => {
  delete flags.DOCUMENT_CHEF_MESSAGES_ENABLED;
  const office = await signIn({ role: "owner" });
  const { user } = await chefWith("2020-01-01");
  await round();
  assert.deepEqual(await bell(user.id), []);
  assert.equal((await bell(office.id)).length, 1);
});

test("a chef who misses more reads it in the message about the profile", async () => {
  delete flags.DOCUMENT_CHEF_MESSAGES_ENABLED;
  const { user } = await chefWith("2020-01-01", { ibanEncrypted: null });
  await round();
  const [note] = await bell(user.id);
  assert.equal(note!.title, "Maak je profiel compleet");
  assert.match(note!.body!, /IBAN.*Je ID-bewijs is verlopen\.$/);
});

for (const required of [undefined, "true"]) {
  test(`a chef who sent a new ID is left alone until the office looked at it, only checked papers count: ${required ?? "no"}`, async () => {
    flags.DOCUMENT_REVIEW_REQUIRED = required;
    const { chef, user } = await chefWith("2020-01-01");
    const [paper] = await db
      .insert(chefDocuments)
      .values({ chefId: chef.id, type: "id_document", status: "uploaded", filename: "nieuw.pdf", r2Key: crypto.randomUUID() })
      .returning();
    await round();
    assert.deepEqual(await bell(user.id), []);

    // It was no good.
    await db.update(chefDocuments).set({ status: "rejected" }).where(eq(chefDocuments.id, paper!.id));
    await round();
    assert.equal((await bell(user.id)).length, 1);
  });
}

test("copies that ran out along with the ID: the chef is sent to the documents, not to the form that is closed", async () => {
  delete flags.DOCUMENT_CHEF_MESSAGES_ENABLED;
  const { user } = await chefWith("2020-01-01");
  await db.update(chefDocuments).set({ expiresAt: new Date("2020-01-01T11:00:00Z") });
  await round();
  assert.deepEqual((await bell(user.id)).map((n) => [n.title, n.actionUrl]), [["Je ID-bewijs is verlopen", "/chef/documenten"]]);
});

test("the two sides of a new card are a new ID, one side is not", async () => {
  const { chef, user } = await chefWith("2020-01-01");
  const other = await chefWith("2020-01-01");
  await send(chef.id, { type: "id_copy_front" }, { type: "id_copy_back" });
  await send(other.chef.id, { type: "id_copy_front" });
  await round();
  assert.deepEqual(await bell(user.id), []);
  assert.equal((await bell(other.user.id)).length, 1);
});

test("a copy of the ID that ran out is no new one, also when nobody ever looked at it", async () => {
  const lastDay = "2026-06-01";
  const at = (day: string) => new Date(`${day}T10:00:00Z`);
  const [old, inTime] = [await chefWith(lastDay), await chefWith(lastDay)];
  await send(old.chef.id, { type: "id_document", createdAt: at("2025-02-01") });
  await send(inTime.chef.id, { type: "id_document", createdAt: at("2026-05-10") });
  await round();
  assert.equal((await bell(old.user.id)).length, 1);
  assert.deepEqual(await bell(inTime.user.id), []);
});

test("the office reads the names, and how many more when there are many", async () => {
  const office = await signIn({ role: "owner" });
  for (const name of ["A", "B", "C", "D", "E"]) await chefWith("2020-01-01", { fullName: `Chef ${name}` });
  await round();
  assert.match((await bell(office.id))[0]!.body!, /Bij Chef [A-E], Chef [A-E], Chef [A-E] en nog 2 is het ID-bewijs verlopen\.$/);
});
