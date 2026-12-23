/** Changing a shift: what is saved, who has to say yes again, and what is refused. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { asc, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, clientShiftChangeRequests, placements, shiftHours, shifts } from "@/lib/db/schema";
import { answerOffer } from "@/lib/domain/chef-response";
import { saveFact } from "@/lib/domain/facts";
import { proposePlacement } from "@/lib/domain/matching";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { createShiftChangeRequest } from "@/lib/domain/shift-change-requests";
import { changedTerms, changesInWords, termsFor, type ShiftFields } from "@/lib/domain/shift-changes";
import { newsInWords } from "@/lib/domain/shift-news";
import { previewShiftChange, updateShift, type ChefChoice, type UpdateShiftArgs } from "@/lib/domain/shifts";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, makeUser } from "../_support/factories";
import { mails, transaction } from "../_support/preload";
import { CHEF_RATE, crowd, newsSwitches, type Crowd } from "./_shift-crowd";
import { whileWaitingFor } from "./_while-waiting";

useDatabase();
const flags = env as Record<string, unknown>;
afterEach(() => {
  newsSwitches(false);
  delete flags.WAADI_NOTICE_ENABLED;
  delete flags.KLANT_BLACKLIST_GATE_ENABLED;
});

const HOUR = 3600_000;
const later = (d: Date, hours: number) => new Date(d.getTime() + hours * HOUR);
const shiftNow = async (id: string) => (await db.select().from(shifts).where(eq(shifts.id, id)))[0]!;
const placementNow = async (id: string) => (await db.select().from(placements).where(eq(placements.id, id)))[0]!;
const logOf = (id: string) => db.select().from(auditLog).where(eq(auditLog.resourceId, id)).orderBy(asc(auditLog.createdAt));

/** Change the shift the way the page does: with the shift as it is on the screen. */
async function change(c: Pick<Crowd, "shift" | "planner">, set: Partial<ShiftFields>, more: Partial<UpdateShiftArgs> = {}) {
  const seen = await shiftNow(c.shift.id);
  return updateShift({ shiftId: c.shift.id, actorUserId: c.planner.id, seenAt: seen.updatedAt, set, ...more });
}
const both = (c: Crowd, choice: ChefChoice) => ({
  [c.chefs.yes.placementId]: choice,
  [c.chefs.booked.placementId]: choice,
});
const hourLater = (c: Pick<Crowd, "shift">) => ({ startsAt: later(c.shift.startsAt, 1), endsAt: later(c.shift.endsAt, 1) });
const saved = <T extends { ok: boolean }>(result: T) => {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
};
const refused = <T extends { ok: boolean }>(result: T) => {
  assert.equal(result.ok, false);
  return result as Extract<T, { ok: false }>;
};

/** Let `rival` go through right before the transaction of `action` starts. */
async function rivalFirst<T>(rival: () => Promise<unknown>, action: () => Promise<T>): Promise<T> {
  const run = transaction.run;
  transaction.run = async (fn) => {
    transaction.run = run;
    await rival();
    return run(fn);
  };
  try {
    return await action();
  } finally {
    transaction.run = run;
  }
}

/** A shift on 12 June, 10:00 to 18:00, with nobody on it. */
async function quietShift(v: Partial<typeof shifts.$inferInsert> = {}) {
  const planner = await makeUser();
  const client = await makeClient({ address: "Kade 1", city: "Utrecht" });
  const shift = await makeShift({
    clientId: client.id,
    startsAt: parseDutchDateTime("2027-06-12T10:00")!,
    endsAt: parseDutchDateTime("2027-06-12T18:00")!,
    ...v,
  });
  return { planner, client, shift };
}

/* ----- what is saved --------------------------------------------------------------- */

test("a change is saved with who made it, what it was and what it is", async () => {
  const s = await quietShift({ dressCode: "Zwart", mealIncluded: true, clientReference: "PO-1", latitude: "52.1", longitude: "5.1" });
  const result = saved(
    await change(s, { startsAt: parseDutchDateTime("2027-06-12T11:00")!, location: " Plein 2 ", dressCode: "", clientReference: "PO-2" }),
  );
  assert.deepEqual(changesInWords(result.changed), [
    "starttijd: was za 12 jun, 10:00, is nu za 12 jun, 11:00",
    "adres: was leeg, is nu Plein 2",
    "ordernummer klant: was PO-1, is nu PO-2",
    "kledingeis: was Zwart, is nu leeg",
  ]);
  const now = await shiftNow(s.shift.id);
  assert.deepEqual([now.location, now.dressCode, now.clientReference, now.mealIncluded], ["Plein 2", null, "PO-2", true]);
  assert.deepEqual([now.latitude, now.longitude], [null, null], "the point on the map was that of the old address");
  assert.ok(now.updatedAt > s.shift.updatedAt);

  const [line, ...more] = await logOf(s.shift.id);
  assert.equal(more.length, 0);
  assert.equal(line!.userId, s.planner.id);
  assert.deepEqual((line!.before as { location: null }).location, null);
  assert.deepEqual((line!.after as { location: string }).location, "Plein 2");
});

test("saving what was already there changes nothing and tells nobody", async () => {
  newsSwitches(true);
  const c = await crowd({ chefVisibleNotes: "Neem mee:\n- messen" });
  const seen = await shiftNow(c.shift.id);
  const { changed, news } = saved(
    await change(c, { startsAt: seen.startsAt, headcount: 2, location: "  ", chefVisibleNotes: "Neem mee:\r\n- messen" }),
  );
  assert.deepEqual([changed, news], [[], { told: [], notTold: [] }]);
  assert.deepEqual((await shiftNow(c.shift.id)).updatedAt, seen.updatedAt);
  assert.deepEqual(await logOf(c.shift.id), []);
  assert.deepEqual(await c.heard(), []);
});

test("the log says that a note changed, not what is in it", async () => {
  const s = await quietShift({ notes: "Kok was ziek" });
  saved(await change(s, { notes: "Bel de receptie", chefVisibleNotes: "Achterom" }));
  const text = JSON.stringify(await logOf(s.shift.id));
  assert.doesNotMatch(text, /ziek|receptie|Achterom/);
  assert.match(text, /chefVisibleNotes/);
});

test("somebody else was first: nothing is saved, and it says what they changed", async () => {
  const s = await quietShift();
  const colleague = await makeUser({ name: "Anna Planner" });
  // Was there already when the page was opened, so it is not what is in the way.
  saved(await change(s, { dressCode: "Zwart" }));
  const opened = (await shiftNow(s.shift.id)).updatedAt;
  saved(await updateShift({ shiftId: s.shift.id, actorUserId: colleague.id, seenAt: opened, set: { headcount: 3 } }));

  const { error } = refused(
    await updateShift({ shiftId: s.shift.id, actorUserId: s.planner.id, seenAt: opened, set: { headcount: 1, dressCode: "Wit" } }),
  );
  assert.match(error, /^Er is niets opgeslagen: deze dienst is net gewijzigd door Anna Planner \(aantal personen: was 1, is nu 3\)\./);
  const now = await shiftNow(s.shift.id);
  assert.deepEqual([now.headcount, now.dressCode], [3, "Zwart"]);
});

test("a change between opening and saving is caught in the transaction as well", async () => {
  const s = await quietShift();
  const { error } = refused(
    await rivalFirst(
      () => db.update(shifts).set({ headcount: 4, updatedAt: new Date(Date.now() + 1000) }).where(eq(shifts.id, s.shift.id)),
      () => change(s, { headcount: 2 }),
    ),
  );
  assert.match(error, /net veranderd/);
  assert.equal((await shiftNow(s.shift.id)).headcount, 4);
});

test("what cannot be right is refused with the reason, and nothing is saved", async () => {
  const c = await crowd({ clientRateCents: 4500 });
  await db.update(placements).set({ status: "confirmed" }).where(eq(placements.id, c.chefs.yes.placementId));
  const before = await shiftNow(c.shift.id);
  const cases: [Partial<ShiftFields>, RegExp][] = [
    [{ endsAt: before.startsAt }, /Eindtijd moet na de starttijd liggen/],
    [{ startsAt: later(new Date(), -2) }, /starttijd is al voorbij/],
    [{ startsAt: new Date(NaN) }, /datum en een tijd in die bestaan/],
    [{ clientRateCents: null }, /"tarief klant" kan niet leeg worden/],
    [{ chefRateCents: 0 }, /"tarief chef" kan niet leeg worden/],
    [{ roleNeeded: "hovenier" as never }, /Onbekende rol/],
    [{ headcount: 1 }, /zijn al 2 chefs bevestigd/],
  ];
  for (const [set, why] of cases) assert.match(refused(await change(c, set, { chefs: both(c, "agreed") })).error, why);
  assert.deepEqual(await shiftNow(c.shift.id), before);
  assert.deepEqual(await logOf(c.shift.id), []);
});

test("a shift that is cancelled, done or gone cannot be changed", async () => {
  for (const status of ["cancelled", "completed"] as const) {
    const s = await quietShift({ status });
    assert.match(refused(await change(s, { headcount: 2 })).error, /afgeronde of geannuleerde dienst/);
  }
  const nobody = await makeUser();
  const gone = await updateShift({ shiftId: "weg", actorUserId: nobody.id, seenAt: new Date(), set: {} });
  assert.match(refused(gone).error, /bestaat niet/);
});

test("once the work has begun the terms are fixed, and the rest can still change", async () => {
  const c = await crowd({ startsAt: later(new Date(), -1), clientRateCents: 4500 });
  const agreed = { chefs: both(c, "agreed") };
  const fixed: Partial<ShiftFields>[] = [
    { endsAt: later(c.shift.endsAt, 1) },
    { location: "Plein 2" },
    { roleNeeded: "commis" },
    { clientRateCents: 5000 },
    { chefRateCents: 4000 },
  ];
  for (const set of fixed) assert.match(refused(await change(c, set, agreed)).error, /al begonnen/);
  saved(await change(c, { notes: "Loopt goed", headcount: 3 }));
});

test("hours that are written keep the rate and the time they were written with", async () => {
  const c = await crowd({ clientRateCents: 4500 });
  const { chef, placementId } = c.chefs.booked;
  const hours = await makeHours({ placementId, shiftId: c.shift.id, chefId: chef.id, clientId: c.client.id });
  const agreed = { chefs: both(c, "agreed") };
  assert.match(refused(await change(c, { clientRateCents: 9900 }, agreed)).error, /Er staan al uren op deze dienst/);
  assert.match(refused(await change(c, hourLater(c), agreed)).error, /Pas dan de uren zelf aan bij Uren/);
  assert.deepEqual(await db.select().from(shiftHours), [hours]);

  await db.update(shiftHours).set({ status: "void" });
  saved(await change(c, { clientRateCents: 9900 }));
});

/* ----- a chef who was asked -------------------------------------------------------- */

test("a chef who was asked gets the offer anew, and an answer on the old one does not count", async () => {
  newsSwitches(true);
  const c = await crowd({ headcount: 3 });
  const { placementId, userId } = c.chefs.asked;
  await db.update(placements).set({ seenAt: new Date(), expiresAt: later(new Date(), 1) }).where(eq(placements.id, placementId));
  const old = await placementNow(placementId);
  saved(await change(c, hourLater(c), { chefs: both(c, "agreed") }));

  const anew = await placementNow(placementId);
  assert.equal(anew.status, "proposed");
  assert.ok(anew.proposedAt > old.proposedAt);
  assert.ok(anew.expiresAt! > later(new Date(), 20));
  assert.equal(anew.seenAt, null);
  assert.equal(anew.changedFrom!.startsAt, c.shift.startsAt.toISOString());
  const text = await c.textFor("asked");
  assert.match(text, /Tijd: was .*, wordt .*\./);
  assert.match(text, /Een antwoord op het oude voorstel telt niet/);

  for (const proposedAt of [old.proposedAt, undefined]) {
    for (const answer of ["accepted", "rejected"] as const) {
      assert.deepEqual(await answerOffer({ chefUserId: userId, placementId, answer, proposedAt }), { ok: false, error: "changed" });
    }
  }
  assert.equal((await placementNow(placementId)).status, "proposed");
  assert.deepEqual(await answerOffer({ chefUserId: userId, placementId, answer: "accepted", proposedAt: anew.proposedAt }), { ok: true });
  const said = await placementNow(placementId);
  assert.deepEqual([said.status, said.changedFrom], ["accepted", null]);
});

test("a yes that is on its way while the office saves does not count for the new times", async () => {
  const c = await crowd();
  const { placementId, userId } = c.chefs.asked;
  const { proposedAt } = await placementNow(placementId);
  const late = await rivalFirst(
    () => change(c, hourLater(c), { chefs: both(c, "agreed") }),
    () => answerOffer({ chefUserId: userId, placementId, answer: "accepted", proposedAt }),
  );
  assert.deepEqual(late, { ok: false, error: "changed" });
});

test("a chef who says yes while the page is open is not moved: the office reads the name first", async () => {
  const c = await crowd();
  const { placementId, userId } = c.chefs.asked;
  const seen = await shiftNow(c.shift.id);
  const { error, choiceFor } = refused(
    await rivalFirst(
      () => answerOffer({ chefUserId: userId, placementId, answer: "accepted" }),
      () => change(c, hourLater(c), { chefs: both(c, "agreed") }),
    ),
  );
  assert.deepEqual(choiceFor, ["asked Chef"]);
  assert.match(error, /^asked Chef heeft ja gezegd op de dienst zoals die was/);
  assert.deepEqual(await shiftNow(c.shift.id), seen);
});

test("changed twice before the answer: the chef sees the difference with what they read first", async () => {
  const c = await crowd();
  const agreed = { chefs: both(c, "agreed") };
  saved(await change(c, hourLater(c), agreed));
  saved(await change(c, { location: "Plein 2" }, agreed));
  const { changedFrom } = await placementNow(c.chefs.asked.placementId);
  assert.equal(changedFrom!.startsAt, c.shift.startsAt.toISOString());
  assert.equal(changedFrom!.location, null);
});

test("an offer past its deadline stays closed, and a concept is told nothing", async () => {
  newsSwitches(true);
  const c = await crowd();
  await db.update(placements).set({ expiresAt: later(new Date(), -1) }).where(eq(placements.id, c.chefs.asked.placementId));
  const before = await placementNow(c.chefs.asked.placementId);
  saved(await change(c, hourLater(c), { chefs: both(c, "agreed") }));
  assert.deepEqual(await placementNow(c.chefs.asked.placementId), before);
  assert.deepEqual((await c.heard()).filter((line) => /^(asked|draft|dropped|no) /.test(line)), []);
});

test("asking a chef anew starts without a difference with an earlier offer", async () => {
  const c = await crowd();
  await db
    .update(placements)
    .set({ status: "rejected", changedFrom: { roleNeeded: "commis" } })
    .where(eq(placements.id, c.chefs.asked.placementId));
  await proposePlacement(c.shift.id, c.chefs.asked.chef.id, { proposedBy: c.planner.id });
  const row = await placementNow(c.chefs.asked.placementId);
  assert.deepEqual([row.status, row.changedFrom], ["proposed", null]);
});

/* ----- a chef who said yes --------------------------------------------------------- */

test("a chef who said yes is not moved without a choice of the office", async () => {
  newsSwitches(true);
  const c = await crowd();
  const before = await shiftNow(c.shift.id);
  for (const set of [hourLater(c), { location: "Plein 2" }, { city: "Leiden" }, { roleNeeded: "commis" as const }, { chefRateCents: 3000 }]) {
    const { error, choiceFor } = refused(await change(c, set, { chefs: { [c.chefs.yes.placementId]: "agreed" } }));
    assert.deepEqual(choiceFor, ["booked Chef"]);
    assert.match(error, /opnieuw vragen, of akkoord omdat je de chef hebt gesproken/);
  }
  assert.deepEqual(await shiftNow(c.shift.id), before);
  assert.deepEqual(await c.heard(), []);
});

test("what a chef did not say yes to can change at once", async () => {
  newsSwitches(true);
  const c = await crowd({ clientRateCents: 4500 });
  await db.update(placements).set({ chefRateCents: 3500 }).where(eq(placements.id, c.chefs.booked.placementId));
  await db.update(placements).set({ status: "cancelled" }).where(eq(placements.id, c.chefs.yes.placementId));
  // More for whoever follows the rate of the shift; less counts for nobody who said yes, both have an own rate.
  saved(await change(c, { chefRateCents: 4000, clientRateCents: 5000, dressCode: "Wit" }));
  saved(await change(c, { chefRateCents: 3000 }));
  assert.equal((await placementNow(c.chefs.booked.placementId)).chefRateCents, 3500);
  // The chef who was only asked reads the lower rate.
  assert.equal((await placementNow(c.chefs.asked.placementId)).changedFrom!.chefRateCents, 4000);
  assert.deepEqual(await c.heard(), ["asked bell", "asked mail"]);
});

test("asked again: the yes is gone until the chef gives it anew", async () => {
  newsSwitches(true);
  const c = await crowd({ headcount: 1, status: "filled" });
  const { placementId, userId } = c.chefs.booked;
  await db.update(placements).set({ respondedAt: new Date(), seenAt: new Date() }).where(eq(placements.id, placementId));
  const result = saved(await change(c, { ...hourLater(c), location: "Plein 2" }, { chefs: both(c, "ask_again") }));
  assert.deepEqual(result.askedAgain.sort(), ["booked Chef", "yes Chef"]);

  const row = await placementNow(placementId);
  assert.deepEqual(
    [row.status, row.respondedAt, row.confirmedAt, row.seenAt, row.proposedBy],
    ["proposed", null, null, null, c.planner.id],
  );
  assert.ok(row.expiresAt! > new Date());
  assert.equal((await shiftNow(c.shift.id)).status, "open");
  const text = await c.textFor("booked");
  for (const part of [/kun je nog\?/, /Tijd: was/, /Adres: was nog niet bekend, wordt Plein 2/, /onder voorbehoud/]) {
    assert.match(text, part);
  }
  assert.doesNotMatch(await c.pushes(), /Plein 2/);
  assert.deepEqual((await logOf(placementId)).map((l) => l.action), ["placements.asked_again"]);

  assert.deepEqual(await answerOffer({ chefUserId: userId, placementId, answer: "accepted" }), { ok: false, error: "changed" });
  assert.deepEqual(
    await answerOffer({ chefUserId: userId, placementId, answer: "accepted", proposedAt: row.proposedAt }),
    { ok: true },
  );
});

test("agreed on the phone: the chef stays, and what the client agreed to stays too", async () => {
  newsSwitches(true);
  const c = await crowd({ clientRateCents: 4500 });
  const { placementId } = c.chefs.booked;
  await db
    .update(placements)
    .set({ agreedClientRateCents: 4500, termsVersion: "2026-1", clientConfirmationSentAt: new Date() })
    .where(eq(placements.id, placementId));
  saved(await change(c, { ...hourLater(c), clientRateCents: 5000 }, { chefs: both(c, "agreed") }));

  const row = await placementNow(placementId);
  assert.equal(row.status, "confirmed");
  assert.deepEqual([row.agreedClientRateCents, row.termsVersion], [4500, "2026-1"]);
  assert.equal(row.clientConfirmationSentAt, null, "that mail is about the old time");
  assert.equal(row.changedFrom, null);
  assert.match(await c.textFor("booked"), /Zoals met je besproken/);
  // "yes" was not confirmed yet, so nobody may read that they are.
  for (const name of ["yes", "booked"]) assert.match(await c.textFor(name), /Je hoeft niets te doen/);
  assert.deepEqual((await logOf(placementId)).map((l) => l.action), ["placements.agreed_to_change"]);
});

test("while the messages are off nobody is asked again, and it says whom to call", async () => {
  const c = await crowd();
  const { error } = refused(await change(c, hourLater(c), { chefs: both(c, "ask_again") }));
  assert.match(error, /berichten aan chefs over een gewijzigde dienst staan uit\. Bel (yes|booked) Chef en (yes|booked) Chef/);

  const { news } = saved(await change(c, hourLater(c), { chefs: both(c, "agreed") }));
  assert.deepEqual(await c.heard(), []);
  // The two chefs who agreed were just spoken to; the others do not know it yet.
  assert.equal(
    newsInWords(news),
    `Geen bericht gestuurd aan asked Chef (krijgt hiervan geen automatisch bericht), ${c.client.companyName} (krijgt hiervan geen automatisch bericht). Bel zelf.`,
  );
});

test("within a day of the start there is no time to ask again, whether that is the old or the new start", async () => {
  newsSwitches(true);
  let c: Crowd | undefined;
  for (const [from, to] of [[30, 20], [20, 200]] as const) {
    c = await crowd({ startsAt: later(new Date(), from) }, c);
    const moved = { startsAt: later(new Date(), to), endsAt: later(new Date(), to + 8) };
    assert.match(refused(await change(c, moved, { chefs: both(c, "ask_again") })).error, /begint binnen 24 uur/);
    assert.equal((await shiftNow(c.shift.id)).startsAt.getTime(), c.shift.startsAt.getTime());
  }
});

test("a chef who is elsewhere at the new time stops the change, unless there is a reason", async () => {
  const c = await crowd();
  const chefId = c.chefs.booked.chef.id;
  await db.update(chefs).set({ employmentType: "zzp" }).where(eq(chefs.id, chefId));
  const other = await makeShift({ clientId: (await makeClient({ companyName: "Hotel Elders" })).id, startsAt: later(c.shift.endsAt, 0.5) });
  await makePlacement({ shiftId: other.id, chefId });
  const set = { endsAt: later(c.shift.endsAt, 1) };
  const agreed = { chefs: both(c, "agreed") };
  const { error, findings } = refused(await change(c, set, { ...agreed, reason: "Mag" }));
  assert.match(error, /booked Chef: .*Hotel Elders/);
  assert.ok(findings!.some((f) => f.kind === "overlap"));
  assert.equal((await shiftNow(c.shift.id)).endsAt.getTime(), c.shift.endsAt.getTime());
  assert.equal((await placementNow(c.chefs.asked.placementId)).changedFrom, null, "the other chefs were not asked either");

  saved(await change(c, set, { ...agreed, reason: "Neemt daar vrij voor" }));
  // On the row of the chef, so that it goes when the chef is erased. The log of the shift stays.
  const passed = (await logOf(c.chefs.booked.placementId)).find((l) => l.action === "placements.compliance_override")!;
  const why = passed.after as { reason: string; blockers: string[]; shiftId: string };
  assert.deepEqual([why.reason, why.shiftId], ["Neemt daar vrij voor", c.shift.id]);
  assert.match(why.blockers[0]!, /Hotel Elders/);
  assert.doesNotMatch(JSON.stringify(await logOf(c.shift.id)), /booked Chef|vrij voor/);
  assert.equal((await logOf(c.chefs.yes.placementId)).some((l) => l.action === "placements.compliance_override"), false);
});

test("what the office knew when the chef came on the shift does not stop a new time", async () => {
  flags.KLANT_BLACKLIST_GATE_ENABLED = "true";
  const c = await crowd();
  await db.update(clients).set({ blockedChefIds: [c.chefs.booked.chef.id] });
  await db.update(placements).set({ status: "confirmed" }).where(eq(placements.id, c.chefs.yes.placementId));
  // The office also agreed that this chef does not go there any more.
  const agreed = await saveFact(
    { chefId: c.chefs.booked.chef.id, clientId: c.shift.clientId, effect: "block", text: "Ging twee keer mis in de avonddienst" },
    { userId: c.planner.id, rights: new Set(ROLE_GRANTS.owner) },
  );
  assert.ok(agreed.ok);
  saved(await change(c, hourLater(c), { chefs: both(c, "agreed") }));
});

test("an address that only moves to another field asks nobody anything", async () => {
  newsSwitches(true);
  const c = await crowd({ location: "Kade 1, Utrecht" });
  saved(await change(c, { headcount: 3 }));
  await c.forget();
  // The client has no address of its own, so the place reads the same with or without the city.
  const { news } = saved(await change(c, { location: "Kade 1, Utrecht", city: null, segment: null }));
  assert.deepEqual(news, { told: [], notTold: [] });
  assert.deepEqual(await c.heard(), []);
});

/* ----- the client ------------------------------------------------------------------ */

test("the client reads the old and the new, and never a rate", async () => {
  newsSwitches(true);
  const c = await crowd({ clientRateCents: 4500 });
  saved(await change(c, { ...hourLater(c), headcount: 3, clientRateCents: 5000, chefRateCents: 4000 }, { chefs: both(c, "agreed") }));
  const text = await c.textFor("client");
  assert.match(text, /Tijd: was .*, wordt .*\./);
  assert.match(text, /Aantal chefs: was 2, wordt 3\./);
  assert.doesNotMatch(text, /45,00|50,00|40,00|31,17|Vergoeding/);

  await c.forget();
  saved(await change(c, { clientRateCents: 5500 }));
  assert.deepEqual(await c.heard(), []);
});

test("a shift that moves into the new year brings the client the sentence about lending", async () => {
  flags.WAADI_NOTICE_ENABLED = "true";
  const s = await quietShift({
    startsAt: parseDutchDateTime("2098-12-31T10:00")!,
    endsAt: parseDutchDateTime("2098-12-31T18:00")!,
  });
  const booked = await makePlacement({
    shiftId: s.shift.id,
    chefId: (await makeChef({ employmentType: "payroll" })).id,
    clientConfirmationSentAt: new Date(),
  });
  mails.length = 0;
  const moved = { startsAt: parseDutchDateTime("2099-01-01T10:00")!, endsAt: parseDutchDateTime("2099-01-01T18:00")! };
  saved(await change(s, moved, { chefs: { [booked.id]: "agreed" } }));
  const letter = mails.find((m) => m.to.includes(s.client.email!));
  assert.match(letter!.html, /leent deze medewerker aan u uit/);
  const row = await placementNow(booked.id);
  assert.ok(row.lendingNoticeSentAt && row.clientConfirmationSentAt);
});

/* ----- a request of the client ----------------------------------------------------- */

async function requested(c: Crowd) {
  const asked = await createShiftChangeRequest({
    shiftId: c.shift.id,
    clientId: c.client.id,
    requestedBy: c.clientUser.id,
    kind: "change",
    reason: "Het diner begint later",
    proposedChange: { topic: "datetime" },
  });
  assert.ok(asked.ok);
  await c.forget();
  const now = async () => (await db.select().from(clientShiftChangeRequests).where(eq(clientShiftChangeRequests.id, asked.id)))[0]!;
  return { requestId: asked.id, now };
}

test("saving the change approves the request, and the client reads once what changed", async () => {
  newsSwitches(true);
  const c = await crowd();
  const { requestId, now } = await requested(c);
  const { news } = saved(
    await change(c, hourLater(c), { chefs: both(c, "ask_again"), requestId, decisionNotes: "Tot dan!" }),
  );
  const request = await now();
  assert.deepEqual([request.status, request.decidedBy, request.decisionNotes], ["approved", c.planner.id, "Tot dan!"]);
  assert.ok(news.told.some((p) => p.kind === "client"));
  assert.deepEqual((await c.heard()).filter((line) => line.startsWith("client")), ["client bell", "client mail"]);
  const text = await c.textFor("client");
  for (const part of [/Wijziging doorgevoerd/, /Tijd: was .*, wordt/, /Tot dan!/, /We vragen nog aan de chef of dit ook past/]) {
    assert.match(text, part);
  }
  assert.equal((await logOf(requestId)).at(-1)!.action, "client_shift_change.approved");
  const line = (await logOf(c.shift.id)).find((l) => l.action === "shifts.updated")!;
  assert.equal((line.after as { requestId?: string }).requestId, requestId);
});

test("the client hears the outcome of a request also while the new messages are off", async () => {
  const c = await crowd();
  const { requestId } = await requested(c);
  saved(await change(c, hourLater(c), { chefs: both(c, "agreed"), requestId }));
  assert.deepEqual(await c.heard(), ["client bell", "client mail"]);
});

test("a request that was settled meanwhile, or belongs to another shift, saves nothing", async () => {
  const c = await crowd();
  const { requestId, now } = await requested(c);
  const agreed = { chefs: both(c, "agreed"), requestId };
  const before = await shiftNow(c.shift.id);
  const settle = (status: "rejected" | "pending") => db.update(clientShiftChangeRequests).set({ status });
  assert.match(refused(await rivalFirst(() => settle("rejected"), () => change(c, hourLater(c), agreed))).error, /al behandeld/);
  await settle("pending");
  const other = await makeShift({ clientId: c.client.id });
  assert.match(refused(await change({ shift: other, planner: c.planner }, { headcount: 5 }, agreed)).error, /al behandeld/);
  assert.deepEqual(await shiftNow(c.shift.id), before);
  assert.equal((await now()).status, "pending");
  assert.deepEqual(await c.heard(), []);
});

test("a refused change leaves the request open", async () => {
  const c = await crowd();
  const { requestId, now } = await requested(c);
  refused(await change(c, hourLater(c), { requestId }));
  assert.equal((await now()).status, "pending");
});

test("a yes without a change takes an explanation for the client", async () => {
  const c = await crowd();
  const { requestId, now } = await requested(c);
  const before = await shiftNow(c.shift.id);
  // Also when only something changes that the client does not get to read.
  for (const set of [{}, { notes: "Klant gebeld" }, { clientRateCents: 5000 }, { dressCode: "Wit" }]) {
    assert.match(refused(await change(c, set, { requestId })).error, /de klant zou alleen lezen dat het akkoord is/);
  }
  assert.deepEqual(await shiftNow(c.shift.id), before);
  assert.equal((await now()).status, "pending");
  assert.deepEqual(saved(await change(c, {}, { requestId, decisionNotes: "De chef weet ervan" })).changed, []);
  assert.equal((await now()).status, "approved");
  assert.match(await c.textFor("client"), /De chef weet ervan/);
});

test("a chef who was archived but still stands on the shift counts as well", async () => {
  const c = await crowd();
  await db.update(chefs).set({ status: "archived", deletedAt: new Date() }).where(eq(chefs.id, c.chefs.booked.chef.id));
  assert.deepEqual(refused(await change(c, hourLater(c), { chefs: { [c.chefs.yes.placementId]: "agreed" } })).choiceFor, ["booked Chef"]);
});

/* ----- what is left alone ----------------------------------------------------------- */

test("a chef who comes on the shift while the office saves stops the change", async () => {
  const s = await quietShift();
  const chef = await makeChef();
  const { error } = refused(
    await whileWaitingFor(
      "shifts",
      (tx) => tx.insert(placements).values({ shiftId: s.shift.id, chefId: chef.id, status: "accepted" }),
      () => change(s, hourLater(s)),
    ),
  );
  assert.match(error, /er is een chef bij gekomen of af gegaan/);
  assert.equal((await shiftNow(s.shift.id)).startsAt.getTime(), s.shift.startsAt.getTime());
});

test("only a lower rate: the confirmation of the client stays, it is not about what the chef gets", async () => {
  const c = await crowd();
  const sentAt = new Date("2026-12-01T10:00:00Z");
  await db.update(placements).set({ clientConfirmationSentAt: sentAt });
  saved(await change(c, { chefRateCents: 3000 }, { chefs: both(c, "agreed") }));
  assert.deepEqual((await placementNow(c.chefs.booked.placementId)).clientConfirmationSentAt, sentAt);
});

test("only what a chef gets changes: the chef hears it, and the client gets no message without a change in it", async () => {
  newsSwitches(true);
  const first = await crowd();
  const rate = { chefRateCents: CHEF_RATE - 100 };
  for (const choice of ["ask_again", "agreed"] as const) {
    const c = await crowd({}, first);
    await c.forget();
    const plan = await previewShiftChange({ shiftId: c.shift.id, set: rate });
    assert.equal(plan.ok && plan.clientHears, false, choice);
    const { news } = saved(await change(c, rate, { chefs: both(c, choice) }));
    assert.deepEqual(news.told.filter((p) => p.kind === "client"), [], choice);
    const heard = await c.heard();
    assert.deepEqual(heard.filter((line) => line.startsWith("client")), [], choice);
    assert.ok(heard.some((line) => line.startsWith("booked")), choice);
  }

  // With another time in it there is something to say, and still nothing about what the chef gets.
  const moved = await crowd({}, first);
  await moved.forget();
  saved(await change(moved, { ...rate, ...hourLater(moved) }, { chefs: both(moved, "ask_again") }));
  const text = await moved.textFor("client");
  assert.match(text, /Tijd: was .* We vragen nog aan de chef of dit ook past/);
  assert.doesNotMatch(text, /31,17|30,17|tarief|vergoeding/i, "a client never reads what a chef gets");

  newsSwitches(false);
  const quiet = await crowd({}, first);
  await quiet.forget();
  assert.match(refused(await change(quiet, rate, { chefs: both(quiet, "ask_again") })).error, /staan uit/);
  assert.deepEqual(await quiet.heard(), []);
});

test("a shift nobody has started on stays a request when it changes", async () => {
  const s = await quietShift({ status: "request" });
  saved(await change(s, { headcount: 2 }));
  assert.equal((await shiftNow(s.shift.id)).status, "request");
});

test("a client who read about the lending already gets no second mail, and neither does one whose chef is not confirmed", async () => {
  flags.WAADI_NOTICE_ENABLED = "true";
  const s = await quietShift({
    startsAt: parseDutchDateTime("2099-01-01T10:00")!,
    endsAt: parseDutchDateTime("2099-01-01T18:00")!,
    headcount: 2,
  });
  const add = async (v: Partial<typeof placements.$inferInsert>) =>
    (await makePlacement({ shiftId: s.shift.id, chefId: (await makeChef({ employmentType: "payroll" })).id, ...v })).id;
  const ids = [await add({ lendingNoticeSentAt: new Date() }), await add({ status: "accepted" })];
  mails.length = 0;
  saved(await change(s, hourLater(s), { chefs: Object.fromEntries(ids.map((id) => [id, "agreed" as const])) }));
  assert.deepEqual(mails.map((m) => m.subject), []);
});

test("a chef who is done keeps the shift as it was, also before the hours are there", async () => {
  const c = await crowd();
  await db.update(placements).set({ status: "completed" }).where(eq(placements.id, c.chefs.booked.placementId));
  assert.match(refused(await change(c, hourLater(c), { chefs: both(c, "agreed") })).error, /Er staan al uren op deze dienst/);
  assert.match(refused(await change(c, { headcount: 0 })).error, /kan niet leeg worden/);
});

/* ----- one thing after another ------------------------------------------------------ */

test("put back to the old time before the chef answered: nothing is different any more, and it takes a new yes", async () => {
  newsSwitches(true);
  const c = await crowd();
  const { placementId, userId } = c.chefs.booked;
  saved(await change(c, hourLater(c), { chefs: both(c, "ask_again") }));
  const first = await placementNow(placementId);
  await c.forget();
  saved(await change(c, { startsAt: c.shift.startsAt, endsAt: c.shift.endsAt }));
  const row = await placementNow(placementId);
  assert.equal(row.status, "proposed");
  assert.deepEqual(changedTerms(row.changedFrom!, termsFor(await shiftNow(c.shift.id), row.chefRateCents), c.client), []);
  assert.match(await c.textFor("booked"), /Voorstel gewijzigd/);
  const say = (proposedAt: Date) => answerOffer({ chefUserId: userId, placementId, answer: "accepted", proposedAt });
  assert.deepEqual(await say(first.proposedAt), { ok: false, error: "changed" });
  assert.deepEqual(await say(row.proposedAt), { ok: true });
});

test("confirmed again after a new yes: the client agrees to the rate of now, and the old mail does not count", async () => {
  newsSwitches(true);
  const c = await crowd({ clientRateCents: 4500 });
  const { placementId, userId } = c.chefs.booked;
  const longAgo = new Date("2026-01-01T10:00:00Z");
  await db
    .update(placements)
    .set({ agreedClientRateCents: 4500, clientConfirmationSentAt: longAgo, lendingNoticeSentAt: longAgo })
    .where(eq(placements.id, placementId));
  saved(await change(c, { ...hourLater(c), clientRateCents: 5000 }, { chefs: both(c, "ask_again") }));
  const { proposedAt } = await placementNow(placementId);
  assert.deepEqual(await answerOffer({ chefUserId: userId, placementId, answer: "accepted", proposedAt }), { ok: true });
  assert.ok((await transitionPlacement({ placementId, newStatus: "confirmed", actorUserId: c.planner.id })).ok);
  const row = await placementNow(placementId);
  assert.deepEqual([row.status, row.agreedClientRateCents, row.lendingNoticeSentAt], ["confirmed", 5000, null]);
  assert.ok(row.clientConfirmationSentAt! > longAgo);
});
