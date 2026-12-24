/** What the pages say in words: no name of the database, and one count for one shift. */
import assert from "node:assert/strict";
import { test } from "node:test";

import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import DashboardPage from "@/app/(admin)/admin/business/page";
import TemplatesPage from "@/app/(client)/client/templates/page";
import { db } from "@/lib/db/client";
import { shiftTemplates } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeClient, makeHours, makeJob, signIn } from "../_support/factories";
import { show, words } from "./_chef-portal";

useDatabase();

const HOUR = 3_600_000;
const at = (hours: number) => new Date(Date.now() + hours * HOUR);

test("the page of an hours sheet names the role in words and says what is still to come", async () => {
  await signIn({ role: "owner" });
  const { shift, placement, chef, client } = await makeJob({
    shift: { roleNeeded: "sous_chef", startsAt: at(-30), endsAt: at(-22), status: "completed" },
    placement: { status: "completed" },
  });
  const row = await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status: "submitted", startedAt: at(-30) });
  const said = words(await show(await HoursDetailPage({ params: Promise.resolve({ id: row.id }), searchParams: Promise.resolve({}) }), "/admin/business/hours"));
  assert.match(said, /Sous-chef/);
  assert.doesNotMatch(said, /sous_chef/);
  assert.match(said, /De klant heeft nog niet getekend\./);
});

test("the start page counts the places of a shift the same way twice, and says who said yes", async () => {
  await signIn({ role: "owner" });
  // Always today or tomorrow, also just before midnight.
  await makeJob({ shift: { startsAt: at(20), endsAt: at(28), headcount: 2, status: "open" }, placement: { status: "accepted" } });
  const said = words(await show(await DashboardPage({ searchParams: Promise.resolve({}) }), "/admin/business"));
  assert.match(said, /0 \/ 2/);
  assert.match(said, /mist 1 chef · 0\/2 bevestigd · 1 zei ja/);
});

test("a client reads the role of a fixed shift in words", async () => {
  const user = await signIn({ user: { kind: "client" } });
  const client = await makeClient({ userId: user.id });
  await db.insert(shiftTemplates).values({ clientId: client.id, dayOfWeek: 1, startsAtTime: "09:00", endsAtTime: "17:00", roleNeeded: "sous_chef", headcount: 1 });
  const said = words(await show(await TemplatesPage({ searchParams: Promise.resolve({}) }), "/client/templates"));
  assert.match(said, /Sous-chef · 1 chef/);
  assert.doesNotMatch(said, /sous_chef/);
});
