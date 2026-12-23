/** One chef, one place at a time; and never more confirmed chefs than the client asked for. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { placementsConfirm, placementsPropose } from "@/lib/ai/tools/placements";
import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, chefs, clients, notifications, placements, shifts } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { draftPlacement, proposePlacement } from "@/lib/domain/matching";
import { lockForPlacement } from "@/lib/domain/placement-guard";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { confirmAcceptedForPeriod, publishDraftsForPeriod } from "@/lib/domain/roster-publish";
import { claimEmergencyShift, listOpenShiftsForChef } from "@/lib/domain/shift-interests";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser } from "../_support/factories";
import { mails, transaction } from "../_support/preload";

useDatabase();
const flags = env as Record<string, unknown>;
beforeEach(() => void (flags.EMERGENCY_CLAIM_ENABLED = "true"));
afterEach(() => {
  for (const f of ["EMERGENCY_CLAIM_ENABLED", "KLANT_BLACKLIST_GATE_ENABLED", "COMPLIANCE_HARDGATE_ENABLED"]) {
    delete flags[f];
  }
});

const START = new Date("2099-07-01T08:00:00Z"); // 10:00 in Amsterdam
const hoursLater = (h: number) => new Date(START.getTime() + h * 3600_000);
const PERIOD = { startUtc: hoursLater(-24), endUtc: hoursLater(48) };
const REASON = "Klant en chef weten ervan, dienst schuift op";

const newShift = async (v: Partial<typeof shifts.$inferInsert> = {}) =>
  makeShift({ clientId: (await makeClient()).id, startsAt: START, ...v });
const rowOf = async (id: string) =>
  (await db.select().from(placements).where(eq(placements.id, id)))[0]!;
const shiftStatusOf = async (id: string) =>
  (await db.select().from(shifts).where(eq(shifts.id, id)))[0]!.status;
const auditOf = async (action: string) =>
  (await db.select().from(auditLog)).filter((a) => a.action === action).map((a) => a.after as Record<string, unknown>);

/**
 * Two people press at the same moment: the rival is just ahead, after `action` did its first
 * reading and before its transaction starts. (The test database has one connection, so two
 * transactions cannot really overlap.)
 */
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

/** A chef who said yes to another shift, 10:00 to 18:00. */
async function busyChef(status: "accepted" | "confirmed" = "accepted") {
  const chef = await makeChef();
  await makePlacement({ shiftId: (await newShift()).id, chefId: chef.id, status });
  return chef;
}

test("the office cannot propose a chef who is on another shift at that time, unless it says why", async () => {
  const chef = await busyChef();
  const actor = await makeUser();
  const shift = await newShift({ startsAt: hoursLater(7) });
  const refused = await proposePlacement(shift.id, chef.id, { proposedBy: actor.id });
  assert.equal(refused.status, "blocked");
  assert.match((refused as { blockers: string[] }).blockers[0]!, /andere dienst: Hotel \d+, wo 1 jul 10:00–18:00/);
  assert.equal(mails.length, 0);

  const short = await proposePlacement(shift.id, chef.id, {
    proposedBy: actor.id,
    override: { overriddenBy: actor.id, reason: "moet" },
  });
  assert.equal(short.status, "blocked");

  const done = await proposePlacement(shift.id, chef.id, {
    proposedBy: actor.id,
    override: { overriddenBy: actor.id, reason: REASON },
  });
  assert.equal(done.status, "proposed");
  const [why] = await auditOf("placements.compliance_override");
  assert.equal(why!.reason, REASON);
  assert.match(String((why!.blockers as string[])[0]), /andere dienst/);
});

test("shifts that only touch, or were declined or cancelled, do not stand in the way", async () => {
  const chef = await busyChef("confirmed");
  for (const status of ["rejected", "cancelled", "proposed"] as const) {
    await makePlacement({ shiftId: (await newShift()).id, chefId: chef.id, status });
  }
  const next = await newShift({ startsAt: hoursLater(8) });
  const res = await proposePlacement(next.id, chef.id, { proposedBy: (await makeUser()).id });
  assert.equal(res.status, "proposed");
});

test("a full shift takes no new proposal", async () => {
  const shift = await newShift({ headcount: 2 });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const actor = await makeUser();
  assert.equal((await proposePlacement(shift.id, (await makeChef()).id, { proposedBy: actor.id })).status, "proposed");
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  assert.deepEqual(await proposePlacement(shift.id, (await makeChef()).id, { proposedBy: actor.id }), {
    status: "blocked",
    blockers: ["dienst is al vol: 2 van 2 chefs bevestigd"],
  });
});

test("nobody is proposed for a cancelled shift, not with a reason either", async () => {
  const chef = await makeChef();
  const actor = await makeUser();
  const shift = await newShift({ status: "cancelled" });
  const override = { overriddenBy: actor.id, reason: REASON };
  assert.deepEqual(await proposePlacement(shift.id, chef.id, { proposedBy: actor.id, override }), {
    status: "blocked",
    blockers: ["dienst is geannuleerd"],
  });
  assert.equal(await db.$count(placements), 0);
});

test("proposing or planning again never touches a finished shift", async () => {
  const shift = await newShift();
  const chef = await makeChef();
  const done = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
  const proposedBy = (await makeUser()).id;
  assert.equal((await proposePlacement(shift.id, chef.id, { proposedBy })).status, "already_proposed");
  assert.equal((await draftPlacement(shift.id, chef.id, { proposedBy })).status, "already_active");
  assert.equal((await rowOf(done.id)).status, "completed");
});

test("two confirms at once for one place: one chef gets it", async () => {
  const shift = await newShift();
  const actor = await makeUser();
  const confirm = async (placementId: string) =>
    transitionPlacement({ placementId, newStatus: "confirmed", actorUserId: actor.id, expectedStatus: "accepted" });
  const first = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const second = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const late = await rivalFirst(() => confirm(first.id), () => confirm(second.id));
  assert.equal(late.ok, false);
  assert.equal((await rowOf(first.id)).status, "confirmed");
  assert.equal((await rowOf(second.id)).status, "accepted");
  assert.equal(await shiftStatusOf(shift.id), "filled");
});

test("two offers for the same hours accepted at once: one goes through", async () => {
  const chef = await makeChef();
  const actor = await makeUser();
  const offers: (typeof placements.$inferSelect)[] = [];
  for (const startsAt of [START, hoursLater(4)]) {
    const shift = await newShift({ startsAt });
    offers.push(await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "proposed" }));
  }
  const accept = (placementId: string) =>
    transitionPlacement({ placementId, newStatus: "accepted", actorUserId: actor.id });
  const late = await rivalFirst(() => accept(offers[0]!.id), () => accept(offers[1]!.id));
  assert.equal(late.ok, false);
  assert.equal((await rowOf(offers[1]!.id)).status, "proposed");
});

test("proposing again while the chef says yes keeps the yes", async () => {
  const shift = await newShift();
  const chef = await makeChef();
  const old = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "rejected" });
  const res = await rivalFirst(
    () => db.update(placements).set({ status: "accepted" }).where(eq(placements.id, old.id)),
    async () => proposePlacement(shift.id, chef.id, { proposedBy: (await makeUser()).id }),
  );
  assert.deepEqual(res, { placementId: old.id, status: "already_proposed" });
  assert.equal((await rowOf(old.id)).status, "accepted");
});

test("the check holds the chef and the shift until the change is saved", async () => {
  const chef = await makeChef();
  const shift = await newShift();
  const locks = sql<number>`(select count(*)::int from pg_locks where locktype = 'advisory')`;
  await withTx(async (tx) => {
    await lockForPlacement(tx, { chefId: chef.id, shiftId: shift.id });
    const [row] = await tx.select({ chef: locks, shift: sql<string>`xmax::text` }).from(shifts);
    assert.equal(row!.chef, 1);
    assert.notEqual(row!.shift, "0");
  });
  assert.deepEqual(await db.select({ n: locks }).from(shifts), [{ n: 0 }]);
});

test("the office can confirm one chef too many with a reason, and that is on record", async () => {
  const shift = await newShift();
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const second = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const actor = await makeUser();
  const confirm = (reason?: string) =>
    transitionPlacement({
      placementId: second.id,
      newStatus: "confirmed",
      actorUserId: actor.id,
      expectedStatus: "accepted",
      override: reason ? { overriddenBy: actor.id, reason } : undefined,
    });
  assert.deepEqual(await confirm(), {
    ok: false,
    reason: "blocked",
    blockers: ["dienst is al vol: 1 van 1 chefs bevestigd"],
  });
  assert.equal(mails.length, 0);
  assert.deepEqual(await confirm(REASON), { ok: true, changed: true });
  assert.deepEqual((await auditOf("placements.compliance_override"))[0], {
    reason: REASON,
    blockers: ["dienst is al vol: 1 van 1 chefs bevestigd"],
    phase: "confirm",
  });
});

test("confirming checks the client's block list", async () => {
  flags.KLANT_BLACKLIST_GATE_ENABLED = "true";
  const shift = await newShift();
  const chef = await makeChef();
  await db.update(clients).set({ blockedChefIds: [chef.id] }).where(eq(clients.id, shift.clientId));
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  const res = await transitionPlacement({ placementId: p.id, newStatus: "confirmed", actorUserId: (await makeUser()).id });
  assert.deepEqual(res, { ok: false, reason: "blocked", blockers: ["door deze klant geblokkeerd"] });
  assert.equal((await rowOf(p.id)).status, "accepted");
});

test("confirming asks for papers and status once that switch is on", async () => {
  const shift = await newShift();
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const actor = await makeUser();
  const confirm = (extra = {}) => transitionPlacement({ placementId: p.id, newStatus: "confirmed", actorUserId: actor.id, ...extra });
  flags.COMPLIANCE_HARDGATE_ENABLED = "true";
  const res = await confirm();
  assert.equal(res.ok, false);
  assert.ok("blockers" in res && res.blockers?.includes("Ontbreekt: ID-kopie"));
  assert.equal((await rowOf(p.id)).status, "accepted");
  const override = { overriddenBy: actor.id, reason: "Kopie ligt op kantoor, vandaag erin" };
  assert.deepEqual(await confirm({ override }), { ok: true, changed: true });
});

test("confirming a whole period stops when a shift is full", async () => {
  const shift = await newShift();
  for (let i = 0; i < 2; i++) {
    await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  }
  const { skipped, ...counts } = await confirmAcceptedForPeriod({ ...PERIOD, actorUserId: (await makeUser()).id });
  assert.deepEqual(counts, { confirmed: 1, total: 2, blocked: 1 });
  assert.equal(skipped[0]!.label, "dienst is al vol: 1 van 1 chefs bevestigd");
});

test("the assistant is held to the same checks, and says where a person can go on", async () => {
  const ctx = { actor: { requestedByUserId: (await makeUser()).id } } as never;
  const shift = await newShift();
  const proposed = await placementsPropose.run({ shiftId: shift.id, chefId: (await busyChef()).id }, ctx);
  assert.match(proposed.summary, /Niet voorgesteld.*andere dienst.*dienstpagina/);

  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const waiting = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const confirmed = await placementsConfirm.run({ placementId: waiting.id }, ctx);
  assert.match(confirmed.summary, /Niet bevestigd.*al vol.*dienstpagina/);
  assert.equal((await rowOf(waiting.id)).status, "accepted");
  assert.equal(mails.length, 0);
});

test("an offer that ran out can be sent again, one that still stands cannot", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const shift = await newShift();
  const actor = await makeUser();
  const old = await makePlacement({
    shiftId: shift.id,
    chefId: chef.id,
    status: "proposed",
    seenAt: new Date(),
    expiresAt: new Date(Date.now() - 1000),
  });
  const again = () => proposePlacement(shift.id, chef.id, { proposedBy: actor.id });
  assert.deepEqual(await again(), { placementId: old.id, status: "proposed", warnings: [] });
  const fresh = await rowOf(old.id);
  assert.equal(fresh.seenAt, null);
  assert.ok(fresh.expiresAt! > new Date());
  const sent = mails.length;
  assert.deepEqual(await again(), { placementId: old.id, status: "already_proposed" });
  assert.equal(mails.length, sent, "a second click sends nothing");
});

test("a published draft is a fresh offer; one for a full shift stays a draft", async () => {
  const actor = await makeUser();
  const chef = await makeChef();
  const open = await newShift();
  const old = await makePlacement({
    shiftId: open.id,
    chefId: chef.id,
    status: "rejected",
    seenAt: new Date("2026-01-01"),
    expiresAt: new Date("2026-01-02"),
  });
  await draftPlacement(open.id, chef.id, { proposedBy: actor.id });

  const full = await newShift({ startsAt: hoursLater(12) });
  await makePlacement({ shiftId: full.id, chefId: (await makeChef()).id });
  const extra = await makePlacement({ shiftId: full.id, chefId: (await makeChef()).id, status: "draft" });

  const res = await publishDraftsForPeriod({ ...PERIOD, actorUserId: actor.id });
  assert.equal(res.published, 1);
  assert.deepEqual(res.skipped.map((s) => [s.placementId, s.reason]), [[extra.id, "full"]]);
  assert.equal((await rowOf(extra.id)).status, "draft");
  const offer = await rowOf(old.id);
  assert.equal(offer.status, "proposed");
  assert.equal(offer.seenAt, null);
  assert.equal(offer.expiresAt, null, "the deadline of the earlier offer is gone");
});

test("a cancelled shift takes no new draft, and one that is still there is not published", async () => {
  const [actor, chef] = [await makeUser(), await makeChef()];
  const shift = await newShift({ status: "cancelled" });
  assert.equal((await draftPlacement(shift.id, chef.id, { proposedBy: actor.id })).status, "shift_cancelled");
  assert.equal((await db.select().from(placements)).length, 0);

  const left = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "draft" });
  const res = await publishDraftsForPeriod({ ...PERIOD, actorUserId: actor.id });
  assert.deepEqual(res.skipped.map((s) => [s.placementId, s.reason]), [[left.id, "shift_cancelled"]]);
  assert.equal((await rowOf(left.id)).status, "draft");
  assert.equal(await shiftStatusOf(shift.id), "cancelled");
  assert.equal(mails.length, 0);
});

/* ----- a chef takes an urgent shift ----------------------------------------- */

/** A sous-chef with complete papers who is open to urgent shifts. */
async function readyChef(v: Partial<typeof chefs.$inferInsert> = {}) {
  const chef = await makeChef({
    vakniveau: "sous_chef",
    availableForEmergency: true,
    firstName: "Test",
    surname: "Chef",
    dateOfBirth: "1990-01-01",
    street: "Straat",
    houseNumber: "1",
    postcode: "1000AA",
    bsnEncrypted: "x",
    ibanEncrypted: "x",
    bankAccountHolderName: "Test",
    idType: "passport",
    idNumberEncrypted: "x",
    idExpiresAt: "2099-01-01",
    applyingAs: "chef",
    employmentType: "payroll",
    ...v,
  } as never);
  for (const type of ["id_copy_front", "id_copy_back"] as const) {
    await db.insert(chefDocuments).values({ chefId: chef.id, type, filename: "id.pdf", r2Key: `${chef.id}/${type}` } as never);
  }
  return chef;
}
const urgent = (v: Partial<typeof shifts.$inferInsert> = {}) => newShift({ isEmergency: true, ...v });
const claim = async (chefId: string, shiftId: string) => {
  const res = await claimEmergencyShift({ chefId, shiftId });
  return res.ok ? "ok" : res.reason;
};

test("a chef takes an urgent shift: confirmed, filled, on record", async () => {
  const chef = await readyChef();
  const shift = await urgent();
  assert.equal(await claim(chef.id, shift.id), "ok");
  const [p] = await db.select().from(placements);
  assert.equal(p!.status, "confirmed");
  assert.equal(await shiftStatusOf(shift.id), "filled");
  assert.deepEqual(await auditOf("placements.emergency_claimed"), [{ shiftId: shift.id, chefId: chef.id }]);
});

test("the level decides: the same or higher may, lower, other or unknown may not", async () => {
  const cases: [string | null, string, string][] = [
    ["chef_de_cuisine", "sous_chef", "ok"],
    ["commis", "sous_chef", "level"],
    ["chef_de_partie", "sous_chef", "level"],
    [null, "sous_chef", "level"],
    ["bediening", "runner", "ok"],
    ["runner", "bediening", "level"],
    ["sous_chef", "bediening", "level"],
    ["executive_chef", "patissier", "level"],
    ["patissier", "patissier", "ok"],
  ];
  for (const [vakniveau, roleNeeded, expected] of cases) {
    const chef = await readyChef({ vakniveau: vakniveau as never });
    const shift = await urgent({ roleNeeded: roleNeeded as never });
    assert.equal(await claim(chef.id, shift.id), expected, `${vakniveau} for ${roleNeeded}`);
  }
});

test("without valid papers, or when not active, a chef cannot take an urgent shift", async () => {
  const shift = await urgent();
  const expired = await readyChef({ idExpiresAt: "2026-01-01" as never });
  assert.equal(await claim(expired.id, shift.id), "documents");
  const incomplete = await makeChef({ vakniveau: "sous_chef", availableForEmergency: true });
  assert.equal(await claim(incomplete.id, shift.id), "documents");
  const paused = await readyChef({ status: "paused" });
  assert.equal(await claim(paused.id, shift.id), "inactive");
  assert.equal((await db.select().from(placements)).length, 0);
});

test("two chefs claim the last place at once: one gets it, the other hears it is gone", async () => {
  const shift = await urgent();
  const [quick, late] = [await readyChef(), await readyChef()];
  assert.equal(await rivalFirst(() => claim(quick.id, shift.id), () => claim(late.id, shift.id)), "full");
  const double = await urgent({ headcount: 2 });
  await makePlacement({ shiftId: double.id, chefId: (await makeChef()).id, status: "accepted" });
  const [quick2, late2] = [await readyChef(), await readyChef()];
  assert.equal(await rivalFirst(() => claim(quick2.id, double.id), () => claim(late2.id, double.id)), "full");
});

test("an offer that still stands keeps its place on an urgent shift, one that ran out does not", async () => {
  const shift = await urgent();
  const offer = await makePlacement({
    shiftId: shift.id,
    chefId: (await makeChef()).id,
    status: "proposed",
    expiresAt: new Date(Date.now() + 3600_000),
  });
  const chef = await readyChef();
  const isListed = async () => (await listOpenShiftsForChef(chef.id, 40_000)).some((s) => s.shiftId === shift.id);
  assert.equal(await isListed(), false);
  assert.equal(await claim(chef.id, shift.id), "full");
  await db.update(placements).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(placements.id, offer.id));
  assert.equal(await isListed(), true);
  assert.equal(await claim(chef.id, shift.id), "ok");
});

test("a chef with another shift at that time cannot take an urgent one", async () => {
  const chef = await readyChef();
  await makePlacement({ shiftId: (await newShift()).id, chefId: chef.id });
  assert.equal(await claim(chef.id, (await urgent()).id), "conflict");
  assert.equal((await db.select().from(notifications)).length, 0);
});
