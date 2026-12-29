/** The office fills in and corrects the papers and payment details of a chef. The numbers here are invented. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import { decryptPii, encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import { auditLog, betaalbatches, betaalbatchRegels, chefDocuments, chefs, profileDataRequests } from "@/lib/db/schema";
import { entityAuditTrail } from "@/lib/domain/audit-trail";
import { CHEF_FIELDS } from "@/lib/domain/chef-edit";
import { DATE_FROM_COPY, openedPapers, PAPERS, papersOnScreen, saveChefPapers } from "@/lib/domain/chef-papers-edit";
import { env } from "@/lib/env";
import { NO_NAME } from "@/lib/domain/new-people";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { formOn } from "./_browser-form";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();
const flags = env as Record<string, unknown>;
afterEach(() => {
  cookieJar.clear();
  delete flags.WAADI_NOTICE_ENABLED;
});

const BSN = "111222333";
const OTHER_BSN = "123456782";
const IBAN = "NL91ABNA0417164300";
const OTHER_IBAN = "NL20INGB0001234567";
const EVERYTHING = {
  firstName: "Robin", infix: "van", surname: "Test", dateOfBirth: "1990-05-06",
  employmentType: "both", applyingAs: "chef",
  idType: "passport", idNumber: "SPECI2014", idExpiresAt: "2090-01-31",
  bsn: "1112.22.333", iban: "nl91 abna 0417 1643 00", bankAccountHolderName: "R. van Test",
};

const at = (id: string, query: Record<string, string> = {}) =>
  ChefPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
const stored = async (id: string) => (await db.select().from(chefs).where(eq(chefs.id, id)))[0]!;
const logged = () => db.select().from(auditLog).where(eq(auditLog.action, "chefs.papers_updated"));
type Save = (previous: string | null, form: FormData) => Promise<string>;

/** The page as it stands now: its form, and the button under it. */
async function opened(id: string) {
  const page = await at(id);
  const html = await show(page, `/admin/business/chefs/${id}`);
  const section = html.slice(html.indexOf('id="papieren"'), html.indexOf('id="bewerken"'));
  const save = actionOf(page, { prop: "savePapers" }) as unknown as Save;
  return {
    html,
    section,
    /** Sends the form with these fields typed over. */
    send(typed: Record<string, string>) {
      const form = formOn(section);
      for (const [name, value] of Object.entries(typed)) form.set(name, value);
      return save(null, form);
    },
  };
}
const codeOf = async (sent: Promise<unknown>) => new URL(await redirectOf(sent), "https://x.test").searchParams.get("ok");
const fullChef = async (more: Partial<typeof chefs.$inferInsert> = {}) =>
  makeChef({
    fullName: "Robin van Test", firstName: "Robin", infix: "van", surname: "Test", dateOfBirth: "1990-05-06",
    employmentType: "both", applyingAs: "chef", idType: "passport", idExpiresAt: "2090-01-31",
    idNumberEncrypted: await encryptPii("SPECI2014"), bsnEncrypted: await encryptPii(BSN),
    ibanEncrypted: await encryptPii(IBAN), bankAccountHolderName: "R. van Test", ...more,
  });

test("the office fills in what is missing, also after the chef sent in the form", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ fullName: "Robin van Test", onboardingStatus: "submitted", street: "Dorpsstraat", houseNumber: "1", postcode: "1011 AB" });
  assert.equal(await codeOf((await opened(chef.id)).send(EVERYTHING)), "papers_saved");

  const row = await stored(chef.id);
  assert.equal(row.fullName, "Robin van Test");
  assert.deepEqual(
    [row.firstName, row.infix, row.surname, row.dateOfBirth, row.employmentType, row.applyingAs, row.idType, row.idExpiresAt, row.bankAccountHolderName],
    ["Robin", "van", "Test", "1990-05-06", "both", "chef", "passport", "2090-01-31", "R. van Test"],
  );
  assert.deepEqual(
    [await decryptPii(row.bsnEncrypted!), await decryptPii(row.ibanEncrypted!), await decryptPii(row.idNumberEncrypted!)],
    [BSN, IBAN, "SPECI2014"],
  );
  assert.equal(row.onboardingStatus, "submitted");
  const after = words((await opened(chef.id)).html);
  assert.match(after, /Mist: ID-kopie\./);
});

test("a number is stored encrypted, shown with only its end, and never in the log", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ fullName: "Robin van Test" });
  await codeOf((await opened(chef.id)).send(EVERYTHING));
  const row = await stored(chef.id);
  const [line] = await logged();
  const { html, section } = await opened(chef.id);
  for (const secret of [BSN, IBAN, "SPECI2014"]) {
    for (const [where, text] of Object.entries({ row: JSON.stringify(row), log: JSON.stringify(line), page: html })) {
      assert.ok(!text.includes(secret), `${where} shows a whole number`);
    }
  }
  assert.match(words(section), /Nu: •••• 333\./);
  assert.match(words(section), /Nu: •••• 4300\./);
  assert.match(words(section), /Nu: •••• 014\./);
  assert.deepEqual(line!.after, { changed: Object.keys(PAPERS) });
  assert.equal(JSON.stringify(line).includes("Robin"), false);
  assert.equal((await entityAuditTrail("chefs", chef.id))[0]!.label, "Papieren en betaalgegevens bijgewerkt");
});

test("one mistake and nothing is saved: every field that is wrong is named", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const said = await (await opened(chef.id)).send({
    ...EVERYTHING, bsn: "111222334", iban: "NL00ABNA0417164300", dateOfBirth: "2090-01-01", idExpiresAt: "2020-01-01", idType: "rijbewijs",
  });
  for (const part of [/BSN: ongeldig BSN/, /IBAN: ongeldig IBAN/, /Geboortedatum: /, /Vervaldatum ID-bewijs: /, /Soort ID-bewijs: /]) {
    assert.match(said, part);
  }
  assert.match(await (await opened(chef.id)).send({ dateOfBirth: "0090-05-06" }), /Geboortedatum: vul het jaar in met vier cijfers/);
  // Words where a number belongs are a mistake too, and what is right beside it waits.
  assert.match(await (await opened(chef.id)).send({ bsn: "volgt", iban: IBAN }), /^BSN: ongeldig BSN/);
  const row = await stored(chef.id);
  assert.deepEqual([row.bsnEncrypted, row.ibanEncrypted, row.dateOfBirth, row.firstName], [null, null, null, null]);
  assert.equal((await logged()).length, 0);
});

test("what was filled in already changes only with a reason, and the reason is in the log", async () => {
  await signIn({ role: "owner" });
  const chef = await fullChef();
  const { send } = await opened(chef.id);
  const said = await send({ iban: OTHER_IBAN, idType: "id_card" });
  assert.match(said, /^Reden: .*Soort ID-bewijs, IBAN\./);
  // Only one from the list: what somebody types could hold the number itself.
  assert.match(await send({ iban: OTHER_IBAN, reason: `was ${IBAN}` }), /^Reden: kies waarom je dit wijzigt/);
  assert.equal(await decryptPii((await stored(chef.id)).ibanEncrypted!), IBAN);

  assert.equal(await codeOf(send({ iban: OTHER_IBAN, reason: "new_details" })), "papers_saved");
  assert.equal(await decryptPii((await stored(chef.id)).ibanEncrypted!), OTHER_IBAN);
  assert.deepEqual((await logged()).map((line) => line.after), [{ changed: ["iban"], reason: "new_details" }]);
  // What was empty needs none, and then nothing that was sent along stands in the log.
  const empty = await makeChef();
  assert.equal(await codeOf((await opened(empty.id)).send({ bsn: BSN, reason: `is ${BSN}` })), "papers_saved");
  assert.deepEqual((await logged()).find((line) => line.resourceId === empty.id)!.after, { changed: ["bsn"] });
});

test("a form that nobody changed, or with the same number typed again, saves nothing", async () => {
  await signIn({ role: "owner" });
  const chef = await fullChef();
  const before = await stored(chef.id);
  assert.equal(await codeOf((await opened(chef.id)).send({})), "papers_same");
  assert.equal(await codeOf((await opened(chef.id)).send({ bsn: BSN, iban: "NL91 ABNA 0417 1643 00" })), "papers_same");
  assert.deepEqual(await stored(chef.id), before);
  assert.equal((await logged()).length, 0);
});

test("a number goes away with the box and a reason, never with an empty field", async () => {
  await signIn({ role: "owner" });
  const chef = await fullChef();
  const { send } = await opened(chef.id);
  assert.match(await send({ idNumberClear: "on" }), /^Reden: /);
  assert.match(await send({ idNumberClear: "on", idNumber: "NIEUW1234", reason: "new_details" }), /niet allebei/);
  assert.equal(await codeOf(send({ idNumberClear: "on", reason: "not_this_chef" })), "papers_saved");
  const row = await stored(chef.id);
  assert.equal(row.idNumberEncrypted, null);
  assert.equal(await decryptPii(row.bsnEncrypted!), BSN);
});

test("who does not do the payroll sees only whether payment details are there, and cannot write them", async () => {
  const planner = await signIn({ role: "planner" });
  const chef = await fullChef({ bankAccountHolderName: null, idNumberEncrypted: null });
  const { section, send } = await opened(chef.id);
  assert.match(words(section), /BSN: ingevuld.*IBAN: ingevuld.*Naam rekeninghouder: ontbreekt/);
  assert.doesNotMatch(section, /name="(bsn|iban|bankAccountHolderName)/);
  assert.ok(!section.includes("•••• 333") && !section.includes("4300"));

  assert.match(await send({ iban: OTHER_IBAN, reason: "new_details" }), /recht op payroll/);
  assert.match(await send({ bsnClear: "on", reason: "mistake" }), /recht op payroll/);
  assert.equal(await codeOf(send({ idNumber: "SPECI2014" })), "papers_saved");
  const row = await stored(chef.id);
  assert.equal(await decryptPii(row.ibanEncrypted!), IBAN);
  assert.equal(await decryptPii(row.idNumberEncrypted!), "SPECI2014");
  // Not in what the form remembers either.
  const rights = new Set(ROLE_GRANTS.planner);
  assert.deepEqual(Object.keys(openedPapers(chef, rights)).filter((f) => ["bsn", "iban", "bankAccountHolderName"].includes(f)), []);
  assert.deepEqual((await papersOnScreen(chef, rights)).bsn, { filled: true, value: "", masked: null });
  assert.ok(planner.id);
});

test("what a colleague saved meanwhile is not written over", async () => {
  await signIn({ role: "owner" });
  const chef = await fullChef();
  const [mine, theirs] = [await opened(chef.id), await opened(chef.id)];
  assert.equal(await codeOf(theirs.send({ iban: OTHER_IBAN, reason: "new_details" })), "papers_saved");
  assert.match(await mine.send({ iban: "NL02ABNA0123456789", reason: "new_details" }), /Iemand anders heeft deze gegevens net gewijzigd/);
  assert.equal(await decryptPii((await stored(chef.id)).ibanEncrypted!), OTHER_IBAN);
  // Another field is not in the way.
  assert.equal(await codeOf(mine.send({ idType: "id_card", reason: "mistake" })), "papers_saved");
});

test("two people who fill in the same number at once: one of them hears it", async () => {
  const me = await signIn({ role: "owner" });
  const chef = await makeChef();
  const save = (bsn: string) => {
    const form = new FormData();
    form.set("bsn", bsn);
    const rights = new Set(ROLE_GRANTS.owner);
    return saveChefPapers({ chefId: chef.id, form, opened: openedPapers(chef, rights), editorUserId: me.id, rights });
  };
  const results = await Promise.all([save(BSN), save(OTHER_BSN)]);
  assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
  assert.equal((await logged()).length, 1);
});

test("the last day of an ID comes from the approved copy once there is one", async () => {
  const me = await signIn({ role: "owner" });
  const chef = await fullChef();
  await db.insert(chefDocuments).values({
    chefId: chef.id, type: "id_document", status: "verified", expiresAt: new Date("2090-01-31T12:00:00Z"), filename: "p.pdf", r2Key: crypto.randomUUID(),
  });
  const { section, send } = await opened(chef.id);
  assert.doesNotMatch(section, /name="idExpiresAt"/);
  assert.ok(words(section).includes(DATE_FROM_COPY.slice(0, 50)));
  assert.equal(await codeOf(send({ idType: "id_card", reason: "mistake" })), "papers_saved");
  // An older page still has the field.
  assert.equal(await send({ idExpiresAt: "2095-01-31", reason: "new_details" }), DATE_FROM_COPY);
  assert.equal((await stored(chef.id)).idExpiresAt, "2090-01-31");
  assert.ok(me.id);
});

test("the name on every screen follows the parts, and half a name is refused", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ fullName: "Robin Test" });
  assert.match(await (await opened(chef.id)).send({ firstName: "Robin" }), /Voornaam en achternaam: vul ze allebei in/);
  // Another name than the one that stood there is a change like any other: with a reason, and named in the log.
  assert.match(await (await opened(chef.id)).send({ firstName: "Robin", surname: "Testers" }), /^Reden: .*Dit was al ingevuld: de naam Robin Test\./);
  assert.equal(await codeOf((await opened(chef.id)).send({ firstName: "Robin", surname: "Testers", reason: "mistake" })), "papers_saved");
  assert.equal((await stored(chef.id)).fullName, "Robin Testers");
  assert.deepEqual((await logged())[0]!.after, { changed: ["firstName", "surname", "fullName"], reason: "mistake" });
  // The parts of the same name need none, and neither does a first name at all.
  for (const fullName of ["Kim Kok", NO_NAME]) {
    const same = await makeChef({ fullName });
    assert.equal(await codeOf((await opened(same.id)).send({ firstName: "Kim", surname: "Kok" })), "papers_saved");
    assert.equal((await stored(same.id)).fullName, "Kim Kok");
  }
  // Filling in something else leaves a name alone that was typed as one line.
  const other = await fullChef({ fullName: "Robin van Testers", applyingAs: null });
  assert.equal(await codeOf((await opened(other.id)).send({ applyingAs: "chef" })), "papers_saved");
  assert.equal((await stored(other.id)).fullName, "Robin van Testers");
});

test("the page says so when a payment still goes to another account than the chef has now", async () => {
  await signIn({ role: "owner" });
  const chef = await fullChef();
  const [batch] = await db.insert(betaalbatches).values({ nummer: "BET-1", uitvoerDatum: "2027-01-04", status: "generated" }).returning();
  await db.insert(betaalbatchRegels).values({
    batchId: batch!.id, chefId: chef.id, bedragCents: 100, omschrijving: "x", naamSnapshot: "x", ibanEncrypted: chef.ibanEncrypted!,
  });
  assert.equal(await codeOf((await opened(chef.id)).send({ iban: OTHER_IBAN, reason: "new_details" })), "papers_old_account");
  // Back to the number that the payment goes to: then nothing is wrong.
  assert.equal(await codeOf((await opened(chef.id)).send({ iban: IBAN, reason: "mistake" })), "papers_saved");
  // Taken away first, and filled in later by somebody else.
  assert.equal(await codeOf((await opened(chef.id)).send({ ibanClear: "on", reason: "mistake" })), "papers_old_account");
  assert.equal(await codeOf((await opened(chef.id)).send({ iban: OTHER_IBAN })), "papers_old_account");
  const said = words(await show(await at(chef.id, { ok: "papers_old_account" }), "/admin"));
  assert.match(said, /nog niet bij de bank ingediend\? Annuleer dan de batch.*Staat het al bij de bank\? Annuleer de batch dan niet/);
  await db.update(betaalbatches).set({ status: "paid" });
  assert.equal(await codeOf((await opened(chef.id)).send({ iban: "NL02ABNA0123456789", reason: "new_details" })), "papers_saved");
});

test("a question to the chef about the same field is closed", async () => {
  await signIn({ role: "owner" });
  const chef = await fullChef({ ibanEncrypted: null });
  await db.insert(profileDataRequests).values({ chefId: chef.id, requestedFields: ["IBAN"], channel: "email" });
  assert.equal(await codeOf((await opened(chef.id)).send({ iban: IBAN })), "papers_saved");
  assert.deepEqual((await db.select().from(profileDataRequests)).map((r) => r.status), ["completed"]);
});

test("who may see chefs but not change them saves nothing", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const { send } = await opened(chef.id);
  await signIn({ role: "reader", grants: ["chefs.read", "payroll.write"] });
  assert.equal(await codeOf(send(EVERYTHING)), null);
  assert.equal((await stored(chef.id)).bsnEncrypted, null);
  assert.equal((await logged()).length, 0);
});

test("from zzp to payroll: the client of a shift to come reads it, as when the chef changes it", async () => {
  flags.WAADI_NOTICE_ENABLED = "true";
  await signIn({ role: "planner" });
  const chef = await makeChef({ employmentType: "zzp" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, startsAt: new Date("2099-03-02T09:00:00Z") });
  await makePlacement({ shiftId: shift.id, chefId: chef.id, clientConfirmationSentAt: new Date() });
  mails.length = 0;
  await codeOf((await opened(chef.id)).send({ employmentType: "payroll", reason: "other_agreement" }));
  assert.deepEqual(mails.map((mail) => mail.to), [[client.email]]);
});

test("while looking along as somebody else nothing is saved", async () => {
  const me = await signIn({ role: "owner" });
  const chef = await makeChef();
  const { send } = await opened(chef.id);
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  assert.match(await send(EVERYTHING), /terwijl je met iemand meekijkt/);
  assert.equal((await stored(chef.id)).bsnEncrypted, null);
});

test("a chef who was removed gets nothing, and has no form", async () => {
  const me = await signIn({ role: "owner" });
  const chef = await makeChef();
  const { send, html: before } = await opened(chef.id);
  assert.match(before, /href="#papieren"/);
  await db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, chef.id));
  assert.match(await send(EVERYTHING), /bestaat niet \(meer\)/);
  const html = await show(await at(chef.id), "/admin");
  assert.doesNotMatch(html, /papieren"|name="bsn"/);
  assert.ok(me.id);
});

test("the assistant has no way to these fields", () => {
  for (const { column } of Object.values(PAPERS)) assert.equal(Object.hasOwn(CHEF_FIELDS, column), false, column);
  const root = join(process.cwd(), "src/lib/ai");
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (/\.tsx?$/.test(file)) assert.ok(!readFileSync(join(root, file), "utf8").includes("chef-papers-edit"), file);
  }
});
