/** Asking a chef for missing data: a mail with the way to the own page, and a request that closes by itself. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { and, eq } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import AvailabilityPage from "@/app/(chef)/chef/availability/page";
import { submitOnboardingAction } from "@/app/(chef)/chef/onboarding/actions";
import ChefProfileCompleetPage from "@/app/(chef)/chef/profile/compleet/page";
import ChefProfilePage from "@/app/(chef)/chef/profile/page";
import { db } from "@/lib/db/client";
import {
  chefDocuments,
  chefs,
  contactLogs,
  emailMessages,
  formFields,
  forms,
  formSections,
  profileDataRequests,
  users,
} from "@/lib/db/schema";
import {
  createProfileDataRequest,
  DATA_FIELDS,
  FIELD_LABELS,
  settleDataRequests,
} from "@/lib/domain/profile-data-requests";
import { getOnboardingReadiness, getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";
import { actor, ask, refusal, tools } from "./_tools";

useDatabase();
afterEach(() => void ((env as Record<string, unknown>).DOCUMENT_REVIEW_REQUIRED = undefined));

/** A chef with everything there. Leave something out to have it missing. */
const COMPLETE = {
  firstName: "Chef", surname: "Een", dateOfBirth: "1990-01-01", bsnEncrypted: "x", ibanEncrypted: "x",
  bankAccountHolderName: "Chef Een", idType: "passport", idNumberEncrypted: "x", idExpiresAt: "2090-01-01",
  street: "Straat", houseNumber: "1", postcode: "1011 AB", applyingAs: "chef", employmentType: "payroll",
  vakniveau: "sous_chef", city: "Utrecht", hourlyRateMinCents: 3000, segments: ["hotel"], yearsExperience: 4,
  specialties: "patisserie", languages: ["nl"], transportMode: "car", preferences: ["hotels"], onboardingStatus: "submitted",
} satisfies Partial<typeof chefs.$inferInsert>;

async function chefWithLogin(chef: Partial<typeof chefs.$inferInsert> = {}, status: "active" | "invited" | "disabled" = "active") {
  const user = await makeUser({ kind: "chef", status });
  const row = await makeChef({ ...COMPLETE, userId: user.id, ...chef });
  return row;
}
const passport = (chefId: string) =>
  db.insert(chefDocuments).values({ chefId, type: "id_document", status: "verified", filename: "p.pdf", r2Key: crypto.randomUUID() });
const requests = (chefId: string) => db.select().from(profileDataRequests).where(eq(profileDataRequests.chefId, chefId));
const page = (id: string, query: Record<string, string> = {}) =>
  ChefPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
const filled = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
};
const readable = (html: string) => words(html.replace(/<(style|head)[^>]*>.*?<\/\1>/gs, " "));

test("the button on the chef page mails the way to the own page, and names kinds of data only", async () => {
  await signIn({ role: "owner" });
  const chef = await chefWithLogin({ bsnEncrypted: null, ibanEncrypted: null, bankAccountHolderName: null, idNumberEncrypted: null, postcode: null });
  const screen = await page(chef.id);
  const fields = /name="fields" value="([^"]*)"/.exec(await show(screen))![1]!;
  assert.equal(
    await redirectOf(actionOf(screen, { prop: "doRequestData" })(filled({ fields }))),
    `/admin/business/chefs/${chef.id}?ok=data_asked`,
  );

  const [mail, ...more] = mails;
  assert.equal(more.length, 0);
  assert.deepEqual(mail!.to, [chef.email]);
  assert.deepEqual([...mail!.html.matchAll(/href="(https:\/\/app[^"]*)"/g)].map((m) => m[1]), ["https://app.test.invalid/chef/profile/compleet"]);
  const text = readable(mail!.html);
  assert.match(text, /Adres · Gegevens voor de uitbetaling · Identiteitsbewijs · Postcode/);
  assert.match(text, /Log in en vul ze aan op je eigen pagina\. Stuur nooit een BSN of een kopie van je ID per mail\./);
  assert.doesNotMatch(text.replace(/Stuur nooit een BSN/, ""), /BSN|IBAN|nummer ID|jotform/i);

  const [row] = await requests(chef.id);
  assert.deepEqual([row!.status, row!.channel], ["sent", "email"]);
  assert.deepEqual(row!.requestedFields, ["adres", "BSN", "IBAN", "rekeninghouder", "ID-nummer", "ID-kopie", "postcode"]);
  const [sent] = await db.select().from(emailMessages);
  assert.deepEqual([sent!.toEmail, sent!.entityId], [chef.email, chef.id]);

  const after = words(await show(await page(chef.id, { ok: "data_asked" })));
  assert.match(after, /Gegevens aanvullen · e-mail · verzonden/);
  assert.doesNotMatch(after, /profile_update|Jotform/i);
});

test("a chef who cannot log in gets nothing, and the office reads why", async () => {
  await signIn({ role: "owner" });
  const withoutLogin = await makeChef({ ...COMPLETE, postcode: null });
  for (const chef of [await chefWithLogin({ postcode: null }, "invited"), await chefWithLogin({ postcode: null }, "disabled"), withoutLogin]) {
    const ask = actionOf(await page(chef.id), { prop: "doRequestData" });
    const to = await redirectOf(ask(filled({ fields: "postcode" })));
    assert.equal(to, `/admin/business/chefs/${chef.id}?err=data_no_login`);
    assert.match(words(await show(await page(chef.id, { err: "data_no_login" }))), /kan nog niet inloggen\. Nodig hem eerst uit/);
  }
  assert.equal(mails.length, 0);
  assert.equal(await db.$count(profileDataRequests), 0);
  assert.equal(await db.$count(contactLogs), 0);

  // Calling is still possible, and is written down.
  const noted = await createProfileDataRequest({ chefId: withoutLogin.id, requestedFields: ["postcode"], channel: "whatsapp", createdBy: (await makeUser()).id });
  assert.ok(noted.ok);
  assert.equal(mails.length, 0);
});

test("only what is on the list is asked for, and a mail that is refused is not called sent", async (t) => {
  t.mock.method(console, "error", () => {});
  const createdBy = (await makeUser()).id;
  const chef = await chefWithLogin({ languages: null, transportMode: null });
  const ask = (requestedFields: string[]) => createProfileDataRequest({ chefId: chef.id, requestedFields, createdBy });
  const nothing = await ask(["wachtwoord", "constructor"]);
  assert.deepEqual([nothing.ok, !nothing.ok && nothing.reason, mails.length], [false, "nothing_asked", 0]);
  assert.ok((await ask(["talen", "wachtwoord", "talen"])).ok);
  assert.deepEqual((await requests(chef.id))[0]!.requestedFields, ["talen"]);
  assert.doesNotMatch(mails[0]!.html, /wachtwoord/);

  mailService.refuse = "daily limit";
  const refused = await ask(["vervoer"]);
  assert.deepEqual(!refused.ok && refused.reason, "not_sent");
  assert.deepEqual((await requests(chef.id)).map((r) => r.status).sort(), ["failed", "sent"]);
});

test("what is there already is not asked for, also from a page that was open a while", async () => {
  await signIn({ role: "owner" });
  const chef = await chefWithLogin({ languages: null, transportMode: null });
  await passport(chef.id);
  const press = actionOf(await page(chef.id), { prop: "doRequestData" });
  // The chef filled in one of the two meanwhile.
  await db.update(chefs).set({ languages: ["nl"] }).where(eq(chefs.id, chef.id));
  assert.match(await redirectOf(press(filled({ fields: "talen,vervoer" }))), /ok=data_asked/);
  assert.match(readable(mails[0]!.html), /Nog nodig Vervoer Log in/);
  assert.deepEqual((await requests(chef.id))[0]!.requestedFields, ["vervoer"]);

  await db.update(chefs).set({ transportMode: "car" }).where(eq(chefs.id, chef.id));
  assert.match(await redirectOf(press(filled({ fields: "talen,vervoer" }))), /err=data_nothing/);
  assert.equal(mails.length, 1);
  assert.equal((await requests(chef.id)).length, 1);
});

test("two presses on the button are one mail, and another question is a new one", async () => {
  await signIn({ role: "owner" });
  const chef = await chefWithLogin({ languages: null, transportMode: null });
  const press = actionOf(await page(chef.id), { prop: "doRequestData" });
  for (const fields of ["talen,vervoer", "vervoer,talen"]) {
    assert.match(await redirectOf(press(filled({ fields }))), /ok=data_asked/);
  }
  assert.deepEqual([mails.length, (await requests(chef.id)).length, await db.$count(contactLogs)], [1, 1, 1]);
  await redirectOf(press(filled({ fields: "talen" })));
  assert.equal(mails.length, 2);
});

test("a question for a new ID stays open until the office approved one that is still valid", async () => {
  const ctx = await actor();
  const chef = await chefWithLogin({ idExpiresAt: "2020-01-01" });
  const copies = () =>
    db.insert(chefDocuments).values((["id_copy_front", "id_copy_back"] as const).map((type) => ({ chefId: chef.id, type, filename: "p.pdf", r2Key: crypto.randomUUID() })));
  await copies();
  const { data, summary } = await ask<{ fields: string[] }>("chefs.request_profile_data", { chefId: chef.id, fields: ["ID-kopie", "talen"] }, ctx);
  assert.deepEqual(data.fields, ["ID-kopie"]);
  assert.match(summary, /aan te vullen: Kopie ID-bewijs\./);
  await copies();
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "id_document", filename: "p.pdf", r2Key: crypto.randomUUID() });
  assert.equal(await settleDataRequests(chef.id), 0, "a new copy that nobody looked at says nothing about the date");
  await db.update(chefs).set({ idExpiresAt: "2090-01-01" }).where(eq(chefs.id, chef.id));
  assert.equal(await settleDataRequests(chef.id), 1);
});

test("everything that can be missing has a word, also in the tools", () => {
  const all = [
    ...Object.values(getProfileCompleteness({})).flat(),
    ...getOnboardingReadiness({}).missingCritical,
  ].filter((x): x is string => typeof x === "string" && x !== "onbruikbaar");
  assert.deepEqual([...all].sort(), [...DATA_FIELDS].sort());
  for (const field of DATA_FIELDS) assert.ok(FIELD_LABELS[field]);

  const input = tools.get("chefs.request_profile_data")!.input;
  assert.ok(input.safeParse({ chefId: crypto.randomUUID(), fields: ["BSN", "postcode"] }).success);
  assert.ok(!input.safeParse({ chefId: crypto.randomUUID(), fields: ["wachtwoord"] }).success);
  for (const tool of tools.values()) assert.doesNotMatch(tool.description, /jotform|intakeformulier/i, tool.name);
});

test("the assistant asks everybody who can log in, and names who cannot", async () => {
  const ctx = await actor();
  const can = await chefWithLogin({ ibanEncrypted: null, fullName: "Chef Wel" });
  const cannot = await chefWithLogin({ ibanEncrypted: null, fullName: "Chef Niet" }, "invited");
  for (const chef of [can, cannot]) await passport(chef.id);
  const { data, summary } = await ask<{ sent: number; noLogin: string[] }>("onboarding.request_missing", {}, ctx);
  assert.deepEqual([data.sent, data.noLogin], [1, ["Chef Niet"]]);
  assert.match(summary, /1 chef\(s\) een verzoek gestuurd.*nog niet kan inloggen: Chef Niet/);
  assert.deepEqual(mails.map((m) => m.to), [[can.email]]);
  assert.equal((await requests(cannot.id)).length, 0);

  assert.match(await refusal("onboarding.request_missing", { chefId: cannot.id }, ctx), /kan nog niet inloggen/);
  assert.match(await refusal("chefs.request_profile_data", { chefId: cannot.id, fields: ["IBAN"] }, ctx), /kan nog niet inloggen/);
  assert.equal(mails.length, 1);
});

test("an ID that waits for the office is not asked for again", async () => {
  (env as Record<string, unknown>).DOCUMENT_REVIEW_REQUIRED = "true";
  const ctx = await actor();
  const chef = await chefWithLogin();
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "id_document", filename: "p.pdf", r2Key: "p" });
  const { data, summary } = await ask<{ sent: number }>("onboarding.request_missing", {}, ctx);
  assert.equal(data.sent, 0);
  assert.match(summary, /niets te vragen: bij 1 chef\(s\) is het ID-bewijs binnen en wacht het op controle door kantoor/);
  assert.equal(mails.length, 0);
});

test("the assistant says about one chef what its list of all chefs says", async () => {
  const ctx = await actor();
  const RAN_OUT = { idExpiresAt: "2020-01-01" };
  const complete = await chefWithLogin({ fullName: "Chef Compleet" });
  const ranOut = await chefWithLogin({ fullName: "Chef Verlopen", ...RAN_OUT });
  const waits = await chefWithLogin({ fullName: "Chef Wacht", ...RAN_OUT });
  const more = await chefWithLogin({ fullName: "Chef Meer", ...RAN_OUT, ibanEncrypted: null });
  for (const chef of [complete, ranOut, waits, more]) await passport(chef.id);
  await db.insert(chefDocuments).values({ chefId: waits.id, type: "id_document", filename: "nieuw.pdf", r2Key: crypto.randomUUID() });

  type Status = { chefId: string; chef: string; missing: string[]; ready: boolean };
  const { data } = await ask<{ count: number; chefs: Status[] }>("onboarding.missing", {}, ctx);
  assert.deepEqual(data.chefs.map((c) => c.chef).sort(), ["Chef Meer", "Chef Verlopen", "Chef Wacht"]);
  for (const listed of data.chefs) {
    const one = await ask<Status>("onboarding.missing", { chefId: listed.chefId }, ctx);
    assert.deepEqual(one.data, listed);
    assert.match(one.summary, new RegExp(`^${listed.chef} mist nog: .*ID verlopen`));
    assert.doesNotMatch(one.summary, /compleet/);
  }
  assert.equal(
    (await ask("onboarding.missing", { chefId: complete.id }, ctx)).summary,
    "Chef Compleet is compleet — alle verplichte gegevens aanwezig.",
  );
});

test("the assistant asks one chef for a new ID when the old one ran out, unless the office has it", async () => {
  const ctx = await actor();
  const ranOut = await chefWithLogin({ idExpiresAt: "2020-01-01" });
  const waits = await chefWithLogin({ idExpiresAt: "2020-01-01" });
  const complete = await chefWithLogin();
  for (const chef of [ranOut, waits, complete]) await passport(chef.id);
  await db.insert(chefDocuments).values({ chefId: waits.id, type: "id_document", filename: "nieuw.pdf", r2Key: crypto.randomUUID() });
  const askOne = (chefId: string) => ask<{ sent: number }>("onboarding.request_missing", { chefId }, ctx);

  assert.equal((await askOne(ranOut.id)).data.sent, 1);
  assert.deepEqual((await requests(ranOut.id)).map((r) => r.requestedFields), [["ID-vervaldatum", "ID-kopie"]]);
  assert.match((await askOne(waits.id)).summary, /niets te vragen: bij 1 chef\(s\) is het ID-bewijs binnen/);
  assert.match((await askOne(complete.id)).summary, /al compleet/);
  assert.deepEqual(mails.map((m) => m.to), [[ranOut.email]]);
});

test("the assistant says nothing about a chef who was removed, and asks him nothing", async () => {
  const ctx = await actor();
  const chef = await chefWithLogin({ ibanEncrypted: null, deletedAt: new Date() });
  for (const tool of ["onboarding.missing", "onboarding.request_missing"]) {
    assert.match(await refusal(tool, { chefId: chef.id }, ctx), /bestaat niet \(meer\)/);
  }
  assert.equal(mails.length, 0);
});

test("asking everybody says how many were left out because their new ID is with the office", async () => {
  const ctx = await actor();
  const RAN_OUT = { idExpiresAt: "2020-01-01" };
  const asked = await chefWithLogin({ fullName: "Chef Verlopen", ...RAN_OUT });
  const waiting = [await chefWithLogin(RAN_OUT), await chefWithLogin(RAN_OUT)];
  for (const chef of [asked, ...waiting]) await passport(chef.id);
  await db.insert(chefDocuments).values(waiting.map(({ id }) => ({ chefId: id, type: "id_document" as const, filename: "nieuw.pdf", r2Key: crypto.randomUUID() })));

  const { data, summary } = await ask<{ sent: number; idWithOffice: number }>("onboarding.request_missing", {}, ctx);
  assert.deepEqual([data.sent, data.idWithOffice], [1, 2]);
  assert.match(summary, /^1 chef\(s\) een verzoek gestuurd.* 2 chef\(s\) niets gevraagd: .*het nieuwe is al binnen en wacht op controle door kantoor\.$/);
  assert.deepEqual(mails.map((m) => m.to), [[asked.email]]);
  assert.deepEqual((await requests(asked.id))[0]!.requestedFields, ["ID-vervaldatum", "ID-kopie"]);
  assert.doesNotMatch((await ask("onboarding.request_missing", { chefId: asked.id }, ctx)).summary, /niets gevraagd/);
});

test("a chef who misses only the IBAN finds it on the page, with the office to call once the form is in", async () => {
  const { chef } = await chefLogin({ ...COMPLETE, ibanEncrypted: null });
  await passport(chef.id);
  const compleet = async () => show(await ChefProfileCompleetPage(), "/chef/profile/compleet");
  const sentIn = await compleet();
  assert.match(words(sentIn), /inplannen en uitbetalen IBAN ?: dit vult het kantoor in\. Bel /);
  assert.match(words(sentIn), /Stuur nooit een BSN of een kopie van je ID per mail/);

  await db.update(chefs).set({ onboardingStatus: "in_progress" }).where(eq(chefs.id, chef.id));
  const open = await compleet();
  assert.match(words(open), /inplannen en uitbetalen IBAN Naar je onboarding/);
  assert.match(open, /href="\/chef\/onboarding"/);

  await db.update(chefs).set({ ibanEncrypted: "geheim-nummer" }).where(eq(chefs.id, chef.id));
  const done = await compleet();
  assert.doesNotMatch(words(done), /inplannen en uitbetalen/);
  assert.doesNotMatch(done, /geheim-nummer/);
});

test("a request closes once the last thing it asked for is there, and not before", async () => {
  const createdBy = (await makeUser()).id;
  const { chef } = await chefLogin({ ...COMPLETE, city: null, transportMode: null });
  await passport(chef.id);
  const ask = async (fields: string[]) => {
    const res = await createProfileDataRequest({ chefId: chef.id, requestedFields: fields, createdBy });
    assert.ok(res.ok);
    return res.id;
  };
  const both = await ask(["stad", "vervoer"]);
  const city = await ask(["stad"]);
  const other = await chefWithLogin({ city: null });
  assert.ok((await createProfileDataRequest({ chefId: other.id, requestedFields: ["stad"], createdBy })).ok);
  const state = async () =>
    new Map((await db.select().from(profileDataRequests)).map((r) => [r.id, [r.status, r.completedAt !== null]]));

  const save = async (fields: Record<string, string>) =>
    redirectOf(actionOf(await ChefProfilePage({ searchParams: Promise.resolve({}) }), { prop: "saveAction" })(filled({ languages: "nl", ...fields })));
  await save({ city: "Utrecht" });
  assert.deepEqual([(await state()).get(both), (await state()).get(city)], [["sent", false], ["completed", true]]);
  await save({ city: "Utrecht", transportMode: "ebike" });
  assert.deepEqual((await state()).get(both), ["completed", true]);
  assert.deepEqual((await requests(other.id)).map((r) => r.status), ["sent"]);

  // It stays closed when the chef empties the field later: the office asks again if it matters.
  await save({});
  assert.deepEqual((await state()).get(both), ["completed", true]);
});

test("saving the preferences closes a request for them", async () => {
  const createdBy = (await makeUser()).id;
  const { chef } = await chefLogin({ ...COMPLETE, preferences: null });
  await passport(chef.id);
  assert.ok((await createProfileDataRequest({ chefId: chef.id, requestedFields: ["voorkeuren"], createdBy })).ok);
  const screen = await AvailabilityPage({ searchParams: Promise.resolve({}) });
  const save = async (fields: Record<string, string>) => {
    assert.equal(await redirectOf(actionOf(screen, { button: "Voorkeuren opslaan" })(filled(fields))), "/chef/availability?ok=prefs#voorkeuren");
    return (await requests(chef.id)).map((r) => r.status);
  };
  assert.deepEqual(await save({}), ["sent"]);
  assert.deepEqual(await save({ preferences: "hotels" }), ["completed"]);
  const read = async (ok?: string) => words(await show(await AvailabilityPage({ searchParams: Promise.resolve({ ok }) })));
  assert.match(await read("prefs"), /Je voorkeuren zijn opgeslagen\./);
  assert.doesNotMatch(await read(), /zijn opgeslagen/);
});

test("sending in the onboarding closes the request too", async () => {
  await db.insert(forms).values({ id: "f", slug: "chef-onboarding", title: "f", status: "published" });
  await db.insert(formSections).values({ id: "s", formId: "f", title: "s" });
  await db.insert(formFields).values({
    id: "x", formId: "f", sectionId: "s", key: "iban", type: "iban", label: "IBAN", required: true, kind: "system", systemKey: "chef.iban",
  });
  const { user, chef } = await chefLogin({ ...COMPLETE, ibanEncrypted: null, onboardingStatus: "in_progress" });
  await passport(chef.id);
  assert.ok((await createProfileDataRequest({ chefId: chef.id, requestedFields: ["IBAN"], createdBy: user.id })).ok);
  assert.deepEqual(await submitOnboardingAction({ iban: "NL91ABNA0417164300" }), { ok: true });
  assert.deepEqual((await requests(chef.id)).map((r) => r.status), ["completed"]);
});

test("an old request with words that are not on the list neither closes nor breaks anything", async () => {
  const chef = await chefWithLogin();
  await db.insert(profileDataRequests).values([
    { chefId: chef.id, requestedFields: ["telefoonnummer"], status: "sent" },
    { chefId: chef.id, requestedFields: null, status: "sent" },
  ]);
  assert.equal(await settleDataRequests(chef.id), 0);
  await db.delete(users).where(and(eq(users.id, chef.userId!)));
  assert.equal(await settleDataRequests(chef.id), 0);
});
