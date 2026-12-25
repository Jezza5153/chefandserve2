/** Time off and a payout of holiday money are two decisions, each with its own right. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import RequestsPage from "@/app/(admin)/admin/business/chef-requests/page";
import { db } from "@/lib/db/client";
import { chefExpenseClaims, chefVacationRequests } from "@/lib/db/schema";
import { decideVacationRequest } from "@/lib/domain/chef-requests";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser, signIn } from "../_support/factories";
import { read, show } from "./_hours";

useDatabase();

async function request(kind: "time_off" | "payout") {
  const chef = await makeChef();
  const [row] = await db.insert(chefVacationRequests).values({ chefId: chef.id, kind, amountCents: 25_000 }).returning();
  const decide = async (mayDecidePayout: boolean) => {
    const { id: decidedBy } = await makeUser();
    const res = await decideVacationRequest({ id: row!.id, decidedBy, decision: "approved", mayDecidePayout });
    const [after] = await db.select().from(chefVacationRequests).where(eq(chefVacationRequests.id, row!.id));
    return [res.ok, after!.status];
  };
  return decide;
}

test("someone who plans can grant time off", async () => {
  assert.deepEqual(await (await request("time_off"))(false), [true, "approved"]);
});

test("a payout waits for someone who decides about money", async () => {
  const decide = await request("payout");
  assert.deepEqual(await decide(false), [false, "pending"]);
  assert.deepEqual(await decide(true), [true, "approved"]);
  assert.deepEqual(await decide(true), [false, "approved"]);
});

test("somebody who plans opens the requests for time off, and sees none of the money", async () => {
  const chef = await makeChef();
  await db.insert(chefVacationRequests).values([
    { chefId: chef.id, kind: "time_off", startDate: "2099-07-05", endDate: "2099-07-05" },
    { chefId: chef.id, kind: "payout", amountCents: 25_000 },
  ]);
  await db.insert(chefExpenseClaims).values({ chefId: chef.id, category: "parkeren", amountCents: 1250 });
  await signIn({ role: "planner" });
  const page = await RequestsPage({ searchParams: Promise.resolve({}) });
  assert.match(read(page), /Vrij: .*5 jul 2099.* Goedkeuren/);
  assert.doesNotMatch(read(page), /Uitbetaling \S|parkeerkosten|12,50|250,00/);
  assert.doesNotMatch(show(page), /name="sellAmountEur"/);
});
