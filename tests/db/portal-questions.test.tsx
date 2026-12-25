/** The questions chefs and clients ask most: one answer on the start page, on the page itself and from the assistant. */
import { newPageView } from "./_request-cache";

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { eq } from "drizzle-orm";

import ChefDocumentsPage from "@/app/(chef)/chef/documenten/page";
import ChefHomePage from "@/app/(chef)/chef/page";
import ChefProfileCompleetPage from "@/app/(chef)/chef/profile/compleet/page";
import ClientHomePage from "@/app/(client)/client/page";
import ClientShiftPage from "@/app/(client)/client/shifts/[shiftId]/page";
import { db } from "@/lib/db/client";
import { chefDocuments, chefInvoiceItems, chefInvoices, chefs, clients, placements, profileChangeRequests, shiftHourCorrections, shifts } from "@/lib/db/schema";
import { chefAnswers, clientAnswers } from "@/lib/domain/portal-questions";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { getDict } from "@/lib/i18n/get-dict";
import { site } from "@/lib/site";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, signIn } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";
import { actor, ask } from "./_tools";

useDatabase();
const flags = env as Record<string, unknown>;
const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const NOW = dutch("2027-01-06", "12:00");
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  flags.PORTAL_QUESTIONS_ENABLED = "true";
});
afterEach(() => {
  mock.timers.reset();
  for (const name of ["PORTAL_QUESTIONS_ENABLED", "I18N_ENABLED", "CLIENT_PORTAL_NEW_ENABLED", "HOURS_CORRECTION_NOTICE_ENABLED"]) delete flags[name];
  cookieJar.clear();
});

/** A chef with everything there but the papers. */
const COMPLETE = {
  firstName: "Chef", surname: "Een", dateOfBirth: "1990-01-01", bsnEncrypted: "x", ibanEncrypted: "x", phone: "0600000000",
  bankAccountHolderName: "Chef Een", idType: "passport", idNumberEncrypted: "x", idExpiresAt: "2090-01-01",
  street: "Straat", houseNumber: "1", postcode: "1011 AB", applyingAs: "chef", employmentType: "payroll",
  vakniveau: "sous_chef", city: "Utrecht", hourlyRateMinCents: 3000, segments: ["hotel"], yearsExperience: 4,
  specialties: "patisserie", languages: ["nl"], transportMode: "car", preferences: ["hotels"], onboardingStatus: "submitted",
} satisfies Partial<typeof chefs.$inferInsert>;
const passport = (chefId: string) =>
  db.insert(chefDocuments).values({ chefId, type: "id_document", status: "verified", filename: "p.pdf", r2Key: crypto.randomUUID() });

type Job = { client?: Partial<typeof clients.$inferInsert> & { id?: string }; headcount?: number; status?: "accepted" | "confirmed" | "completed" };
/** This chef on a shift from 10:00 to 18:00, by default at Hotel Noord. */
async function shiftOf(chefId: string, day: string, v: Job = {}) {
  const client = v.client?.id
    ? { id: v.client.id }
    : await makeClient({ companyName: "Hotel Noord", shiftAddress: "Havenstraat 1", city: "Amsterdam", ...v.client });
  const shift = await makeShift({
    clientId: client.id, status: "filled", headcount: v.headcount ?? 1, startsAt: dutch(day, "10:00"), endsAt: dutch(day, "18:00"),
  });
  const placement = await makePlacement({ shiftId: shift.id, chefId, status: v.status ?? "confirmed" });
  return { client, shift, placement };
}
type Status = NonNullable<Parameters<typeof makeHours>[0]["status"]>;
/** Hours for a shift of that day: € 28 an hour, eight hours unless it says otherwise. */
async function hoursOf(chefId: string, day: string, status: Status, more: Partial<Parameters<typeof makeHours>[0]> & { client?: Job["client"] } = {}) {
  const { client: at, ...hours } = more;
  const { client, shift, placement } = await shiftOf(chefId, day, { status: "completed", client: at });
  return makeHours({
    placementId: placement.id, shiftId: shift.id, chefId, clientId: client.id, status,
    startedAt: shift.startsAt, endedAt: shift.endsAt, ...hours,
  });
}

const spaced = (text: string) => text.replace(/\s/g, " ");
const forChef = async (chefId: string, locale: "nl" | "en" = "nl") =>
  (await chefAnswers({ chefId, now: NOW, locale })).map((a) => ({ ...a, text: spaced(a.lines.join(" ")) }));
const forClient = async (clientId: string) => {
  newPageView();
  return (await clientAnswers({ clientId, now: NOW })).map((a) => ({ ...a, text: a.lines.join(" ") }));
};
const chefHome = async () => {
  newPageView();
  return show(await ChefHomePage({ searchParams: Promise.resolve({}) }), "/chef");
};
const clientHome = async () => {
  newPageView();
  return show(await ClientHomePage(), "/client");
};
async function clientLogin(v: Partial<typeof clients.$inferInsert> = {}) {
  const user = await signIn({ user: { kind: "client" } });
  return makeClient({ userId: user.id, onboardingStatus: "submitted", ...v });
}

/* ---------- the five answers ---------- */

test("five questions, five answers with what is in the system", async () => {
  const { chef } = await chefLogin({ ...COMPLETE, fullName: "Chef Een" });
  const { client, shift, placement } = await shiftOf(chef.id, "2027-01-08", { headcount: 2 });
  await hoursOf(chef.id, "2026-12-28", "admin_approved", { workedMinutes: 480, chefRateCents: 6000 });
  for (const day of ["2027-01-03", "2027-01-04"]) await hoursOf((await makeChef()).id, day, "submitted", { client: { id: client.id } });

  const [where, money, missing] = await forChef(chef.id);
  assert.equal(where!.question, "Waar en hoe laat werk ik?");
  assert.equal(where!.text, "Vrijdag 8 januari, 10:00 tot 18:00 bij Hotel Noord, Havenstraat 1, Amsterdam. Bevestigd.");
  assert.equal(where!.link.href, `/chef/shifts/${placement.id}`);
  assert.equal(money!.question, "Wanneer krijg ik mijn geld?");
  assert.equal(money!.text, "€ 480,00 is goedgekeurd en gaat mee met de eerstvolgende uitbetaling. Kantoor weet op welke dag.");
  assert.equal(money!.link.href, "/chef/earnings");
  assert.equal(missing!.question, "Wat mist er nog bij mij?");
  assert.equal(missing!.text, "Nog nodig: kopie van je ID. Upload hem bij Documenten.");
  assert.equal(missing!.link.href, "/chef/documenten");

  const [who, toSign] = await forClient(client.id);
  assert.equal(who!.question, "Wie komt er en is het rond?");
  assert.equal(who!.text, "Vrijdag 8 januari, 10:00 tot 18:00 (Sous-chef): 1 van 2 bevestigd: Chef Een. Wij zoeken er nog 1.");
  assert.equal(who!.link.href, `/client/shifts/${shift.id}`);
  assert.equal(toSign!.question, "Welke uren moet ik nog tekenen?");
  assert.equal(toSign!.text, "2 uurbriefjes wachten op je akkoord, het oudste van 3 januari.");
});

test("nothing planned, nothing due and nothing missing are sentences too", async () => {
  const chef = await makeChef(COMPLETE);
  await passport(chef.id);
  const [where, money, missing] = await forChef(chef.id);
  assert.match(where!.text, /^Je hebt nu geen dienst staan\. /);
  assert.equal(where!.link.href, "/chef/availability");
  assert.match(money!.text, /^Er staat nu geen geld voor je klaar\. /);
  assert.equal(missing!.text, "Er mist niets. Je gegevens zijn compleet.");

  const [who, toSign] = await forClient((await makeClient()).id);
  assert.match(who!.text, /^Er staat nu geen dienst voor je gepland\. /);
  assert.equal(who!.link.href, "/client/request");
  assert.match(toSign!.text, /^Er wachten nu geen uren op je akkoord\. /);
});

/* ---------- on the start pages ---------- */

/** The questions on a page, each with what opens under it. */
const asked = (html: string) =>
  new Map(
    [...(html.split("Snel weten")[1] ?? "").split("</section>")[0]!.matchAll(/<details[^>]*><summary[^>]*>(.*?)<\/summary>(.*?)<\/details>/gs)].map(
      ([, question, answer]) => [words(question!).replace("▸", "").trim(), answer!],
    ),
  );

test("the start pages show them without script and without the assistant, only while the switch is on", async () => {
  const { chef } = await chefLogin(COMPLETE);
  await shiftOf(chef.id, "2027-01-08");
  const onChefPage = asked(await chefHome());
  const client = await clientLogin();
  await shiftOf(chef.id, "2027-01-09", { client: { id: client.id } });
  const onClientPage = asked(await clientHome());
  assert.equal(env.AI_ENABLED, undefined);
  for (const [page, answers] of [[onChefPage, await forChef(chef.id)], [onClientPage, await forClient(client.id)]] as const) {
    assert.deepEqual([...page.keys()], answers.map((a) => a.question));
    for (const { question, text, link } of answers) {
      const html = page.get(question)!;
      assert.ok(spaced(words(html)).includes(text), `${question}: ${words(html)}`);
      // One page to go to, and a person when it is not right.
      assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]), [link.href, `tel:${site.phone}`]);
      assert.match(words(html), /Klopt dit niet\? Bel \+31/);
    }
  }

  delete flags.PORTAL_QUESTIONS_ENABLED;
  const withoutClient = words(await clientHome());
  assert.match(withoutClient, /Komende 7 dagen/);
  await chefLogin(COMPLETE);
  const withoutChef = words(await chefHome());
  assert.match(withoutChef, /Te ontvangen/);
  assert.doesNotMatch(withoutClient + withoutChef, /Snel weten/);
});

test("chefs and clients only read about themselves", async () => {
  const { chef } = await chefLogin(COMPLETE);
  const own = await clientLogin({ companyName: "Hotel Eigen" });
  const other = await makeChef({ ...COMPLETE, fullName: "Chef Vreemd", ibanEncrypted: null });
  const strange = { companyName: "Hotel Vreemd", shiftAddress: "Vreemdstraat 9" };
  await shiftOf(other.id, "2027-01-08", { client: strange });
  await hoursOf(other.id, "2027-01-04", "admin_approved", { client: strange });
  await hoursOf(other.id, "2027-01-05", "submitted", { client: strange });
  const nothing = [...(await forChef(chef.id)), ...(await forClient(own.id))].map((a) => a.text).join(" ");
  assert.doesNotMatch(nothing, /Vreemd|224|IBAN|1 uurbriefje/);
  assert.match(nothing, /geen dienst staan.*geen geld.*geen dienst voor je gepland.*geen uren/s);
});

/* ---------- where and when ---------- */

test("on the day itself a chef reads that shift until it ends, and then the next one", async () => {
  const chef = await makeChef(COMPLETE);
  await shiftOf(chef.id, "2027-01-06", { client: { companyName: "Hotel Nu" } });
  await shiftOf(chef.id, "2027-01-07", { client: { companyName: "Hotel Straks" }, status: "accepted" });
  const at = async (time: string) => (await chefAnswers({ chefId: chef.id, now: dutch("2027-01-06", time), locale: "nl" }))[0]!.lines.join(" ");
  assert.match(await at("17:59"), /^Woensdag 6 januari, .* bij Hotel Nu, .* Bevestigd\.$/);
  // Said yes, and the office has not confirmed it yet.
  assert.match(await at("18:00"), /^Donderdag 7 januari, .* bij Hotel Straks, .*Amsterdam\. Kantoor bevestigt deze dienst nog\. Daarna krijg je bericht\.$/);
});

test("without an address the answer says so, and a shift that is only offered is not a shift yet", async () => {
  const chef = await makeChef(COMPLETE);
  const { shift } = await shiftOf(chef.id, "2027-01-08", { client: { shiftAddress: null, city: null } });
  assert.match((await forChef(chef.id))[0]!.text, /bij Hotel Noord\. Het adres weten we nog niet\. Bevestigd\.$/);
  // Another town than that of the client, and nobody wrote down the street.
  await db.update(clients).set({ shiftAddress: "Havenstraat 1", city: "Amsterdam" }).where(eq(clients.id, shift.clientId));
  await db.update(shifts).set({ city: "Utrecht" }).where(eq(shifts.id, shift.id));
  assert.match((await forChef(chef.id))[0]!.text, /bij Hotel Noord, Utrecht\. Het adres weten we nog niet\. Bevestigd\.$/);
  assert.match((await forChef(chef.id, "en"))[0]!.text, /at Hotel Noord, Utrecht\. We don't know the address yet\. Confirmed\.$/);
  const second = await makeChef(COMPLETE);
  await makePlacement({ shiftId: shift.id, chefId: second.id, status: "proposed" });
  assert.match((await forChef(second.id))[0]!.text, /geen dienst staan/);
});

/* ---------- money ---------- */

test("whatever way a chef is paid, the answer names no day and tells what happens", async () => {
  const texts: Record<string, string> = {};
  const chefWith = async (name: string, v: Partial<typeof chefs.$inferInsert>, ...hours: [Status, Parameters<typeof hoursOf>[3]?][]) => {
    const chef = await makeChef({ ...COMPLETE, ...v });
    for (const [i, [status, more]] of hours.entries()) await hoursOf(chef.id, `2026-12-${10 + i}`, status, more);
    const answer = (await forChef(chef.id))[1]!;
    texts[name] = answer.text;
    return { chef, answer };
  };
  await chefWith("zzp", { employmentType: "zzp" }, ["admin_approved"]);
  assert.match(texts.zzp!, /^€ 224,00 is goedgekeurd\. Stuur ons je factuur voor deze uren\. .*bij Facturen\. Kantoor weet op welke dag er wordt betaald\.$/);
  await chefWith("both", { employmentType: "both" }, ["admin_approved"]);
  assert.match(texts.both!, /^€ 224,00 is goedgekeurd\. .*factuur.*loonrun/);
  await chefWith("on their way", {}, ["submitted"], ["client_signed"]);
  assert.equal(texts["on their way"], "€ 448,00 is nog in controle bij de klant of bij kantoor.");
  const { answer } = await chefWith("to do", {}, ["draft"], ["client_rejected"]);
  assert.match(texts["to do"]!, /^Van 1 dienst moet je je uren nog versturen\. 1 uurbriefje kwam terug\. /);
  assert.equal(answer.link.href, "/chef/hours");
  await chefWith("no rate", {}, ["admin_approved", { chefRateCents: 0 }]);
  assert.match(texts["no rate"]!, /^Er zijn uren van je goedgekeurd, maar het tarief is nog niet bekend\./);
  await chefWith("one without a rate", {}, ["admin_approved"], ["admin_approved", { chefRateCents: 0 }]);
  assert.match(texts["one without a rate"]!, /^€ 224,00 is goedgekeurd .*1 dienst telt niet mee in dit bedrag/);
  await chefWith("passed on", {}, ["exported"]);
  assert.match(texts["passed on"]!, /^Er staat nu niets nieuws klaar\. .*doorgezet voor uitbetaling/);
  assert.doesNotMatch(texts["passed on"]!, /€/);

  const { chef } = await chefWith("invoice", { employmentType: "zzp" });
  const hours = await hoursOf(chef.id, "2026-12-20", "admin_approved");
  const [invoice] = await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 22_400, status: "approved", submittedAt: NOW }).returning();
  await db.insert(chefInvoiceItems).values({ chefInvoiceId: invoice!.id, shiftHoursId: hours.id, amountCents: 22_400 });
  texts.invoice = (await forChef(chef.id))[1]!.text;
  assert.match(texts.invoice, /^€ 224,00 staat op je goedgekeurde factuur\. /);

  for (const [name, text] of Object.entries(texts)) {
    assert.doesNotMatch(text, /maandag|dinsdag|woensdag|donderdag|vrijdag|morgen|week|januari|december|\d+ dagen/i, name);
  }
});

/* ---------- what is missing ---------- */

test("what is missing is what the own page shows, with who has to do something", async () => {
  const answer = async (v: Partial<typeof chefs.$inferInsert>, papers = true) => {
    const chef = await makeChef({ ...COMPLETE, ...v });
    if (papers) await passport(chef.id);
    return { chef, ...(await forChef(chef.id))[2]! };
  };
  const started = await answer({ onboardingStatus: "in_progress", bsnEncrypted: null, ibanEncrypted: null });
  assert.equal(started.text, "Je onboarding is nog niet af. Nog nodig: BSN, IBAN.");
  assert.equal(started.link.href, "/chef/onboarding");
  assert.match((await answer({ onboardingStatus: "in_progress" })).text, /onboarding is nog niet verstuurd/);

  // Sent in: what is locked is up to the office.
  const locked = await answer({ ibanEncrypted: null, city: null });
  assert.equal(locked.text, "Vul nog aan in je profiel: Plaats. Dit vult kantoor in: IBAN.");
  assert.equal(locked.link.href, "/chef/profile/compleet");
  const asked = await makeChef({ ...COMPLETE, vakniveau: null });
  await passport(asked.id);
  await db.insert(profileChangeRequests).values({ chefId: asked.id, field: "vakniveau", proposedValue: "chef_de_partie", reason: "Ervaring" });
  assert.equal((await forChef(asked.id))[2]!.text, "Vakniveau: je voorstel ligt bij het kantoor. Je krijgt een mail met de uitkomst.");

  const old = await answer({ idExpiresAt: "2027-01-05" });
  assert.match(old.text, /^De einddatum van je identiteitsbewijs is voorbij\. .*kunnen we je niet inplannen\.$/);
  assert.equal(old.link.href, "/chef/documenten");
  assert.match((await answer({ idExpiresAt: "2027-02-01" })).text, /^Je identiteitsbewijs verloopt binnenkort\./);
});

/* ---------- a client ---------- */

test("a client reads who comes, and never why somebody does not", async () => {
  const client = await clientLogin();
  const chef = await makeChef({ fullName: "Chef Een" });
  const { shift } = await shiftOf(chef.id, "2027-01-08", { client: { id: client.id } });
  const answer = async () => (await forClient(client.id))[0]!.text.replace("Vrijdag 8 januari, 10:00 tot 18:00 (Sous-chef): ", "");
  assert.equal(await answer(), "Chef Een komt. Het is rond.");

  await db.update(shifts).set({ headcount: 3 }).where(eq(shifts.id, shift.id));
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ fullName: "Chef Ander" })).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ fullName: "Chef Ja" })).id, status: "accepted" });
  assert.equal(await answer(), "2 van 3 bevestigd: Chef Ander en Chef Een. Chef Ja heeft toegezegd, dat bevestigen wij nog.");

  // Nobody confirmed: the words of the page of that shift.
  for (const [status, sentence] of [
    ["proposed", "Chef voorgesteld. Chef & Serve bevestigt de match."],
    ["accepted", "Chef heeft toegezegd. Chef & Serve bevestigt de shift definitief."],
    ["cancelled", "Chef valt uit. Chef & Serve zoekt een andere passende chef."],
  ] as const) {
    await db.update(placements).set({ status, cancelReason: "Griep", notes: "Griep" }).where(eq(placements.shiftId, shift.id));
    assert.ok((await answer()).startsWith(sentence), `${status}: ${await answer()}`);
    assert.doesNotMatch(await answer(), /griep|ziek/i);
    const page = await show(await ClientShiftPage({ params: Promise.resolve({ shiftId: shift.id }), searchParams: Promise.resolve({}) } as never), "/client/shifts/x");
    for (const part of sentence.split(/\.(?: |$)/)) assert.ok(words(page).includes(part), part);
  }
  await db.delete(placements).where(eq(placements.shiftId, shift.id));
  assert.equal(await answer(), "Wacht op planning. Chef & Serve zoekt een passende chef voor je.");
});

test("with more shifts the first three stand there, and a cancelled one does not", async () => {
  const client = await clientLogin();
  for (const day of ["08", "09", "10", "11"]) await makeShift({ clientId: client.id, startsAt: dutch(`2027-01-${day}`, "10:00") });
  await makeShift({ clientId: client.id, startsAt: dutch("2027-01-07", "10:00"), status: "cancelled" });
  const [who] = await forClient(client.id);
  assert.deepEqual(who!.lines.map((line) => /^\w+ (\d+) januari/.exec(line)?.[1]), ["8", "9", "10", undefined]);
  assert.equal(who!.link.href, "/client/shifts");
});

test("one row of hours is named, and the link goes where the client can sign", async () => {
  const client = await clientLogin();
  const chef = await makeChef({ fullName: "Chef Een" });
  const row = await hoursOf(chef.id, "2027-01-03", "submitted", { client: { id: client.id } });
  await hoursOf(chef.id, "2027-01-02", "client_signed", { client: { id: client.id } });
  const toSign = async () => (await forClient(client.id))[1]!;
  assert.equal((await toSign()).text, "1 uurbriefje wacht op je akkoord: Chef Een, 3 januari.");
  assert.equal((await toSign()).link.href, `/client/shifts/${row.shiftId}/hours`);
  flags.CLIENT_PORTAL_NEW_ENABLED = "true";
  assert.equal((await toSign()).link.href, "/client/hours");
});

/* ---------- in English ---------- */

test("a chef who chose English reads every answer in English", async () => {
  const { chef } = await chefLogin({ ...COMPLETE, fullName: "Alex" });
  await shiftOf(chef.id, "2027-01-08", { client: { companyName: "Hotel North", shiftAddress: "Harbour 1", city: "Utrecht" }, status: "accepted" });
  await hoursOf(chef.id, "2026-12-28", "admin_approved");
  const dutchWords = /\b(de|het|een|je|jij|niet|geen|uur|uren|dienst|diensten|nog|voor|met|naar|kantoor|bel|klant|bij|tot|geld|plaats|vrijdag|januari)\b/i;
  const check = async () => {
    const texts = await forChef(chef.id, "en");
    for (const { question, text, link } of texts) for (const said of [question, text, link.label]) assert.doesNotMatch(said, dutchWords);
    return texts;
  };
  const [where, money, missing] = await check();
  assert.match(where!.text, /^Friday 8 January, 10:00 to 18:00 at Hotel North, Harbour 1, Utrecht\. The office still has to confirm/);
  assert.match(money!.text, /^€ 224,00 is approved and goes along with the next payment\. The office knows on which day\.$/);
  assert.equal(missing!.text, "Still needed: a copy of your ID. Upload it under Documents.");

  // Every kind of data that can be missing, for the chef and for the office.
  const nothing = Object.fromEntries(Object.keys(COMPLETE).map((name) => [name, null]));
  for (const onboardingStatus of ["in_progress", "submitted"] as const) {
    await db.update(chefs).set({ ...nothing, onboardingStatus }).where(eq(chefs.id, chef.id));
    await check();
  }
  flags.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
  assert.match(words(await chefHome()), /Quick answers .*Is this not right\? Call \+31/);
});

/* ---------- the same from the assistant ---------- */

test("the assistant and the pages tell a chef the same about hours, papers and profile", async () => {
  const chef = await makeChef({ ...COMPLETE, city: null });
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "certificate", filename: "haccp.pdf", r2Key: "a" });
  await shiftOf(chef.id, "2027-01-08");
  await hoursOf(chef.id, "2026-12-28", "admin_approved");
  await hoursOf(chef.id, "2026-12-20", "exported");
  const ctx = await actor({ kind: "chef", entityId: chef.id });
  await db.update(chefs).set({ userId: ctx.actor.requestedByUserId }).where(eq(chefs.id, chef.id));
  const home = spaced(words(await chefHome()));
  const [where, money, missing] = await forChef(chef.id);

  const hours = await ask<{ money: { teOntvangen: string; wanneer: string } }>("mijn.uren", {}, ctx);
  assert.equal(spaced(hours.data.money.teOntvangen), "€ 224,00");
  assert.match(home, /Te ontvangen € 224,00/);
  assert.equal(spaced(hours.data.money.wanneer), money!.text);
  assert.ok(home.includes(money!.text));

  type Profile = { missing: string[]; toAdd: string[]; withOffice: string[]; antwoord: string };
  const profile = await ask<Profile>("mijn.profiel", {}, ctx);
  assert.deepEqual([profile.data.missing, profile.data.toAdd, profile.data.withOffice], [["Kopie ID-bewijs"], ["Plaats"], []]);
  assert.equal(profile.data.antwoord, missing!.text);
  assert.equal(profile.summary, missing!.text);
  const compleet = words(await show(await ChefProfileCompleetPage(), "/chef/profile/compleet"));
  assert.match(compleet, /Nodig om je te kunnen inplannen en uitbetalen Kopie ID-bewijs .*Dit kun je zelf invullen Plaats /);

  const papers = await ask<{ docs: { type: string }[] }>("mijn.documenten", {}, ctx);
  const listed = words(await show(await ChefDocumentsPage({ searchParams: Promise.resolve({}) }), "/chef/documenten"));
  assert.equal(papers.data.docs.length, 1);
  assert.ok(listed.includes(papers.data.docs[0]!.type), papers.data.docs[0]!.type);

  const next = (await ask<{ nextConfirmed: { client: string; when: string; until: string; where: string } }>("mijn.diensten", {}, ctx)).data.nextConfirmed;
  assert.deepEqual([next.when, next.until], ["vr 8 jan, 10:00", "18:00"]);
  assert.ok(where!.text.includes(`tot ${next.until} bij ${next.client}, ${next.where}.`), where!.text);
});

test("the assistant and the pages tell a client the same about who comes", async () => {
  const client = await clientLogin();
  const chef = await makeChef({ fullName: "Chef Een" });
  await shiftOf(chef.id, "2027-01-08", { client: { id: client.id }, headcount: 2 });
  await shiftOf(chef.id, "2027-01-09", { client: { id: client.id }, status: "accepted" });
  const [who] = await forClient(client.id);
  const home = words(await clientHome());
  const ctx = await actor({ kind: "client", entityId: client.id });
  const { data } = await ask<{ diensten: { stand: string }[]; thisWeek: { status: string }[] }>("onze.diensten", {}, ctx);
  assert.deepEqual(data.diensten.map((d) => d.stand), who!.lines.map((line) => line.split("): ")[1]));
  assert.deepEqual(data.thisWeek.map((s) => s.status), ["Shift bevestigd", "Chef heeft toegezegd"]);
  for (const { status } of data.thisWeek) assert.ok(home.includes(status), status);
});

test("an invoice that was sent is not asked for again, and one that was paid is not waiting any more", async () => {
  const chef = await makeChef({ ...COMPLETE, employmentType: "zzp" });
  const hours = await hoursOf(chef.id, "2026-12-20", "admin_approved");
  const invoiceOf = async (status: "submitted" | "approved" | "paid") =>
    (await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 22_400, status, submittedAt: NOW }).returning())[0]!;
  const money = async (locale: "nl" | "en" = "nl") => (await forChef(chef.id, locale))[1]!.text;

  const invoice = await invoiceOf("submitted");
  assert.match(await money(), /^€ 224,00 is goedgekeurd\. .*Je hebt een factuur gestuurd die kantoor nog nakijkt\. .*Kantoor weet op welke dag er wordt betaald\.$/);
  assert.match(await money("en"), /You sent an invoice that the office is still checking\./);
  // Of somebody else: no word about it.
  const other = await makeChef({ ...COMPLETE, employmentType: "zzp" });
  await hoursOf(other.id, "2026-12-20", "admin_approved");
  assert.doesNotMatch((await forChef(other.id))[1]!.text, /nakijkt/);

  await db.insert(chefInvoiceItems).values({ chefInvoiceId: invoice.id, shiftHoursId: hours.id, amountCents: 22_400 });
  await db.update(chefInvoices).set({ status: "paid", paidAt: NOW }).where(eq(chefInvoices.id, invoice.id));
  assert.match(await money(), /^Er staat nu niets nieuws klaar\. /);

  // Paid last month, and a new one that waits: only the new one counts.
  const second = await hoursOf(chef.id, "2026-12-28", "admin_approved", { workedMinutes: 240 });
  const waiting = await invoiceOf("approved");
  await db.insert(chefInvoiceItems).values({ chefInvoiceId: waiting.id, shiftHoursId: second.id, amountCents: 11_200 });
  assert.equal(await money(), "€ 112,00 staat op je goedgekeurde factuur. Kantoor weet op welke dag die wordt betaald.");
  // So does what was still owed for hours that were paid before.
  const [later] = await db.insert(shiftHourCorrections).values({
    originalShiftHoursId: hours.id, correctionType: "time_change", reason: "Uur langer", status: "approved", deltaChefAmountCents: 2_800,
  }).returning();
  await db.insert(chefInvoiceItems).values({ chefInvoiceId: waiting.id, correctionId: later!.id, amountCents: 2_800 });
  assert.match(await money(), /^€ 140,00 staat op je goedgekeurde factuur\./);
});

test("two shifts on one day are both in the answer, and a night shift stays until it ends", async () => {
  const chef = await makeChef(COMPLETE);
  const client = await clientLogin({ companyName: "Hotel Nacht", shiftAddress: "Havenstraat 1", city: "Amsterdam" });
  const book = async (from: Date, to: Date) => {
    const shift = await makeShift({ clientId: client.id, status: "filled", startsAt: from, endsAt: to });
    return makePlacement({ shiftId: shift.id, chefId: chef.id });
  };
  await book(dutch("2027-01-06", "07:00"), dutch("2027-01-06", "11:00"));
  const night = await book(dutch("2027-01-06", "22:00"), dutch("2027-01-07", "06:00"));
  const where = async (now: Date) => (await chefAnswers({ chefId: chef.id, now, locale: "nl" }))[0]!;

  const morning = await where(dutch("2027-01-06", "06:00"));
  assert.deepEqual(morning.lines.map((line) => line.slice(0, 36)), ["Woensdag 6 januari, 07:00 tot 11:00 ", "Woensdag 6 januari, 22:00 tot 06:00 "]);
  assert.equal(morning.link.href, "/chef/shifts");

  // One o'clock at night: chef and client still read about it.
  const late = dutch("2027-01-07", "01:00");
  mock.timers.setTime(late.getTime());
  assert.match((await where(late)).lines.join(" "), /^Woensdag 6 januari, 22:00 tot 06:00 /);
  assert.equal((await where(late)).link.href, `/chef/shifts/${night.id}`);
  newPageView();
  const [who] = await clientAnswers({ clientId: client.id, now: late });
  assert.match(who!.lines.join(" "), /^Woensdag 6 januari, 22:00 tot 06:00 \(Sous-chef\): .* komt\. Het is rond\.$/);
  assert.match((await where(dutch("2027-01-07", "06:00"))).lines.join(" "), /^Je hebt nu geen dienst staan\./);
});

test("the link goes where the chef can do something, and hours without a rate are named", async () => {
  const money = async (employmentType: "zzp" | "payroll", ...hours: [Status, number?][]) => {
    const chef = await makeChef({ ...COMPLETE, employmentType });
    for (const [i, [status, chefRateCents]] of hours.entries()) {
      await hoursOf(chef.id, `2026-12-${10 + i}`, status, chefRateCents === undefined ? {} : { chefRateCents });
    }
    return (await forChef(chef.id))[1]!;
  };
  assert.equal((await money("zzp", ["admin_approved"])).link.href, "/chef/facturen");
  assert.equal((await money("payroll", ["admin_approved"])).link.href, "/chef/earnings");
  assert.equal((await money("payroll", ["submitted", 0])).text, "Er zijn nog uren in controle bij de klant of bij kantoor.");
  assert.match(
    (await money("payroll", ["submitted"], ["submitted", 0])).text,
    /^€ 224,00 is nog in controle bij de klant of bij kantoor\. 1 dienst telt niet mee in dit bedrag/,
  );
});

test("a copy that waits for a look of the office is not asked for again", async () => {
  flags.DOCUMENT_REVIEW_REQUIRED = "true";
  try {
    const chef = await makeChef(COMPLETE);
    await db.insert(chefDocuments).values({ chefId: chef.id, type: "id_document", status: "uploaded", filename: "p.pdf", r2Key: crypto.randomUUID() });
    const { text } = (await forChef(chef.id))[2]!;
    assert.ok(text.includes(getDict("nl").completeness.idWithOffice), text);
    assert.doesNotMatch(text, /Er mist niets/);
  } finally {
    delete flags.DOCUMENT_REVIEW_REQUIRED;
  }
});

test("an address that is missing is asked once, and a proposal of the chef is with the office for the assistant too", async () => {
  const started = await makeChef({ ...COMPLETE, onboardingStatus: "in_progress", street: null, houseNumber: null, postcode: null });
  await passport(started.id);
  assert.equal((await forChef(started.id))[2]!.text, "Je onboarding is nog niet af. Nog nodig: Adres.");

  const asked = await makeChef({ ...COMPLETE, vakniveau: null });
  await passport(asked.id);
  await db.insert(profileChangeRequests).values({ chefId: asked.id, field: "vakniveau", proposedValue: "chef_de_partie", reason: "Ervaring" });
  const { data } = await ask<{ toAdd: string[]; withOffice: string[]; antwoord: string }>(
    "mijn.profiel", {}, await actor({ kind: "chef", entityId: asked.id }),
  );
  assert.deepEqual([data.toAdd, data.withOffice], [[], ["Vakniveau"]]);
  assert.equal(data.antwoord, (await forChef(asked.id))[2]!.text);
});

test("a chef who got too much reads that the office will talk about it, without an amount to receive", async () => {
  flags.HOURS_CORRECTION_NOTICE_ENABLED = "true";
  const chef = await makeChef(COMPLETE);
  const hours = await hoursOf(chef.id, "2026-12-20", "exported");
  await db.insert(shiftHourCorrections).values({
    originalShiftHoursId: hours.id, correctionType: "time_change", reason: "Eerder klaar", status: "approved", approvedAt: NOW,
    deltaWorkedMinutes: -120, deltaChefAmountCents: -5_600, deltaClientAmountCents: -9_000,
    newStartedAt: hours.startedAt, newEndedAt: new Date(+hours.endedAt! - 2 * 3_600_000), newBreakMinutes: 0, newWorkedMinutes: 360,
    newChefRateCents: 2_800, newClientRateCents: 4_500,
  });
  const { text } = (await forChef(chef.id))[1]!;
  assert.equal(text, "Je kreeg eerder te veel. Kantoor spreekt met je af hoe dat wordt verrekend.");
});

test("a shift of this morning is over for the assistant too: nobody 'comes' any more", async () => {
  const client = await clientLogin();
  const chef = await makeChef({ fullName: "Chef Een" });
  const shift = await makeShift({ clientId: client.id, status: "filled", startsAt: dutch("2027-01-06", "06:00"), endsAt: dutch("2027-01-06", "11:00") });
  await makePlacement({ shiftId: shift.id, chefId: chef.id });
  const { data } = await ask<{ diensten: { stand: string }[] }>("onze.diensten", {}, await actor({ kind: "client", entityId: client.id }));
  assert.equal(data.diensten.length, 1);
  assert.doesNotMatch(data.diensten[0]!.stand, /komt|rond/);
  assert.match((await forClient(client.id))[0]!.text, /^(?!.*Chef Een)/);
});
