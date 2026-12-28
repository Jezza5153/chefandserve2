/** The "Stel voor" button next to a chef the assistant suggests: the same checks, and who may press it. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import { POST } from "@/app/api/ai/shortlist/propose/route";
import { db } from "@/lib/db/client";
import { chefAvailability, placements, shifts } from "@/lib/db/schema";
import { startImpersonation } from "@/lib/domain/impersonation";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";

useDatabase();

const flags = env as Record<string, unknown>;
beforeEach(() => void (flags.AI_SHORTLIST_ACTIONS_ENABLED = "true"));
afterEach(() => {
  for (const name of ["AI_SHORTLIST_ACTIONS_ENABLED", "WORKING_TIME_HARDGATE_ENABLED"]) delete flags[name];
});

const START = new Date("2099-07-01T08:00:00Z"); // 10:00 in Amsterdam
async function pair() {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  const press = async () => {
    const body = JSON.stringify({ shiftId: shift.id, chefId: chef.id, matchScore: 80 });
    const res = await POST(new Request("https://app.test.invalid/api/ai/shortlist/propose", { method: "POST", body }));
    const answer = res.headers.get("content-type")?.includes("json") ? ((await res.json()) as { ok: boolean; message: string }) : null;
    return { status: res.status, ok: answer?.ok, message: answer?.message ?? "" };
  };
  return { chef, shift, press };
}

test("whoever looks along as somebody else proposes nobody", async () => {
  const admin = await signIn({ role: "super_admin" });
  const { press } = await pair();
  assert.deepEqual(await startImpersonation((await makeUser({ status: "active" })).id, admin.id), { ok: true });
  assert.deepEqual(await press(), {
    status: 403,
    ok: false,
    message: "Er is niets uitgevoerd. Je bekijkt het systeem als iemand anders. Stop daarmee om iets uit te voeren.",
  });
  assert.equal(await db.$count(placements), 0);
  assert.equal(mails.length, 0);
});

test("without the right to plan the answer is no, with it the chef is asked", async () => {
  await signIn({ role: "boekhouder", grants: ["cockpit.read"] });
  const { press } = await pair();
  assert.equal((await press()).status, 403);
  assert.equal(await db.$count(placements), 0);
  await signIn({ role: "planner" });
  assert.deepEqual(await press(), { status: 200, ok: true, message: "Voorgesteld — de chef krijgt de aanvraag." });
  assert.equal(await db.$count(placements), 1);
});

test("what stands in the way is named, with where a reason can be given, or that none helps", async () => {
  await signIn({ role: "planner" });
  const away = await pair();
  await db.insert(chefAvailability).values({ chefId: away.chef.id, date: new Date("2099-07-01"), available: false });
  assert.deepEqual(await away.press(), {
    status: 200,
    ok: false,
    message:
      "Niet voorgesteld: heeft wo 1 jul geblokkeerd: bel eerst of kies een andere chef. Kan het toch? Ga verder op de dienstpagina en geef daar een reden.",
  });

  const tired = await pair();
  const night = await makeShift({ clientId: (await makeClient()).id, startsAt: new Date(START.getTime() - 14 * 3600_000) });
  await makePlacement({ shiftId: night.id, chefId: tired.chef.id });
  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  assert.match((await tired.press()).message, /rust.*Een reden helpt hier niet: kies een andere chef, of andere tijden voor de dienst\.$/);
  const off = await pair();
  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, off.shift.id));
  assert.equal((await off.press()).message, "Niet voorgesteld: dienst is geannuleerd.");
  delete flags.WORKING_TIME_HARDGATE_ENABLED;
  const warned = await tired.press();
  assert.equal(warned.ok, true);
  assert.match(warned.message, /Voorgesteld.*Let op: .*rust/);
});
