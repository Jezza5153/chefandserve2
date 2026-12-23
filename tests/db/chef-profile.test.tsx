/** What a chef reads about the own profile: what is still missing, and the own rating. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import ChefAvailabilityPage from "@/app/(chef)/chef/availability/page";
import ChefHomePage from "@/app/(chef)/chef/page";
import ChefProfileCompleetPage from "@/app/(chef)/chef/profile/compleet/page";
import ChefProfilePage from "@/app/(chef)/chef/profile/page";
import { chefMyRating } from "@/lib/ai/read-model/chef-self";
import { db } from "@/lib/db/client";
import { chefs, emailMessages, profileChangeRequests } from "@/lib/db/schema";
import { submitInternalRating, submitRating } from "@/lib/domain/ratings";
import { invalidateCache } from "@/lib/notifications";
import { CHEF_AVERAGE_MIN_COUNT } from "@/lib/rating-tags";

import { useDatabase } from "../_support/db";
import { makeClient, makePlacement, makeShift, redirectOf } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";

useDatabase();

const EMPTY = {
  vakniveau: null,
  city: null,
  hourlyRateMinCents: null,
  hourlyRateMaxCents: null,
  segments: null,
  yearsExperience: null,
  specialties: null,
  languages: null,
  postcode: null,
  transportMode: null,
  preferences: null,
  onboardingStatus: "submitted" as const,
};

const compleet = async () => show(await ChefProfileCompleetPage(), "/chef/profile/compleet");
const profile = async () => show(await ChefProfilePage({ searchParams: Promise.resolve({}) }), "/chef/profile");
const home = async (query: { cancelled?: string } = {}) =>
  words(await show(await ChefHomePage({ searchParams: Promise.resolve(query) }), "/chef"));

/** The labels above the button that opens `href`. */
function labelsFor(html: string, href: string): string[] {
  const parts = html.split("<a ");
  const above = parts.filter((_, i) => parts[i + 1]?.split(">")[0]!.includes(`href="${href}"`)).join("");
  return [...above.matchAll(/<span class="rounded-full[^>]*>([^<]+)</g)].map((m) => m[1]!);
}

test("the list only sends a chef to a page where the field can be filled in", async () => {
  await chefLogin(EMPTY);
  const html = await compleet();

  assert.deepEqual(labelsFor(html, "/chef/profile"), [
    "Vakniveau",
    "Plaats",
    "Uurtarief",
    "Segmenten",
    "Specialiteiten",
    "Talen",
    "Vervoer",
  ]);
  const editor = await profile();
  for (const field of ["city", "segments", "specialties", "languages", "transportMode"]) {
    assert.match(editor, new RegExp(`name="${field}"`));
  }
  assert.match(editor, /Vakniveau/);
  assert.match(editor, /Uurtarief/);

  assert.deepEqual(labelsFor(html, "/chef/availability#voorkeuren"), ["Voorkeuren"]);
  const availability = await show(await ChefAvailabilityPage({ searchParams: Promise.resolve({}) }));
  assert.match(availability, /id="voorkeuren"/);

  assert.match(words(html), /Dit vult het kantoor in Jaren ervaring, Postcode ?\. Dit kun je niet zelf aanpassen/);
});

test("the postcode is for the chef as long as the onboarding is open", async () => {
  await chefLogin({ ...EMPTY, onboardingStatus: "in_progress" });
  const [last, ...before] = labelsFor(await compleet(), "/chef/onboarding").reverse();
  assert.equal(last, "Postcode");
  // Above it, what a chef needs before a first shift. Those fields are in the same form.
  assert.deepEqual(before.reverse(), [
    "Voor- en achternaam", "Geboortedatum", "Adres", "BSN", "IBAN", "Naam rekeninghouder", "Soort ID-bewijs",
    "Nummer ID-bewijs", "Vervaldatum ID-bewijs", "Kopie ID-bewijs", "Keuken of bediening", "Payroll of zzp",
  ]);
});

test("a level or rate the chef already proposed is no longer asked for", async () => {
  const { chef } = await chefLogin(EMPTY);
  const [request] = await db
    .insert(profileChangeRequests)
    .values({ chefId: chef.id, field: "hourlyRate", proposedValue: { min: 3000, max: 3500 }, reason: "Mijn tarief" })
    .returning();
  assert.ok(!labelsFor(await compleet(), "/chef/profile").includes("Uurtarief"));
  assert.match(words(await compleet()), /Uurtarief ?: je voorstel ligt bij het kantoor/);
  assert.match(await home(), /Vul nog aan: ?Vakniveau · Plaats · Segmenten/);

  // Turned down: the chef may propose another rate.
  await db.update(profileChangeRequests).set({ status: "rejected" }).where(eq(profileChangeRequests.id, request!.id));
  assert.ok(labelsFor(await compleet(), "/chef/profile").includes("Uurtarief"));
});

test("the office reads a change request in words and euros", async () => {
  await chefLogin({ hourlyRateMinCents: 3000, hourlyRateMaxCents: 3550, vakniveau: "sous_chef" });
  const ask = async (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [name, value] of Object.entries({ reason: "Meer ervaring", ...fields })) form.set(name, value);
    const page = await ChefProfilePage({ searchParams: Promise.resolve({}) });
    const action = actionOf(page, { prop: "requestAction" }) as unknown as (form: FormData) => Promise<unknown>;
    await redirectOf(action(form));
    return { subject: mails.at(-1)!.subject, text: words(mails.at(-1)!.html) };
  };
  const rate = await ask({ field: "hourlyRate", hourlyRateMin: "35", hourlyRateMax: "42,50" });
  assert.match(rate.subject, /: Uurtarief$/);
  assert.match(rate.text, /Huidige waarde: ?€\s?30(,00)? – €\s?35,50.*Voorgesteld: ?€\s?35(,00)? – €\s?42,50/);
  assert.doesNotMatch(rate.text, /3000|4250|hourlyRate|\{/);

  const level = await ask({ field: "vakniveau", proposed: "chef_de_partie" });
  assert.match(level.subject, /: Vakniveau$/);
  assert.match(level.text, /Huidige waarde: ?Sous-chef.*Voorgesteld: ?Chef de partie/i);
  assert.doesNotMatch(level.text, /_/);
});

test("the dashboard asks only for what a chef can fill in", async () => {
  const { chef } = await chefLogin(EMPTY);
  assert.match(await home(), /Vul nog aan: ?Vakniveau · Plaats · Uurtarief/);

  await db
    .update(chefs)
    .set({
      vakniveau: "sous_chef",
      city: "Utrecht",
      hourlyRateMinCents: 3000,
      segments: ["hotel"],
      specialties: "patisserie",
      languages: ["nl"],
      transportMode: "car",
      preferences: ["ontbijt"],
    })
    .where(eq(chefs.id, chef.id));
  assert.doesNotMatch(await home(), /Vul nog aan/);
  const text = words(await compleet());
  assert.match(text, /Je hebt alles ingevuld wat je zelf kunt invullen/);
  assert.match(text, /Dit vult het kantoor in Jaren ervaring, Postcode/);
});

test("after cancelling a shift the dashboard says it is done", async () => {
  await chefLogin(EMPTY);
  assert.match(await home({ cancelled: "1" }), /Je dienst is afgezegd/);
  assert.doesNotMatch(await home(), /afgezegd/);
});

test("a chef saves the own transport on the profile page", async () => {
  const { chef } = await chefLogin({ city: "Utrecht" });
  const page = await ChefProfilePage({ searchParams: Promise.resolve({}) });
  const save = actionOf(page, { prop: "saveAction" });
  const stored = async () => (await db.select().from(chefs).where(eq(chefs.id, chef.id)))[0]!.transportMode;

  const data = new FormData();
  data.set("city", "Utrecht");
  data.set("transportMode", "ebike");
  await redirectOf(save(data));
  assert.equal(await stored(), "ebike");

  data.set("transportMode", "vliegtuig");
  await redirectOf(save(data));
  assert.equal(await stored(), null);
});

for (const [what, refuse, status, sentMails] of [
  ["is on record with the request it is about", undefined, "sent", 1],
  ["that is refused is on record too, and the request stands", "daily limit", "failed", 0],
] as const) {
  test(`the mail to the office about a change a chef asks for ${what}`, async (t) => {
    t.mock.method(console, "error", () => {});
    invalidateCache();
    mailService.refuse = refuse;
    await chefLogin({ fullName: "Chef Oud" });
    const ask = actionOf(await ChefProfilePage({ searchParams: Promise.resolve({}) }), { prop: "requestAction" });
    const data = new FormData();
    for (const [name, value] of Object.entries({ field: "fullName", proposed: "Chef Nieuw", reason: "Getrouwd" })) data.set(name, value);
    assert.equal(await redirectOf(ask(data)), "/chef/profile?ok=requested");

    const [request] = await db.select().from(profileChangeRequests);
    assert.equal(request!.proposedValue, "Chef Nieuw");
    assert.equal(mails.length, sentMails);
    const [row, ...more] = await db.select().from(emailMessages);
    assert.equal(more.length, 0);
    assert.deepEqual(
      [row!.toEmail, row!.status, row!.eventKey, row!.entityType, row!.entityId],
      ["owner@test.invalid", status, "profile_change_request", "profile_change_requests", request!.id],
    );
  });
}

test("portal, dashboard and assistant show the average from the same number of ratings", async () => {
  const { user, chef } = await chefLogin();
  const client = await makeClient();
  const rate = async (stars: number) => {
    const shift = await makeShift({ clientId: client.id });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    const done = await submitRating({ placementId: placement.id, clientId: client.id, createdBy: user.id, stars, tags: [] });
    assert.ok(done.ok);
  };

  for (let i = 1; i < CHEF_AVERAGE_MIN_COUNT; i++) await rate(4);
  // What the office thinks of a chef is not a client's rating.
  await submitInternalRating({ chefId: chef.id, createdBy: user.id, stars: 1 });
  assert.match(await home(), new RegExp(`zichtbaar vanaf ${CHEF_AVERAGE_MIN_COUNT} beoordelingen`));
  assert.match(words(await profile()), new RegExp(`gemiddelde vanaf ${CHEF_AVERAGE_MIN_COUNT} feedbacks`));
  assert.deepEqual(await chefMyRating(chef.id), { count: CHEF_AVERAGE_MIN_COUNT - 1, average: null });

  await rate(4);
  assert.match(await home(), /4[.,]0/);
  assert.match(words(await profile()), /gemiddeld 4[.,]0 ★/);
  assert.deepEqual(await chefMyRating(chef.id), { count: CHEF_AVERAGE_MIN_COUNT, average: 4 });
});
