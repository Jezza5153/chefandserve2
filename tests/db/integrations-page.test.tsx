/** The page Integraties: what it says about the backup. */
import assert from "node:assert/strict";
import { test } from "node:test";

import IntegrationsPage from "@/app/(admin)/admin/business/integrations/page";
import { db } from "@/lib/db/client";
import { backupRuns, businessSettings } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { onFetch } from "../_support/preload";
import { show, words } from "./_chef-portal";

useDatabase();
onFetch((url) => (url === "https://api.resend.com/domains" ? Promise.resolve(Response.json({})) : undefined));

test("the backup card says what the nightly backup did, in Dutch time", async () => {
  await signIn({ role: "super_admin" });
  const card = async () => {
    const [, text] = words(await show(await IntegrationsPage(), "/admin/business/integrations")).match(/Backups (.*?) Systeemstatus/)!;
    return text!;
  };
  assert.match(await card(), /^Er wordt geen reservekopie gemaakt/);

  const lastRunAt = new Date().toISOString();
  const run = { label: "Reservekopie", schedule: "15 1 * * *", since: "2026-01-01T00:00:00Z", lastRunAt };
  await db.insert(businessSettings).values({ key: "job:backup", value: { ...run, status: "failed", reason: "bucket vol" } });
  const at = new Date("2026-07-01T23:15:00Z");
  await db.insert(backupRuns).values({ status: "ok", startedAt: at, finishedAt: at });
  assert.match(await card(), /^De laatste reservekopie is mislukt: bucket vol Laatste goede: 2 jul 2026, 01:15\./);
  await db.update(businessSettings).set({ value: { ...run, status: "ok", lastOkAt: lastRunAt } });
  assert.match(await card(), /^De laatste reservekopie is ouder dan een dag\./);
  assert.doesNotMatch(await card(), /pg_dump|Mac Mini|Wekelijkse/);
});
