/** A chef answers an offer, or cancels after saying yes: what changes, and who hears what. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { COMPANY_RULES } from "@/lib/company-rules";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefs,
  clients,
  integrationOutbox,
  notifications,
  placementComments,
  placements,
  shifts,
} from "@/lib/db/schema";
import { answerOffer, cancelPlacementByChef } from "@/lib/domain/chef-response";
import { proposePlacement } from "@/lib/domain/matching";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";
import { textOf } from "./_hours";

useDatabase();

const WORDS = "Buikgriep en koorts sinds vannacht";
/** The day before in Dutch time, so a mail printed in server time shows. */
const LATE = { startsAt: new Date("2099-06-30T22:30:00Z"), endsAt: new Date("2099-07-01T04:00:00Z") };

const officeBells = async () => (await db.select().from(notifications)).map((n) => `${n.type}: ${n.title}`);

const statusOf = async (id: string) =>
  (await db.select().from(placements).where(eq(placements.id, id)))[0]!.status;
const shiftStatusOf = async (id: string) =>
  (await db.select().from(shifts).where(eq(shifts.id, id)))[0]!.status;

async function confirmedJob(v: Parameters<typeof makeJob>[0] = {}) {
  const planner = await signIn({ role: "owner" });
  const chefUser = await makeUser({ kind: "chef" });
  const clientUser = await makeUser({ kind: "client" });
  const job = await makeJob(v);
  await db.update(chefs).set({ userId: chefUser.id }).where(eq(chefs.id, job.chef.id));
  await db.update(clients).set({ userId: clientUser.id }).where(eq(clients.id, job.client.id));
  const cancel = (over: Partial<Parameters<typeof cancelPlacementByChef>[0]> = {}) =>
    cancelPlacementByChef({
      chefUserId: chefUser.id,
      placementId: job.placement.id,
      cancelReason: "ziek",
      explanation: WORDS,
      ...over,
    });
  return { ...job, planner, chefUser, clientUser, cancel };
}

test("a chef cancels a confirmed shift: the shift opens again and the office hears it", async () => {
  const { planner, placement, shift, client, chef, cancel } = await confirmedJob({ shift: LATE });
  assert.deepEqual(await cancel(), { ok: true });
  assert.equal(await statusOf(placement.id), "cancelled");
  assert.equal(await shiftStatusOf(shift.id), "open");

  const bell = (await db.select().from(notifications)).find((n) => n.userId === planner.id)!;
  assert.match(bell.title, new RegExp(`${chef.fullName}.*${client.companyName}`));
  assert.equal(bell.actionUrl, `/admin/business/shifts/${shift.id}`);
  const push = (await db.select().from(integrationOutbox)).filter((o) => o.provider === "web_push");
  assert.deepEqual(push.map((p) => (p.payloadJson as { userId: string }).userId), [planner.id]);
  assert.doesNotMatch(JSON.stringify([bell, push]), /ziek|griep/i, "a push is readable on a locked phone");

  const office = mails.find((m) => m.to.includes(planner.email))!;
  assert.match(office.html, /Buikgriep/);
  assert.match(office.html, /woensdag 1 juli, 00:30–06:00/);
});

test("the client hears that the chef cannot come, not why", async () => {
  const { client, clientUser, cancel } = await confirmedJob({ shift: LATE });
  await cancel();
  const mail = mails.find((m) => m.to.includes(client.email!))!;
  assert.match(mail.html, /verhinderd/);
  assert.ok(textOf(mail.html).includes(COMPANY_RULES.replacement.text), "what the client may expect is the rule of the house");
  const bell = (await db.select().from(notifications)).find((n) => n.userId === clientUser.id)!;
  assert.doesNotMatch(`${mail.subject} ${mail.html} ${bell.title} ${bell.body}`, /ziek|griep|koorts|Reden/i);
});

test("the client reads whole hours", async () => {
  const startsAt = new Date(Date.now() + 14.4 * 3600_000);
  const { client, cancel } = await confirmedJob({ shift: { startsAt } });
  await cancel();
  assert.match(mails.find((m) => m.to.includes(client.email!))!.html, /start over 14 uur/);
});

test("the chef's words are kept for the office, also after a new offer", async () => {
  const { planner, placement, shift, chef, cancel } = await confirmedJob();
  await cancel();
  await proposePlacement(shift.id, chef.id, { proposedBy: planner.id });
  const [note] = await db.select().from(placementComments);
  assert.equal(note!.placementId, placement.id);
  assert.equal(note!.visibility, "internal");
  assert.match(note!.body, /Ziek: Buikgriep/);
});

test("cancelling leaves a shift filled when enough other chefs are confirmed", async () => {
  const { shift, cancel } = await confirmedJob();
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  assert.deepEqual(await cancel(), { ok: true });
  assert.equal(await shiftStatusOf(shift.id), "filled");
});

test("cancelling works once, only for the own shift, with a reason, and not after the shift", async () => {
  const { placement, cancel } = await confirmedJob();
  assert.deepEqual(await cancel({ cancelReason: null }), { ok: false, error: "reason-required" });
  assert.deepEqual(await cancel({ explanation: "nee" }), { ok: false, error: "reason-required" });
  const other = await makeUser({ kind: "chef" });
  await makeChef({ userId: other.id });
  assert.deepEqual(await cancel({ chefUserId: other.id }), { ok: false, error: "not-found" });
  assert.equal(await statusOf(placement.id), "confirmed");

  assert.deepEqual(await cancel(), { ok: true });
  assert.deepEqual(await cancel(), { ok: false, error: "cannot-cancel" });
  assert.equal(mails.length, 2, "one for the office, one for the client");

  const past = await makeShift({ clientId: (await makeClient()).id, startsAt: new Date(Date.now() - 48 * 3600_000) });
  const chef = await makeChef({ userId: (await makeUser({ kind: "chef" })).id });
  const old = await makePlacement({ shiftId: past.id, chefId: chef.id });
  assert.deepEqual(await cancel({ placementId: old.id, chefUserId: chef.userId! }), {
    ok: false,
    error: "cannot-cancel",
  });
});

test("the office reads whether the client got a mail", async () => {
  const known = await confirmedJob();
  const officeMail = () => mails.filter((m) => m.to.includes(known.planner.email)).at(-1)!.html;
  await known.cancel();
  assert.match(officeMail(), /De klant heeft een mail gekregen/);

  const chef = await makeChef({ userId: (await makeUser({ kind: "chef" })).id });
  const shift = await makeShift({ clientId: (await makeClient({ email: null })).id });
  const { id } = await makePlacement({ shiftId: shift.id, chefId: chef.id });
  await known.cancel({ chefUserId: chef.userId!, placementId: id });
  assert.match(officeMail(), /de klant heeft geen mail gekregen. Bel de klant zelf/);
});

test("when the alert to the planners fails, the office still gets the mail", async () => {
  const { planner, cancel } = await confirmedJob();
  const restore = onFetch((_url, init) =>
    /role_permissions/.test(String(init?.body))
      ? Promise.resolve(Response.json({ message: "down" }, { status: 400 }))
      : undefined,
  );
  try {
    assert.deepEqual(await cancel(), { ok: true });
  } finally {
    restore();
  }
  assert.ok(mails.some((m) => m.to.includes(planner.email)));
});

test("a refused mail does not undo the cancel", async () => {
  const { placement, planner, cancel } = await confirmedJob();
  mailService.refuse = "daily limit";
  assert.deepEqual(await cancel(), { ok: true });
  assert.equal(await statusOf(placement.id), "cancelled");
  assert.ok((await db.select().from(notifications)).some((n) => n.userId === planner.id));
});

async function offer(v: { shift?: Partial<typeof shifts.$inferInsert>; expiresAt?: Date } = {}) {
  const chef = await makeChef({ userId: (await makeUser({ kind: "chef" })).id });
  const shift = await makeShift({ clientId: (await makeClient()).id, ...v.shift });
  const placement = await makePlacement({
    shiftId: shift.id,
    chefId: chef.id,
    status: "proposed",
    expiresAt: v.expiresAt ?? new Date(Date.now() + 3600_000),
  });
  const say = (answer: "accepted" | "rejected", explanation = "") =>
    answerOffer({ chefUserId: chef.userId!, placementId: placement.id, answer, declineReason: "te_ver", explanation });
  return { chef, shift, placement, say };
}

test("a chef accepts an open offer once", async () => {
  const { placement, say } = await offer();
  assert.deepEqual(await say("accepted"), { ok: true });
  assert.equal(await statusOf(placement.id), "accepted");
  assert.deepEqual(await say("rejected"), { ok: false, error: "stale" });
  assert.deepEqual((await db.select().from(auditLog)).map((a) => a.action), ["placements.chef_accepted"]);
});

test("an offer that is too late, past, full or overlapping cannot be accepted", async () => {
  const late = await offer({ expiresAt: new Date(Date.now() - 1000) });
  assert.deepEqual(await late.say("accepted"), { ok: false, error: "expired" });

  const started = await offer({ shift: { startsAt: new Date(Date.now() - 3600_000) } });
  assert.deepEqual(await started.say("accepted"), { ok: false, error: "past" });

  const full = await offer();
  await makePlacement({ shiftId: full.shift.id, chefId: (await makeChef()).id });
  assert.deepEqual(await full.say("accepted"), { ok: false, error: "full" });

  const busy = await offer();
  const other = await makeShift({ clientId: (await makeClient()).id, startsAt: busy.shift.startsAt });
  await makePlacement({ shiftId: other.id, chefId: busy.chef.id, status: "accepted" });
  assert.deepEqual(await busy.say("accepted"), { ok: false, error: "overlap" });

  for (const o of [late, started, full, busy]) assert.equal(await statusOf(o.placement.id), "proposed");
});

test("saying no is always possible, and the reason stays with the office", async () => {
  const { placement, say } = await offer({ expiresAt: new Date(Date.now() - 1000) });
  assert.deepEqual(await say("rejected", "Ik heb die dag een afspraak"), { ok: true });
  const [row] = await db.select().from(placements).where(eq(placements.id, placement.id));
  assert.equal(row!.status, "rejected");
  assert.equal(row!.declineReason, "te_ver");
  assert.match((await db.select().from(placementComments))[0]!.body, /afspraak/);
});

test("a second no without a reason does not keep the reason of the first", async () => {
  const { chef, placement, say } = await offer();
  assert.deepEqual(await say("rejected"), { ok: true });
  await db
    .update(placements)
    .set({ status: "proposed", expiresAt: null })
    .where(eq(placements.id, placement.id));
  const no = { chefUserId: chef.userId!, placementId: placement.id, answer: "rejected" as const };
  assert.deepEqual(await answerOffer(no), { ok: true });
  const [row] = await db.select().from(placements).where(eq(placements.id, placement.id));
  assert.deepEqual([row!.status, row!.declineReason], ["rejected", null]);
});

test("the office hears every answer of a chef, and nothing when the answer did not count", async () => {
  await signIn({ role: "owner" });
  const yes = await offer();
  assert.deepEqual(await yes.say("accepted"), { ok: true });
  const no = await offer();
  assert.deepEqual(await no.say("rejected", WORDS), { ok: true });
  assert.deepEqual(await no.say("accepted"), { ok: false, error: "stale" });
  const late = await offer({ expiresAt: new Date(Date.now() - 1000) });
  assert.deepEqual(await late.say("accepted"), { ok: false, error: "expired" });

  const bells = await officeBells();
  assert.equal(bells.length, 2);
  assert.match(bells[0]!, new RegExp(`offer_accepted: ${yes.chef.fullName} zegt ja: Sous-chef`));
  assert.match(bells[1]!, new RegExp(`offer_declined: ${no.chef.fullName} zegt nee: Sous-chef`));
  assert.doesNotMatch(JSON.stringify(await db.select().from(notifications)), /Buikgriep/);
});

test("an answer counts for the offer the chef read, not for the one that came in its place", async () => {
  const { chef, placement } = await offer();
  const answer = (proposedAt: Date | null) =>
    answerOffer({ chefUserId: chef.userId!, placementId: placement.id, answer: "accepted", proposedAt });
  const newer = new Date(placement.proposedAt.getTime() + 60_000);
  await db
    .update(placements)
    .set({ proposedAt: newer, changedFrom: { roleNeeded: "commis" } })
    .where(eq(placements.id, placement.id));
  for (const old of [placement.proposedAt, null]) assert.deepEqual(await answer(old), { ok: false, error: "changed" });
  assert.equal(await statusOf(placement.id), "proposed");
  assert.deepEqual(await officeBells(), []);

  assert.deepEqual(await answer(newer), { ok: true });
  const [row] = await db.select().from(placements).where(eq(placements.id, placement.id));
  assert.deepEqual([row!.status, row!.changedFrom], ["accepted", null]);
});
