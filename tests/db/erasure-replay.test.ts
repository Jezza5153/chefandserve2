/** A backup from before an erasure brings people back. Afterwards they are erased again, in full. */
import "./_storage";

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { eraseUserData } from "@/lib/domain/privacy-erasure";
import { env } from "@/lib/env";

import { describe, replayErasures } from "../../scripts/lib/replay-erasures";
import { restore } from "../../scripts/lib/restore";
import { makeBackup, open } from "../../workers/_backup";
import { sql as workerSql } from "../../workers/_lib";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makeUser, signIn } from "../_support/factories";
import { fillEveryTable, nameOf, tables } from "./_every-table";

useDatabase();

const { chefs, clients, privacyErasureTombstones, privacyRequests } = schema;

const CHEF = { name: "Sanne van Testdam", email: "sanne@person.test.invalid", phone: "0612345678" };
const CONTACT = { name: "Kim de Proefhuis", email: "kim@hotel.test.invalid", phone: "0201112233" };

const key = randomBytes(32).toString("base64");
async function backup(): Promise<Buffer> {
  let file: Buffer | undefined;
  await makeBackup({
    sql: workerSql,
    key,
    store: { put: async (_name, body) => void (file = body), get: async () => file!, list: async () => [], remove: async () => {} },
  });
  return file!;
}

/** The backup goes back, and then the lines about requests and erasures of the live database, as the runbook says. */
async function putBack(file: Buffer, { withRequests = true } = {}) {
  const requests = await db.select().from(privacyRequests);
  const stones = await db.select().from(privacyErasureTombstones);
  await withTx((tx) => restore(tx, open(file, key), { execute: true }));
  for (const row of withRequests ? requests : []) {
    const { id, ...rest } = row;
    await db.insert(privacyRequests).values(row).onConflictDoUpdate({ target: privacyRequests.id, set: rest });
  }
  for (const row of stones) {
    await db
      .insert(privacyErasureTombstones)
      .values(withRequests ? row : { ...row, privacyRequestId: null })
      .onConflictDoNothing();
  }
}

/** Every row of every table, without the moment of erasing and without the line the replay adds. */
async function everything(): Promise<string[]> {
  const { rows } = await db.execute(
    sql.join(tables.map((t) => sql`select ${nameOf(t)} as name, to_jsonb(x)::text as row from ${t} x`), sql` union all `),
  );
  return rows
    .map((r) => `${r.name} ${String(r.row).replaceAll(/"(updated_at|deleted_at)": "[^"]+"/g, '"$1": "…"')}`)
    .filter((r) => !/^(backup_runs|audit_log .*erasure_)/.test(r))
    .sort();
}

/** One row in every table, about a chef and about the contact person of a client. */
async function peopleEverywhere() {
  const [chefId, userId, clientId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const file = (table: string, column: string) => `${table}/${column}.pdf`;
  await fillEveryTable({
    text: (table, column) =>
      column.endsWith("r2_key") || column === "response_file_key"
        ? file(table, column)
        : `${table}.${column}: ${CHEF.name} (${CHEF.email}, ${CHEF.phone}) en ${CONTACT.name} (${CONTACT.email}, ${CONTACT.phone})`,
    set: {
      users: { id: userId, email: CHEF.email, name: CHEF.name, kind: "chef" },
      chefs: { id: chefId, fullName: CHEF.name, firstName: null, infix: null, surname: null, bankAccountHolderName: CHEF.name, email: CHEF.email, phone: CHEF.phone },
      clients: { id: clientId, userId: null, companyName: "Hotel Proef", contactName: CONTACT.name, email: CONTACT.email, phone: CONTACT.phone, billingEmail: CONTACT.email, handelsnaam: null, holdingName: null, website: null },
      client_contacts: { name: CONTACT.name, email: CONTACT.email, phone: CONTACT.phone },
      client_submissions: { companyName: "Hotel Proef", contactName: CONTACT.name, email: CONTACT.email, phone: CONTACT.phone },
      chef_submissions: { fullName: CHEF.name, email: CHEF.email, phone: CHEF.phone, convertedToChefId: chefId },
      audit_log: { resource: "chefs", resourceId: chefId },
      email_messages: { toEmail: CHEF.email },
      inbound_messages: { fromEmail: CHEF.email, fromName: CHEF.name },
      auth_verification_tokens: { identifier: CHEF.email },
      client_change_requests: { field: "email" },
      shifts: { onsiteContactName: CONTACT.name, onsiteContactPhone: CONTACT.phone },
      invoices: { billToName: "Hotel Proef", billToEmail: CONTACT.email, seller: null },
      privacy_requests: { type: "access", status: "fulfilled", requesterName: null, requesterEmail: null, requesterPhone: null },
    },
  });
  await db.delete(privacyErasureTombstones);
  return { chefId, userId, clientId };
}

/** Somebody at the office who erases people. */
async function office() {
  const actor = await signIn({ role: "super_admin", user: { name: "Kantoor Een", email: "kantoor@test.invalid" } });
  return async (who: { userId?: string; email?: string }, storage: Partial<Parameters<typeof eraseUserData>[0]> = {}) => {
    const [request] = await db
      .insert(privacyRequests)
      .values({
        userId: who.userId ?? null,
        requesterEmail: who.email ?? null,
        type: "deletion",
        status: "in_progress",
        identityStatus: "verified",
        dueDate: new Date("2027-01-31"),
        originalChannel: "email",
      })
      .returning();
    const result = await eraseUserData({ requestId: request!.id, actorId: actor.id, reason: "Verzoek", deleteObjectFn: async () => {}, ...storage });
    assert.ok(result.ok, JSON.stringify(result));
    return request!.id;
  };
}

test("a chef and a client who come back with a backup are erased exactly as they were the first time", async () => {
  const erase = await office();
  const { chefId, clientId } = await peopleEverywhere();
  const file = await backup();
  await erase({ email: CHEF.email });
  await erase({ email: CONTACT.email });
  const erased = await everything();

  await putBack(file);
  assert.equal((await db.query.chefs.findFirst({ where: eq(chefs.id, chefId) }))!.fullName, CHEF.name);
  const restored = await everything();

  const counted = await replayErasures({ execute: false });
  assert.deepEqual([counted.erased, counted.back, counted.newer, counted.open], [2, 2, 0, 0]);
  assert.ok(counted.rows.chefs === 1 && counted.rows.clients === 1 && counted.rows.placement_comments === 1);
  assert.deepEqual(await everything(), restored, "counting changes nothing");

  const done = await replayErasures({ execute: true });
  assert.equal(done.back, 2);
  assert.deepEqual(await everything(), erased);
  const [chef] = await db.select().from(chefs).where(eq(chefs.id, chefId));
  assert.deepEqual([chef!.email, chef!.phone, chef!.bsnEncrypted, chef!.ibanEncrypted, chef!.dateOfBirth], [null, null, null, null, null]);
  const [client] = await db.select().from(clients).where(eq(clients.id, clientId));
  assert.deepEqual([client!.companyName, client!.contactName, client!.email], ["Hotel Proef", null, null]);

  const again = await replayErasures({ execute: true });
  assert.deepEqual([again.back, again.rows], [0, {}]);
  assert.deepEqual(await everything(), erased);
});

test("it also works when the request itself is not in the restored data", async () => {
  const erase = await office();
  await peopleEverywhere();
  await makeJob();
  // Without an account and without an address there is only the id.
  const nameless = await makeChef({ fullName: "Joris Zonderpost", email: null, userId: null, notes: "Allergisch voor noten" });
  await db.insert(schema.contactLogs).values({ targetType: "chef", targetId: nameless.id, channel: "phone", outcome: "no_answer" });
  const file = await backup();
  const erased = await erase({ email: CHEF.email });
  await db.insert(privacyErasureTombstones).values({ originalChefId: nameless.id, erasedAt: new Date(Date.now() + 1000) });

  await putBack(file, { withRequests: false });
  assert.equal((await db.select().from(privacyRequests).where(eq(privacyRequests.id, erased))).length, 0);
  assert.equal((await replayErasures({ execute: true })).back, 2);

  const left = (await everything()).filter((r) => /testdam|sanne@|0612345678|Joris|noten/i.test(r)).map((r) => r.split(" ")[0]);
  const byLaw = ["betaalbatch_regels", "chef_expense_claims", "chef_invoices", "consent_log", "invoice_lines", "payroll_batch_lines", "privacy_erasure_tombstones", "privacy_request_messages", "privacy_requests", "shift_hour_corrections", "shift_hour_surcharges", "shift_hours"];
  assert.deepEqual([...new Set(left)].filter((t) => !byLaw.includes(t!)), []);
  assert.equal((await db.select().from(schema.contactLogs).where(eq(schema.contactLogs.targetId, nameless.id))).length, 0);
  assert.equal((await replayErasures({ execute: false })).back, 0);
});

test("somebody who only filled in a form is recognised by the hash of the address", async () => {
  const erase = await office();
  const form = { source: "jotform", rawPayload: {} };
  await db.insert(schema.chefSubmissions).values([
    { ...form, externalId: "1", fullName: CHEF.name, email: CHEF.email.toUpperCase() },
    { ...form, externalId: "2", fullName: "Piet Anders", email: "piet@other.test.invalid" },
  ]);
  const file = await backup();
  await erase({ email: CHEF.email });
  await putBack(file, { withRequests: false });

  assert.equal((await replayErasures({ execute: true })).addresses, 1);
  const emails = (await db.select().from(schema.chefSubmissions)).map((s) => s.email);
  assert.deepEqual(emails.filter(Boolean), ["piet@other.test.invalid"]);
});

test("a request with a second address: the name goes out of the notes again too", async () => {
  const erase = await office();
  const user = await makeUser({ kind: "chef", name: CHEF.name, email: CHEF.email });
  await makeChef({ fullName: CHEF.name, email: CHEF.email, userId: user.id });
  await db.insert(schema.chefSubmissions).values({
    source: "jotform", rawPayload: {}, externalId: "1", fullName: CHEF.name, email: "sanne@old.test.invalid",
  });
  const job = await makeJob({ shift: { notes: `Niet samen met ${CHEF.name}` } });
  const note = async () => (await db.query.shifts.findFirst({ where: eq(schema.shifts.id, job.shift.id) }))!.notes;
  const file = await backup();
  await erase({ userId: user.id, email: "sanne@old.test.invalid" });
  assert.equal(await note(), "Niet samen met ***");
  for (const withRequests of [true, false]) {
    await putBack(file, { withRequests });
    assert.equal(await note(), `Niet samen met ${CHEF.name}`);
    await replayErasures({ execute: true });
    assert.equal(await note(), "Niet samen met ***", `with the request: ${withRequests}`);
  }
});

test("what the assistant kept to find somebody by meaning comes back with the backup and goes again", async () => {
  const erase = await office();
  await makeChef({ fullName: CHEF.name, email: CHEF.email });
  const other = await makeChef({ fullName: "Piet Anders" });
  // Made by hand on the servers, where the vector has its own type.
  await db.execute(sql`alter table chefs add embedding text, add embedded_text_hash text`);
  try {
    await db.execute(sql`update chefs set embedding = '[1]', embedded_text_hash = 'h'`);
    const kept = async () => (await db.execute(sql`select id from chefs where embedding is not null or embedded_text_hash is not null`)).rows;
    const file = await backup();
    await erase({ email: CHEF.email });
    await putBack(file);
    assert.equal((await kept()).length, 2);
    await replayErasures({ execute: true });
    assert.deepEqual(await kept(), [{ id: other.id }]);
  } finally {
    await db.execute(sql`alter table chefs drop embedding, drop embedded_text_hash`);
  }
});

test("a backup from after the erasure is left alone: who signed up again, and the new contact of a client", async () => {
  const erase = await office();
  const old = await makeChef({ fullName: CHEF.name, email: CHEF.email, phone: CHEF.phone });
  const hotel = await makeClient({ contactName: CONTACT.name, email: CONTACT.email });
  await erase({ email: CHEF.email });
  await erase({ email: CONTACT.email });
  const back = await makeChef({ fullName: CHEF.name, email: CHEF.email, phone: CHEF.phone });
  await db.update(clients).set({ contactName: "Nieuwe Persoon", email: "nieuw@hotel.test.invalid", updatedAt: new Date() }).where(eq(clients.id, hotel.id));
  await putBack(await backup());
  const before = await everything();

  const report = await replayErasures({ execute: true });
  assert.deepEqual([report.erased, report.back, report.newer], [2, 0, 1]);
  assert.deepEqual(await everything(), before);
  assert.notEqual(back.id, old.id);
});

test("somebody who signed up again before the replay ran: the screen says that this goes along", async () => {
  const erase = await office();
  await makeChef({ fullName: CHEF.name, email: CHEF.email });
  const file = await backup();
  await erase({ email: CHEF.email });
  await putBack(file);
  await makeChef({ fullName: CHEF.name, email: CHEF.email, updatedAt: new Date(Date.now() + 60_000) });

  const counted = await replayErasures({ execute: false });
  assert.deepEqual([counted.back, counted.newer, counted.mixed], [1, 0, 1]);
  assert.match(describe(counted, false), /Bij 1 van hen staat ook iets dat nieuwer is[^.]*\. Dat gaat mee\./);
  assert.doesNotMatch(describe(counted, false), /blijft staan/);
  await replayErasures({ execute: true });
  assert.deepEqual((await db.select().from(chefs)).map((c) => c.email), [null, null]);
});

test("with the secret of another environment it never says that there is nothing to do", async (t) => {
  const erase = await office();
  await db.insert(schema.chefSubmissions).values({ source: "jotform", rawPayload: {}, externalId: "1", fullName: CHEF.name, email: CHEF.email });
  const file = await backup();
  await erase({ email: CHEF.email });
  await putBack(file);
  const settings = env as Record<string, unknown>;
  const right = settings.RATE_LIMIT_HASH_SECRET;
  t.after(() => void (settings.RATE_LIMIT_HASH_SECRET = right));

  settings.RATE_LIMIT_HASH_SECRET = "of-another-environment-0123456789abcdef";
  const text = describe(await replayErasures({ execute: false }), false);
  assert.match(text, /RATE_LIMIT_HASH_SECRET/);
  assert.doesNotMatch(text, /niets te doen/);

  settings.RATE_LIMIT_HASH_SECRET = right;
  assert.equal((await replayErasures({ execute: true })).back, 1);
  assert.match(describe(await replayErasures({ execute: false }), false), /weer aanwezig in deze database: 0\.\nEr is niets te doen\.$/);
});

test("an account that was erased has no way in after a restore", async () => {
  const erase = await office();
  const user = await makeUser({ kind: "chef", name: CHEF.name, email: CHEF.email, passwordHash: "hash" });
  await makeChef({ fullName: CHEF.name, email: CHEF.email, userId: user.id });
  const file = await backup();
  await erase({ userId: user.id });
  await putBack(file);
  await replayErasures({ execute: true });
  const after = (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) }))!;
  assert.deepEqual([after.status, after.passwordHash, after.email], ["disabled", null, `deleted-${user.id}@erased.invalid`]);
});

test("files that were still in storage are named, and the screen shows numbers only", async () => {
  const erase = await office();
  const chef = await makeChef({ fullName: CHEF.name, email: CHEF.email });
  await db.insert(schema.chefDocuments).values({ chefId: chef.id, type: "cv", filename: "cv.pdf", r2Key: `chefs/${chef.id}/cv.pdf` });
  const file = await backup();
  await erase({ email: CHEF.email }, { deleteObjectFn: async () => Promise.reject(new Error("storage is away")), listObjectsFn: async () => [] });
  await putBack(file);

  const report = await replayErasures({ execute: false });
  assert.equal(report.open, 1);
  const text = describe(report, false);
  assert.match(text, /weer aanwezig in deze database: 1\.[\s\S]*chefs: 1[\s\S]*nog niet afgerond[\s\S]*--execute/);
  assert.doesNotMatch(text, /Sanne|Testdam|@/i);
});
