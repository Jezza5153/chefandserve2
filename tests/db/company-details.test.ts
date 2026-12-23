/** Our own company details: who may fill them in, what is refused, and who hears about a new account. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import CompanyDetailsPage from "@/app/(admin)/admin/business/bedrijfsgegevens/page";
import { getCompanyDetails, missingCompanyDetails } from "@/lib/company-details";
import { db } from "@/lib/db/client";
import { auditLog, businessSettings, notifications, roles, userRoles } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { COMPANY, fillCompany } from "./_company";
import { actionOn, form, read } from "./_hours";

useDatabase();

const openPage = (query: { ok?: string } = {}) => CompanyDetailsPage({ searchParams: Promise.resolve(query) });
/** Save the form as somebody has it open: the address it goes to, or the sentence it answers with. */
async function save(fields: Record<string, string>, page?: unknown) {
  const action = actionOn(page ?? (await openPage()), "save");
  return action(null, form(fields)).catch((e) => redirectOf(Promise.reject(e))) as Promise<string>;
}
const SAVED = "/admin/business/bedrijfsgegevens?ok=saved";
/** One digit short, with check digits that are right. */
const SHORT = "NL26TEST012345678";
const OTHER = "BE68539007547034";

test("the office fills them in, and what is not known yet may stay empty", async () => {
  await signIn({ role: "owner" });
  assert.match(await read(await openPage()), /Er kan nog geen factuur weg\. Nog in te vullen: Naam van het bedrijf, .*Btw-nummer, IBAN, Naam bij de rekening\./);

  const typed = {
    ...COMPANY, postcode: "1234ab", kvk: "1234 5678", btw: "nl123456789b01", iban: "nl13 test 0123 4567 89", ibanAgain: "NL13 TEST 0123 4567 89",
  };
  assert.equal(await save({ ...typed, btw: "" }), SAVED);
  assert.deepEqual(await getCompanyDetails(), { ...COMPANY, btw: "" });
  assert.match(await read(await openPage({ ok: "saved" })), /Opgeslagen\. .* Nog in te vullen: Btw-nummer\./);

  assert.equal(await save(typed), SAVED);
  assert.deepEqual(missingCompanyDetails(await getCompanyDetails()), []);
  assert.doesNotMatch(await read(await openPage()), /nog geen factuur weg/);
});

test("the public site is shown beside the fields, never filled in", async () => {
  await signIn({ role: "owner" });
  const page = await openPage();
  assert.match(await read(page), /Op de website staat nu: \d{8}\./);
  assert.deepEqual(await getCompanyDetails(), Object.fromEntries(Object.keys(COMPANY).map((field) => [field, ""])));
});

test("a mistake is named and nothing is saved", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const before = await getCompanyDetails();
  const refused = async (fields: Record<string, string>, why: RegExp) => {
    assert.match(await save({ ...COMPANY, ...fields }), why);
    assert.deepEqual(await getCompanyDetails(), before);
  };
  await refused({ iban: "NL14TEST0123456789", ibanAgain: "NL14TEST0123456789", city: "Elders" }, /^IBAN: dit is geen goed rekeningnummer\./);
  await refused({ iban: SHORT, ibanAgain: SHORT }, /^IBAN: dit is geen goed rekeningnummer\./);
  await refused({ iban: OTHER }, /^IBAN nog een keer: typ het nieuwe rekeningnummer hier nog eens\./);
  await refused({ iban: OTHER, ibanAgain: COMPANY.iban }, /^IBAN nog een keer: /);
  await refused(
    { kvk: "1234567", btw: "NL12345678B01", postcode: "0123 AB", bic: "ABC" },
    /^Postcode: .* KvK-nummer: .* Btw-nummer: .* BIC: /,
  );
  assert.deepEqual(await db.select().from(notifications), []);
});

test("a new account number: every owner gets a bell, and the log holds the last four digits", async () => {
  await fillCompany();
  const owner = await signIn({ role: "owner" });
  const [role] = await db.select().from(roles).where(eq(roles.key, "owner"));
  const [second, gone, planner] = [
    await makeUser({ status: "active" }),
    await makeUser({ status: "disabled" }),
    await makeUser({ status: "active" }),
  ];
  await db.insert(userRoles).values([second!, gone!].map((user) => ({ userId: user.id, roleId: role!.id })));

  assert.equal(await save({ ...COMPANY, iban: OTHER, ibanAgain: OTHER }), SAVED);
  const bells = await db.select().from(notifications);
  assert.deepEqual(bells.map((bell) => bell.userId).sort(), [owner.id, second!.id].sort());
  assert.ok(!bells.some((bell) => bell.userId === planner!.id));
  assert.match(bells[0]!.body!, /Het eindigt nu op 7034 \(het was 6789\)/);
  assert.equal(bells[0]!.actionUrl, "/admin/business/bedrijfsgegevens");

  const [logged, ...more] = await db.select().from(auditLog).where(eq(auditLog.resourceId, "company_details"));
  assert.equal(more.length, 0);
  assert.deepEqual([logged!.before, logged!.after], [{ iban: "•••• 6789" }, { iban: "•••• 7034" }]);
  const everything = JSON.stringify([logged, bells]);
  for (const iban of [OTHER, COMPANY.iban]) assert.ok(!everything.includes(iban));
  assert.deepEqual(mails, []);

  // Another field does not ring a bell.
  assert.equal(await save({ ...COMPANY, iban: OTHER, city: "Elders" }), SAVED);
  assert.equal((await db.select().from(notifications)).length, bells.length);
});

test("two colleagues have the form open: what the first one saved stays", async () => {
  await signIn({ role: "owner" });
  await fillCompany();
  const [first, second] = [await openPage(), await openPage()];
  assert.equal(await save({ ...COMPANY, iban: OTHER, ibanAgain: OTHER }, first), SAVED);
  assert.equal(await save({ ...COMPANY, street: "Proefstraat 2" }, second), SAVED);
  const now = await getCompanyDetails();
  assert.deepEqual([now.iban, now.street], [OTHER, "Proefstraat 2"]);
});

test("a planner cannot open or save them, and nobody can while viewing as somebody else", async () => {
  const me = await signIn({ role: "owner", grants: ["settings.write"] });
  const page = await openPage();
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  assert.match(await save({ ...COMPANY, ibanAgain: COMPANY.iban }, page), /niets opgeslagen.*meekijkt/);
  cookieJar.clear();

  await signIn({ role: "planner" });
  assert.equal(await redirectOf(openPage()), "/admin/planning");
  assert.equal(await save({ ...COMPANY, ibanAgain: COMPANY.iban }, page), "/admin/planning");
  assert.deepEqual(await db.select().from(businessSettings), []);
});
