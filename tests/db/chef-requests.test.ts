/** Time off and a payout of holiday money are two decisions, each with its own right. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefVacationRequests } from "@/lib/db/schema";
import { decideVacationRequest } from "@/lib/domain/chef-requests";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser } from "../_support/factories";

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
