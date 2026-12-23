/** Texts the system writes by itself fit whoever reads them. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { test } from "node:test";

import { GET as watchdog } from "@/app/api/cron/ai-watchdog/route";
import { buildDailyBriefing } from "@/lib/ai/read-model/briefing";
import { db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, signIn } from "../_support/factories";

useDatabase();

test("the morning text greets without a name: every owner gets it", async () => {
  await signIn({ role: "owner", user: { name: "Sam Eigenaar" } });
  const { text } = await buildDailyBriefing(new Date("2027-03-02T06:00:00Z"));
  assert.ok(text.startsWith("Goedemorgen. Je dagstart voor dinsdag 2 maart.\n"), text.slice(0, 80));
});

test("a draft to a chef is signed by the company, whoever sends it", async (t) => {
  process.env.AI_WATCHDOG_ENABLED = "true";
  t.after(() => delete process.env.AI_WATCHDOG_ENABLED);
  await signIn({ role: "owner" });
  const longAgo = new Date(Date.now() - 90 * 24 * 3600_000);
  await makeChef({ fullName: "Robin Voorbeeld", status: "active", createdAt: longAgo });
  assert.equal((await watchdog(cronRequest())).status, 200);
  const [told] = await db.select().from(notifications);
  assert.match(told!.body!, /Hoi Robin, [^"]*Groet, Chef & Serve\."/);
});
