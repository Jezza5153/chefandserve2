/** Approving hours and deciding a client's request through the assistant, in the words of the screens. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clientShiftChangeRequests, shiftHours, shifts } from "@/lib/db/schema";
import { approvalRefusedText } from "@/lib/hours-labels";
import { CHEF_AVERAGE_MIN_COUNT } from "@/lib/rating-tags";

import { useDatabase } from "../_support/db";
import { makeChef, makeHours, makeJob, makePlacement } from "../_support/factories";
import { mails } from "../_support/preload";
import { actor, ask, refusal } from "./_tools";

useDatabase();

const tomorrow = () => new Date(Date.now() + 24 * 3600_000);

async function signedHours(more: Partial<typeof shiftHours.$inferInsert> = {}) {
  const { client, chef, shift, placement } = await makeJob();
  const hours = await makeHours({ clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id, status: "client_signed", ...more });
  return { client, chef, hours };
}

test("hours without a rate or with another status are refused in the words of the hours page", async () => {
  const noRate = await signedHours({ chefRateCents: 0 });
  const waiting = await signedHours({ status: "submitted" });
  const ctx = await actor();
  assert.ok((await refusal("hours.approve", { hoursId: noRate.hours.id }, ctx)).includes(approvalRefusedText("no_rate")));
  assert.ok((await refusal("hours.approve", { hoursId: waiting.hours.id }, ctx)).includes(approvalRefusedText("stale")));
  assert.ok((await refusal("hours.reject", { hoursId: waiting.hours.id, reason: "Pauze klopt niet" }, ctx)).includes(approvalRefusedText("stale")));
  assert.match(await refusal("hours.reject", { hoursId: noRate.hours.id, reason: "ja     " }, ctx), /minimaal 5 tekens/);
  assert.equal(mails.length, 0);
});

test("hours that go back are told to the chef and the client", async () => {
  const { client, chef, hours } = await signedHours();
  const { summary } = await ask("hours.reject", { hoursId: hours.id, reason: "De pauze ontbreekt" }, await actor());
  assert.match(summary, /De chef en de klant krijgen bericht/);
  assert.deepEqual(mails.map((m) => m.to).flat().sort(), [chef.email, client.email].sort());
});

/** A shift with a chef who said yes and one who was only asked, and the request of the client. */
async function request(kind: "cancel" | "change", startsAt = tomorrow()) {
  const { client, chef, shift } = await makeJob({ shift: { startsAt } });
  const asked = await makeChef();
  await makePlacement({ shiftId: shift.id, chefId: asked.id, status: "proposed" });
  const [row] = await db.insert(clientShiftChangeRequests).values({ shiftId: shift.id, clientId: client.id, kind, reason: "Verbouwing" }).returning();
  const status = async () => (await db.select().from(shifts).where(eq(shifts.id, shift.id)))[0]!.status;
  return { requestId: row!.id, shift, client, chefs: [chef, asked], status };
}
const receivers = () => mails.map((m) => m.to).flat().sort();

test("an approved cancellation tells the client and every chef, and names who was told", async () => {
  const { requestId, client, chefs, status } = await request("cancel");
  const { summary } = await ask("clients.decide_shift_request", { requestId, decision: "approved" }, await actor());
  assert.match(summary, /^De dienst is geannuleerd\. Bericht gestuurd aan /);
  for (const name of [client.companyName, ...chefs.map((c) => c.fullName)]) assert.ok(summary.includes(name), name);
  assert.equal(await status(), "cancelled");
  assert.deepEqual(receivers(), [client.email, ...chefs.map((c) => c.email)].sort());
});

test("a change is not approved here: the answer names the page where the shift is changed", async () => {
  const { requestId, shift, status } = await request("change");
  const why = await refusal("clients.decide_shift_request", { requestId, decision: "approved" }, await actor());
  assert.ok(why.includes(`/admin/business/shifts/${shift.id}/bewerken?verzoek=${requestId}`), why);
  assert.equal(await status(), "filled");
  assert.deepEqual(receivers(), []);
  const [row] = await db.select().from(clientShiftChangeRequests).where(eq(clientShiftChangeRequests.id, requestId));
  assert.equal(row!.status, "pending");
});

test("a refused request leaves the shift as it was", async () => {
  const { requestId, client, status } = await request("cancel");
  const { summary } = await ask("clients.decide_shift_request", { requestId, decision: "rejected" }, await actor());
  assert.match(summary, /De dienst blijft zoals hij was/);
  assert.equal(await status(), "filled");
  assert.deepEqual(receivers(), [client.email]);
});

test("a request that is too late or already settled says what to do", async () => {
  const late = await request("cancel", new Date(Date.now() - 3600_000));
  const ctx = await actor();
  const started = await refusal("clients.decide_shift_request", { requestId: late.requestId, decision: "approved" }, ctx);
  assert.match(started, /al begonnen of voorbij.*Bel de klant en wijs het verzoek af/);
  await ask("clients.decide_shift_request", { requestId: late.requestId, decision: "rejected" }, ctx);
  const again = await refusal("clients.decide_shift_request", { requestId: late.requestId, decision: "rejected" }, ctx);
  assert.match(again, /dit verzoek is al behandeld of bestaat niet meer/);
});

test("a chef hears its own average from the same number of ratings as on the page", async () => {
  const early = await makeChef({ ratingCount: CHEF_AVERAGE_MIN_COUNT - 1, averageRating: "4" });
  const enough = await makeChef({ ratingCount: CHEF_AVERAGE_MIN_COUNT, averageRating: "4" });
  const hear = async (entityId: string) => ask("mijn.beoordeling", {}, await actor({ kind: "chef", entityId }));
  const { data, summary } = await hear(early.id);
  assert.equal(data.average, null);
  assert.match(summary, new RegExp(`\\(${CHEF_AVERAGE_MIN_COUNT - 1} van ${CHEF_AVERAGE_MIN_COUNT}\\)`));
  assert.equal((await hear(enough.id)).data.average, 4);
});
