/** The office looks at the papers of a chef: what counts, who approves or refuses, and what a chef can take away. */
import "./_storage";

import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import ChefDocumentsPage from "@/app/(chef)/chef/documenten/page";
import ChefProfilePage from "@/app/(chef)/chef/profile/page";
import ChefProfileCompleetPage from "@/app/(chef)/chef/profile/compleet/page";
import { chefOnboardingStatus, sweepChefOnboarding } from "@/lib/ai/read-model/onboarding";
import { chefDocumentsForAi, expiringDocumentsForAi } from "@/lib/ai/read-model/oversight";
import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, chefs, notifications, profileDataRequests } from "@/lib/db/schema";
import {
  countArrivedFiles,
  deleteOwnChefDocument,
  listChefDocuments,
  reopenChefDocument,
  replacedByNewer,
  requestChefDocumentUpload,
  reviewChefDocument,
  type DocumentVerdict,
} from "@/lib/domain/chef-documents";
import { assertChefDeployable } from "@/lib/domain/chef-deployability-gate";
import { createProfileDataRequest } from "@/lib/domain/profile-data-requests";
import { addDaysToKey, amsterdamDayKey, formatDutchDay, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { getR2 } from "@/lib/r2";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";

useDatabase();
const flags = env as Record<string, unknown>;
afterEach(() => {
  flags.DOCUMENT_REVIEW_REQUIRED = flags.DOCUMENT_CHEF_MESSAGES_ENABLED = undefined;
  cookieJar.clear();
});

const day = (n: number) => addDaysToKey(amsterdamDayKey(new Date()), n);
const inWords = (key: string) => formatDutchDay(key, { dateStyle: "long" });
const ID = ["id_document", "id_copy_front", "id_copy_back"] as const;

/** Everything there but the papers. */
const COMPLETE = {
  firstName: "Chef", surname: "Een", dateOfBirth: "1990-01-01", bsnEncrypted: "x", ibanEncrypted: "x",
  bankAccountHolderName: "Chef Een", idType: "passport", idNumberEncrypted: "x", street: "Straat", houseNumber: "1",
  postcode: "1011 AB", applyingAs: "chef", employmentType: "payroll", onboardingStatus: "submitted",
} as const;

type Doc = Partial<typeof chefDocuments.$inferInsert> & { chefId: string };
async function makeDocument(v: Doc) {
  const [row] = await db
    .insert(chefDocuments)
    .values({ type: "id_document", filename: "bsn-123456782.pdf", r2Key: crypto.randomUUID(), ...v })
    .returning();
  return row!;
}
const stored = async (id: string) => (await db.select().from(chefDocuments).where(eq(chefDocuments.id, id)))[0]!;
const chefRow = async (id: string) => (await db.select().from(chefs).where(eq(chefs.id, id)))[0]!;

/** The storage has every file, none, or a fault. */
function storage(t: TestContext, answer: "there" | "nothing" | "fault" = "there") {
  t.mock.method(getR2()!.client, "send", async () => {
    if (answer === "there") return {};
    throw Object.assign(new Error("storage"), { $metadata: { httpStatusCode: answer === "nothing" ? 404 : 500 } });
  });
}

const office = async (chefId: string, query: Record<string, string> = {}) =>
  ChefPage({ params: Promise.resolve({ id: chefId }), searchParams: Promise.resolve(query) });

/** Fill in one of the forms next to a document: the sentence it answers with, or where it goes. */
async function judge(chefId: string, prop: "approveDocument" | "refuseDocument" | "reopenDocument", fields: Record<string, string>) {
  const action = actionOf(await office(chefId), { prop }) as unknown as (was: null, form: FormData) => Promise<string>;
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return action(null, form).catch((e) => redirectOf(Promise.reject(e)));
}

test("an approved passport ends 'ID-kopie' and 'ID-vervaldatum', and the chef can be planned", async (t) => {
  storage(t);
  const owner = await signIn({ role: "owner", user: { name: "Kantoor Een" } });
  const chef = await makeChef(COMPLETE);
  const passport = await makeDocument({ chefId: chef.id });
  assert.deepEqual((await assertChefDeployable(chef.id)).blockers, ["Ontbreekt: ID-vervaldatum", "Ontbreekt: ID-kopie"]);
  const before = words(await show(await office(chef.id)));
  assert.match(before, /ID-bewijs [^✗]*Te controleren/);
  assert.match(before, /Er staat een ID-bewijs klaar om te beoordelen/);

  const until = day(400);
  assert.equal(
    await judge(chef.id, "approveDocument", { documentId: passport.id, validUntil: until }),
    `/admin/business/chefs/${chef.id}?ok=document_approved`,
  );
  assert.deepEqual(await assertChefDeployable(chef.id), { deployable: true, blockers: [] });
  assert.deepEqual(await chefOnboardingStatus(chef.id).then((s) => [s!.ready, s!.missing]), [true, []]);
  assert.deepEqual(await sweepChefOnboarding(), []);

  const now = await stored(passport.id);
  assert.deepEqual([now.status, now.verifiedBy, amsterdamDayKey(now.expiresAt!)], ["verified", owner.id, until]);
  assert.equal((await chefRow(chef.id)).idExpiresAt, until);
  const page = words(await show(await office(chef.id, { ok: "document_approved" })));
  assert.ok(page.includes(`Goedgekeurd door Kantoor Een, geldig tot en met ${inWords(until)}`), page.slice(-3000));
  assert.match(page, /Document goedgekeurd\./);
  assert.doesNotMatch(page, /✗ ID-kopie/);
});

test("front and back from the office count at once, and only after a look when the switch is on", async () => {
  const chef = await makeChef({ ...COMPLETE, idExpiresAt: day(400) });
  await makeDocument({ chefId: chef.id, type: "id_copy_front" });
  assert.deepEqual((await assertChefDeployable(chef.id)).blockers, ["Ontbreekt: ID-kopie"]);
  await makeDocument({ chefId: chef.id, type: "id_copy_back" });
  assert.equal((await assertChefDeployable(chef.id)).deployable, true);

  flags.DOCUMENT_REVIEW_REQUIRED = "true";
  assert.deepEqual((await assertChefDeployable(chef.id)).blockers, ["Ontbreekt: ID-kopie"]);
  assert.deepEqual((await sweepChefOnboarding()).map((s) => [s.missing, s.idWithOffice]), [[["ID-kopie"], true]]);
});

test("gate, nightly list, status, office page and the page of the chef say the same about every copy", async () => {
  await signIn({ role: "owner" });
  const cases: [what: string, docs: Partial<Doc>[], counts: boolean, checkedOnly: boolean][] = [
    ["front and back", [{ type: "id_copy_front" }, { type: "id_copy_back" }], true, false],
    ["a refused back", [{ type: "id_copy_front" }, { type: "id_copy_back", status: "rejected" }], false, false],
    ["both approved", [{ type: "id_copy_front", status: "verified" }, { type: "id_copy_back", status: "verified" }], true, true],
    ["an approved passport", [{ status: "verified" }], true, true],
    ["one that ran out yesterday", [{ status: "verified", expiresAt: parseDutchDateTime(day(-1), "12:00") }], false, false],
    ["one on its last day", [{ status: "verified", expiresAt: parseDutchDateTime(day(0), "12:00") }], true, true],
    ["a deleted one", [{ status: "verified", deletedAt: new Date() }], false, false],
  ];
  for (const [what, docs, open, strict] of cases) {
    const chef = await makeChef({ ...COMPLETE, idExpiresAt: day(400) });
    for (const doc of docs) await makeDocument({ chefId: chef.id, ...doc });
    for (const [onlyChecked, counts] of [[false, open], [true, strict]] as const) {
      flags.DOCUMENT_REVIEW_REQUIRED = onlyChecked ? "true" : undefined;
      const missing = counts ? [] : ["ID-kopie"];
      const name = `${what}, only checked: ${onlyChecked}`;
      assert.deepEqual((await assertChefDeployable(chef.id)).blockers, missing.map((m) => `Ontbreekt: ${m}`), name);
      assert.deepEqual((await chefOnboardingStatus(chef.id))!.missing, missing, name);
      assert.deepEqual((await sweepChefOnboarding()).find((s) => s.chefId === chef.id)?.missing ?? [], missing, name);
      assert.ok(words(await show(await office(chef.id))).includes(counts ? "✓ ID-kopie" : "✗ ID-kopie"), name);
    }
    await db.update(chefs).set({ status: "inactive" }).where(eq(chefs.id, chef.id));
  }
});

test("a document is not approved without the right date, and nothing changes", async (t) => {
  storage(t);
  const { id: actorUserId } = await makeUser();
  const chef = await makeChef();
  const passport = await makeDocument({ chefId: chef.id });
  const paper = await makeDocument({ chefId: chef.id, type: "certificate" });
  const approve = (documentId: string, validUntil: string | null, chefId = chef.id) =>
    reviewChefDocument({ chefId, documentId, actorUserId, verdict: { ok: true, validUntil } });

  for (const [validUntil, why] of [
    ["", /Vul in tot wanneer dit identiteitsbewijs geldig is/],
    [null, /Vul in tot wanneer dit identiteitsbewijs geldig is/],
    ["31-03-2030", /geldige datum/],
    ["2030-02-30", /geldige datum/],
    // What a date field gives for somebody who types 27.
    ["0027-03-31", /jaar in vier cijfers/],
    [day(-1), /al verlopen\. Keur het af/],
  ] as const) {
    const answer = await approve(passport.id, validUntil);
    assert.ok(!answer.ok);
    assert.match(answer.error, why);
  }
  const unsaid = await approve(paper.id, "");
  assert.match(unsaid.ok ? "" : unsaid.error, /vink 'Geen einddatum' aan/);
  const other = await makeChef();
  assert.deepEqual(await approve(passport.id, day(10), other.id), { ok: false, error: "Dit document bestaat niet (meer)." });
  assert.equal((await stored(passport.id)).status, "uploaded");
  assert.equal(await db.$count(auditLog), 0);

  assert.deepEqual(await approve(paper.id, null), { ok: true });
  assert.equal((await stored(paper.id)).expiresAt, null);
  assert.equal((await chefRow(chef.id)).idExpiresAt, null, "a certificate says nothing about the ID");
  assert.deepEqual(await approve(passport.id, day(0)), { ok: true }, "today is still valid");
});

test("a date and 'no last day' at once is no answer", async (t) => {
  storage(t);
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const paper = await makeDocument({ chefId: chef.id, type: "certificate" });
  assert.match(await judge(chef.id, "approveDocument", { documentId: paper.id, validUntil: day(90), noEnd: "on" }), /niet allebei/);
  assert.equal((await stored(paper.id)).status, "uploaded");
  assert.match(await judge(chef.id, "approveDocument", { documentId: paper.id, validUntil: "", noEnd: "on" }), /ok=document_approved/);
  assert.match(words(await show(await office(chef.id))), /Goedgekeurd[^✗]*geen einddatum/);
});

test("a file that never arrived cannot be approved, and a storage that is down is not called a missing file", async (t) => {
  const { id: actorUserId } = await makeUser();
  const chef = await makeChef();
  const doc = await makeDocument({ chefId: chef.id });
  const approve = () =>
    reviewChefDocument({ chefId: chef.id, documentId: doc.id, actorUserId, verdict: { ok: true, validUntil: day(10) } });
  storage(t, "nothing");
  assert.deepEqual(await approve(), { ok: false, error: "Dit bestand is nooit aangekomen. Vraag het opnieuw." });
  storage(t, "fault");
  const down = await approve();
  assert.match(down.ok ? "" : down.error, /storing/);
  assert.equal((await stored(doc.id)).status, "uploaded");
});

test("the date of an older ID never pulls back the one of a newer ID", async (t) => {
  storage(t);
  const { id: actorUserId } = await makeUser();
  const chef = await makeChef();
  const until = async (type: (typeof ID)[number], date: string) => {
    const doc = await makeDocument({ chefId: chef.id, type });
    assert.ok((await reviewChefDocument({ chefId: chef.id, documentId: doc.id, actorUserId, verdict: { ok: true, validUntil: date } })).ok);
    return doc;
  };
  const wrong = await until("id_document", day(900));
  assert.equal((await chefRow(chef.id)).idExpiresAt, day(900));
  await until("id_copy_front", day(20));
  assert.equal((await chefRow(chef.id)).idExpiresAt, day(900));

  // A typing mistake: back to open, and once more with the right date.
  await reopenChefDocument({ chefId: chef.id, documentId: wrong.id, actorUserId });
  assert.equal((await chefRow(chef.id)).idExpiresAt, day(900), "the date stays until somebody judges again");
  assert.ok((await reviewChefDocument({ chefId: chef.id, documentId: wrong.id, actorUserId, verdict: { ok: true, validUntil: day(90) } })).ok);
  assert.equal((await chefRow(chef.id)).idExpiresAt, day(90));
});

test("the list of papers that run out leaves out an ID that a newer one replaced", async (t) => {
  storage(t);
  const { id: actorUserId } = await makeUser();
  const chef = await makeChef();
  const ranOut = { chefId: chef.id, status: "expired", expiresAt: parseDutchDateTime(day(-3), "12:00") } as const;
  await makeDocument(ranOut);
  await makeDocument({ ...ranOut, type: "certificate" });
  await db.update(chefs).set({ idExpiresAt: day(-3) }).where(eq(chefs.id, chef.id));
  const kinds = async () => (await expiringDocumentsForAi({ days: 30, limit: 10 })).rows.map((d) => d.soort).sort();
  assert.deepEqual(await kinds(), ["ID-bewijs", "certificaat"]);

  const next = await makeDocument({ chefId: chef.id });
  assert.ok((await reviewChefDocument({ chefId: chef.id, documentId: next.id, actorUserId, verdict: { ok: true, validUntil: day(900) } })).ok);
  assert.deepEqual(await kinds(), ["certificaat"]);
});

test("a refused document keeps a reason the chef can read, without numbers in it", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ ...COMPLETE, idExpiresAt: day(400) });
  await makeDocument({ chefId: chef.id, type: "id_copy_front" });
  const back = await makeDocument({ chefId: chef.id, type: "id_copy_back" });
  assert.equal((await assertChefDeployable(chef.id)).deployable, true);

  const refuse = (why: string, explanation = "") => judge(chef.id, "refuseDocument", { documentId: back.id, why, explanation });
  assert.match(await refuse(""), /Kies waarom/);
  assert.match(await refuse("toString"), /Kies waarom/);
  assert.match(await refuse("other"), /Schrijf op waarom/);
  for (const number of ["1234 56 782", "123.456.782", "123-456-782", "NW1234567", "XK2F6R3T1", "NL91-ABNA-0417-1643-00"]) assert.match(await refuse("other", `Nummer ${number}`), /Haal het nummer uit/);
  assert.equal((await stored(back.id)).status, "uploaded");

  const said = "Maak de foto tussen 12-05-2027 en 13.06.2027 opnieuw, bij daglicht";
  assert.equal(await refuse("unreadable", said), `/admin/business/chefs/${chef.id}?ok=document_refused`);
  assert.equal((await stored(back.id)).rejectionReason, `Niet goed leesbaar. ${said}`);
  assert.deepEqual((await assertChefDeployable(chef.id)).blockers, ["Ontbreekt: ID-kopie"]);

  const page = words(await show(await office(chef.id, { ok: "document_refused" })));
  assert.match(page, /De chef krijgt hier geen bericht van\. Bel of mail zelf\./);
  assert.match(page, /Afgekeurd: Niet goed leesbaar\./);
  assert.equal(mails.length, 0);
  assert.equal(await db.$count(notifications), 0);
});

test("of two colleagues who judge at once one wins, and the other reads that it was done", async (t) => {
  storage(t);
  const { id: actorUserId } = await makeUser();
  const chef = await makeChef();
  const doc = await makeDocument({ chefId: chef.id });
  const say = (verdict: DocumentVerdict) => reviewChefDocument({ chefId: chef.id, documentId: doc.id, actorUserId, verdict });
  const answers = await Promise.all([say({ ok: true, validUntil: day(10) }), say({ ok: false, why: "wrong", explanation: "" })]);
  assert.deepEqual(answers.map((a) => a.ok).sort(), [false, true]);
  const loser = answers.find((a) => !a.ok) as { error: string };
  assert.equal(loser.error, "Iemand anders heeft dit document net beoordeeld.");
  assert.equal(await db.$count(auditLog), 1);
});

test("a judgement is on record without reason, number or file name, and can be taken back", async (t) => {
  storage(t);
  const owner = await signIn({ role: "owner" });
  const chef = await makeChef();
  const doc = await makeDocument({ chefId: chef.id });
  await judge(chef.id, "refuseDocument", { documentId: doc.id, why: "other", explanation: "Verkeerde persoon" });
  const other = await makeChef();
  assert.match(await judge(other.id, "reopenDocument", { documentId: doc.id }), /bestaat niet meer/, "not from the page of another chef");
  assert.match(await judge(chef.id, "approveDocument", { documentId: doc.id, validUntil: day(9) }), /net beoordeeld/);
  assert.equal(await judge(chef.id, "reopenDocument", { documentId: doc.id }), `/admin/business/chefs/${chef.id}?ok=document_reopened`);
  assert.match(await judge(chef.id, "reopenDocument", { documentId: doc.id }), /staat al open/);
  const now = await stored(doc.id);
  assert.deepEqual([now.status, now.rejectionReason, now.verifiedAt], ["uploaded", null, null]);

  const lines = await db.select().from(auditLog).orderBy(auditLog.createdAt);
  assert.deepEqual(lines.map((l) => [l.action, l.userId, l.resourceId]), [
    ["chef_documents.refused", owner.id, doc.id],
    ["chef_documents.reopened", owner.id, doc.id],
  ]);
  assert.doesNotMatch(JSON.stringify(lines), /Verkeerde|123456782|\.pdf/);
});

test("nobody judges a document while looking along as somebody else", async (t) => {
  storage(t);
  const me = await signIn({ role: "owner" });
  const chef = await makeChef();
  const doc = await makeDocument({ chefId: chef.id });
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  for (const [prop, fields] of [
    ["approveDocument", { validUntil: day(9) }],
    ["refuseDocument", { why: "wrong" }],
    ["reopenDocument", {}],
  ] as const) {
    assert.match(await judge(chef.id, prop, { documentId: doc.id, ...fields }), /Er is niets veranderd/);
  }
  assert.equal((await stored(doc.id)).status, "uploaded");
});

test("somebody who may see chefs but not change them judges nothing", async (t) => {
  storage(t);
  await signIn({ role: "editor", grants: ["chefs.write"] });
  const chef = await makeChef();
  const doc = await makeDocument({ chefId: chef.id });
  const screen = await office(chef.id);
  await signIn({ role: "reader", grants: ["chefs.read"] });
  await redirectOf(office(chef.id));
  for (const [prop, fields] of [["approveDocument", { validUntil: day(9) }], ["refuseDocument", { why: "wrong" }], ["reopenDocument", {}]] as const) {
    const form = new FormData();
    for (const [name, value] of Object.entries({ documentId: doc.id, ...fields })) form.set(name, value);
    const press = actionOf(screen, { prop }) as unknown as (was: null, form: FormData) => Promise<unknown>;
    assert.doesNotMatch(await redirectOf(press(null, form)), /document_/);
  }
  assert.equal((await stored(doc.id)).status, "uploaded");
});

test("a question for the ID closes once both sides are there, or the passport is approved", async (t) => {
  storage(t);
  const { user, chef } = await chefLogin({ ...COMPLETE, idExpiresAt: null });
  const state = async (id: string) => (await db.select().from(profileDataRequests).where(eq(profileDataRequests.id, id)))[0]!.status;
  const question = async (...requestedFields: string[]) => {
    const res = await createProfileDataRequest({ chefId: chef.id, requestedFields, createdBy: user.id });
    assert.ok(res.ok);
    return res.id;
  };
  const copy = await question("ID-kopie");
  const date = await question("ID-kopie", "ID-vervaldatum");
  const file = { chefId: chef.id, uploadedBy: user.id, filename: "p.pdf", mimeType: "application/pdf", sizeBytes: 9 };
  await requestChefDocumentUpload({ ...file, type: "id_copy_front" });
  await countArrivedFiles(chef.id);
  assert.equal(await state(copy), "sent", "the back is still missing");
  await requestChefDocumentUpload({ ...file, type: "id_copy_back" });
  assert.equal(await state(copy), "sent", "the back is on its way");
  await countArrivedFiles(chef.id);
  assert.deepEqual([await state(copy), await state(date)], ["completed", "sent"]);

  const passport = await makeDocument({ chefId: chef.id });
  assert.ok((await reviewChefDocument({ chefId: chef.id, documentId: passport.id, actorUserId: user.id, verdict: { ok: true, validUntil: day(9) } })).ok);
  assert.equal(await state(date), "completed");
});

test("a paper about who somebody is goes by its kind, for the office and for the assistant", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  for (const type of [...ID, "bsn_registration", "bank_card"] as const) await makeDocument({ chefId: chef.id, type });
  await makeDocument({ chefId: chef.id, type: "certificate", filename: "haccp.pdf" });
  const page = await show(await office(chef.id));
  assert.doesNotMatch(page, /123456782/);
  assert.match(words(page), /haccp\.pdf Certificaat/);
  assert.match(page, /<option value="id_copy_front">Kopie ID voorkant<\/option><option value="id_copy_back">Kopie ID achterkant/);
  const seen = (await chefDocumentsForAi(chef.id))!.documents;
  assert.equal(seen.length, 6);
  assert.deepEqual(seen.map((d) => d.filename).filter(Boolean), ["haccp.pdf"]);
});

test("the record of an upload names the file, but not when it is a paper about who somebody is", async () => {
  const { id: uploadedBy } = await makeUser();
  const chef = await makeChef();
  for (const type of [...ID, "bsn_registration", "bank_card", "certificate"] as const) {
    const file = { filename: "J 123456782.pdf", mimeType: "application/pdf", sizeBytes: 9 };
    assert.ok((await requestChefDocumentUpload({ chefId: chef.id, type, uploadedBy, ...file })).ok);
  }
  const lines = (await db.select().from(auditLog)).map((l) => l.after as { type: string; filename?: string });
  assert.equal(lines.length, 6);
  assert.deepEqual(lines.filter((l) => JSON.stringify(l).includes("123456782")).map((l) => l.type), ["certificate"]);
});

test("a chef takes away only an own document that nobody approved, and hears why not", async () => {
  const { user, chef } = await chefLogin();
  const colleague = await makeUser();
  const other = await makeChef();
  const own = (v: Partial<Doc> = {}) => makeDocument({ chefId: chef.id, uploadedBy: user.id, ...v });
  const take = async (doc: { id: string }) =>
    deleteOwnChefDocument({ documentId: doc.id, chefId: chef.id, actingUserId: user.id });

  const [open, refused] = [await own(), await own({ status: "rejected", rejectionReason: "Niet goed leesbaar." })];
  assert.deepEqual(await take(open), { ok: true });
  assert.deepEqual(await take(refused), { ok: true });
  assert.deepEqual(await take(open), { ok: false, reason: "gone" });
  assert.deepEqual((await db.select().from(auditLog)).map((l) => [l.action, l.userId]), Array(2).fill(["chef_documents.deleted", user.id]));

  const kept = [
    [await own({ status: "verified", verifiedAt: new Date() }), "checked"],
    // It ran out, and stays as proof of what there was.
    [await own({ status: "expired", verifiedAt: new Date() }), "checked"],
    [await own({ uploadedBy: colleague.id }), "office"],
    [await own({ uploadedBy: null }), "office"],
    [await makeDocument({ chefId: other.id, uploadedBy: user.id }), "gone"],
  ] as const;
  for (const [doc, reason] of kept) {
    assert.deepEqual(await take(doc), { ok: false, reason });
    assert.equal((await stored(doc.id)).deletedAt, null, reason);
  }
  assert.deepEqual(
    new Set((await listChefDocuments(chef.id)).map((d) => `${d.status} ${d.uploadedBy}`)),
    new Set([`verified ${user.id}`, `expired ${user.id}`, `uploaded ${colleague.id}`, "uploaded null"]),
  );
});

test("the chef reads that an ID waits for the office, and is asked again after a refusal", async () => {
  const { chef } = await chefLogin({ ...COMPLETE, idExpiresAt: day(400) });
  const page = async () => words(await show(await ChefProfileCompleetPage(), "/chef/profile/compleet"));
  assert.match(await page(), /Nodig om je te kunnen inplannen en uitbetalen Kopie ID-bewijs Naar je documenten/);
  const doc = await makeDocument({ chefId: chef.id });
  assert.match(await page(), /Je identiteitsbewijs is binnen\. Het kantoor kijkt het na\./);
  assert.doesNotMatch(await page(), /Naar je documenten/);
  await db.update(chefDocuments).set({ status: "rejected", rejectionReason: "Niet goed leesbaar." }).where(eq(chefDocuments.id, doc.id));
  assert.match(await page(), /Kopie ID-bewijs Naar je documenten/);

  // Until chefs get messages about it, the page itself does not break the news either.
  const profile = async () => words(await show(await ChefProfilePage({ searchParams: Promise.resolve({}) }), "/chef/profile"));
  assert.doesNotMatch(await profile(), /Afgewezen/);
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  assert.match(await profile(), /Afgewezen/);
});

test("a file of a chef counts from the moment it is there, a file of the office at once", async (t) => {
  let files: "none" | "all" = "none";
  t.mock.method(getR2()!.client, "send", async () => {
    if (files === "all") return {};
    throw Object.assign(new Error("storage"), { $metadata: { httpStatusCode: 404 } });
  });
  const { user, chef } = await chefLogin(COMPLETE);
  const page = async () => words(await show(await ChefDocumentsPage({ searchParams: Promise.resolve({}) }), "/chef/documenten"));
  const file = { chefId: chef.id, type: "cv" as const, mimeType: "application/pdf", sizeBytes: 9 };
  assert.ok((await requestChefDocumentUpload({ ...file, filename: "van-de-chef.pdf", uploadedBy: user.id })).ok);
  // The connection broke: nothing arrived, so nothing stands there.
  assert.doesNotMatch(await page(), /van-de-chef/);
  assert.deepEqual(await listChefDocuments(chef.id), []);
  files = "all";
  // Another chef who opens the list counts only what is his own.
  await countArrivedFiles((await makeChef()).id);
  assert.deepEqual(await listChefDocuments(chef.id), []);
  assert.match(await page(), /van-de-chef\.pdf/);

  files = "none";
  assert.ok((await requestChefDocumentUpload({ ...file, filename: "van-kantoor.pdf", uploadedBy: (await makeUser()).id })).ok);
  assert.deepEqual((await listChefDocuments(chef.id)).map((d) => d.filename), ["van-de-chef.pdf", "van-kantoor.pdf"]);
});

test("a chef who took a document away does not see it come back", async (t) => {
  storage(t);
  const { user, chef } = await chefLogin(COMPLETE);
  const doc = await makeDocument({ chefId: chef.id, uploadedBy: user.id, createdAt: new Date(Date.now() - 60_000) });
  assert.deepEqual(await deleteOwnChefDocument({ documentId: doc.id, chefId: chef.id, actingUserId: user.id }), { ok: true });
  await countArrivedFiles(chef.id);
  assert.deepEqual(await listChefDocuments(chef.id), []);
});

test("the chef reads per document how it stands and why it was refused, in his own language", async () => {
  const { chef } = await chefLogin(COMPLETE);
  const page = async () => words(await show(await ChefDocumentsPage({ searchParams: Promise.resolve({}) }), "/chef/documenten"));
  await makeDocument({ chefId: chef.id, type: "id_copy_back", status: "rejected", rejectionReason: "Niet goed leesbaar. De rand valt weg." });
  await makeDocument({ chefId: chef.id, type: "bank_card", status: "rejected", rejectionReason: "Zwart gemaakt." });
  await makeDocument({ chefId: chef.id, type: "id_copy_front", status: "verified", verifiedAt: new Date(), expiresAt: parseDutchDateTime(day(400), "12:00") });
  // Until chefs hear about their documents, this page does not break the news.
  assert.doesNotMatch(await page(), /Afgekeurd|leesbaar|Zwart/);

  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const dutch = await page();
  assert.match(dutch, /achterkant.*Afgekeurd.*Reden: Niet goed leesbaar\. De rand valt weg\. Zet hierboven een nieuw exemplaar klaar/);
  assert.match(dutch, /Reden: Zwart gemaakt\./);
  flags.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
  try {
    assert.match(await page(), /Refused.*Reason: Hard to read\. De rand valt weg\. Add a new copy above/);
  } finally {
    flags.I18N_ENABLED = undefined;
  }
});

test("who already sent a newer copy is not asked for one more", async (t) => {
  storage(t);
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const { user, chef } = await chefLogin(COMPLETE);
  const hour = (n: number) => new Date(Date.now() - n * 3600_000);
  const refuse = async (id: string) =>
    reviewChefDocument({ chefId: chef.id, documentId: id, actorUserId: user.id, verdict: { ok: false, why: "unreadable", explanation: "" } });
  const old = await makeDocument({ chefId: chef.id, createdAt: hour(2) });
  const newer = await makeDocument({ chefId: chef.id, createdAt: hour(1) });
  assert.deepEqual(await refuse(old.id), { ok: true });
  assert.equal(mails.length, 0);
  const page = async () => words(await show(await ChefDocumentsPage({ searchParams: Promise.resolve({}) }), "/chef/documenten"));
  assert.match(await page(), /Je hebt hierna al een nieuwer exemplaar gestuurd/);
  // The newer one is no good either: now the chef has to do something.
  assert.deepEqual(await refuse(newer.id), { ok: true, told: true });
  assert.equal(mails.length, 1);
  assert.doesNotMatch(await page(), /Je hebt hierna al een nieuwer exemplaar gestuurd/);

  // An approved passport does the work of both sides of a card, also when one of those was refused.
  const front = await makeDocument({ chefId: chef.id, type: "id_copy_front", status: "rejected", createdAt: hour(1) });
  const passport = await makeDocument({ chefId: chef.id });
  const replaced = async () => replacedByNewer(front.id, await listChefDocuments(chef.id));
  assert.equal(await replaced(), false);
  assert.deepEqual(await reviewChefDocument({ chefId: chef.id, documentId: passport.id, actorUserId: user.id, verdict: { ok: true, validUntil: day(400) } }), { ok: true });
  assert.equal(await replaced(), true);

  // Every certificate is a paper of its own.
  const [haccp] = [await makeDocument({ chefId: chef.id, type: "certificate", createdAt: hour(2) }), await makeDocument({ chefId: chef.id, type: "certificate" })];
  assert.deepEqual(await refuse(haccp.id), { ok: true, told: true });
});

test("until chefs get messages about their papers, one who can log in hears nothing of a refusal", async () => {
  const { user, chef } = await chefLogin(COMPLETE);
  const refuse = async () =>
    reviewChefDocument({
      chefId: chef.id, documentId: (await makeDocument({ chefId: chef.id })).id, actorUserId: user.id,
      verdict: { ok: false, why: "unreadable", explanation: "" },
    });
  assert.deepEqual(await refuse(), { ok: true });
  assert.deepEqual([mails.length, await db.$count(notifications)], [0, 0]);
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  assert.deepEqual(await refuse(), { ok: true, told: true });
  assert.deepEqual([mails.length, await db.$count(notifications)], [1, 1]);
});

test("a chef whose ID ran out reads that this stops the planning", async () => {
  const { chef } = await chefLogin({ ...COMPLETE, idExpiresAt: day(-1) });
  const page = async () => words(await show(await ChefProfileCompleetPage(), "/chef/profile/compleet"));
  assert.match(await page(), /De einddatum van je identiteitsbewijs is voorbij\. .*kunnen we je niet inplannen/);
  await db.update(chefs).set({ idExpiresAt: day(20) }).where(eq(chefs.id, chef.id));
  assert.match(await page(), /Je identiteitsbewijs verloopt binnenkort/);
  await db.update(chefs).set({ idExpiresAt: day(400) }).where(eq(chefs.id, chef.id));
  assert.doesNotMatch(await page(), /voorbij|binnenkort/);
});
