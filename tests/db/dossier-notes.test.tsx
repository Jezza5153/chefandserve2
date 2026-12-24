/** "Notities": one line per note with who and when, only for who may see that person. And the old block that becomes such lines. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import { addNote, removeNote } from "@/components/dashboard/people-actions";
import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, dossierNotes, privacyRequests, users } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import {
  addDossierNote,
  copyOldDossiers,
  copyWhatWasTyped,
  importOldDossier,
  listDossierNotes,
  readDossier,
  removeDossierNote,
  type About,
} from "@/lib/domain/dossier-notes";
import { searchNotes } from "@/lib/domain/note-search";
import { eraseUserData } from "@/lib/domain/privacy-erasure";
import { addDaysToKey, amsterdamDayKey } from "@/lib/dutch-time";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, revalidated, transaction } from "../_support/preload";
import { formOn } from "./_browser-form";
import { actionOf, show, words } from "./_chef-portal";
import { actor, ask } from "./_tools";

useDatabase();

const HEADER = "═══ Oud systeem (ShiftManager, overgezet 2026-07-27) ═══";
const today = amsterdamDayKey(new Date());
const as = async (role: "owner" | "planner", name = "Anna") => ({
  userId: (await makeUser({ name })).id,
  rights: new Set<string>(ROLE_GRANTS[role]),
});
const htmlOf = async (Page: typeof ChefPage | typeof ClientPage, id: string) =>
  show(await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }), "/admin/business");
/** The form with this text on it, filled in the way the page did, and changed by the person. */
function filledIn(html: string, text: string, typed: Record<string, string> = {}): FormData {
  const form = html.match(/<form.*?<\/form>/gs)!.find((f) => words(f).includes(text))!;
  const data = formOn(form);
  for (const [name, value] of Object.entries(typed)) data.set(name, value);
  return data;
}
const copy = (about: About, text: string) => withTx((tx) => importOldDossier(tx, { ...about, text }));
const inShort = async (about: About) =>
  (await listDossierNotes(about, new Set(ROLE_GRANTS.owner))).map((n) => `${n.notedOn ?? "?"} | ${n.author ?? "?"} | ${n.body}`);

/* ----- notes of the office -------------------------------------------------- */

test("a note stands on the page with who wrote it and when, the newest day on top", async () => {
  const chef = await makeChef();
  const bob = await as("planner", "Bob");
  await addDossierNote({ chefId: chef.id, body: "Wil graag vroeg beginnen", notedOn: "2026-05-03" }, bob);
  await signIn({ role: "owner", user: { name: "Anna" } });

  const typed = filledIn(await htmlOf(ChefPage, chef.id), "Nieuwe notitie", { body: "Belde over de vakantie\r\nTerug in mei" });
  assert.equal(typed.get("notedOn"), today, "today is filled in");
  assert.equal(await addNote(null, typed), null);
  assert.deepEqual(revalidated, [`/admin/business/chefs/${chef.id}`]);

  const text = words(await htmlOf(ChefPage, chef.id));
  assert.match(text, /, Anna Belde over de vakantie Terug in mei .*3 mei 2026, Bob, opgeschreven op [^ ]+ \w+ \d{4} Wil graag vroeg beginnen/);
});

test("a planner writes about a chef, and neither sees nor writes a note about a client", async () => {
  const [planner, owner] = [await as("planner"), await as("owner")];
  const [chefId, clientId] = [(await makeChef()).id, (await makeClient()).id];
  assert.ok((await addDossierNote({ chefId, body: "Belt terug", notedOn: today }, planner)).ok);
  const no = await addDossierNote({ clientId, body: "Belt terug", notedOn: today }, planner);
  assert.deepEqual(no, { ok: false, error: "Je mag niets vastleggen over een klant." });

  const written = await addDossierNote({ clientId, body: "Betaalt laat", notedOn: today }, owner);
  assert.ok(written.ok);
  assert.deepEqual(await listDossierNotes({ clientId }, planner.rights), []);
  assert.deepEqual(await readDossier({ clientId }, "Oude tekst", planner.rights), { field: "", notes: [] });
  assert.equal((await removeDossierNote({ clientId, id: written.id }, planner)).ok, false);
  assert.equal((await inShort({ clientId })).length, 1);
});

test("the button on the page asks the right of that page", async () => {
  const client = await makeClient();
  await signIn({ role: "planner" });
  const typed = new FormData();
  for (const [name, value] of Object.entries({ page: "client", id: client.id, body: "Betaalt laat" })) typed.set(name, value);
  await assert.rejects(addNote(null, typed));
  assert.deepEqual(await inShort({ clientId: client.id }), []);
});

test("nothing, a whole book or a day that is still to come is no note", async () => {
  const [by, chefId] = [await as("owner"), (await makeChef()).id];
  const add = async (body: string, notedOn: string | null) => {
    const res = await addDossierNote({ chefId, body, notedOn }, by);
    return res.ok ? "ok" : res.error;
  };
  assert.match(await add(" \n- ", today), /Schrijf op/);
  assert.match(await add("a".repeat(5001), today), /te lang/);
  assert.match(await add("Belt terug", addDaysToKey(today, 1)), /moet nog komen/);
  assert.match(await add("Belt terug", "2026-02-30"), /bestaat niet/);
  assert.equal(await add("Belt terug", null), "ok");
});

test("a note of the office can go, also of a colleague, and the log says whose it was and not what it said", async () => {
  const [anna, bob] = [await as("owner"), await as("owner", "Bob")];
  const [chefId, other] = [(await makeChef()).id, (await makeChef()).id];
  const note = await addDossierNote({ chefId, body: "Heel bijzondere woorden", notedOn: today }, anna);
  assert.ok(note.ok);
  assert.equal((await removeDossierNote({ chefId: other, id: note.id }, bob)).ok, false, "not through the page of somebody else");
  assert.deepEqual(await removeDossierNote({ chefId, id: note.id }, bob), { ok: true });
  assert.equal((await removeDossierNote({ chefId, id: note.id }, bob)).ok, false);
  assert.equal((await removeDossierNote({ chefId, id: "geen id" }, bob)).ok, false);

  const log = await db.select().from(auditLog).orderBy(auditLog.createdAt);
  assert.deepEqual(log.map((l) => [l.action, l.userId, l.resourceId]), [
    ["dossier.note_added", anna.userId, chefId],
    ["dossier.note_removed", bob.userId, chefId],
  ]);
  assert.equal((log[1]!.after as { writtenBy: string }).writtenBy, anna.userId);
  assert.doesNotMatch(JSON.stringify(log), /bijzondere/);
});

test("nothing is written or taken away while somebody looks along", async (t) => {
  const chef = await makeChef();
  await addDossierNote({ chefId: chef.id, body: "Belt terug", notedOn: today }, await as("owner"));
  const colleague = await signIn({ role: "planner" });
  const html = await htmlOf(ChefPage, chef.id);
  const admin = await makeUser({ kind: "internal" });
  login.session = { expires: "2099-01-01T00:00:00Z", user: { id: admin.id, email: admin.email, name: admin.name, kind: "internal", roles: ["super_admin"], hasPassword: true, totpEnabled: true } };
  cookieJar.set("cs_impersonate_target", colleague.id);
  cookieJar.set("cs_impersonate_actor", admin.id);
  t.after(() => cookieJar.clear());
  assert.match((await addNote(null, filledIn(html, "Nieuwe notitie", { body: "Stiekem" })))!, /niet terwijl je met iemand meekijkt/);
  assert.match((await removeNote(null, filledIn(html, "Ja, haal weg")))!, /niet terwijl je met iemand meekijkt/);
  assert.equal((await inShort({ chefId: chef.id })).length, 1);
});
test("a note stays with the name of the writer until that login goes", async () => {
  const [by, chefId] = [await as("owner", "Anna"), (await makeChef()).id];
  await addDossierNote({ chefId, body: "Belt terug", notedOn: today }, by);
  assert.deepEqual(await inShort({ chefId }), [`${today} | Anna | Belt terug`]);
  await db.delete(auditLog);
  await db.delete(users).where(eq(users.id, by.userId));
  assert.deepEqual(await inShort({ chefId }), [`${today} | ? | Belt terug`]);
});

test("about somebody who was removed nothing is added", async () => {
  const [by, chef] = [await as("owner"), await makeChef({ deletedAt: new Date(), notes: `${HEADER}\n• 2019-02-11 (Bert): intake` })];
  const res = await addDossierNote({ chefId: chef.id, body: "Belt terug", notedOn: today }, by);
  assert.deepEqual(res, { ok: false, error: "Deze chef bestaat niet (meer)." });
  await copyOldDossiers({ write: true });
  assert.equal(await db.$count(dossierNotes), 0);
});

/** A request of this person to be forgotten, carried out. */
async function forget(email: string) {
  const actor = await signIn({ role: "super_admin" });
  const [request] = await db
    .insert(privacyRequests)
    .values({ requesterEmail: email, type: "deletion", status: "in_progress", identityStatus: "verified", dueDate: new Date("2099-01-31"), originalChannel: "email" })
    .returning();
  const res = await eraseUserData({ requestId: request!.id, actorId: actor.id, reason: "Verzoek", deleteObjectFn: async () => {}, listObjectsFn: async () => [] });
  assert.ok(res.ok, JSON.stringify(res));
}

test("a chef who asked to be forgotten has no notes, his name is gone from those of a client, and a copy brings nothing back", async () => {
  const chef = await makeChef({ fullName: "Sanne van Testdam", email: "sanne@person.test.invalid", notes: `${HEADER}\n• 2019-02-11 (Bert): intake: rustig` });
  const client = await makeClient({ notes: `${HEADER}\nBlacklist (oud): Sanne van Testdam, kwam niet opdagen\n• 2020-02-11 (Bert): kennismaking` });
  await copyOldDossiers({ write: true });
  assert.equal(await db.$count(dossierNotes), 3);
  await forget(chef.email!);
  await copyOldDossiers({ write: true });
  await copyWhatWasTyped({ clientId: client.id }, (await as("owner")).userId);
  assert.deepEqual(await inShort({ chefId: chef.id }), []);
  const left = await inShort({ clientId: client.id });
  assert.ok(left.includes("2020-02-11 | Bert | kennismaking"));
  assert.doesNotMatch(left.join("\n"), /Testdam/);
});

/* ----- the block of the old system -------------------------------------------- */

const THREE = [
  "Rijdt zelf.",
  "",
  HEADER,
  "• 2019-02-11 (Bert): intake: rustig",
  "• 2023-05-03 (Anna): wil alleen hotels",
  "• 2021-09-14 (Bert (kantoor)): heeft een eigen auto",
].join("\n");

test("three old notes are three lines with three dates, and a second time adds none", async () => {
  const chef = await makeChef({ notes: THREE });
  const about = { chefId: chef.id };
  assert.deepEqual(await copy(about, THREE), { added: 3, undated: 0 });
  assert.deepEqual(await copy(about, THREE), { added: 0, undated: 0 });
  assert.deepEqual(await inShort(about), [
    "2023-05-03 | Anna | wil alleen hotels",
    "2021-09-14 | Bert (kantoor) | heeft een eigen auto",
    "2019-02-11 | Bert | intake: rustig",
  ]);
  await signIn({ role: "owner" });
  const text = words((await htmlOf(ChefPage, chef.id)).replace(/<textarea.*?<\/textarea>/gs, ""));
  assert.match(text, /Notities .*3 mei 2023, Anna, oud systeem wil alleen hotels .*11 februari 2019, Bert, oud systeem intake: rustig/);
  assert.equal(text.split("heeft een eigen auto").length, 2, "outside the field itself it stands there once");
});

test("an old note cannot be taken away", async () => {
  const [by, chef] = [await as("owner"), await makeChef({ notes: THREE })];
  await copy({ chefId: chef.id }, THREE);
  const [note] = await listDossierNotes({ chefId: chef.id }, by.rights);
  assert.equal((await removeDossierNote({ chefId: chef.id, id: note!.id }, by)).ok, false);
  await signIn({ role: "owner" });
  assert.doesNotMatch(words(await htmlOf(ChefPage, chef.id)), /Ja, haal weg/);
});

test("two people with the same text both keep all of it", async () => {
  const [one, two, client] = [await makeChef({ notes: THREE }), await makeChef({ notes: THREE }), await makeClient({ notes: THREE })];
  const counts = await copyOldDossiers({ write: true });
  assert.deepEqual(counts.chefs, { people: 2, notes: 6, undated: 0, added: 6, notLossless: 0 });
  assert.deepEqual(counts.clients, { people: 1, notes: 3, undated: 0, added: 3, notLossless: 0 });
  for (const about of [{ chefId: one.id }, { chefId: two.id }, { clientId: client.id }]) assert.equal((await inShort(about)).length, 3);
});

test("without asking to write, it only counts, and what stands in the field is never touched", async () => {
  const chef = await makeChef({ notes: `${THREE}\nPer volgend jaar geen weekenden` });
  await makeChef({ notes: "Alleen een eigen zin." });
  const expected = { people: 1, notes: 4, undated: 1, added: 4, notLossless: 0 };
  assert.deepEqual((await copyOldDossiers({ write: false })).chefs, expected);
  assert.equal(await db.$count(dossierNotes), 0);
  assert.deepEqual((await copyOldDossiers({ write: true })).chefs, expected);
  assert.deepEqual((await copyOldDossiers({ write: false })).chefs, { ...expected, added: 0 });
  assert.equal((await db.select().from(chefs).where(eq(chefs.id, chef.id)))[0]!.notes, chef.notes);
});

test("text without a day comes last, in the order it had, and says under which note it stood", async () => {
  const text = [HEADER, "Tarieven (oud): kok 40", "Blacklist (oud): Kok Twee — kwam niet opdagen", "• 2019-02-11 (Bert): intake", "Per volgend jaar geen weekenden"].join("\n");
  const client = await makeClient({ notes: text });
  assert.deepEqual(await copy({ clientId: client.id }, text), { added: 4, undated: 3 });
  assert.deepEqual(await inShort({ clientId: client.id }), [
    "2019-02-11 | Bert | intake",
    "? | ? | Tarieven (oud): kok 40",
    "? | ? | Blacklist (oud): Kok Twee — kwam niet opdagen",
    "? | ? | Stond onder de notitie van 11 februari 2019 (Bert):\nPer volgend jaar geen weekenden",
  ]);
  await signIn({ role: "owner" });
  assert.match(words(await htmlOf(ClientPage, client.id)), /Zonder datum datum onbekend \(uit de oude notities\), schrijver onbekend Tarieven \(oud\): kok 40/);
});

test("a note whose day still has to come is one note, before and after that day", async (t) => {
  const { id: chefId } = await makeChef();
  const text = `${HEADER}\n• 2026-07-01 (Anna): begint weer\n• 2026-01-05 (Anna): rust`;
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-06-01T10:00:00Z") });
  assert.deepEqual(await copy({ chefId }, text), { added: 2, undated: 1 });
  t.mock.timers.setTime(new Date("2026-08-01T10:00:00Z").getTime());
  assert.deepEqual(await copy({ chefId }, text), { added: 0, undated: 0 });
});

test("what somebody typed below the old notes stays in sight, and becomes a note when the page is saved", async () => {
  const chef = await makeChef({ notes: THREE });
  const about = { chefId: chef.id };
  const owner = new Set<string>(ROLE_GRANTS.owner);
  const { userId } = await as("owner");
  const type = async (text: string) => {
    await db.update(chefs).set({ notes: text }).where(eq(chefs.id, chef.id));
    return (await readDossier(about, text, owner)).field;
  };
  assert.equal(await type(THREE), THREE, "before the copy: the whole text");
  await copyWhatWasTyped(about, userId);
  assert.equal(await db.$count(dossierNotes), 0, "nobody started the copy");
  await copy(about, THREE);
  assert.equal(await type(THREE), "Rijdt zelf.");

  assert.equal(await type(`${THREE}\nSpreekt vloeiend Spaans`), "Rijdt zelf.\n\nSpreekt vloeiend Spaans");
  await copyWhatWasTyped(about, userId);
  assert.equal(await type(`${THREE}\nSpreekt vloeiend Spaans`), "Rijdt zelf.");
  // The next line belongs to the same note, so that one is not complete any more.
  const more = `${THREE}\nSpreekt vloeiend Spaans\nen een beetje Portugees`;
  assert.match(await type(more), /Portugees/);
  await copyWhatWasTyped(about, userId);
  assert.equal(await type(more), "Rijdt zelf.");
  assert.equal((await inShort(about)).filter((line) => line.includes("Spaans\nen een beetje Portugees")).length, 1);
  assert.equal((await inShort(about)).length, 4);

  const { hits } = await searchNotes({ queries: ["portugees"], limit: 5 }, owner);
  assert.deepEqual(hits.map((hit) => hit.chefId), [chef.id], "and a search finds it");
});

test("not a word of a messy text gets lost", async () => {
  const text = [
    "Eigen zin, 06 en 07.",
    HEADER,
    "Historie oud systeem: 155 uitnodigingen · ±1149 uur gewerkt",
    "• 3 | 08/07/2026 | Evaluatie | tevreden over de brigade",
    "• 31/02/2020 | een dag die niet bestaat",
    "• ",
    "• 2023-05-03 (Anna): regel een",
    "regel twee",
    "",
    "los eronder",
    "Briefing (volledig, oud systeem):",
    "• Ingang via de zijdeur.",
    "• 12/05/2023: eigen messen mee",
  ].join("\r\n");
  const client = await makeClient({ notes: text });
  const { clients: counts } = await copyOldDossiers({ write: true });
  assert.equal(counts.notLossless, 0);
  const kept = `${(await readDossier({ clientId: client.id }, text, new Set(ROLE_GRANTS.owner))).field}\n${(await inShort({ clientId: client.id })).join("\n")}`;
  for (const word of text.replace(HEADER, "").match(/\p{L}{3,}/gu)!) assert.ok(kept.includes(word), word);
  assert.equal((await db.select().from(clients).where(eq(clients.id, client.id)))[0]!.notes, text);
});

test("the assistant tells the notes of the office next to the old ones, each once, before and after the copy", async () => {
  const ctx = await actor();
  const chef = await makeChef({ fullName: "Kok Een", notes: THREE });
  await addDossierNote({ chefId: chef.id, body: "Bel hem op 06 12345678", notedOn: "2026-05-03" }, await as("owner", "Anna"));
  const told = async () => (await ask<{ notes: string; noteCount: number }>("chefs.dossier", { chefId: chef.id }, ctx)).data;
  const before = await told();
  assert.equal(before.noteCount, 4);
  assert.match(before.notes, /\n• 3 mei 2026 \(Anna\): Bel hem op /);
  assert.doesNotMatch(before.notes, /12345678/);
  await copy({ chefId: chef.id }, THREE);
  assert.deepEqual(await told(), before);
});

test("what somebody types below the old notes has a writer and a day, and follows the field from then on", async () => {
  const chef = await makeChef({ notes: THREE });
  const about = { chefId: chef.id };
  const [anna, bob] = [await as("owner", "Anna"), await as("planner", "Bob")];
  await copy(about, THREE);
  const save = async (notes: string, by: { userId: string }) => {
    await db.update(chefs).set({ notes }).where(eq(chefs.id, chef.id));
    await copyWhatWasTyped(about, by.userId);
  };
  const typed = async () => (await listDossierNotes(about, anna.rights)).filter((n) => n.source === "office").map((n) => [n.notedOn, n.author, n.body.split("\n").at(-1)]);
  await save(`${THREE}\n\nSpreekt vloeiend Spaans`, anna);
  await save(`${THREE}\n\nSpreekt vloeiend Spaans\n\n• 2024-06-01 (Cor): heeft een hond`, bob);
  assert.deepEqual(await typed(), [[today, "Anna", "Spreekt vloeiend Spaans"], ["2024-06-01", "Cor", "heeft een hond"]], "who typed it first, and what the line says itself");
  assert.equal((await copyOldDossiers({ write: false })).chefs.added, 0, "nothing is left to copy");

  // The page says where to change it, so a button here does not leave it standing there.
  await signIn({ role: "owner" });
  const html = await htmlOf(ChefPage, chef.id);
  assert.match(words(html), /Spreekt vloeiend Spaans Dit staat in het veld 'Notities'|Spreekt vloeiend Spaans Dit staat in het veld &#x27;Notities&#x27;/);
  assert.doesNotMatch(words(html), /Ja, haal weg/);
  const [note] = await listDossierNotes(about, anna.rights);
  assert.equal((await removeDossierNote({ ...about, id: note!.id }, anna)).ok, false);

  await save(`${THREE}\nSpreekt vloeiend Portugees`, bob);
  assert.deepEqual(await typed(), [[today, "Bob", "Spreekt vloeiend Portugees"]]);
  await addDossierNote({ ...about, body: "Belt terug", notedOn: today }, anna);
  await save("", bob);
  assert.deepEqual(await typed(), [[today, "Anna", "Belt terug"]], "a note of its own stays");
  assert.equal((await inShort(about)).length, 4, "and so do the old ones");
});

test("a copy that stops halfway goes on where it was, and leaves nobody half done", async (t) => {
  for (let i = 0; i < 4; i++) await makeChef({ notes: THREE });
  const { run } = transaction;
  t.after(() => void (transaction.run = run));
  let people = 0;
  transaction.run = async (fn) => {
    if (++people === 3) throw new Error("no connection");
    return run(fn);
  };
  await assert.rejects(copyOldDossiers({ write: true }));
  assert.equal(await db.$count(dossierNotes), 6);
  assert.equal((await copyOldDossiers({ write: true })).chefs.added, 6);
  assert.equal(await db.$count(dossierNotes), 12);
});

test("a long note fits as long as the field on the page lets somebody type", async () => {
  const [by, chefId] = [await as("owner"), (await makeChef()).id];
  const lines = `${"a".repeat(49)}\r\n`.repeat(100);
  assert.ok((await addDossierNote({ chefId, body: `${lines.slice(0, -2)}b`, notedOn: today }, by)).ok);
});

test("saving the page of a chef or client makes a note of what was typed in the field, once the old notes were copied", async () => {
  const [chef, client] = [await makeChef({ notes: THREE }), await makeClient({ notes: THREE })];
  await signIn({ role: "owner", user: { name: "Anna" } });
  const pages = [[ChefPage, chef.id, { chefId: chef.id }], [ClientPage, client.id, { clientId: client.id }]] as const;
  const press = async (more: string) => {
    for (const [Page, id] of pages) {
      const page = await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });
      const save = actionOf(page, { prop: "updateBasics" }) as unknown as (was: null, data: FormData) => Promise<string>;
      const form = filledIn(await show(page, "/admin/business"), "Notities van kantoor", { notes: `${THREE}\r\n${more}` });
      assert.match(await redirectOf(save(null, form)), /ok=saved|saved/);
    }
  };
  await press("Rijdt een motor");
  assert.equal(await db.$count(dossierNotes), 0, "before the copy the field is enough");
  await copyOldDossiers({ write: true });
  await press("Rijdt een motor\r\n\r\nSpreekt vloeiend Spaans");
  for (const [, , about] of pages) {
    assert.match((await inShort(about)).filter((line) => line.includes("Spaans")).join(), new RegExp(`^${today} \\| Anna \\| .*\nSpreekt vloeiend Spaans$`));
  }
});
