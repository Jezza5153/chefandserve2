/** What the office wants remembered: one rule per chef and client, only after a yes, and never about somebody's health. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { aiFacts, auditLog, chefs, clients, placements, shifts, userRoles, users } from "@/lib/db/schema";
import {
  decideFact,
  listFacts,
  MAX_PREFERENCES,
  officeRules,
  plannedTogether,
  previewFact,
  proposeFacts,
  ruleCountsOn,
  saveFact,
  saysTheSame,
  withdrawFact,
  type By,
  type FactInput,
} from "@/lib/domain/facts";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { transaction } from "../_support/preload";

useDatabase();

/** Somebody at the office with the rights of this role. */
const as = async (role: "owner" | "planner"): Promise<By> => ({ userId: (await makeUser()).id, rights: new Set(ROLE_GRANTS[role]) });
/** An owner the nightly program can ask: with the role in the database. */
const asked = async (role = "owner"): Promise<By> => ({ userId: (await signIn({ role })).id, rights: new Set(ROLE_GRANTS[role]) });
/** Somebody else with the same role in the database. */
async function colleagueOf(by: By): Promise<By> {
  const { id } = await makeUser();
  const [mine] = await db.select().from(userRoles).where(eq(userRoles.userId, by.userId));
  await db.insert(userRoles).values({ userId: id, roleId: mine!.roleId });
  return { ...by, userId: id };
}
const pair = async () => ({ chefId: (await makeChef()).id, clientId: (await makeClient()).id });

async function saved(input: FactInput, by: By) {
  const result = await saveFact(input, by);
  assert.ok(result.ok, result.ok ? "" : result.error);
  return result;
}
async function refused(run: Promise<{ ok: boolean; error?: string }>): Promise<string> {
  const result = await run;
  assert.equal(result.ok, false, "this should have been refused");
  return result.error!;
}
const rows = () => db.select().from(aiFacts).orderBy(aiFacts.createdAt, aiFacts.id);
const effects = async (p: { chefId: string; clientId: string }, on = new Date()) =>
  (await officeRules(db, [p.chefId], [p.clientId], on)).map((rule) => rule.effect);
const proposalsOf = (by: By) => listFacts({ status: "proposed" }, by);

/** Somebody else is just ahead: `rival` is done when the transaction of `action` begins. */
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

/* ----- one rule per chef and client ---------------------------------------- */

test("two owners who decide at the same moment leave one rule, and the other one is on record as replaced", async () => {
  const [one, two, about] = [await as("owner"), await as("owner"), await pair()];
  const [block, boost] = await Promise.all([
    saved({ ...about, effect: "block", text: "Niet meer samen" }, one),
    saved({ ...about, effect: "boost", text: "Gaat heel goed samen" }, two),
  ]);
  const all = await rows();
  const active = all.filter((fact) => fact.status === "active");
  assert.equal(all.length, 2);
  assert.equal(active.length, 1);
  const [last, first] = active[0]!.id === block.id ? [block, boost] : [boost, block];
  assert.equal(last.replaced, first.id);
  assert.equal(first.replaced, null);
  const old = all.find((fact) => fact.id === first.id)!;
  assert.deepEqual([old.status, old.replacedBy], ["replaced", last.id]);
  assert.deepEqual(await effects(about), [active[0]!.effect]);
});

test("the last rule counts, also when somebody else was just ahead with the same words", async () => {
  const [one, two, about] = [await as("owner"), await as("planner"), await pair()];
  const words = { ...about, text: "Afgesproken met de chef-kok" };
  const last = await rivalFirst(
    () => saved({ ...words, effect: "penalty" }, one),
    () => saved({ ...words, effect: "block" }, two),
  );
  assert.ok(last.replaced);
  assert.deepEqual(await effects(about), ["block"]);
  assert.equal((await rows()).filter((fact) => fact.status === "active").length, 1);
});

/** The locks an action still holds when its work is done, just before its transaction ends. */
async function locksOf(action: () => Promise<unknown>): Promise<string> {
  const run = transaction.run;
  let held = "";
  transaction.run = (fn) =>
    run(async (tx) => {
      const done = await fn(tx);
      const { rows } = await (tx as typeof db).execute(sql`select classid, objid from pg_locks where locktype = 'advisory'`);
      held = JSON.stringify(rows);
      return done;
    });
  try {
    await action();
  } finally {
    transaction.run = run;
  }
  return held;
}

test("who saves, answers or takes away holds the others off for that chef and client, and nobody else", async () => {
  const [by, about, other] = [await asked(), await pair(), await pair()];
  const lock = await locksOf(() => saved({ ...about, effect: "block" }, by));
  assert.equal(JSON.parse(lock).length, 1);
  const [rule] = await listFacts({}, by);
  assert.equal(await locksOf(() => withdrawFact({ id: rule!.id }, by)), lock);
  assert.equal(await locksOf(() => proposeFacts([{ ...about, text: "Kent de keuken goed" }], by.userId)), lock);
  const [proposal] = await proposalsOf(by);
  assert.equal(await locksOf(() => decideFact({ id: proposal!.id, answer: "yes" }, by)), lock);
  assert.notEqual(await locksOf(() => saved({ ...other, effect: "block" }, by)), lock);
});

test("a rule is for this chef at this client and for nobody else", async () => {
  const [by, about, other] = [await as("owner"), await pair(), await pair()];
  await saved({ ...about, effect: "block" }, by);
  await saved({ ...other, effect: "boost" }, by);
  const all = await officeRules(db, [about.chefId, other.chefId], [about.clientId, other.clientId], new Date());
  assert.deepEqual(new Set(all.map((r) => `${r.chefId} ${r.clientId} ${r.effect}`)), new Set([
    `${about.chefId} ${about.clientId} block`,
    `${other.chefId} ${other.clientId} boost`,
  ]));
  assert.deepEqual(await officeRules(db, [about.chefId], [other.clientId], new Date()), []);
  assert.deepEqual(await officeRules(db, [], [other.clientId], new Date()), []);
  assert.ok(!JSON.stringify(all).includes("deze klant"), "the planning gets no sentence, only what to do");
});

test("saying the same again is no second line, and its term starts again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-31T11:00:00Z") });
  const [by, about] = [await as("owner"), await pair()];
  const first = await saved({ ...about, effect: "penalty", text: "Liever niet samen" }, by);
  assert.deepEqual([first.known, first.validUntil], [false, "2027-07-31"]);
  t.mock.timers.setTime(Date.parse("2027-03-31T10:00:00Z"));
  const again = await saved({ ...about, effect: "penalty", text: "  liever  NIET samen. " }, by);
  assert.deepEqual([again.id, again.known, again.replaced, again.validUntil], [first.id, true, null, "2027-09-30"]);
  assert.equal((await rows()).length, 1);
});

test("a rule that is taken away does not count, and can be made again", async () => {
  const [by, about] = [await as("owner"), await pair()];
  const first = await saved({ ...about, effect: "block" }, by);
  assert.deepEqual(await withdrawFact({ id: first.id }, by), { ok: true });
  assert.deepEqual(await effects(about), []);
  assert.match(await refused(withdrawFact({ id: first.id }, by)), /staat er niet/);
  const second = await saved({ ...about, effect: "block" }, by);
  assert.deepEqual([second.known, second.replaced], [false, null]);
  assert.deepEqual(await effects(about), ["block"]);
  assert.deepEqual((await rows()).map((fact) => fact.status).sort(), ["active", "withdrawn"]);
});

test("a remark in the same words leaves the rule as it is", async () => {
  const [by, about] = [await as("owner"), await pair()];
  const rule = await saved({ ...about, effect: "block", text: "Niet meer samen inplannen" }, by);
  const remark = await saved({ ...about, text: "Niet meer samen inplannen" }, by);
  assert.deepEqual([remark.id, remark.kind, remark.known], [rule.id, "rule", true]);
  assert.deepEqual(await effects(about), ["block"]);
});

test("with a remark somebody hears that nothing follows it by itself, with a rule not", async () => {
  const [by, about] = [await as("owner"), await pair()];
  const remark = { chefId: about.chefId, text: "Nooit meer ontbijt" };
  assert.match((await saved(remark, by)).note ?? "", /niet vanzelf rekening mee/);
  const card = await previewFact(remark, by);
  assert.match((card.ok && card.note) || "", /niet vanzelf rekening mee/);
  assert.equal((await saved({ ...about, effect: "block" }, by)).note, null);
});

test("a rule needs a chef and a client", async () => {
  const [by, { chefId, clientId }] = [await as("owner"), await pair()];
  for (const input of [{ effect: "block" as const }, { effect: "block" as const, chefId }, { effect: "boost" as const, clientId }]) {
    assert.match(await refused(saveFact(input, by)), /één chef bij één klant/);
  }
  assert.match(await refused(saveFact({ chefId, clientId, effect: "toString" as never }, by)), /Kies wat er moet gebeuren/);
  assert.deepEqual(await rows(), []);
});

/* ----- how long it counts --------------------------------------------------- */

test("a rule counts through its last day in the Netherlands and not after it", async (t) => {
  // Half past eleven in the evening in the Netherlands: in UTC it is the same day, an hour later it is not.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-15T22:30:00Z") });
  const [by, about] = [await as("owner"), await pair()];
  const rule = await saved({ ...about, effect: "block", until: "2027-01-15" }, by);
  assert.equal(rule.validUntil, "2027-01-15");
  assert.deepEqual(await effects(about), ["block"]);
  assert.equal((await listFacts(about, by)).length, 1);

  t.mock.timers.setTime(Date.parse("2027-01-15T23:30:00Z"));
  assert.deepEqual(await effects(about), []);
  assert.deepEqual(await listFacts(about, by), []);
  const [ended] = await listFacts({ ...about, withEnded: true }, by);
  assert.equal(ended!.ended, true);

  const next = await saved({ ...about, effect: "boost" }, by);
  assert.equal(next.replaced, null, "a rule that was over is not in the way of anything");
  assert.deepEqual(await effects(about), ["boost"]);
});

test("a rule is held against the day of the shift, not against today", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-06-01T10:00:00Z") });
  const [by, about] = [await as("owner"), await pair()];
  await saved({ ...about, effect: "block", until: "2027-06-10" }, by);
  const [late, after] = [new Date("2027-06-10T21:00:00Z"), new Date("2027-06-10T22:30:00Z")];
  assert.deepEqual(await effects(about, late), ["block"]);
  assert.deepEqual(await effects(about, after), []);
  const [rule] = await officeRules(db, [about.chefId], [about.clientId], new Date());
  assert.deepEqual([ruleCountsOn(rule!, late), ruleCountsOn(rule!, after)], [true, false]);
});

test("without a last day: a remark about a chef ends after six months, 'not any more' stays and is asked about after a year", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-08-31T10:00:00Z") });
  const [by, about] = [await as("owner"), await pair()];
  assert.equal((await saved({ chefId: about.chefId, text: "Werkt liever geen ontbijt" }, by)).validUntil, "2028-02-29");
  assert.equal((await saved({ ...about, effect: "boost" }, by)).validUntil, "2028-02-29");
  assert.equal((await saved({ clientId: about.clientId, text: "Wil altijd twee koks" }, by)).validUntil, null);
  assert.equal((await saved({ ...about, effect: "block" }, by)).validUntil, null);

  const open = async () => (await listFacts({}, by)).filter((fact) => fact.askAgain).map((fact) => fact.kind).sort();
  assert.deepEqual(await open(), []);
  t.mock.timers.setTime(Date.parse("2028-08-31T10:00:00Z"));
  assert.deepEqual(await open(), ["fact", "rule"]);
  assert.deepEqual(await effects(about), ["block"], "asking again does not stop it");
});

test("a last day that is over, no day or absurdly far away is refused", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-15T12:00:00Z") });
  const [by, about] = [await as("owner"), await pair()];
  assert.match(await refused(saveFact({ ...about, effect: "block", until: "2027-01-14" }, by)), /al voorbij/);
  assert.match(await refused(saveFact({ ...about, effect: "block", until: "9999-12-31" }, by)), /te ver weg/);
  for (const until of ["2027-02-30", "15-01-2028", "morgen"]) {
    assert.match(await refused(saveFact({ ...about, effect: "block", until }, by)), /bestaat niet/, until);
  }
  assert.deepEqual(await rows(), []);
});

/* ----- who may ---------------------------------------------------------------- */

test("a planner makes rules and remarks about chefs, and nothing about a client", async () => {
  const [by, about] = [await as("planner"), await pair()];
  await saved({ ...about, effect: "penalty" }, by);
  await saved({ chefId: about.chefId, text: "Werkt liever geen ontbijt" }, by);
  assert.match(await refused(saveFact({ clientId: about.clientId, text: "Betaalt laat" }, by)), /over een klant/);
  assert.match(await refused(saveFact({ ...about, text: "Kent de keuken" }, by)), /over een klant/);

  const owner = await as("owner");
  const fact = await saved({ clientId: about.clientId, text: "Betaalt laat" }, owner);
  assert.ok(!(await listFacts({}, by)).some((row) => row.id === fact.id), "a planner does not read it either");
  assert.match(await refused(withdrawFact({ id: fact.id }, by)), /over een klant/);
  assert.equal((await listFacts({}, owner)).length, 3);
});

test("without the right to write to somebody nothing is saved about them", async () => {
  const [{ userId }, about] = [await as("owner"), await pair()];
  const reader: By = { userId, rights: new Set(["chefs.read", "clients.read", "shifts.read"]) };
  const inputs: FactInput[] = [
    { ...about, effect: "block" },
    { ...about, text: "Kent de keuken" },
    { chefId: about.chefId, text: "Werkt liever geen ontbijt" },
    { clientId: about.clientId, text: "Betaalt laat" },
  ];
  for (const input of inputs) await refused(saveFact(input, reader));
  await refused(saveFact(inputs[0]!, { userId, rights: new Set(["shifts.write"]) }));
  await refused(saveFact(inputs[0]!, { userId, rights: new Set(["chefs.write", "clients.write"]) }));
  assert.deepEqual(await rows(), []);

  const rule = await saved(inputs[0]!, await as("owner"));
  await refused(withdrawFact({ id: rule.id }, reader));
  const [seen] = await listFacts({}, reader);
  assert.equal(seen!.mayChange, false);
  assert.deepEqual(await listFacts({}, { userId, rights: new Set() }), []);
  assert.deepEqual(await effects(about), ["block"]);
});

test("what somebody wants for himself is his alone", async () => {
  const [mine, other] = [await as("owner"), await as("owner")];
  const own = await saved({ text: "Stuur me altijd een korte samenvatting" }, mine);
  assert.equal(own.kind, "preference");
  assert.deepEqual((await listFacts({}, mine)).map((fact) => fact.statement), ["Stuur me altijd een korte samenvatting"]);
  assert.deepEqual(await listFacts({}, other), []);
  assert.match(await refused(withdrawFact({ id: own.id }, other)), /staat er niet/);
  assert.equal((await saved({ text: "Stuur me altijd een korte samenvatting" }, other)).known, false);
  assert.deepEqual(await withdrawFact({ id: own.id }, mine), { ok: true });
  assert.equal((await listFacts({}, other)).length, 1);
});

test("a full list of preferences says so, and forgets nothing by itself", async () => {
  const by = await as("owner");
  const now = new Date();
  await db.insert(aiFacts).values(
    Array.from({ length: MAX_PREFERENCES }, (_, i) => ({
      kind: "preference" as const, status: "active" as const, source: "office" as const, statement: `Wens ${i}`, statementNorm: `wens ${i}`,
      personalTo: by.userId, decidedAt: now,
    })),
  );
  assert.match(await refused(saveFact({ text: "Nog een wens" }, by)), /eerst een weg/);
  assert.equal((await saved({ text: "Wens 3" }, by)).known, true);
  assert.equal((await listFacts({}, by)).length, MAX_PREFERENCES);
  await saved({ text: "Nog een wens" }, await as("owner"));
  await db.update(aiFacts).set({ validUntil: "2020-01-01" }).where(eq(aiFacts.statementNorm, "wens 4"));
  await saved({ text: "Nog een wens" }, by);
});

test("a login that is removed takes its preferences along and leaves what the office decided", async () => {
  const [by, about] = [await as("owner"), await pair()];
  await saved({ text: "Korte mails" }, by);
  await saved({ ...about, effect: "block" }, by);
  await db.delete(users).where(eq(users.id, by.userId));
  const [left, ...more] = await rows();
  assert.deepEqual([left!.kind, more.length], ["rule", 0]);
  assert.equal((await listFacts({}, await as("owner")))[0]!.saidBy, null);
});

/* ----- people who are gone --------------------------------------------------- */

test("a chef or client with an id of another shape is found as well", async () => {
  const [by, chef, client] = [await as("owner"), await makeChef({ id: "chef-7" }), await makeClient({ id: "klant-7" })];
  await saved({ chefId: chef.id, clientId: client.id, effect: "block" }, by);
  assert.deepEqual(await effects({ chefId: chef.id, clientId: client.id }), ["block"]);
});

test("nothing is saved about a chef or client who is removed, also when that happens at the same moment", async () => {
  const [by, about] = [await as("owner"), await pair()];
  assert.match(await refused(saveFact({ chefId: "no-id", text: "Kookt goed" }, by)), /chef bestaat niet/);
  assert.match(await refused(saveFact({ clientId: crypto.randomUUID(), text: "Wil twee koks" }, by)), /klant bestaat niet/);
  assert.match(await refused(withdrawFact({ id: "no-id" }, by)), /staat er niet/);

  const removeChef = () => db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, about.chefId));
  const late = await rivalFirst(removeChef, () => saveFact({ ...about, effect: "block" }, by));
  assert.match(late.ok ? "" : late.error, /chef bestaat niet/);
  assert.match(await refused(saveFact({ chefId: about.chefId, text: "Kookt goed" }, by)), /chef bestaat niet/);

  await saved({ clientId: about.clientId, text: "Wil twee koks" }, by);
  await db.update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, about.clientId));
  assert.match(await refused(saveFact({ clientId: about.clientId, text: "Wil drie koks" }, by)), /klant bestaat niet/);
  assert.deepEqual(await listFacts({}, by), []);
  assert.equal((await rows()).length, 1);
});

test("the nightly program does not ask about a chef who is removed at that moment", async () => {
  const [by, { chefId }] = [await asked(), await pair()];
  const removeChef = () => db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, chefId));
  assert.equal(await rivalFirst(removeChef, () => proposeFacts([{ chefId, text: "Kookt goed" }], by.userId)), 0);
  assert.deepEqual(await rows(), []);
});

/* ----- what is never remembered ----------------------------------------------- */

test("a remark about somebody's health, or a number, is stored nowhere, not even in the log", async () => {
  const [by, about] = [await asked(), await pair()];
  const words = ["Heeft epilepsie", "is zwangr", "Bel hem op 06 12345678", "Rekening NL91 ABNA 0417 1643 00"];
  for (const text of words) {
    for (const input of [{ chefId: about.chefId, text }, { ...about, effect: "block" as const, text }, { text }]) {
      assert.match(await refused(saveFact(input, by)), /^Dit sla ik niet op: /, text);
      assert.match(await refused(previewFact(input, by)), /^Dit sla ik niet op: /, text);
    }
  }
  assert.equal(await proposeFacts(words.map((text) => ({ chefId: about.chefId, text })), by.userId), 0);
  assert.deepEqual(await rows(), []);
  assert.deepEqual(await db.select().from(auditLog), []);
});

test("a name that is also a word from the list is no reason to refuse", async () => {
  const [by, chef] = [await as("owner"), await makeChef({ fullName: "Kim Christen" })];
  await saved({ chefId: chef.id, text: "Kim Christen begint graag vroeg" }, by);
  assert.match(await refused(saveFact({ chefId: chef.id, text: "Kim Christen is ziek" }, by)), /gezondheid/);
});

test("the log says what somebody answered to a question, and which rule had to go", async () => {
  const [by, about] = [await asked(), await pair()];
  const old = await saved({ ...about, effect: "boost" }, { ...by, source: "chat" });
  await proposeFacts([{ ...about, effect: "block", text: "Botert niet met de chef-kok" }, { text: "Korte mails" }], by.userId);
  const open = await proposalsOf(by);
  for (const { id, kind } of open) assert.ok((await decideFact({ id, answer: kind === "rule" ? "yes" : "no" }, by)).ok);
  const log = await db.select().from(auditLog).orderBy(auditLog.createdAt);
  const line = (action: string) => log.find((entry) => entry.action === action)!;
  assert.equal((line("facts.saved").after as { source: string }).source, "chat");
  assert.equal(line("facts.accepted").resourceId, open.find((question) => question.kind === "rule")!.id);
  const { replaced, source } = line("facts.accepted").after as { replaced: string; source: string };
  assert.deepEqual([replaced, source], [old.id, "mining"]);
  assert.equal(line("facts.refused").resourceId, open.find((question) => question.kind === "preference")!.id);
  assert.equal(log.length, 3);
  assert.ok(!/Botert|mails/.test(JSON.stringify(log)));
});

test("the log says that something is remembered, and not what", async () => {
  const [by, about] = [await as("owner"), await pair()];
  const { id } = await saved({ ...about, effect: "block", text: "Ruzie met de chef-kok over het rooster" }, by);
  await withdrawFact({ id }, by);
  const log = await db.select().from(auditLog).where(eq(auditLog.resourceId, id)).orderBy(auditLog.createdAt);
  assert.deepEqual(log.map((line) => [line.action, line.userId]), [["facts.saved", by.userId], ["facts.withdrawn", by.userId]]);
  assert.equal((log[0]!.after as { effect: string }).effect, "block");
  assert.ok(!JSON.stringify(log).includes("Ruzie"));
});

test("nothing, or a whole story, is not something to remember", async () => {
  const [by, about] = [await as("owner"), await pair()];
  for (const text of ["", "   ", "\u200b", "...", "-", null]) {
    assert.match(await refused(saveFact({ chefId: about.chefId, text }, by)), /Schrijf op/);
  }
  assert.match(await refused(saveFact({ chefId: about.chefId, text: "Kookt goed. ".repeat(420) }, by)), /hoogstens 300/);
  assert.deepEqual(await rows(), []);
  await saved({ chefId: about.chefId, text: "é".repeat(300) }, by);
  for (const text of ["", "-"]) {
    await saved({ ...about, effect: "penalty", text }, by);
    assert.equal((await listFacts({ kind: "rule" }, by))[0]!.statement, "Liever niet bij deze klant");
  }
});

/* ----- proposals ----------------------------------------------------------------- */

test("a proposal counts for nothing before the yes, and only the person who was asked sees it", async () => {
  const [by, other, about] = [await asked(), await as("owner"), await pair()];
  assert.equal(await proposeFacts([{ ...about, effect: "block", text: "Niet meer samen" }], by.userId), 1);
  assert.deepEqual(await effects(about), []);
  assert.deepEqual(await listFacts({}, by), []);
  assert.deepEqual(await proposalsOf(other), []);
  const [proposal] = await proposalsOf(by);
  for (const answer of ["yes", "no"] as const) {
    assert.match(await refused(decideFact({ id: proposal!.id, answer }, other)), /al beantwoord/);
  }

  const done = await decideFact({ id: proposal!.id, answer: "yes" }, by);
  assert.ok(done.ok);
  assert.deepEqual(await effects(about), ["block"]);
  assert.equal((await listFacts({}, other))[0]!.statement, "Niet meer samen", "now it is for the whole office");
  assert.match(await refused(decideFact({ id: proposal!.id, answer: "no" }, by)), /al beantwoord/);
  assert.deepEqual(await effects(about), ["block"]);
});

test("a refused proposal does not come back, whatever it looks like", async () => {
  const [by, { clientId }] = [await asked(), await pair()];
  await proposeFacts([{ clientId, text: "Wil altijd twee koks" }], by.userId);
  const [proposal] = await proposalsOf(by);
  assert.ok((await decideFact({ id: proposal!.id, answer: "no" }, by)).ok);
  const again = ["Wil altijd twee koks", "  WIL  altijd   twee koks!! ", "Wil steeds 2 koks", "Ze willen elke keer twee koks.", "Heeft altijd twee koks nodig", "Wil altijd tw\u00adee koks"];
  assert.equal(await proposeFacts(again.map((text) => ({ clientId, text })), by.userId), 0);
  assert.deepEqual(await proposalsOf(by), []);
  assert.equal(await proposeFacts([{ clientId, text: "Wil altijd drie koks" }], by.userId), 1, "three is something else than two");
});

test("a refused proposal does not come back either when the program ties it to somebody less, or to nobody", async () => {
  const [by, about, other] = [await asked(), await pair(), await pair()];
  const text = "Botert niet tussen de twee in de keuken";
  await proposeFacts([{ ...about, effect: "block", text }], by.userId);
  const [proposal] = await proposalsOf(by);
  await decideFact({ id: proposal!.id, answer: "no" }, by);
  const lines: FactInput[] = [{ text }, { chefId: about.chefId, text }, { clientId: about.clientId, text }, { ...about, text }];
  assert.equal(await proposeFacts(lines, by.userId), 0);
  // The same words about another chef are news, and so is what a colleague never answered.
  assert.equal(await proposeFacts([{ chefId: other.chefId, text }, { chefId: about.chefId, clientId: other.clientId, text }], by.userId), 2);
  assert.equal(await proposeFacts([{ chefId: about.chefId, text }], (await colleagueOf(by)).userId), 1);
});

test("a refused sentence with the name in it stays away when the program finds the client later", async () => {
  const by = await asked();
  const [north, south] = [await makeClient({ companyName: "Hotel Noord" }), await makeClient({ companyName: "Hotel Zuid" })];
  await proposeFacts([{ text: "Hotel Noord wil altijd twee koks" }, { text: "Wil een eigen snijplank" }], by.userId);
  for (const { id } of await proposalsOf(by)) await decideFact({ id, answer: "no" }, by);
  assert.equal(await proposeFacts([{ clientId: north.id, text: "Hotel Noord wil steeds 2 koks" }], by.userId), 0);
  assert.equal(await proposeFacts([{ clientId: south.id, text: "Wil een eigen snijplank" }], by.userId), 1, "then nobody knew who it was about");
});

test("a rule is asked about although a remark says the same, because only a rule is obeyed", async () => {
  const [by, about] = [await asked(), await pair()];
  await saved({ chefId: about.chefId, text: "Niet meer samen inplannen" }, by);
  assert.equal(await proposeFacts([{ chefId: about.chefId, text: "Nooit meer samen inplannen" }], by.userId), 0);
  assert.equal(await proposeFacts([{ ...about, effect: "block", text: "Niet meer samen inplannen" }], by.userId), 1);
});

test("a rule closes the questions about that chef and client, also those to a colleague", async () => {
  const [one, about] = [await asked("planner"), await pair()];
  const two = await colleagueOf(one);
  for (const by of [one, two]) assert.equal(await proposeFacts([{ ...about, effect: "penalty" }], by.userId), 1);
  await saved({ ...about, effect: "block", text: "Afgesproken met kantoor" }, one);
  assert.deepEqual([await proposalsOf(one), await proposalsOf(two)], [[], []]);
  assert.deepEqual(await effects(about), ["block"]);
});

test("a year after the no it may be asked in other words", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-15T12:00:00Z") });
  const [by, { clientId }] = [await asked(), await pair()];
  await proposeFacts([{ clientId, text: "Wil altijd twee koks" }], by.userId);
  const [proposal] = await proposalsOf(by);
  await decideFact({ id: proposal!.id, answer: "no" }, by);
  t.mock.timers.setTime(Date.parse("2028-01-10T12:00:00Z"));
  assert.equal(await proposeFacts([{ clientId, text: "Wil steeds 2 koks" }], by.userId), 0);
  t.mock.timers.setTime(Date.parse("2028-01-20T12:00:00Z"));
  assert.equal(await proposeFacts([{ clientId, text: "Wil steeds 2 koks" }], by.userId), 1);
});

test("a day that stood in the question counts after the yes, and it stays known who said it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-15T12:00:00Z") });
  const [by, { chefId }] = [await asked(), await pair()];
  await proposeFacts([{ chefId, text: "Werkt liever geen ontbijt", until: "2027-03-01" }], by.userId);
  const [proposal] = await proposalsOf(by);
  assert.equal(proposal!.validUntil, "2027-03-01");
  const done = await decideFact({ id: proposal!.id, answer: "yes" }, by);
  assert.equal(done.ok && "validUntil" in done && done.validUntil, "2027-03-01");
  const [fact] = await rows();
  assert.deepEqual([fact!.source, fact!.saidBy, fact!.decidedBy], ["mining", by.userId, by.userId]);
});

test("a question from the old list can be longer; a yes takes it as it is, and new words have to be short", async () => {
  const by = await asked();
  const long = "Stuur elke maandag een overzicht. ".repeat(12).trim();
  const [old] = await db
    .insert(aiFacts)
    .values({ kind: "preference", status: "proposed", source: "mining", statement: long, statementNorm: long.toLowerCase(), personalTo: by.userId })
    .returning();
  assert.match(await refused(decideFact({ id: old!.id, answer: "yes", change: { text: `${long} En op dinsdag.` } }, by)), /hoogstens 300/);
  assert.ok((await decideFact({ id: old!.id, answer: "yes" }, by)).ok);
  assert.equal((await listFacts({}, by))[0]!.statement, long);
});

test("a refused rule for a chef and a client is not proposed again in another form", async () => {
  const [by, about] = [await asked(), await pair()];
  await proposeFacts([{ ...about, effect: "block", text: "Niet meer samen" }], by.userId);
  const [proposal] = await proposalsOf(by);
  await decideFact({ id: proposal!.id, answer: "no" }, by);
  assert.equal(await proposeFacts([{ ...about, effect: "penalty", text: "Het botert niet tussen die twee" }], by.userId), 0);
  assert.equal(await proposeFacts([{ ...(await pair()), effect: "penalty" }], by.userId), 1);
});

test("a person who says it after all is right, and the program does not ask again", async () => {
  const [by, about] = [await asked(), await pair()];
  await proposeFacts([{ ...about, effect: "block" }, { text: "Korte mails" }], by.userId);
  for (const { id } of await proposalsOf(by)) await decideFact({ id, answer: "no" }, by);
  await saved({ ...about, effect: "block" }, by);
  await saved({ text: "korte mails" }, by);
  assert.deepEqual(await effects(about), ["block"]);
  assert.deepEqual((await listFacts({}, by)).map((fact) => fact.kind).sort(), ["preference", "rule"]);
  assert.equal(await proposeFacts([{ ...about, effect: "block" }, { text: "Korte mails" }], by.userId), 0);
});

test("what is known, waits for an answer or was taken away is not proposed, twice in one night neither", async () => {
  const [by, about] = [await asked(), await pair()];
  await saved({ ...about, effect: "block" }, by);
  const gone = await saved({ chefId: about.chefId, text: "Werkt liever geen ontbijt" }, by);
  await withdrawFact({ id: gone.id }, by);
  const lines: FactInput[] = [
    { ...about, effect: "block", text: "Echt niet meer daarheen sturen" },
    { chefId: about.chefId, text: "Werkt eigenlijk liever geen ontbijten" },
    { clientId: about.clientId, text: "Wil een eigen snijplank" },
    { clientId: about.clientId, text: "wil een eigen snijplank" },
  ];
  assert.equal(await proposeFacts(lines, by.userId), 1);
  assert.equal(await proposeFacts(lines, by.userId), 0);
  assert.deepEqual((await proposalsOf(by)).map((fact) => fact.statement), ["Wil een eigen snijplank"]);
});

test("a remark whose time is over may be asked about again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-15T12:00:00Z") });
  const [by, { chefId }] = [await asked(), await pair()];
  const line = { chefId, text: "Werkt liever geen ontbijt" };
  const old = await saved(line, by);
  t.mock.timers.setTime(Date.parse("2027-07-16T12:00:00Z"));
  assert.equal(await proposeFacts([line], by.userId), 1);
  const [proposal] = await proposalsOf(by);
  assert.ok((await decideFact({ id: proposal!.id, answer: "yes" }, by)).ok);
  const [now] = await listFacts({}, by);
  assert.notEqual(now!.id, old.id);
  assert.equal(now!.validUntil, "2028-01-16");
});

test("nobody is asked about what he may not write down himself", async () => {
  const [planner, about] = [await asked("planner"), await pair()];
  const lines: FactInput[] = [{ clientId: about.clientId, text: "Betaalt laat" }, { ...about, effect: "block" }];
  assert.equal(await proposeFacts(lines, planner.userId), 1);
  assert.deepEqual((await proposalsOf(planner)).map((fact) => fact.kind), ["rule"]);
  assert.equal(await proposeFacts(lines, (await makeUser()).id), 0);
  await db.update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, about.clientId));
  assert.deepEqual(await proposalsOf(planner), []);
});

test("who lost the right to clients does not read an old question about one, and can not say yes", async () => {
  const [by, about] = [await asked(), await pair()];
  await proposeFacts([{ clientId: about.clientId, text: "Betaalt laat" }], by.userId);
  const [proposal] = await proposalsOf(by);
  const planner: By = { userId: by.userId, rights: new Set(ROLE_GRANTS.planner) };
  assert.deepEqual(await proposalsOf(planner), []);
  assert.match(await refused(decideFact({ id: proposal!.id, answer: "yes" }, planner)), /over een klant/);
  assert.equal((await proposalsOf(by)).length, 1);
});

test("with the yes somebody says who it is about, and the same checks hold", async () => {
  const [by, about] = [await asked(), await pair()];
  await proposeFacts([{ text: "Niet meer samen inplannen" }], by.userId);
  const [proposal] = await proposalsOf(by);
  const answer = (change: FactInput) => decideFact({ id: proposal!.id, answer: "yes", change }, by);
  assert.match(await refused(answer({ chefId: about.chefId, text: "Heeft epilepsie" })), /^Dit sla ik niet op/);
  assert.match(await refused(answer({ effect: "block", chefId: about.chefId })), /één chef bij één klant/);
  assert.equal((await proposalsOf(by)).length, 1, "a refused answer leaves the question open");

  const done = await answer({ ...about, effect: "block", until: undefined, text: undefined });
  assert.ok(done.ok && done.answer === "yes");
  const [rule, ...more] = await rows();
  assert.deepEqual([rule!.id, rule!.kind, rule!.status, rule!.personalTo, more.length], [proposal!.id, "rule", "active", null, 0]);
  assert.equal(rule!.statement, "Niet meer samen inplannen");
});

test("a yes to something that is there by now closes the question", async () => {
  const [by, about] = [await asked(), await pair()];
  await proposeFacts([{ chefId: about.chefId, text: "Kent de keuken goed" }], by.userId);
  const [proposal] = await proposalsOf(by);
  const own = await rivalFirst(
    () => saved({ chefId: about.chefId, text: "Kent de keuken goed" }, { ...by, userId: by.userId }),
    () => decideFact({ id: proposal!.id, answer: "yes" }, by),
  );
  assert.equal(own.ok, false, "it was answered a moment before");
  assert.deepEqual(await proposalsOf(by), []);
  assert.equal((await listFacts({}, by)).length, 1);
});

test("a yes given twice makes one rule", async () => {
  const [by, about] = [await asked(), await pair()];
  await proposeFacts([{ ...about, effect: "block" }], by.userId);
  const [{ id } = { id: "" }] = await proposalsOf(by);
  const answers = await Promise.all([decideFact({ id, answer: "yes" }, by), decideFact({ id, answer: "yes" }, by)]);
  assert.deepEqual(answers.map((a) => a.ok).sort(), [false, true]);
  assert.equal((await rows()).length, 1);
});

test("other words for the same are the same, and another number or 'not' is not", () => {
  const same = [
    ["Wil altijd twee koks", "wil steeds 2 koks"],
    ["Werkt graag avonden", "Werkt meestal graag 's avonds in de avonden"],
  ];
  for (const [fresh, old] of same) assert.ok(saysTheSame(fresh!, old!, true), fresh);
  assert.ok(saysTheSame("Werkt nooit op zondag", "Werkt niet op zondag"), "'never' and 'not' say no alike");
  assert.ok(!saysTheSame("Werkt niet in het weekend", "Werkt in het weekend"));
  assert.ok(!saysTheSame("Wil twee koks", "Wil drie koks"));
  assert.ok(!saysTheSame("Wil twee koks met rijbewijs", "Wil twee koks"), "with something added to what counts it is new");
  assert.ok(!saysTheSame("Kan goed bakken", "Kan goed fileren", true));
});

/* ----- what already stands ---------------------------------------------------------- */

test("a rule tells which shifts already stand and changes none of them", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-05T12:00:00Z") });
  const [by, { chefId, clientId }, elsewhere] = [await as("owner"), await pair(), await makeClient()];
  const plan = async (start: string, status: typeof placements.$inferInsert.status, more: Partial<typeof shifts.$inferInsert> = {}) => {
    const shift = await makeShift({ clientId, startsAt: new Date(start), ...more });
    return (await makePlacement({ shiftId: shift.id, chefId, status })).id;
  };
  const later = await plan("2027-03-20T16:00:00Z", "proposed");
  const first = await plan("2027-01-09T16:00:00Z", "confirmed");
  const concept = await plan("2027-09-04T15:00:00Z", "draft");
  await plan("2027-01-02T16:00:00Z", "confirmed");
  const running = await plan("2027-01-05T08:00:00Z", "confirmed");
  await plan("2027-01-10T16:00:00Z", "rejected");
  await plan("2027-01-11T16:00:00Z", "confirmed", { status: "cancelled" });
  await plan("2027-01-12T16:00:00Z", "confirmed", { clientId: elsewhere.id });
  await makeJob();
  const before = [await db.select().from(placements), await db.select().from(shifts)];

  const { planned } = await saved({ chefId, clientId, effect: "block" }, by);
  assert.deepEqual(planned.map((p) => p.placementId), [running, first, later, concept]);
  assert.equal(planned[1]!.line, "za 9 januari 2027, 17:00 tot 01:00 (bevestigd)");
  assert.deepEqual(await plannedTogether({ chefId, clientId }), planned, "the page and the card show the same lines");
  assert.deepEqual([await db.select().from(placements), await db.select().from(shifts)], before);

  const until = await saved({ chefId, clientId, effect: "penalty", until: "2027-03-20" }, by);
  assert.deepEqual(until.planned.map((p) => p.placementId), [running, first, later], "only as long as the rule counts");
  assert.deepEqual((await saved({ chefId, clientId, effect: "boost" }, by)).planned, []);
});

test("the question before it tells what is replaced and what stands, and writes nothing", async () => {
  const [by, about] = [await as("owner"), await pair()];
  const old = await saved({ ...about, effect: "boost", text: "Gaat goed samen" }, by);
  const shift = await makeShift({ clientId: about.clientId });
  await makePlacement({ shiftId: shift.id, chefId: about.chefId });
  const before = await rows();
  const card = await previewFact({ ...about, effect: "block", text: "Niet meer samen" }, by);
  assert.ok(card.ok);
  assert.deepEqual([card.known, card.replaces?.id, card.replaces?.statement, card.planned.length], [false, old.id, "Gaat goed samen", 1]);
  assert.ok(card.chefName && card.clientName);
  assert.deepEqual(await rows(), before);
  await db.update(aiFacts).set({ validUntil: "2020-01-01" }).where(eq(aiFacts.id, old.id));
  const over = await previewFact({ ...about, effect: "block" }, by);
  assert.equal(over.ok && over.replaces, null, "a rule that is over is not replaced");
  await db.update(aiFacts).set({ validUntil: null }).where(eq(aiFacts.id, old.id));
  const same = await previewFact({ ...about, effect: "boost", text: "gaat goed samen" }, by);
  assert.deepEqual(same.ok && [same.known, same.replaces], [true, null]);
});
