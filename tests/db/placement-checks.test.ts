/** One chef, one place at a time; and never more confirmed chefs than the client asked for. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { eq, sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import { placementsConfirm, placementsPropose } from "@/lib/ai/tools/placements";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefAvailability,
  chefDocuments,
  chefs,
  clients,
  notifications,
  placements,
  shiftInterests,
  shifts,
} from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { draftPlacement, proposePlacement } from "@/lib/domain/matching";
import { checkPlacement, lockChefs, lockForPlacement } from "@/lib/domain/placement-guard";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { confirmAcceptedForPeriod, publishDraftsForPeriod } from "@/lib/domain/roster-publish";
import {
  askAboutOpenShift,
  claimEmergencyShift,
  expressInterest,
  listOpenShiftsForChef,
  withdrawInterest,
} from "@/lib/domain/shift-interests";
import { officeContact } from "@/lib/email";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails, mailService, transaction } from "../_support/preload";

useDatabase();
const pg = new PgDialect();
const flags = env as Record<string, unknown>;
beforeEach(() => void (flags.EMERGENCY_CLAIM_ENABLED = "true"));
afterEach(() => {
  for (const f of [
    "EMERGENCY_CLAIM_ENABLED", "KLANT_BLACKLIST_GATE_ENABLED", "COMPLIANCE_HARDGATE_ENABLED", "WORKING_TIME_HARDGATE_ENABLED",
  ]) {
    delete flags[f];
  }
});

const START = new Date("2099-07-01T08:00:00Z"); // 10:00 in Amsterdam
const hoursLater = (h: number) => new Date(START.getTime() + h * 3600_000);
const PERIOD = { startUtc: hoursLater(-24), endUtc: hoursLater(48) };
const REASON = "Klant en chef weten ervan, dienst schuift op";
/** For the office to know. It stops nothing. */
const NO_LEVEL = "geen niveau ingevuld: vul het aan op het chefprofiel";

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

test("several chefs are held one by one in a fixed order, each of them once", async () => {
  const taken: string[] = [];
  await withTx(async (tx) => {
    const watched = new Proxy(tx, {
      get: (from, name) =>
        name === "execute" ? (query: SQL) => (taken.push(...(pg.sqlToQuery(query).params as string[])), from.execute(query)) : Reflect.get(from, name),
    });
    await lockChefs(watched, ["b", "a", "b", "c"]);
    const { rows } = await tx.execute(sql`select count(*)::int as n from pg_locks where locktype = 'advisory'`);
    assert.deepEqual(rows, [{ n: 3 }]);
  });
  assert.deepEqual(taken, ["chef:a", "chef:b", "chef:c"]);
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
  assert.deepEqual(await confirm(REASON), { ok: true, changed: true, warnings: [NO_LEVEL] });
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
  assert.match(("blockers" in res && res.blockers?.join("; ")) || "", /ontbreekt: .*ID-kopie/);
  assert.equal((await rowOf(p.id)).status, "accepted");
  const override = { overriddenBy: actor.id, reason: "Kopie ligt op kantoor, vandaag erin" };
  assert.deepEqual(await confirm({ override }), { ok: true, changed: true, warnings: [NO_LEVEL] });
});

test("everything about papers and status is one finding, that says what to do", async () => {
  flags.COMPLIANCE_HARDGATE_ENABLED = "true";
  const shift = await newShift();
  const chef = await makeChef({ status: "archived", vakniveau: "sous_chef", idExpiresAt: "2026-01-01" as never });
  const found = (await checkPlacement(db, shift.id, [chef.id])).get(chef.id)!;
  assert.deepEqual(found.map((f) => [f.kind, f.weight]), [["papers", "reason"]]);
  assert.match(
    found[0]!.label,
    /^papieren of status niet in orde \(gearchiveerd, ID-bewijs verlopen, ontbreekt: [^)]*BSN, IBAN[^)]*\): werk het chefprofiel bij of kies een andere chef$/,
  );
});

test("a day off that comes in after the offer is asked about again at the yes and at the confirm", async () => {
  const shift = await newShift();
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const actor = await makeUser();
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "proposed" });
  await db.insert(chefAvailability).values({ chefId: chef.id, date: new Date("2099-07-01"), available: false });
  const override = { overriddenBy: actor.id, reason: REASON };
  for (const newStatus of ["accepted", "confirmed"] as const) {
    const go = (extra = {}) => transitionPlacement({ placementId: p.id, newStatus, actorUserId: actor.id, ...extra });
    const res = await go();
    assert.ok(!res.ok && /heeft wo 1 jul geblokkeerd/.test(res.blockers!.join()), newStatus);
    assert.deepEqual(await go({ override }), { ok: true, changed: true });
  }
  assert.deepEqual((await auditOf("placements.compliance_override")).map((a) => a.phase), ["accept", "confirm"]);
});

test("too little rest is a warning at the confirm; with the switch on no reason gets past it", async () => {
  const shift = await newShift();
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const actor = await makeUser();
  // Done at 04:00, and this shift starts at 10:00.
  await makePlacement({ shiftId: (await newShift({ startsAt: hoursLater(-14) })).id, chefId: chef.id });
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  const confirm = () =>
    transitionPlacement({
      placementId: p.id,
      newStatus: "confirmed",
      actorUserId: actor.id,
      override: { overriddenBy: actor.id, reason: REASON },
    });
  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  const stopped = await confirm();
  assert.ok(!stopped.ok && stopped.blockers!.length > 0);
  assert.equal((await rowOf(p.id)).status, "accepted");

  delete flags.WORKING_TIME_HARDGATE_ENABLED;
  const res = await confirm();
  assert.ok(res.ok && res.warnings?.some((w) => /rust/.test(w)), JSON.stringify(res));
});

test("saying no, or taking a chef off, is never stopped by a check", async () => {
  const shift = await newShift();
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const chef = await busyChef();
  const actor = await makeUser();
  for (const [status, newStatus] of [["proposed", "rejected"], ["confirmed", "cancelled"]] as const) {
    const p = await makePlacement({ shiftId: (await newShift()).id, chefId: chef.id, status });
    const res = await transitionPlacement({ placementId: p.id, newStatus, actorUserId: actor.id });
    assert.ok(res.ok && res.changed);
  }
});

test("confirming a whole period stops when a shift is full", async () => {
  const shift = await newShift();
  for (let i = 0; i < 2; i++) {
    await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  }
  const { skipped, warned, ...counts } = await confirmAcceptedForPeriod({ ...PERIOD, actorUserId: (await makeUser()).id });
  assert.deepEqual(counts, { confirmed: 1, total: 2, blocked: 1 });
  assert.equal(skipped[0]!.label, "dienst is al vol: 1 van 1 chefs bevestigd");
  assert.deepEqual(warned.map((w) => w.label), [NO_LEVEL], "the other one is confirmed, with something to know");
});

test("the assistant is held to the same checks, and says where a person can go on", async () => {
  const ctx = { actor: { requestedByUserId: (await makeUser()).id } } as never;
  const shift = await newShift();
  const busy = await busyChef();
  const proposed = await placementsPropose.run({ shiftId: shift.id, chefId: busy.id }, ctx);
  assert.match(proposed.summary, /Niet voorgesteld.*andere dienst.*dienstpagina/);
  assert.ok(proposed.summary.includes(`(/admin/business/shifts/${shift.id}?chef=${busy.id})`), "that page names this chef");

  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const waiting = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const confirmed = await placementsConfirm.run({ placementId: waiting.id }, ctx);
  assert.match(confirmed.summary, /Niet bevestigd.*al vol.*dienstpagina/);
  assert.equal((await rowOf(waiting.id)).status, "accepted");
  assert.equal(mails.length, 0);
});

test("the assistant does not send anybody to the shift page for a reason that will not help", async () => {
  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  const ctx = { actor: { requestedByUserId: (await makeUser()).id } } as never;
  const shift = await newShift();
  const chef = await makeChef({ vakniveau: "sous_chef" });
  await makePlacement({ shiftId: (await newShift({ startsAt: hoursLater(-14) })).id, chefId: chef.id });
  const { summary } = await placementsPropose.run({ shiftId: shift.id, chefId: chef.id }, ctx);
  assert.match(summary, /^Niet voorgesteld, .*rust.*Een reden helpt hier niet: kies op de dienstpagina een andere chef/);
  assert.doesNotMatch(summary, /met een reden toch doen/);
  const gone = await newShift({ status: "cancelled" });
  assert.equal(
    (await placementsPropose.run({ shiftId: gone.id, chefId: chef.id }, ctx)).summary,
    "Niet voorgesteld, want er staat iets in de weg: dienst is geannuleerd. Een reden helpt hier niet.",
  );
});

test("a published week tells the client that the chefs are proposed, with the number of the office and not of a chef", async () => {
  const user = await makeUser({ kind: "client" });
  const client = await makeClient({ userId: user.id });
  const shift = await newShift({ clientId: client.id, headcount: 2 });
  for (const phone of ["06 11111111", "0611111112"]) {
    await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ phone })).id, status: "draft" });
  }
  assert.equal((await publishDraftsForPeriod({ ...PERIOD, actorUserId: (await makeUser()).id })).published, 2);

  const [letter, ...more] = mails.filter((m) => m.to.includes(client.email!));
  assert.equal(more.length, 0);
  const text = letter!.html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(letter!.subject, /^Voorgestelde chefs voor /);
  assert.match(text, /nog niet vast: zodra een chef bevestigd is, krijgt u daar bericht van/);
  assert.ok(text.includes(`bel ons kantoor op ${officeContact().phone}`), text);
  assert.doesNotMatch(letter!.html, /11111111|1111 ?1112/);

  const [bell] = await db.select().from(notifications).where(eq(notifications.userId, user.id));
  assert.match(bell!.title, /^Voorgestelde chefs/);
  assert.equal(bell!.body, "Voor 1 dienst is een chef voorgesteld. Je krijgt bericht zodra een chef bevestigd is.");
  assert.doesNotMatch(`${letter!.subject} ${text} ${bell!.title} ${bell!.body}`, /ingepland|gekoppeld|planning staat klaar/i);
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

test("the block list of the client, a day off and the limits of the law close an urgent shift, whatever the switches are", async () => {
  const blocked = await readyChef();
  const shift = await urgent();
  await db.update(clients).set({ blockedChefIds: [blocked.id] }).where(eq(clients.id, shift.clientId));
  assert.equal(await claim(blocked.id, shift.id), "klant_blocked");

  const away = await readyChef();
  await db.insert(chefAvailability).values({ chefId: away.id, date: new Date("2099-07-01"), available: false });
  assert.equal(await claim(away.id, shift.id), "blocked");

  const tired = await readyChef();
  await makePlacement({ shiftId: (await newShift({ startsAt: hoursLater(-14) })).id, chefId: tired.id });
  assert.equal(await claim(tired.id, shift.id), "working_time");
  assert.equal(await db.$count(placements, eq(placements.shiftId, shift.id)), 0);
  assert.equal(mails.length, 0);
});

test("the client hears which chef took the urgent shift, once", async () => {
  const user = await makeUser({ kind: "client" });
  const client = await makeClient({ userId: user.id });
  const shift = await urgent({ clientId: client.id });
  const chef = await readyChef();
  assert.equal(await claim(chef.id, shift.id), "ok");
  assert.equal(await claim(chef.id, shift.id), "full");
  const letters = mails.filter((m) => m.to.includes(client.email!));
  assert.equal(letters.length, 1);
  assert.match(letters[0]!.html, new RegExp(chef.fullName));
  assert.equal(await db.$count(notifications, eq(notifications.userId, user.id)), 1);
});

test("a mail to the client that fails does not take the urgent shift back", async () => {
  mailService.refuse = "limit";
  const chef = await readyChef();
  const shift = await urgent();
  assert.equal(await claim(chef.id, shift.id), "ok");
  assert.equal(await shiftStatusOf(shift.id), "filled");
});

/* ----- raising a hand for an open shift --------------------------------------------- */

test("a chef can only raise a hand for a shift that is open to that chef", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const cases: [string, string][] = [
    [(await newShift({ status: "cancelled" })).id, "closed"],
    [(await newShift({ startsAt: new Date(Date.now() - 3600_000) })).id, "closed"],
    ["does-not-exist", "not_found"],
  ];
  const full = await newShift();
  await makePlacement({ shiftId: full.id, chefId: (await makeChef()).id });
  cases.push([full.id, "full"]);
  for (const [shiftId, reason] of cases) {
    assert.deepEqual(await expressInterest({ chefId: chef.id, shiftId }), { ok: false, reason });
  }

  const open = await newShift();
  await makePlacement({ shiftId: (await newShift()).id, chefId: chef.id });
  assert.deepEqual(await expressInterest({ chefId: chef.id, shiftId: open.id }), { ok: false, reason: "conflict" });
  assert.equal(await db.$count(shiftInterests), 0);
  assert.equal(await db.$count(notifications), 0);
});

test("a hand that is raised rings at the office, in words, with what it should know", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Zee" });
  const shift = await newShift({ clientId: client.id });
  const chef = await makeChef({ vakniveau: "commis" });
  assert.deepEqual(await expressInterest({ chefId: chef.id, shiftId: shift.id }), { ok: true });
  await askAboutOpenShift({ chefId: chef.id, shiftId: shift.id, question: "Is er parkeerplek?" });
  const bodies = (await db.select().from(notifications)).map((n) => n.body!);
  const WHAT = "Sous-chef bij Hotel Zee, woensdag 1 juli, 10:00–18:00";
  assert.ok(bodies[0]!.startsWith(`${WHAT}. Let op: niveau lager dan gevraagd`), bodies[0]);
  assert.equal(bodies[1], `${WHAT}: "Is er parkeerplek?"`);
});

test("a hand that is up already does not ring again; taken down and raised again does", async () => {
  await signIn({ role: "owner" });
  const shift = await newShift();
  const on = { chefId: (await makeChef()).id, shiftId: shift.id };
  const rings = () => db.$count(notifications);
  assert.deepEqual(await expressInterest(on), { ok: true });
  assert.deepEqual(await expressInterest(on), { ok: true });
  assert.equal(await rings(), 1);
  await withdrawInterest(on);
  assert.deepEqual(await expressInterest(on), { ok: true });
  assert.equal(await rings(), 2);
  assert.equal((await db.select().from(shiftInterests))[0]!.withdrawnAt, null);
});

test("the list of open shifts leaves out what a chef cannot have, and keeps what only waits for papers", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const listed = async () => (await listOpenShiftsForChef(chef.id, 40_000)).map((s) => s.shiftId);
  const [today, tomorrow] = [await newShift(), await newShift({ startsAt: hoursLater(24) })];
  assert.deepEqual(await listed(), [today.id, tomorrow.id]);
  await db.insert(chefAvailability).values({ chefId: chef.id, date: new Date("2099-07-02"), available: false });
  assert.deepEqual(await listed(), [today.id]);
  flags.COMPLIANCE_HARDGATE_ENABLED = "true";
  assert.deepEqual(await listed(), [today.id]);
  await makePlacement({ shiftId: (await newShift()).id, chefId: chef.id });
  assert.ok(!(await listed()).includes(today.id));
});

/* ----- in which words ------------------------------------------------------------------ */

test("whoever takes an urgent shift, and whoever comes too late, reads role and day in words", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Zee" });
  const shift = await urgent({ clientId: client.id });
  const quick = await readyChef({ userId: (await makeUser({ kind: "chef" })).id });
  const late = await readyChef({ userId: (await makeUser({ kind: "chef" })).id });
  await db.insert(shiftInterests).values({ shiftId: shift.id, chefId: late.id });
  assert.equal(await claim(quick.id, shift.id), "ok");
  const bells = (await db.select().from(notifications)).filter((n) => n.type !== "shift_confirmed" || n.userId === quick.userId);
  const WHAT = "Sous-chef bij Hotel Zee, woensdag 1 juli, 10:00–18:00";
  assert.deepEqual(bells.map((n) => [n.type, n.body]).sort(), [
    ["emergency_claimed", WHAT],
    ["shift_confirmed", WHAT],
    ["shift_filled", `${WHAT}: door een andere chef opgepakt.`],
  ]);
});

test("an offer names the role and the level in words, to the chef and to the client", async () => {
  const users = [await makeUser({ kind: "chef" }), await makeUser({ kind: "client" })];
  const chef = await makeChef({ vakniveau: "chef_de_partie", userId: users[0]!.id });
  const client = await makeClient({ userId: users[1]!.id });
  const shift = await newShift({ clientId: client.id });
  await proposePlacement(shift.id, chef.id, { proposedBy: (await makeUser()).id });
  const bells = await db.select().from(notifications);
  assert.equal(mails.length + bells.length, 4);
  const everything = JSON.stringify([mails.map((m) => [m.subject, m.html]), bells.map((b) => [b.title, b.body])]);
  assert.match(everything, /Sous-chef/);
  assert.match(everything, /Chef de partie/);
  assert.doesNotMatch(everything, /sous_chef|chef_de_partie/);
});

test("an urgent shift the chef takes after an older offer shows no change of that offer", async () => {
  const chef = await readyChef();
  const shift = await urgent();
  const changedFrom = { startsAt: hoursLater(-2).toISOString() };
  const old = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "rejected", changedFrom });
  assert.equal(await claim(chef.id, shift.id), "ok");
  const row = await rowOf(old.id);
  assert.deepEqual([row.status, row.changedFrom], ["confirmed", null]);
});
