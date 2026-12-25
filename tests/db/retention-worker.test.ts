/** Old, deleted chefs and clients are cleaned up, but never the ones the books still point to. */
import { store } from "./_worker-store";

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeEach, test, type TestContext } from "node:test";

import { eq, isNotNull, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  aiActions,
  aiFacts,
  aiThreads,
  auditLog,
  betaalbatches,
  betaalbatchRegels,
  chefDocuments,
  chefExpenseClaims,
  chefInvoices,
  chefs,
  chefVacationRequests,
  clientDocuments,
  clients,
  dossierNotes,
  integrationOutbox,
  invoices,
  notifications,
  officeReminders,
  placements,
  rateLimits,
  ratings,
  retentionPolicies,
  shiftHourCorrections,
  shiftHours,
} from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, makeUser } from "../_support/factories";
import { stubModule } from "../_support/preload";
import { nameOf, tables } from "./_every-table";

useDatabase();
stubModule("dotenv", { config: () => ({}) });
beforeEach(() => store.reset());

/** Run the worker once, the way the scheduler does. Gives back everything it said. */
async function clean(t: TestContext, dryRun = "false", ends: "well" | "failed" = "well"): Promise<string> {
  Object.assign(process.env, { RETENTION_ENABLED: "true", RETENTION_DRY_RUN: dryRun });
  const load = createRequire(join(process.cwd(), "workers/_"));
  for (const file of ["./retention", "./_r2"]) delete load.cache[load.resolve(file)];
  const said: string[] = [];
  for (const way of ["log", "error"] as const) t.mock.method(console, way, (...words: unknown[]) => void said.push(words.map(String).join(" ")));
  try {
    const code = await new Promise<number>((resolve) => {
      t.mock.method(process, "exit", ((c: number) => (resolve(c), new Promise(() => {}))) as never);
      load("./retention");
    });
    assert.equal(code, ends === "well" ? 0 : 1, said.join("\n"));
    return said.join("\n");
  } finally {
    t.mock.restoreAll();
    delete process.env.RETENTION_ENABLED;
    delete process.env.RETENTION_DRY_RUN;
  }
}

const ago = (days: number) => new Date(Date.now() - days * 24 * 3600_000);
const deletedAt = new Date("2015-01-01T12:00:00Z");
const day = new Date("2014-12-01");
/** A chef who left ten years ago, with a paper. */
async function oldChef(fullName: string) {
  const chef = await makeChef({ fullName, deletedAt });
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "cv", filename: "cv.pdf", r2Key: `chefs/${fullName}/cv.pdf` });
  return chef.id;
}
const oldClient = async (companyName: string) => (await makeClient({ companyName, deletedAt })).id;
const policies = (terms: Record<string, string> = { chefs: "7 years", clients: "7 years" }) =>
  db.insert(retentionPolicies).values(Object.entries(terms).map(([entityType, retentionPeriod]) => ({ entityType, retentionPeriod, legalBasis: "x" })));
const put = (...keys: string[]) => keys.forEach((key) => store.files.set(key, deletedAt));
/** Names of the chefs and clients that were deleted in the app and are still there. */
async function stillThere() {
  const [chefRows, clientRows] = [
    await db.select({ name: chefs.fullName }).from(chefs).where(isNotNull(chefs.deletedAt)),
    await db.select({ name: clients.companyName }).from(clients).where(isNotNull(clients.deletedAt)),
  ];
  return { chefs: chefRows.map((c) => c.name).sort(), clients: clientRows.map((c) => c.name).sort() };
}
const purges = () => db.select().from(auditLog).where(eq(auditLog.action, "retention.purge_executed"));

async function worked(chefId: string, clientId: string) {
  const shift = await makeShift({ clientId, startsAt: day });
  const placement = await makePlacement({ chefId, shiftId: shift.id, status: "completed" });
  return { shift, placement, hours: await makeHours({ chefId, clientId, shiftId: shift.id, placementId: placement.id, startedAt: day }) };
}

/** What each table that refuses a delete looks like when it holds on to a chef or a client. */
const holdsChef: Record<string, (chefId: string) => Promise<unknown>> = {
  shift_hours: async (chefId) => worked(chefId, (await makeClient()).id),
  placements: async (chefId) => makePlacement({ chefId, shiftId: (await makeShift({ clientId: (await makeClient()).id })).id }),
  ratings: async (chefId) => db.insert(ratings).values({ chefId, stars: 5, source: "internal" }),
  chef_expense_claims: async (chefId) => db.insert(chefExpenseClaims).values({ chefId, category: "ov", amountCents: 900, receiptR2Key: `chefs/${chefId}/bon.jpg` }),
  chef_invoices: async (chefId) => db.insert(chefInvoices).values({ chefId, amountCents: 900 }),
  betaalbatch_regels: async (chefId) => {
    const [batch] = await db.insert(betaalbatches).values({ nummer: "BET-1", uitvoerDatum: "2014-12-01" }).returning();
    await db.insert(betaalbatchRegels).values({ batchId: batch!.id, chefId, bedragCents: 1, omschrijving: "x", naamSnapshot: "x", ibanEncrypted: "x" });
  },
};
/** The database would let these go along, or only finds out when the files are gone. */
const alsoHoldsChef: typeof holdsChef = {
  "holiday money paid out": async (chefId) =>
    db.insert(chefVacationRequests).values({ chefId, kind: "payout", status: "approved", amountCents: 12_000 }),
};
const holdsClient: Record<string, (clientId: string) => Promise<unknown>> = {
  shift_hours: async (clientId) => worked((await makeChef()).id, clientId),
  invoices: async (clientId) =>
    db.insert(invoices).values({ number: "2014-0001", clientId, billToName: "x", periodStart: day, periodEnd: day, issueDate: day, dueDate: day }),
  ratings: async (clientId) => db.insert(ratings).values({ clientId, chefId: (await makeChef()).id, stars: 5 }),
};
const alsoHoldsClient: typeof holdsClient = {
  claim: async (clientId) => db.insert(chefExpenseClaims).values({ chefId: (await makeChef()).id, clientId, category: "ov", amountCents: 900 }),
  "a judgement of the office about work there": async (clientId) => {
    const chef = await makeChef();
    const shift = await makeShift({ clientId, startsAt: day });
    const placement = await makePlacement({ chefId: chef.id, shiftId: shift.id, status: "completed" });
    await db.insert(ratings).values({ chefId: chef.id, placementId: placement.id, stars: 4, source: "internal" });
  },
  "hours on a shift there": async (clientId) => {
    const { hours } = await worked((await makeChef()).id, clientId);
    await db.update(shiftHours).set({ clientId: (await makeClient()).id }).where(eq(shiftHours.id, hours.id));
  },
};

test("a chef or client with books stays, with all files, and the clean-up reaches the end", async (t) => {
  await policies();
  for (const [table, make] of Object.entries({ ...holdsChef, ...alsoHoldsChef })) {
    const id = await oldChef(table);
    put(`chefs/${id}/paper.pdf`);
    await make(id);
  }
  for (const [table, make] of Object.entries({ ...holdsClient, ...alsoHoldsClient })) {
    const id = await oldClient(table);
    put(`clients/${id}/contract.pdf`);
    await make(id);
  }
  await oldChef("nobody");
  await oldClient("nobody");

  await clean(t, "true");
  assert.deepEqual(store.thrown, [], "a trial throws nothing away");
  await clean(t);

  assert.deepEqual(store.thrown, ["chefs/nobody/cv.pdf"]);
  assert.deepEqual(await stillThere(), {
    chefs: Object.keys({ ...holdsChef, ...alsoHoldsChef }).sort(),
    clients: Object.keys({ ...holdsClient, ...alsoHoldsClient }).sort(),
  });
  assert.deepEqual((await purges()).map((r) => r.resource).sort(), ["chefs", "clients"]);
});

/** A chef and a client whose term is over, with files that have a row and files without one. */
async function withFiles() {
  await policies({ chefs: "7 years", clients: "7 years", chef_documents: "2 years" });
  const [chefId, clientId, other] = [await oldChef("Sanne Testdam"), await oldClient("Hotel Zonder Naam"), await makeChef()];
  const keys = {
    paper: "chefs/Sanne Testdam/cv.pdf",
    receipt: `chefs/${chefId}/expenses/1/bon Sanne.jpg`,
    halfway: `chefs/${chefId}/2/paspoort.pdf`,
    more: `chefs/${chefId}/invoices/3/factuur.pdf`,
    report: `clients/${clientId}/rie_document/4/Hotel Zonder Naam.pdf`,
    logo: `clients/${clientId}/other/5/logo.png`,
  };
  await db.insert(clientDocuments).values({ clientId, type: "rie_document", filename: "Hotel Zonder Naam.pdf", r2Key: keys.report });
  // Of somebody else, one of them in this folder.
  const others = [`chefs/${other.id}/cv.pdf`, `chefs/${chefId}/moved.pdf`, `chefs/${chefId}0/cv.pdf`, "invoices/1/2014-0001.pdf"];
  await db.insert(chefDocuments).values({ chefId: other.id, type: "cv", filename: "moved.pdf", r2Key: others[1]! });
  put(...Object.values(keys), ...others);
  return { chefId, clientId, other, keys, others };
}

test("every file of a chef or client goes with them, and no file of somebody else", async (t) => {
  const { chefId, clientId, others } = await withFiles();
  const before = [...store.files.keys()];
  await clean(t, "true");
  assert.deepEqual([...store.files.keys()], before, "a trial throws nothing away");
  assert.deepEqual([await db.$count(auditLog), await db.$count(chefDocuments)], [0, 2], "and writes nothing");

  await clean(t);
  assert.deepEqual([...store.files.keys()].sort(), [...others].sort());
  assert.deepEqual(await stillThere(), { chefs: [], clients: [] });
  assert.deepEqual((await db.select().from(chefDocuments)).map((d) => d.filename), ["moved.pdf"]);
  assert.deepEqual((await purges()).map((r) => [r.resource, r.resourceId, r.after]).sort(), [
    ["chefs", chefId, { files: 4 }],
    ["clients", clientId, { files: 2 }],
  ]);
});

test("a trial only counts: of every kind that is over its term nothing goes, and nothing is written", async (t) => {
  const { other } = await withFiles();
  await db.insert(chefDocuments).values({ chefId: other.id, type: "cv", filename: "x", r2Key: "chefs/x/cv.pdf", deletedAt });
  put("chefs/x/cv.pdf", "reports/chefs/old.pdf");
  const { id: userId } = await makeUser();
  const [long, x] = [ago(400), { type: "x", title: "x", provider: "x", eventType: "x", entityType: "x", entityId: "x" }];
  await db.insert(integrationOutbox).values({ ...x, payloadJson: {}, idempotencyKey: "x", status: "failed", createdAt: long });
  await db.insert(notifications).values({ ...x, userId, createdAt: long });
  await db.insert(officeReminders).values({ userId, body: "x", doneAt: long });
  await db.insert(rateLimits).values({ keyHash: "x", scope: "login_mail", windowStart: long, updatedAt: long });
  await db.insert(aiFacts).values({ kind: "fact", status: "dismissed", statement: "x", statementNorm: "x", chefId: other.id, source: "office", updatedAt: long });
  await db.execute(sql`insert into ai_prompt_snapshots (id, frozen) values ('s', '{}')`);
  const chat = { userId, provider: "fake", snapshotId: "s" };
  const [recent] = await db.insert(aiThreads).values([
    { ...chat, surface: "owner", lastUsedAt: ago(1) },
    { ...chat, surface: "planner", lastUsedAt: long },
  ]).returning();
  await db.insert(aiActions).values({
    threadId: recent!.id, userId, assistantSeq: 1, position: 1, toolUseId: "1", tool: "x", risk: "self", status: "done", undo: [], undoUntil: long,
  });
  // The search index is made by hand, so a migrated database does not have it.
  await db.execute(sql`create table ai_embeddings (id text, tenant_scope text, superseded_at timestamptz)`);
  t.after(() => db.execute(sql`drop table ai_embeddings`));
  await db.execute(sql`insert into ai_embeddings values ('1', 'x', ${long.toISOString()})`);

  const dump = sql.join([...tables.map(nameOf), "ai_embeddings"].map((name) => sql`select ${name} as name, to_jsonb(x)::text as row from ${sql.identifier(name)} x`), sql` union all `);
  const everything = async () => [(await db.execute(dump)).rows.map((r) => `${r.name} ${r.row}`).sort(), [...store.files.keys()]];
  const before = await everything();
  await clean(t, "true");
  assert.deepEqual(await everything(), before);

  // The same data without the trial: each kind really was due.
  await clean(t);
  const done = (await db.select().from(auditLog)).map((r) => (r.action === "retention.purge_executed" ? r.resource : r.action.replace("retention.", "")));
  assert.deepEqual(done.sort(), [
    "ai_embeddings_pruned", "ai_facts_pruned", "ai_threads_pruned", "ai_undo_emptied", "chef_documents", "chefs", "clients",
    "notifications_pruned", "office_reminders_pruned", "outbox_pruned", "rate_limits_pruned", "reports_pruned",
  ]);
});

for (const which of ["paper", "receipt"] as const) {
  test(`a chef whose ${which} will not go stays until it does, and the others go on`, async (t) => {
    const { keys, others } = await withFiles();
    store.stuck.add(keys[which]);
    const said = await clean(t, "false", "failed");
    assert.deepEqual(await stillThere(), { chefs: ["Sanne Testdam"], clients: [] });
    assert.ok(store.files.has(keys[which]));
    assert.match(said, /FAILED: Error: 1 keer kon een bestand niet uit de opslag/);

    store.stuck.clear();
    await clean(t);
    assert.deepEqual([...store.files.keys()].sort(), [...others].sort());
    assert.deepEqual(await stillThere(), { chefs: [], clients: [] });
  });
}

test("a client whose paper will not go stays until it does", async (t) => {
  const { keys } = await withFiles();
  store.stuck.add(keys.report);
  await clean(t, "false", "failed");
  assert.deepEqual(await stillThere(), { chefs: [], clients: ["Hotel Zonder Naam"] });
  assert.equal((await db.select().from(clientDocuments))[0]!.r2Key, keys.report);
  store.stuck.clear();
  await clean(t);
  assert.deepEqual([await stillThere(), store.files.has(keys.report)], [{ chefs: [], clients: [] }, false]);
});

for (const [what, away] of [
  ["does not answer", () => void (store.down = true)],
  ["has no keys here", () => store.connect(false)],
] as const) {
  test(`with a storage that ${what} nobody goes who may have a file, and the rest is cleaned up`, async (t) => {
    const { other } = await withFiles();
    await db.insert(chefDocuments).values({ chefId: other.id, type: "cv", filename: "x", r2Key: "chefs/x/cv.pdf", deletedAt });
    await db.insert(rateLimits).values({ keyHash: "old", scope: "login_mail", windowStart: ago(8), updatedAt: ago(8) });
    away();
    await clean(t, "false", "failed");
    assert.deepEqual(await stillThere(), { chefs: ["Sanne Testdam"], clients: ["Hotel Zonder Naam"] });
    assert.deepEqual([await db.$count(chefDocuments), await db.$count(rateLimits), (await purges()).length], [3, 0, 0]);
  });
}

test("with a key that may delete but not look nobody goes: there can be a file without a row", async (t) => {
  await withFiles();
  store.closed = true;
  await clean(t, "false", "failed");
  assert.deepEqual(await stillThere(), { chefs: ["Sanne Testdam"], clients: ["Hotel Zonder Naam"] });
  assert.deepEqual(store.thrown, []);
});

test("a paper goes with its row after its own term, and not a day before", async (t) => {
  await policies({ chef_documents: "2 years" });
  const chef = await makeChef();
  const paper = (name: string, gone: Date | null) => ({ chefId: chef.id, type: "certificate" as const, filename: `${name} Sanne.pdf`, r2Key: `chefs/${chef.id}/${name}/Sanne.pdf`, deletedAt: gone });
  const papers = [paper("old", ago(740)), paper("stuck", ago(740)), paper("young", ago(720)), paper("current", null)];
  const rows = await db.insert(chefDocuments).values(papers).returning();
  put(...papers.map((p) => p.r2Key));
  store.stuck.add(papers[1]!.r2Key);
  await clean(t, "false", "failed");
  const left = (await db.select().from(chefDocuments)).map((d) => d.r2Key);
  assert.deepEqual(left.sort(), papers.slice(1).map((p) => p.r2Key).sort());
  assert.deepEqual([...store.files.keys()].sort(), left);
  assert.deepEqual((await purges()).map((r) => [r.resourceId, r.after]), [[rows[0]!.id, { chefId: chef.id, type: "certificate" }]]);
});

test("what was cleaned up is written down and said without a name", async (t) => {
  const { chefId, keys } = await withFiles();
  await db.insert(chefDocuments).values({ chefId, type: "certificate", filename: "diploma Sanne.pdf", r2Key: `chefs/${chefId}/9/diploma Sanne.pdf`, deletedAt });
  store.stuck.add(keys.receipt);
  const said = await clean(t, "false", "failed");
  store.stuck.clear();
  const written = JSON.stringify(await db.select().from(auditLog));
  assert.equal((await purges()).length, 2);
  for (const text of [said, await clean(t), written]) assert.doesNotMatch(text, /Sanne|Testdam|Zonder Naam|\.pdf|\.jpg/);
});

test("a chef who is put back while the files go keeps the row", async (t) => {
  await policies();
  const [first, second] = [await oldChef("first"), await oldChef("second")];
  put(`chefs/${first}/a.pdf`, `chefs/${second}/b.pdf`);
  // While the files of the first one go, the office restores both.
  store.before = async () => {
    store.before = undefined;
    await db.update(chefs).set({ deletedAt: null });
  };
  await clean(t);
  assert.equal(await db.$count(chefs), 2);
  const thrown = store.thrown.join(" ");
  assert.notEqual(thrown.includes("first"), thrown.includes("second"), "the other one keeps the files too");
  assert.equal((await purges()).length, 0);
});

test("the report PDFs of the assistant go after two days", async (t) => {
  const reports = { "reports/chefs/old-1.pdf": 3, "reports/clients/old-2.pdf": 30, "reports/business-kpi/old-3.pdf": 400, "reports/chefs/new.pdf": 1 };
  for (const [key, days] of Object.entries(reports)) store.files.set(key, ago(days));
  put("invoices/1/2014-0001.pdf");
  await clean(t, "true");
  assert.deepEqual([store.thrown, await db.$count(auditLog)], [[], 0], "a trial throws nothing away and writes nothing");
  await clean(t);
  assert.deepEqual([...store.files.keys()], ["reports/chefs/new.pdf", "invoices/1/2014-0001.pdf"]);
  const written = await db.select().from(auditLog);
  assert.deepEqual(written.map((r) => [r.action, r.after]), [["retention.reports_pruned", { deleted: 3, period: "2 days" }]]);
});

for (const term of ["7", "0 years", "-1 years", "zeven jaar", ""]) {
  test(`a term somebody typed as "${term}" throws nothing away`, async (t) => {
    await policies({ chefs: term, integration_outbox: "90 days" });
    const id = await oldChef("nobody");
    put(`chefs/${id}/cv.pdf`);
    assert.match(await clean(t, "false", "failed"), /FAILED: Error: de bewaartermijn van chefs is niet te lezen/);
    assert.deepEqual([await stillThere(), store.thrown], [{ chefs: ["nobody"], clients: [] }, []]);
  });
}

test("the clean-up knows every table that refuses to let a chef or client go", async () => {
  const refusing = async (table: string) => {
    // Also what holds on to something that goes along: hours on a shift of the client.
    const { rows } = await db.execute(sql`
      with recursive goes(id) as (
        select ${table}::regclass::oid
        union select conrelid from pg_constraint join goes on confrelid = goes.id where contype = 'f' and confdeltype = 'c'
      )
      select distinct conrelid::regclass::text as name from pg_constraint
      where contype = 'f' and confdeltype in ('r', 'a') and confrelid in (select id from goes) order by 1`);
    return rows.map((r) => String(r.name));
  };
  assert.deepEqual(await refusing("chefs"), Object.keys(holdsChef).sort());
  assert.deepEqual(await refusing("clients"), Object.keys(holdsClient).sort());
});

test("a correction holds on to the hours, and those to the chef and the client", async (t) => {
  await policies();
  const { hours } = await worked(await oldChef("corrected"), await oldClient("corrected"));
  await db.insert(shiftHourCorrections).values({ originalShiftHoursId: hours.id, correctionType: "time_change", reason: "Later klaar" });
  await clean(t);
  assert.deepEqual([(await db.select().from(chefs)).length, (await db.select().from(clients)).length, (await db.select().from(placements)).length], [1, 1, 1]);
});

test("what the office remembered goes a year after it stopped counting; what counts stays, however old", async (t) => {
  const chef = await makeChef();
  const fact = (statement: string, status: (typeof aiFacts.$inferInsert)["status"], days: number, validUntil?: Date) => ({
    kind: "fact" as const, status, statement, statementNorm: statement, chefId: chef.id, source: "office" as const,
    decidedAt: ago(days), createdAt: ago(days), updatedAt: ago(days), validUntil: validUntil?.toISOString().slice(0, 10),
  });
  await db.insert(aiFacts).values([
    fact("counts", "active", 900),
    fact("counts until next month", "active", 900, ago(-30)),
    fact("over since a month", "active", 900, ago(30)),
    fact("over since long", "active", 900, ago(380)),
    fact("just withdrawn", "withdrawn", 300),
    ...(["withdrawn", "replaced", "dismissed", "proposed"] as const).map((status) => fact(`long ${status}`, status, 380)),
  ]);
  const left = async () => (await db.select().from(aiFacts)).map((f) => f.statement).sort();
  await clean(t, "true");
  assert.equal((await left()).length, 9, "a trial throws nothing away");
  await clean(t);
  assert.deepEqual(await left(), ["counts", "counts until next month", "just withdrawn", "over since a month"]);

  await db.insert(retentionPolicies).values({ entityType: "ai_facts", retentionPeriod: "200 days", legalBasis: "x" });
  await clean(t);
  assert.deepEqual(await left(), ["counts", "counts until next month", "over since a month"]);
});

test("a reminder that was ticked off goes after a year and an open one never; counters of tries go after a week", async (t) => {
  const user = await makeUser();
  await db.insert(officeReminders).values([
    { userId: user.id, body: "long done", doneAt: ago(380) },
    { userId: user.id, body: "just done", doneAt: ago(300) },
    { userId: user.id, body: "still open", dueAt: ago(900), createdAt: ago(900) },
  ]);
  await db.insert(rateLimits).values([
    { keyHash: "old", scope: "login_mail", windowStart: ago(8), updatedAt: ago(8) },
    { keyHash: "new", scope: "login_mail", windowStart: ago(8), updatedAt: ago(1) },
  ]);
  await clean(t, "true");
  assert.deepEqual([await db.$count(officeReminders), await db.$count(rateLimits)], [3, 2]);
  await clean(t);
  assert.deepEqual((await db.select().from(officeReminders)).map((r) => r.body).sort(), ["just done", "still open"]);
  assert.deepEqual((await db.select().from(rateLimits)).map((r) => r.keyHash), ["new"]);
});

test("an undo goes when its time is over or its chat is cleaned up; that it was done stays", async (t) => {
  const user = await makeUser();
  await db.execute(sql`insert into ai_prompt_snapshots (id, frozen) values ('s', '{}')`);
  const chat = async (days: number, surface: "owner" | "planner") =>
    (await db.insert(aiThreads).values({ userId: user.id, surface, provider: "fake", snapshotId: "s", lastUsedAt: ago(days) }).returning())[0]!.id;
  const done = (threadId: string, position: number, undoUntil: Date | null) => ({
    threadId, userId: user.id, assistantSeq: 1, position, toolUseId: `${position}`, tool: "chefs.update", risk: "self" as const, status: "done" as const,
    undo: [{ kind: "chef_contact", data: { phone: "0201234567" }, label: "Telefoonnummer" }], undoUntil,
  });
  const [recent, old] = [await chat(1, "owner"), await chat(100, "planner")];
  await db.insert(aiActions).values([done(recent, 1, ago(-10)), done(recent, 2, ago(1)), done(old, 3, ago(-10)), done(recent, 4, null)]);
  await clean(t, "true");
  assert.equal(await db.$count(aiActions, isNotNull(aiActions.undo)), 4);
  await clean(t);
  const rows = await db.select().from(aiActions).orderBy(aiActions.position);
  assert.deepEqual(rows.map((a) => [a.position, a.undo !== null, a.status]), [[1, true, "done"], [2, false, "done"], [3, false, "done"], [4, false, "done"]]);
});

test("notes and facts about a chef or client go together with them", async (t) => {
  await policies();
  const [chefId, clientId, stays] = [await oldChef("nobody"), await oldClient("nobody"), (await makeChef()).id];
  await db.insert(dossierNotes).values([{ chefId, body: "gone" }, { clientId, body: "gone" }, { chefId: stays, body: "stays" }]);
  const fact = { kind: "fact", status: "active", source: "office", statementNorm: "x", decidedAt: ago(1) } as const;
  await db.insert(aiFacts).values([{ ...fact, chefId, statement: "gone" }, { ...fact, clientId, statement: "gone" }, { ...fact, chefId: stays, statement: "stays" }]);
  await clean(t);
  assert.deepEqual((await db.select().from(dossierNotes)).map((n) => n.body), ["stays"]);
  assert.deepEqual((await db.select().from(aiFacts)).map((f) => f.statement), ["stays"]);
});
