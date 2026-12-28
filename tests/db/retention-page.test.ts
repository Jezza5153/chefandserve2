/** The page where the terms are set takes only what the weekly job can read. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import RetentionAdminPage from "@/app/(admin)/admin/system/retention/page";
import { db } from "@/lib/db/client";
import { auditLog, retentionPolicies } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { actionOn, form } from "./_hours";

useDatabase();

test("a term the weekly job cannot read is refused with an example, and the old one stays", async () => {
  await signIn({ role: "super_admin" });
  await db
    .insert(retentionPolicies)
    .values({ entityType: "chefs", retentionPeriod: "7 years", legalBasis: "Fiscale bewaarplicht" })
    .onConflictDoNothing();
  const stored = async () => (await db.select().from(retentionPolicies).where(eq(retentionPolicies.entityType, "chefs")))[0]!;
  const was = await stored();
  const save = async (retentionPeriod: string, legalBasis = "Fiscale bewaarplicht") =>
    actionOn(await RetentionAdminPage(), "updatePolicy")(null, form({ entityType: "chefs", retentionPeriod, legalBasis }));

  for (const term of ["7", "7 jaar", "", "0 days", "years"]) assert.match(String(await save(term)), /niets opgeslagen.*"7 years" of "90 days"/, term);
  assert.match(String(await save("2 years", " ")), /niets opgeslagen: vul de grondslag in/);
  assert.deepEqual(await stored(), was);
  assert.equal(await db.$count(auditLog, eq(auditLog.action, "retention_policies.updated")), 0);

  await assert.rejects(save("2 years 6 months"), /NEXT_REDIRECT|redirect/i);
  assert.equal((await stored()).retentionPeriod, "2 years 6 months");
});
