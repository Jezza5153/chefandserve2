/** The bell that says a chef is nearly there. */
import "./_every-switch-on";

import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";
import { recordArrivalEvent } from "@/lib/domain/arrival";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeJob, signIn } from "../_support/factories";

useDatabase();

test("the office reads who comes, for what work and when, in words and in Dutch time", async () => {
  invalidateCache();
  const owner = await signIn({ role: "owner" });
  const { chef, client, shift } = await makeJob({
    // Half past midnight here, still the day before in UTC.
    shift: { roleNeeded: "sous_chef", startsAt: new Date("2027-07-02T22:30:00Z"), endsAt: new Date("2027-07-03T06:30:00Z") },
  });
  assert.deepEqual(await recordArrivalEvent({ chefId: chef.id, shiftId: shift.id, event: "nearby" }), { ok: true });
  const [bell] = await db.select().from(notifications).where(eq(notifications.userId, owner.id));
  assert.equal(bell!.title, `${chef.fullName} is binnen 1 km van ${client.companyName}`);
  assert.match(bell!.body!, /^Sous-chef, zaterdag 3 juli.* 00:30–08:30\. Aankomstsignaal ontvangen\.$/i);
});
