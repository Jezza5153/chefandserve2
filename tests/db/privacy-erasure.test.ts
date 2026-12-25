/** Forgetting a person: in every table, once and for all, and what stays stays for a reason. */
import "./_storage";

import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { renderToStaticMarkup } from "react-dom/server";

import PrivacyRequestPage from "@/app/(admin)/admin/system/privacy-requests/[id]/page";
import { encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { decidePrivacyRequest, withdrawRequest } from "@/lib/domain/privacy";
import { eraseUserData, previewUserErasure } from "@/lib/domain/privacy-erasure";
import { buildExportFiles, collectUserData } from "@/lib/domain/privacy-export";
import { NO_PERSON, REGISTER } from "@/lib/domain/privacy-register";
import { resolveSubject } from "@/lib/domain/privacy-subject";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeShift, makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { fillEveryTable, nameOf, tables } from "./_every-table";
import { makeWorkedJob } from "./_hours";
import { whileWaitingFor } from "./_while-waiting";

useDatabase();

const { chefs, privacyRequests } = schema;

const PERSON = { name: "Sanne van Testdam", email: "sanne@person.test.invalid", phone: "0612345678" };
const OTHER = { name: "Piet Anders", email: "piet@other.test.invalid", phone: "0687654321" };
const HOTEL = { companyName: "Hotel Zonder Naam", contactName: "Kim Receptie", email: "kim@hotel.test.invalid", phone: "0201112233" };
const SELLER = { legalName: "Bureau Voorbeeld", street: "Kade 1", postcode: "1000 AA", city: "Amsterdam", kvk: "1", btw: "2", iban: "3", accountName: "Bureau" };
const TRACE = /testdam|sanne@person|6[\s-]*1234[\s-]*5678/i;
/** The same three, the way people write them down. */
const mentioning = (text: string) => `${text}. Sanne  van testdam (Sanne@person.test.invalid, +31 6-1234 5678) belde`;

const rowsOf = async () => {
  const { rows } = await db.execute(
    sql.join(tables.map((t) => sql`select ${nameOf(t)} as name, to_jsonb(x)::text as row from ${t} x`), sql` union all `),
  );
  return rows.map((r) => ({ name: String(r.name), row: String(r.row) }));
};
const columnsWith = (row: string, pattern: RegExp) =>
  Object.entries(JSON.parse(row) as Record<string, unknown>)
    .filter(([, v]) => pattern.test(JSON.stringify(v)))
    .map(([k]) => k);

const words = (who: string) => (table: string, column: string) =>
  column.endsWith("r2_key") || column === "response_file_key" ? `${who}/${table}/${column}` : mentioning(`${who}:${table}.${column}`);

/** A chef with something in every table. The hotel in between is not theirs, but likes them. */
const everywhereAsChef = (who: typeof PERSON, mark: string) => {
  const [chefId, userId] = [crypto.randomUUID(), crypto.randomUUID()];
  return fillEveryTable({
    text: words(mark),
    set: {
      users: { id: userId, email: who.email, name: who.name, kind: "chef" },
      chefs: { id: chefId, fullName: who.name, firstName: null, infix: null, surname: null, bankAccountHolderName: who.name, email: who.email, phone: who.phone },
      clients: { userId: null, ...HOTEL, billingEmail: HOTEL.email, handelsnaam: null, holdingName: null, website: null, favoriteChefIds: [chefId], blockedChefIds: null },
      client_contacts: { name: HOTEL.contactName, email: HOTEL.email, phone: HOTEL.phone },
      client_submissions: { ...HOTEL },
      chef_submissions: { fullName: who.name, email: who.email, phone: who.phone, convertedToChefId: chefId },
      shifts: { onsiteContactName: HOTEL.contactName, onsiteContactPhone: HOTEL.phone },
      invoices: { billToName: HOTEL.companyName, billToEmail: HOTEL.email, seller: SELLER },
      invoice_lines: { chefName: who.name },
      betaalbatch_regels: { naamSnapshot: who.name },
      audit_log: { resource: "chefs", resourceId: chefId },
      business_settings: { key: `owner_memory:${userId}` },
      contact_logs: { targetType: "chef", targetId: chefId },
      dashboard_signal_state: { signalKey: `chef-stil:${chefId}` },
      email_messages: { toEmail: who.email },
      external_refs: { entityType: "chef", entityId: chefId },
      inbound_messages: { fromEmail: who.email, fromName: who.name },
      auth_verification_tokens: { identifier: who.email },
      integration_outbox: { entityType: "chef", entityId: chefId },
      notification_routes: { recipients: [who.email, HOTEL.email] },
      reminder_rules: { recipients: [who.email] },
      privacy_requests: { type: "access", requesterName: who.name, requesterEmail: who.email, requesterPhone: who.phone },
    },
  });
};

/** A contact person of a client with something in every table. The chef in between is somebody else. */
const everywhereAsClient = (who: typeof PERSON, mark: string) => {
  const clientId = crypto.randomUUID();
  return fillEveryTable({
    text: words(mark),
    set: {
      users: { email: who.email, name: who.name, kind: "client" },
      clients: { id: clientId, companyName: HOTEL.companyName, contactName: who.name, email: who.email, phone: who.phone, billingEmail: who.email, handelsnaam: null, holdingName: null, website: null, address: "Havenstraat 1" },
      client_contacts: { name: who.name, email: "kantoor@hotel.test.invalid", phone: who.phone },
      client_submissions: { companyName: HOTEL.companyName, contactName: who.name, email: who.email, phone: who.phone },
      chefs: { userId: null, fullName: OTHER.name, firstName: null, infix: null, surname: null, bankAccountHolderName: OTHER.name, email: OTHER.email, phone: OTHER.phone },
      chef_submissions: { fullName: OTHER.name, email: OTHER.email, phone: OTHER.phone, convertedToChefId: null },
      shifts: { onsiteContactName: who.name, onsiteContactPhone: who.phone },
      invoices: { billToName: HOTEL.companyName, billToEmail: who.email, seller: SELLER },
      invoice_lines: { chefName: OTHER.name },
      betaalbatch_regels: { naamSnapshot: OTHER.name },
      audit_log: { resource: "clients", resourceId: clientId },
      client_change_requests: { field: "email" },
      dossier_notes: { chefId: null, clientId },
      email_messages: { toEmail: who.email },
      inbound_messages: { fromEmail: who.email, fromName: who.name, matchedChefId: null },
      auth_verification_tokens: { identifier: who.email },
      privacy_requests: { type: "access", requesterName: who.name, requesterEmail: who.email, requesterPhone: who.phone },
    },
  });
};

async function askToForget(who: { userId?: unknown; email?: string }) {
  const actor = await signIn({ role: "super_admin", user: { name: "Kantoor Een", email: "kantoor@test.invalid" } });
  const [request] = await db
    .insert(privacyRequests)
    .values({
      userId: who.userId ? String(who.userId) : null,
      requesterEmail: who.email ?? null,
      type: "deletion",
      status: "in_progress",
      identityStatus: "verified",
      dueDate: new Date("2027-01-31"),
      originalChannel: "email",
    })
    .returning();
  const requestId = request!.id;
  return {
    actor,
    request: request!,
    status: async () => (await db.query.privacyRequests.findFirst({ where: eq(privacyRequests.id, requestId) }))!.status,
    erase: (storage: Partial<Parameters<typeof eraseUserData>[0]> = {}) =>
      eraseUserData({ requestId, actorId: actor.id, reason: "Verzoek van de aanvrager", deleteObjectFn: async () => {}, ...storage }),
  };
}

test("every table of the database is on the list, or on the short list without a person", async () => {
  const { rows } = await db.execute(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  assert.deepEqual(
    [...REGISTER, ...NO_PERSON].map((r) => nameOf(r.table)).sort(),
    rows.map((r) => String(r.name)).sort(),
    "A table is missing in src/lib/domain/privacy-register.ts (or stands there twice)",
  );

  // On the short list nothing may point to a person or describe one. These columns look like it and are not.
  const fine = ["inboxes.address", "legacy_client_totals.client_name"];
  for (const { table, why } of NO_PERSON) {
    assert.ok(why);
    const { name, columns, foreignKeys } = getTableConfig(table);
    for (const key of foreignKeys) assert.notEqual(key.reference().foreignTable, chefs, `${name} points to a chef`);
    for (const c of columns) {
      const personal = /(^|_)(chef_id|email|phone|name|address|street|birth|ip|recipient|body|payload)(_|$)/.test(c.name);
      if (personal && !/display_name/.test(c.name)) assert.ok(fine.includes(`${name}.${c.name}`), `${name}.${c.name} looks personal`);
    }
  }
  for (const rule of REGISTER) {
    const name = nameOf(rule.table);
    assert.ok(rule.erase || rule.keep || rule.company || rule.also, `${name}: nothing happens and no reason is given`);
    assert.ok(rule.show || rule.hidden, `${name}: not in the export and no reason is given`);
  }
});

/** What stands where after erasure: `{ table: [columns] }`. */
async function where(pattern: RegExp, skip: (table: string) => boolean = () => false) {
  const found: Record<string, string[]> = {};
  for (const { name, row } of await rowsOf()) {
    const hits = skip(name) ? [] : columnsWith(row, pattern);
    if (hits.length) found[name] = [...new Set([...(found[name] ?? []), ...hits])].sort();
  }
  return found;
}

/** Kept by law or as proof. A table more is a decision, not a detail. */
const KEPT = [
  "betaalbatch_regels", "chef_expense_claims", "chef_invoices", "consent_log", "invoice_lines", "payroll_batch_lines",
  "privacy_erasure_tombstones", "privacy_request_messages", "privacy_requests",
  "shift_hour_corrections", "shift_hour_surcharges", "shift_hours",
];
/** What else is left of a row about the person: names of things, no content. */
const LEFTOVERS = {
  ai_actions: ["risk", "status", "tool", "tool_use_id"],
  audit_log: ["action", "ip", "user_agent"],
  email_events: ["provider_event_type"],
  email_messages: ["entity_id", "entity_type", "event_key", "template"],
  placements: ["terms_version"],
  webhooks_received: ["source"],
};
const notAbout = (others: string[]) => {
  const skip = new Set([
    ...KEPT,
    ...others,
    ...NO_PERSON.map((r) => nameOf(r.table)),
    ...REGISTER.filter((r) => r.company).map((r) => nameOf(r.table)),
  ]);
  return (table: string) => skip.has(table);
};

/** Every row of the other chef, read without the name of the person. */
async function others(): Promise<string[]> {
  // A note or fact that names the person is gone, and a chat in which they are named; a raw
  // message that named them is emptied, and so is an action from such a chat.
  const gone = [
    "ai_memory_proposals", "ai_facts", "dossier_notes", "webhooks_received",
    "ai_threads", "ai_thread_messages", "ai_thread_subjects", "ai_actions",
  ];
  return (await rowsOf())
    .filter((r) => !gone.includes(r.name) && (r.row.includes("ANDER") || r.row.includes(OTHER.email)))
    .map((r) =>
      `${r.name} ${r.row}`
        .replaceAll(mentioning(""), ". *** (***, ***) belde")
        .replaceAll("(***, 0)", "(***, ***)")
        .replace(`"${PERSON.email}", `, ""),
    )
    .sort();
}

test("a chef is forgotten in every table; what is about somebody else only loses the name", async () => {
  const mine = await everywhereAsChef(PERSON, "EIGEN");
  await everywhereAsChef(OTHER, "ANDER");
  const { erase } = await askToForget({ userId: mine.users!.id });
  const before = await others();

  const result = await erase();
  assert.ok(result.ok && result.finished, JSON.stringify(result));

  assert.deepEqual(Object.keys(await where(TRACE)).sort(), KEPT);
  assert.deepEqual(await where(/EIGEN/, notAbout(["client_contacts", "client_submissions", "invoices", "invoice_payments", "data_processing_agreements"])), {
    ...LEFTOVERS,
    chefs: ["payingit_employee_id"],
  });
  const [favorite] = await db.select().from(schema.clients).where(eq(schema.clients.id, String(mine.clients!.id)));
  assert.deepEqual(favorite!.favoriteChefIds, []);

  assert.deepEqual(await others(), before);
});

test("a contact person is forgotten in every table; the company stays a client", async () => {
  const mine = await everywhereAsClient(PERSON, "EIGEN");
  const { erase } = await askToForget({ userId: mine.users!.id });
  const chefBefore = await db.query.chefs.findFirst();

  const result = await erase();
  assert.ok(result.ok && result.finished, JSON.stringify(result));

  // The payments and papers of the chef are not about this person, so there the name goes.
  const kept = [...KEPT, "data_processing_agreements", "invoices", "invoice_payments"].filter((t) => t !== "betaalbatch_regels" && !/^chef_/.test(t)).sort();
  assert.deepEqual(Object.keys(await where(TRACE)).sort(), kept);

  const company = (await db.query.clients.findFirst())!;
  assert.equal(company.companyName, HOTEL.companyName);
  assert.equal(company.address, "Havenstraat 1");
  assert.deepEqual([company.contactName, company.email, company.phone, company.billingEmail, company.notes], [null, null, null, null, null]);
  assert.equal((await db.query.clientChangeRequests.findFirst())!.proposedValue, null);
  assert.equal((await db.select().from(schema.clientContacts)).length, 0);
  const chef = (await db.query.chefs.findFirst())!;
  assert.deepEqual([chef.fullName, chef.email, chef.phone, chef.status], [OTHER.name, OTHER.email, OTHER.phone, chefBefore!.status]);
});

test("somebody who only filled in a form is forgotten by mail address", async () => {
  const [form] = await db
    .insert(schema.chefSubmissions)
    .values({ source: "jotform", externalId: "1", fullName: PERSON.name, email: PERSON.email.toUpperCase(), phone: PERSON.phone, rawPayload: { naam: PERSON.name } })
    .returning();
  await everywhereAsChef(OTHER, "ANDER");
  const { erase, status } = await askToForget({ email: PERSON.email });
  const before = await others();

  const result = await erase();
  assert.ok(result.ok && result.finished, JSON.stringify(result));
  assert.equal(await status(), "fulfilled");
  // Proof about somebody else is not rewritten.
  assert.deepEqual(Object.keys(await where(TRACE)).sort(), KEPT.filter((t) => /^(privacy_|consent_)/.test(t)));
  assert.deepEqual(await others(), before);
  assert.ok(await db.query.chefSubmissions.findFirst({ where: eq(schema.chefSubmissions.id, form!.id) }));
});

test("a file that will not go keeps the request open, and a second try finishes it", async () => {
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email });
  const paper = (n: number) => ({
    chefId: chef.id, type: "id_document" as const, filename: `Paspoort ${PERSON.name}.pdf`, r2Key: `chefs/${chef.id}/papier-${n}.pdf`,
  });
  await db.insert(schema.chefDocuments).values([paper(1), paper(2)]);
  const { actor, request, erase, status } = await askToForget({ email: PERSON.email });
  const storage = new Set([paper(1).r2Key, paper(2).r2Key, `chefs/${chef.id}/zonder-rij.pdf`, "chefs/iemand-anders/papier.pdf"]);
  const listObjectsFn = async (prefix: string) => [...storage].filter((k) => k.startsWith(prefix));

  const first = await erase({
    listObjectsFn,
    deleteObjectFn: async (key) => {
      if (key === paper(2).r2Key) throw new Error("storage is away");
      storage.delete(key);
    },
  });
  assert.ok(first.ok);
  assert.deepEqual([first.finished, first.failedDocuments, await status()], [false, 1, "in_progress"]);
  assert.deepEqual([...storage], [paper(2).r2Key, "chefs/iemand-anders/papier.pdf"]);
  // The person is gone already, and the address of the file is still known.
  assert.equal((await db.query.chefs.findFirst({ where: eq(chefs.id, chef.id) }))!.email, null);
  const left = await db.select().from(schema.chefDocuments);
  assert.deepEqual(left.map((d) => [d.r2Key, d.filename]), [[paper(2).r2Key, "Verwijderd op verzoek"]]);
  const told = await db.select().from(schema.notifications).where(eq(schema.notifications.userId, actor.id));
  assert.equal(told.length, 1);
  assert.match(told[0]!.body ?? "", /1 bestand/);

  const second = await erase({ listObjectsFn, deleteObjectFn: async (key) => void storage.delete(key) });
  assert.ok(second.ok && second.finished, JSON.stringify(second));
  assert.deepEqual([...storage], ["chefs/iemand-anders/papier.pdf"]);
  assert.deepEqual(await db.select().from(schema.chefDocuments), []);
  assert.equal(await status(), "fulfilled");
  const proof = await db.select().from(schema.privacyErasureTombstones);
  assert.deepEqual(proof.map((p) => [p.privacyRequestId, p.originalChefId]), [[request.id, chef.id]]);
  assert.equal((await erase()).ok, false, "a closed request does not run again");
});

test("what is saved about a chef at that same moment goes too, and a file that came in keeps the request open", async () => {
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email });
  const { erase, status } = await askToForget({ email: PERSON.email });
  const late = `chefs/${chef.id}/laat/paspoort.pdf`;
  const storage = new Set<string>();
  const args = { listObjectsFn: async (prefix: string) => [...storage].filter((k) => k.startsWith(prefix)), deleteObjectFn: async (key: string) => void storage.delete(key) };
  const first = await whileWaitingFor(
    "chefs",
    async (tx) => {
      await tx.insert(schema.dossierNotes).values({ chefId: chef.id, body: "Belde net nog" });
      await tx.insert(schema.chefDocuments).values({ chefId: chef.id, type: "id_document", filename: "Paspoort.pdf", r2Key: late });
      storage.add(late);
    },
    () => erase(args),
  );
  assert.ok(first.ok);
  assert.deepEqual([first.finished, first.failedDocuments, await status()], [false, 1, "in_progress"]);
  assert.equal(await db.$count(schema.dossierNotes), 0);
  assert.deepEqual((await db.select().from(schema.chefDocuments)).map((d) => d.r2Key), [late], "still known where the file is");

  const second = await erase(args);
  assert.ok(second.ok && second.finished);
  assert.deepEqual([[...storage], await db.$count(schema.chefDocuments), await status()], [[], 0, "fulfilled"]);
});

test("what is saved about a client at that same moment goes too", async () => {
  const client = await makeClient({ ...HOTEL, contactName: PERSON.name, email: PERSON.email });
  const { erase } = await askToForget({ email: PERSON.email });
  await whileWaitingFor(
    "clients",
    (tx) => tx.insert(schema.clientContacts).values({ clientId: client.id, role: "planning", name: PERSON.name, email: PERSON.email }),
    async () => assert.ok((await erase()).ok),
  );
  assert.equal(await db.$count(schema.clientContacts), 0);
});

test("what is saved for a login at that same moment goes too", async () => {
  const user = await makeUser({ kind: "chef", email: PERSON.email, name: PERSON.name });
  const { erase } = await askToForget({ userId: user.id });
  await whileWaitingFor(
    "users",
    (tx) => tx.insert(schema.notifications).values({ userId: String(user.id), type: "x", title: "Nieuwe dienst" }),
    async () => assert.ok((await erase()).ok),
  );
  assert.equal(await db.$count(schema.notifications), 0);
});

const forgetting: [string, string, string[]][] = [
  ["a chef: the reports that name the chefs go too", PERSON.email, ["clients", "business-kpi"]],
  ["a contact person: the reports of the assistant stay, they only name companies and chefs", HOTEL.email, ["chefs", "clients", "business-kpi"]],
];
for (const [who, email, left] of forgetting) {
  test(`forgetting ${who}`, async () => {
    await makeChef({ fullName: PERSON.name, email: PERSON.email });
    await makeClient(HOTEL);
    const report = (about: string) => `reports/${about}/2026-12-01-a.pdf`;
    const storage = new Set(["chefs", "clients", "business-kpi"].map(report));
    const { erase } = await askToForget({ email });
    const done = await erase({
      listObjectsFn: async (prefix) => [...storage].filter((k) => k.startsWith(prefix)),
      deleteObjectFn: async (key) => void storage.delete(key),
    });
    assert.ok(done.ok && done.finished);
    assert.deepEqual([...storage], left.map(report));
  });
}

test("erasure that stops halfway changes nothing in the database and can be done again", async () => {
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email, notes: "Werkt graag 's avonds" });
  const { erase, status } = await askToForget({ email: PERSON.email });
  await db.execute(sql`create function stop() returns trigger language plpgsql as $$ begin raise exception 'connection lost'; end $$`);
  await db.execute(sql`create trigger stop before insert on privacy_erasure_tombstones for each row execute function stop()`);
  try {
    const first = await erase();
    assert.ok(!first.ok);
    assert.match(first.error, /opnieuw/);
    assert.deepEqual([(await db.query.chefs.findFirst())!.fullName, await status()], [PERSON.name, "in_progress"]);
  } finally {
    await db.execute(sql`drop function stop() cascade`);
  }
  const second = await erase();
  assert.ok(second.ok && second.finished);
  assert.equal((await db.query.chefs.findFirst({ where: eq(chefs.id, chef.id) }))!.notes, null);
});

test("while files are left, nobody can close the request; an answer goes to the address of the requester", async () => {
  const user = await makeUser({ kind: "chef", name: PERSON.name, email: PERSON.email });
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email, userId: user.id });
  await db.insert(schema.chefDocuments).values({ chefId: chef.id, type: "cv", filename: "cv.pdf", r2Key: `chefs/${chef.id}/cv.pdf` });
  const { actor, request, erase, status } = await askToForget({ userId: user.id, email: PERSON.email });
  const result = await erase({ deleteObjectFn: async () => Promise.reject(new Error("storage is away")) });
  assert.ok(result.ok && !result.finished);

  const by = { requestId: request.id, actorId: actor.id };
  assert.equal((await decidePrivacyRequest({ ...by, outcome: "fulfilled" })).ok, false);
  assert.equal((await withdrawRequest(by)).ok, false);
  assert.deepEqual([await status(), mails.length], ["in_progress", 0]);

  const [access] = await db
    .insert(privacyRequests)
    .values({ ...request, id: crypto.randomUUID(), type: "access" })
    .returning();
  assert.equal((await decidePrivacyRequest({ requestId: access!.id, actorId: actor.id, outcome: "fulfilled" })).ok, true);
  assert.deepEqual(mails.map((m) => m.to), [[PERSON.email]]);
});

test("a name somebody else has too stays in the notes, and the office is told", async () => {
  await makeChef({ fullName: PERSON.name, email: PERSON.email, phone: PERSON.phone });
  const namesake = await makeChef({ fullName: PERSON.name.toUpperCase(), notes: `${PERSON.name} (${PERSON.email}) is een ander` });
  const { request, erase } = await askToForget({ email: PERSON.email });

  const { warnings } = await previewUserErasure(await resolveSubject(request));
  assert.ok(warnings.some((w) => w.includes(PERSON.name) && w.includes("iemand anders")), warnings.join("\n"));
  assert.ok((await erase()).ok);
  const after = (await db.query.chefs.findFirst({ where: eq(chefs.id, namesake.id) }))!;
  assert.deepEqual([after.fullName, after.notes], [namesake.fullName, `${PERSON.name} (***) is een ander`]);
});

test("the name of a company is not the name of its contact person", async () => {
  const user = await makeUser({ kind: "client", name: HOTEL.companyName, email: PERSON.email });
  const hotel = await makeClient({ companyName: HOTEL.companyName, contactName: null, email: PERSON.email, phone: PERSON.phone, userId: user.id });
  await makeShift({ clientId: hotel.id, notes: `Ingang ${HOTEL.companyName}, bel ${PERSON.phone} of ${PERSON.email}` });
  const { request, erase } = await askToForget({ userId: user.id });

  const { warnings } = await previewUserErasure(await resolveSubject(request));
  assert.ok(warnings.some((w) => w.includes(HOTEL.companyName) && w.includes("van een bedrijf")), warnings.join("\n"));
  assert.ok((await erase()).ok);
  assert.equal((await db.query.shifts.findFirst())!.notes, `Ingang ${HOTEL.companyName}, bel *** of ***`);
});

test("a name inside the longer name of somebody else does not damage that name", async () => {
  const family = await makeChef({ fullName: `Anne ${PERSON.name}-Bakker`, notes: `Anne ${PERSON.name}-Bakker rijdt mee met familie van Testdam` });
  await makeChef({ fullName: PERSON.name, email: PERSON.email, firstName: null, infix: "van", surname: "Testdam" });
  const { erase } = await askToForget({ email: PERSON.email });
  assert.ok((await erase()).ok);
  const after = (await db.query.chefs.findFirst({ where: eq(chefs.id, family.id) }))!;
  assert.deepEqual([after.fullName, after.notes], [family.fullName, family.notes]);
});

test("the form behind a profile goes too, with the older address on it", async () => {
  const old = { email: "vroeger@person.test.invalid", phone: "0699887766" };
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email });
  const hotel = await makeClient({ contactName: PERSON.name, email: PERSON.email });
  const sent = { source: "jotform", rawPayload: {} };
  await db.insert(schema.chefSubmissions).values({ ...sent, externalId: "1", fullName: PERSON.name, ...old, convertedToChefId: chef.id });
  await db.insert(schema.clientSubmissions).values([
    { ...sent, externalId: "2", clientId: hotel.id, contactName: PERSON.name, ...old },
    { ...sent, externalId: "3", clientId: hotel.id, contactName: OTHER.name, email: OTHER.email },
  ]);
  await db.insert(schema.emailMessages).values({ toEmail: old.email, template: "Welkom" });
  const { erase } = await askToForget({ email: PERSON.email });
  assert.ok((await erase()).ok);

  assert.deepEqual(await where(/vroeger@|99887766/), {});
  assert.deepEqual((await db.select().from(schema.clientSubmissions)).map((f) => f.contactName).sort(), [OTHER.name, null]);
});

test("the contact on the work floor of a shift is forgotten and found, whoever the client is", async () => {
  const [own, away] = [await makeClient({ contactName: PERSON.name, email: PERSON.email }), await makeClient()];
  const floor = (clientId: string, onsiteContactName: string, onsiteContactPhone: string | null) =>
    makeShift({ clientId, onsiteContactName, onsiteContactPhone, clientReference: `PO ${onsiteContactName}` });
  const mine = [
    await floor(own.id, "Sanne  van testdam", "06 11 11 11 11"),
    await floor(away.id, PERSON.name, "020 111 22 34"),
    await floor(away.id, "Sanne", "+31 6 1234 5678"),
  ];
  const theirs = [await floor(own.id, OTHER.name, OTHER.phone), await floor(away.id, "Kim Receptie", null)];
  const { request, erase } = await askToForget({ email: PERSON.email });
  await db.update(privacyRequests).set({ requesterPhone: PERSON.phone }).where(eq(privacyRequests.id, request.id));
  const subject = await resolveSubject({ ...request, requesterPhone: PERSON.phone });

  const { sections } = await collectUserData(subject);
  const shown = JSON.stringify(sections.shifts);
  for (const row of mine) assert.ok(shown.includes(row.onsiteContactPhone!), row.onsiteContactPhone!);
  assert.ok(shown.includes(`PO ${OTHER.name}`), "the order number of the own company");
  assert.ok(!shown.includes(`"${OTHER.name}"`) && !shown.includes(OTHER.phone) && !shown.includes("Kim Receptie"));

  assert.ok((await erase()).ok);
  const left = await db.select().from(schema.shifts);
  const contact = (id: string) => left.filter((s) => s.id === id).map((s) => [s.onsiteContactName, s.onsiteContactPhone])[0];
  for (const row of mine) assert.deepEqual(contact(row.id), [null, null]);
  assert.deepEqual(theirs.map((row) => contact(row.id)), [[OTHER.name, OTHER.phone], ["Kim Receptie", null]]);
});

test("a colleague at the general number of the company is somebody else in the export", async () => {
  const own = await makeClient({ contactName: PERSON.name, email: PERSON.email, phone: "+31 20 111 22 33" });
  await makeShift({ clientId: own.id, onsiteContactName: OTHER.name, onsiteContactPhone: "020 111 22 33" });
  await makeShift({ clientId: own.id, onsiteContactName: PERSON.name, onsiteContactPhone: "020 111 22 33" });
  const { request } = await askToForget({ email: PERSON.email });
  const { sections } = await collectUserData(await resolveSubject(request));
  const contacts = (sections.shifts as { onsiteContactName: string | null; onsiteContactPhone: string | null }[]).map((s) => [s.onsiteContactName, s.onsiteContactPhone]);
  assert.deepEqual(contacts, [[null, "020 111 22 33"], [PERSON.name, "020 111 22 33"]]);
});

test("where a client came from and their order numbers are in their export; our notes on the invoice are not", async () => {
  const mine = await everywhereAsClient(PERSON, "EIGEN");
  const { request, erase } = await askToForget({ userId: mine.users!.id });
  const all = JSON.stringify((await collectUserData(await resolveSubject(request))).sections);
  for (const part of ["clients.origin", "client_submissions.origin", "client_submissions.client_reference", "invoices.client_reference"]) {
    assert.ok(all.includes(`EIGEN:${part}`), `${part} is missing`);
  }
  for (const internal of ["invoices.dispute_reason", "invoice_payments.note", "chef_invoices.", "placements."]) {
    assert.ok(!all.includes(`EIGEN:${internal}`), `${internal} is in the export`);
  }
  assert.ok((await erase()).ok);
  assert.equal((await db.query.clients.findFirst())!.origin, null);
});

test("what a zzp chef was paid for stays with the invoice, and a credit line is found with the line it takes back", async () => {
  const user = await makeUser({ kind: "chef", name: PERSON.name, email: PERSON.email });
  const job = await makeWorkedJob();
  await db.update(chefs).set({ fullName: PERSON.name, email: PERSON.email, userId: user.id }).where(eq(chefs.id, job.chef.id));
  const [correction] = await db
    .insert(schema.shiftHourCorrections)
    .values({ originalShiftHoursId: job.hours.id, correctionType: "time_change", reason: "Later klaar", newWorkedMinutes: 495, newClientRateCents: 4567 })
    .returning();
  const claim = { chefId: job.chef.id, category: "ov" as const, amountCents: 900, status: "rejected" as const };
  const [paid, byHand] = await db.insert(schema.chefExpenseClaims).values([claim, { ...claim, settledOutsideAt: new Date("2026-11-02T12:00:00Z") }, claim]).returning();
  const bill = { chefId: job.chef.id, amountCents: 1, status: "rejected" as const };
  const [withWork] = await db.insert(schema.chefInvoices).values([bill, bill]).returning();
  await db.insert(schema.chefInvoiceItems).values({ chefInvoiceId: withWork!.id, expenseClaimId: paid!.id, amountCents: 900 });
  const day = new Date("2026-11-01");
  const [invoice] = await db
    .insert(schema.invoices)
    .values({ number: "2026-0001", clientId: job.client.id, billToName: "Hotel", periodStart: day, periodEnd: day, issueDate: day, dueDate: day, seller: { ...SELLER, accountName: PERSON.name } })
    .returning();
  const line = { invoiceId: invoice!.id, chefName: PERSON.name, amountCents: 1, description: `Correctie ${PERSON.name}`, kind: "other" as const };
  const [billed] = await db.insert(schema.invoiceLines).values({ ...line, correctionId: correction!.id, workedMinutes: 15 }).returning();
  await db.insert(schema.invoiceLines).values({ ...line, correctionId: correction!.id, creditsLineId: billed!.id, workedMinutes: -15 });
  const [batch] = await db.insert(schema.payrollBatches).values({ periodStart: day, periodEnd: day }).returning();
  await db.insert(schema.payrollBatchLines).values({ batchId: batch!.id, correctionId: correction!.id, amountCents: 700, clientAmountCents: 1125 });

  const { request, erase } = await askToForget({ userId: user.id });
  const data = await collectUserData(await resolveSubject(request));
  const show = (key: string) => data.sections[key] as Record<string, unknown>[];
  assert.deepEqual(show("invoiceLines").map((l) => l.workedMinutes).sort(), [-15, 15]);
  assert.deepEqual(show("payrollBatchLines").map((l) => l.amountCents), [700]);
  assert.deepEqual(show("shiftHourCorrections").map((c) => c.newWorkedMinutes), [495]);
  assert.deepEqual(show("chefInvoiceItems").map((i) => i.amountCents), [900]);
  assert.ok(!JSON.stringify(data.sections).includes("4567"), "what the client pays is not theirs to see");

  assert.ok((await erase()).ok);
  assert.deepEqual((await db.select().from(schema.chefExpenseClaims)).map((c) => c.id).sort(), [paid!.id, byHand!.id].sort());
  assert.deepEqual((await db.select().from(schema.chefInvoices)).map((c) => c.id), [withWork!.id]);
  assert.deepEqual((await db.select().from(schema.invoiceLines)).map((l) => l.chefName), [PERSON.name, PERSON.name]);
  // Our own details on an invoice do not change, also when the name of our account is the same.
  assert.equal((await db.query.invoices.findFirst())!.seller!.accountName, PERSON.name);
});

test("the search index of the assistant forgets the person too", async () => {
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email });
  const hotel = await makeClient();
  // Made by hand on the servers; the columns erasure looks at.
  await db.execute(sql`create table ai_embeddings (source_pk text, tenant_scope text, chunk_text text)`);
  try {
    await db.execute(sql`insert into ai_embeddings values
      (${chef.id}, ${`chefId:${chef.id}`}, 'profiel'),
      (${hotel.id}, ${`clientId:${hotel.id}`}, ${mentioning("Vaste chef")}),
      (${hotel.id}, ${`clientId:${hotel.id}`}, 'Ingang aan de achterkant')`);
    const { erase } = await askToForget({ email: PERSON.email });
    assert.ok((await erase()).ok);
    const { rows } = await db.execute(sql`select chunk_text from ai_embeddings`);
    assert.deepEqual(rows, [{ chunk_text: "Ingang aan de achterkant" }]);
  } finally {
    await db.execute(sql`drop table ai_embeddings`);
  }
});

test("what a chef, client or shift keeps to be found by meaning goes too, and stays for others", async () => {
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email, notes: "Werkt graag vroeg" });
  await makeChef({ ...OTHER, fullName: OTHER.name, notes: "Rijdt zelf" });
  await makeChef({ fullName: "Mila Collega", notes: mentioning("Werkt graag samen") });
  const hotel = await makeClient({ companyName: "Hotel Een", notes: mentioning("Vaste chef") });
  const contact = await makeClient({ companyName: "Hotel Twee", contactName: PERSON.name, email: PERSON.email });
  await makeShift({ clientId: hotel.id, notes: "Ingang aan de achterkant" });
  await makeShift({ clientId: hotel.id, notes: mentioning("Niet met") });
  await makeShift({ clientId: contact.id, notes: "Zelf messen meenemen" });
  // Made by hand on the servers, where the vector has its own type.
  const made = ["chefs", "clients", "shifts"].map((t) => sql.identifier(t));
  for (const t of made) await db.execute(sql`alter table ${t} add embedding bytea, add embedded_text_hash text, add embedded_at timestamptz`);
  try {
    for (const t of made) await db.execute(sql`update ${t} set embedding = '\\x01', embedded_text_hash = 'h', embedded_at = now()`);
    const { erase } = await askToForget({ email: PERSON.email });
    assert.ok((await erase()).ok);
    const { rows } = await db.execute(sql`
      select full_name as of, num_nonnulls(embedding, embedded_text_hash, embedded_at) as n from chefs where id <> ${chef.id}
      union all select company_name, num_nonnulls(embedding, embedded_text_hash, embedded_at) from clients
      union all select notes, num_nonnulls(embedding, embedded_text_hash, embedded_at) from shifts
      union all select 'the person', num_nonnulls(embedding, embedded_text_hash, embedded_at) from chefs where id = ${chef.id}`);
    assert.deepEqual(rows.filter((r) => Number(r.n) > 0), [
      { of: OTHER.name, n: 3 },
      { of: "Ingang aan de achterkant", n: 3 },
    ]);
    assert.equal(rows.length, 8);
  } finally {
    for (const t of made) await db.execute(sql`alter table ${t} drop embedding, drop embedded_text_hash, drop embedded_at`);
  }
});

test("chats with the assistant go as a whole, also the ones the office had about somebody", async () => {
  const [boss, planner, chefUser] = await Promise.all([1, 2, 3].map(() => makeUser()));
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email, userId: chefUser!.id });
  const hotel = await makeClient({ contactName: "Kim Receptie", email: HOTEL.email });
  const shift = await makeShift({ clientId: hotel.id });
  await db.insert(schema.aiPromptSnapshots).values({ id: "h", frozen: "{}" });
  /** A chat with one question and one approved action. */
  const chat = async (userId: string, surface: "owner" | "planner" | "chef", text: string, about: { kind: "chef" | "client" | "shift"; subjectId: string }[] = []) => {
    const [{ id: threadId } = { id: "" }] = await db
      .insert(schema.aiThreads)
      .values({ userId, surface, provider: "fake", snapshotId: "h", status: "archived" })
      .returning();
    await db.insert(schema.aiThreadMessages).values({ threadId, seq: 0, role: "user", content: JSON.stringify([{ type: "text", text }]), display: { text } });
    if (about.length) await db.insert(schema.aiThreadSubjects).values(about.map((a) => ({ threadId, ...a })));
    await db.insert(schema.aiActions).values({
      threadId, userId, assistantSeq: 1, position: 0, toolUseId: "c", tool: "email.send", risk: "outbound", status: "done",
      input: { text }, preview: { title: text }, result: { content: text }, fingerprint: "f", startedAt: new Date(),
    });
  };
  await chat(boss!.id, "owner", "Hoeveel verdient hij?", [{ kind: "chef", subjectId: chef.id }]);
  await chat(boss!.id, "owner", "Wat zei de klant?", [{ kind: "client", subjectId: hotel.id }]);
  await chat(boss!.id, "owner", `Bel Sanne\nvan Testdam`);
  await chat(boss!.id, "owner", "Hoe laat begint de dienst?", [{ kind: "shift", subjectId: shift.id }]);
  await chat(planner!.id, "planner", "Hoeveel uren staan open?");
  await chat(chefUser!.id, "chef", "Wanneer werk ik?");
  const left = async () => ({
    chats: (await db.select().from(schema.aiThreadMessages)).map((m) => (m.display as { text: string }).text).sort(),
    threads: (await db.select().from(schema.aiThreads)).length,
    subjects: (await db.select().from(schema.aiThreadSubjects)).length,
    actions: (await db.select().from(schema.aiActions)).map((a) => [a.userId !== null, a.tool, a.status, a.startedAt !== null].join()),
    emptied: (await db.select().from(schema.aiActions)).filter((a) => a.input === null && a.preview === null && a.result === null && a.fingerprint === null).length,
  });
  const kept = Array.from({ length: 6 }, () => "true,email.send,done,true");
  const { actor, request, erase } = await askToForget({ email: PERSON.email });
  const eraseToo = async (who: { userId: string | null; requesterEmail: string | null }) => {
    const requestId = crypto.randomUUID();
    await db.insert(privacyRequests).values({ ...request, ...who, id: requestId });
    return eraseUserData({ requestId, actorId: actor.id, reason: "Verzoek van de aanvrager" });
  };

  assert.ok((await erase()).ok);
  assert.deepEqual(await left(), {
    chats: ["Hoe laat begint de dienst?", "Hoeveel uren staan open?", "Wat zei de klant?"], threads: 3, subjects: 2, actions: kept, emptied: 3,
  });
  assert.ok((await eraseToo({ userId: null, requesterEmail: HOTEL.email })).ok);
  assert.deepEqual(await left(), { chats: ["Hoe laat begint de dienst?", "Hoeveel uren staan open?"], threads: 2, subjects: 1, actions: kept, emptied: 4 });
  assert.ok((await eraseToo({ userId: planner!.id, requesterEmail: null })).ok);
  assert.deepEqual(await left(), { chats: ["Hoe laat begint de dienst?"], threads: 1, subjects: 1, actions: kept, emptied: 5 });
});

type Fact = typeof schema.aiFacts.$inferInsert;
const fact = (statement: string, more: Partial<Fact> = {}): Fact => ({
  kind: "fact", status: "active", statement, statementNorm: statement.toLowerCase(), source: "office", decidedAt: new Date(), ...more,
});

test("notes and facts of the office go, also where they only name the person; a rule about another chef keeps working", async () => {
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email, phone: PERSON.phone });
  const [other, client, planner] = [await makeChef({ fullName: OTHER.name }), await makeClient(), await makeUser()];
  await db.insert(schema.dossierNotes).values([
    { chefId: chef.id, body: "Belde af voor vrijdag" },
    { clientId: client.id, body: mentioning("Wil deze chef niet") },
    { chefId: other.id, body: "Rijdt zelf", authorName: PERSON.name },
  ]);
  const rule = { kind: "rule", effect: "block", clientId: client.id } as const;
  await db.insert(schema.aiFacts).values([
    fact("Niet meer daarheen", { ...rule, chefId: chef.id }),
    fact("Werkt niet op zondag", { chefId: chef.id }),
    fact(mentioning("Had ruzie"), { chefId: other.id }),
    fact(mentioning("Bel eerst"), { kind: "preference", personalTo: planner.id }),
    fact(mentioning("Niet samen"), { ...rule, chefId: other.id }),
    fact("Wil korte mails", { kind: "preference", personalTo: planner.id }),
  ]);
  await db.insert(schema.officeReminders).values({ userId: planner.id, body: mentioning("Contract nakijken") });
  const { request, erase } = await askToForget({ email: PERSON.email });

  // Before that: the person gets to see that there is something and from when, not what.
  const { sections, redactionsApplied } = await collectUserData(await resolveSubject(request));
  const columns = (rows: unknown) => (rows as Record<string, unknown>[]).map((row) => Object.keys(row).sort().join());
  assert.deepEqual(columns(sections.dossierNotes), ["createdAt,notedOn,source"]);
  assert.deepEqual((sections.aiFacts as { kind: string; statement: unknown }[]).map((f) => [f.kind, f.statement]), [["rule", null], ["fact", null]]);
  assert.equal(sections.officeReminders, undefined);
  assert.doesNotMatch(JSON.stringify(sections), /Belde af|zondag|ruzie/);
  assert.ok(redactionsApplied.some((line) => /Interne notities/.test(line)));

  const result = await erase();
  assert.ok(result.ok && result.finished, JSON.stringify(result));
  assert.deepEqual((await db.select().from(schema.dossierNotes)).map((n) => [n.body, n.authorName]), [["Rijdt zelf", "***"]]);
  const left = await db.select().from(schema.aiFacts).orderBy(schema.aiFacts.kind);
  assert.deepEqual(left.map((f) => [f.kind, f.status, f.effect, f.statement]), [
    ["preference", "active", null, "Wil korte mails"],
    ["rule", "active", "block", "Verwijderd op verzoek"],
  ]);
  assert.equal((await db.select().from(schema.officeReminders))[0]!.body, "Contract nakijken. *** (***, ***) belde");
  assert.deepEqual(await where(TRACE, notAbout([])), {});
});

test("what somebody at the office asked to remember is theirs: in their export with the words, and gone with them", async () => {
  const [planner, colleague, chef] = [await makeUser({ email: PERSON.email }), await makeUser(), await makeChef()];
  await db.insert(schema.aiFacts).values([
    fact("Wil korte mails", { kind: "preference", personalTo: planner.id }),
    fact("Werkt niet op zondag", { chefId: chef.id, saidBy: planner.id }),
    fact("Van een collega", { kind: "preference", personalTo: colleague.id }),
  ]);
  await db.insert(schema.officeReminders).values([{ userId: planner.id, body: "Contract nakijken" }, { userId: colleague.id, body: "Van een collega" }]);
  const { request, erase } = await askToForget({ userId: planner.id });
  const { sections } = await collectUserData(await resolveSubject(request));
  assert.deepEqual((sections.aiFacts as { statement: string }[]).map((f) => f.statement), ["Wil korte mails"]);
  assert.deepEqual((sections.officeReminders as { body: string }[]).map((r) => r.body), ["Contract nakijken"]);
  assert.ok((await erase()).ok);
  assert.deepEqual((await db.select().from(schema.aiFacts)).map((f) => f.statement).sort(), ["Van een collega", "Werkt niet op zondag"]);
  assert.deepEqual((await db.select().from(schema.officeReminders)).map((r) => r.body), ["Van een collega"]);
});

test("an undo about a client goes with the contact person, also when it only holds the id of the client", async () => {
  const [client, other, planner] = [await makeClient({ contactName: PERSON.name, email: PERSON.email }), await makeClient(), await makeUser()];
  await db.insert(schema.aiActions).values(
    [client, other].map(({ id }, position) => ({
      userId: planner.id, assistantSeq: 1, position, toolUseId: "x", tool: "clients.update", risk: "self" as const, status: "done" as const,
      undo: [{ kind: "client_contact", data: { clientId: id, phone: "0207654321" }, label: "Telefoonnummer" }], undoUntil: new Date("2099-01-01"),
    })),
  );
  const { erase } = await askToForget({ email: PERSON.email });
  assert.ok((await erase()).ok);
  const actions = await db.select().from(schema.aiActions).orderBy(schema.aiActions.position);
  assert.deepEqual(actions.map((a) => a.undo === null), [true, false]);
});

test("the lines of an erased colleague go from the old lists too, and those of others stay in their order", async () => {
  const [planner, colleague] = [await makeUser({ email: PERSON.email }), await makeUser()];
  const line = (n: number, userId: string) => ({ id: `${n}`, userId, text: `Regel ${n}`, body: `Regel ${n}` });
  const items = [line(1, colleague.id), line(2, planner.id), line(3, colleague.id)];
  await db.insert(schema.businessSettings).values([
    { key: "owner_memory", value: { items } },
    { key: "owner_reminders", value: { items } },
    { key: `owner_memory:${planner.id}`, value: { items: [line(4, planner.id)] } },
    { key: "money_assumptions", value: { items } },
  ]);
  const { erase } = await askToForget({ userId: planner.id });
  assert.ok((await erase()).ok);
  const left = await db.select().from(schema.businessSettings).orderBy(schema.businessSettings.key);
  const others = { items: [items[0], items[2]] };
  assert.deepEqual(left.map((r) => [r.key, r.value]), [["money_assumptions", { items }], ["owner_memory", others], ["owner_reminders", others]]);
});

test("nothing can put a forgotten person back: no undo of the assistant, no refusal under a concept", async () => {
  const chef = await makeChef({ fullName: PERSON.name, email: PERSON.email, phone: PERSON.phone });
  const [other, client, planner] = [await makeChef({ fullName: OTHER.name }), await makeClient(), await makeUser()];
  const done = (toolUseId: string, data: unknown) => ({
    userId: planner.id, assistantSeq: 1, position: 0, toolUseId, tool: "chefs.update", risk: "self" as const, status: "done" as const,
    undo: [{ kind: "chef_contact", data, label: "Telefoonnummer" }], undoUntil: new Date("2099-01-01"),
  });
  const shift = await makeShift({ clientId: client.id });
  const [placement] = await db
    .insert(schema.placements)
    .values({ shiftId: shift.id, chefId: chef.id, status: "draft", beforeDraft: { status: "rejected", notes: "Wil niet meer", respondedAt: "2026-10-01T08:00:00Z" } })
    .returning();
  // Chats of a colleague that are gone already: only the undo still says whom they were about.
  await db.insert(schema.aiActions).values([
    done("by id", { chefId: chef.id, phone: "0612000000" }),
    done("by name", { note: mentioning("Belde") }),
    done("by shift", { placementId: placement!.id, notes: "Wil niet meer" }),
    done("client", { clientId: client.id, phone: "0201112233" }),
    done("other", { chefId: other.id, phone: OTHER.phone }),
  ]);
  const { erase } = await askToForget({ email: PERSON.email });
  assert.ok((await erase()).ok);
  const actions = await db.select().from(schema.aiActions).orderBy(schema.aiActions.toolUseId);
  assert.deepEqual(
    actions.map((a) => [a.toolUseId, a.undo === null, a.status]),
    [["by id", true, "done"], ["by name", true, "done"], ["by shift", true, "done"], ["client", false, "done"], ["other", false, "done"]],
  );
  assert.deepEqual((await db.select().from(schema.placements)).map((p) => [p.status, p.beforeDraft]), [["draft", null]]);
});

test("the export comes from the same list and holds nothing about somebody else", async () => {
  const mine = await everywhereAsChef(PERSON, "EIGEN");
  await everywhereAsChef(OTHER, "ANDER");
  await db.update(chefs).set({ bsnEncrypted: await encryptPii("123456782") }).where(eq(chefs.id, String(mine.chefs!.id)));
  const { request } = await askToForget({ userId: mine.users!.id });

  const data = await collectUserData(await resolveSubject(request));
  const files = await buildExportFiles(data, { handlerName: "Kantoor", presign: async (key) => `https://files.test.invalid/${key}` });
  const all = Object.values(files).join("\n");

  for (const part of [
    "shift_hours.chef_notes", "chefs.bio", "placement_comments.body", "notifications.body", "ai_conversations.messages",
    "ai_thread_messages.display", "ai_actions.preview",
    "inbound_messages.body_preview", "chef_field_values.field_key", "consent_log.ip", "chef_invoices.decision_note",
    "chef_submissions.notes", "betaalbatch_regels.omschrijving",
    "chefs.origin", "chef_submissions.origin", "placements.changed_from",
  ]) assert.ok(all.includes(`EIGEN:${part}`), `${part} is missing`);
  assert.ok(all.includes("123456782"), "the own BSN is readable");
  assert.equal(data.documents.length, 3, "the paper, the own invoice and the receipt");

  for (const internal of [
    "chefs.notes", "chefs.intel", "chefs.owner_tags", "shift_hours.admin_notes", "shift_hours.client_notes", "placements.notes",
    "match_intel", "ratings", "escalations", "audit_log", "error_log", "webhooks_received", "integration_outbox", "users.",
    "agenda_events.notes", "contact_logs.note", "auth_", "clients.",
    "ai_thread_messages.content", "ai_actions.input", "ai_actions.result", "ai_actions.fingerprint",
    "chef_invoices.approval_reason", "invoices.", "invoice_payments.", "placements.terms_version",
  ]) assert.ok(!all.includes(`EIGEN:${internal}`), `${internal} is in the export`);
  assert.doesNotMatch(all, /ANDER|Piet Anders|piet@other|Kim Receptie|kim@hotel/);
});

test("the screen says it in words, and offers another try when files are left", async () => {
  const mine = await everywhereAsChef(PERSON, "EIGEN");
  const { request, erase } = await askToForget({ userId: mine.users!.id });
  const show = async () =>
    renderToStaticMarkup(await PrivacyRequestPage({ params: Promise.resolve({ id: request.id }), searchParams: Promise.resolve({}) }));

  const before = await show();
  assert.match(before, /Gewerkte uren \(1\)/);
  assert.match(before, new RegExp(`VERWIJDER ${PERSON.name}`));
  assert.doesNotMatch(before, /shift_hours|chef_documents|in_progress/);

  const result = await erase({ deleteObjectFn: async () => Promise.reject(new Error("storage is away")) });
  assert.ok(result.ok && !result.finished);
  const after = await show();
  assert.match(after, /nog niet alle bestanden/);
  assert.match(after, /Opnieuw proberen/);
  assert.doesNotMatch(after, /VERWIJDER |Beslissing vastleggen/);
});
