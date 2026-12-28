/** Who a chef asks for on the day itself and how to get in: only after a yes, and everywhere the same person. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import ChefHomePage from "@/app/(chef)/chef/page";
import ChefShiftDetailPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import { chefMyDocuments, chefMyShifts } from "@/lib/ai/read-model/chef-self";
import { db } from "@/lib/db/client";
import { chefDocuments, clientContacts, placements } from "@/lib/db/schema";
import { onsiteContact } from "@/lib/domain/onsite-contact";
import { sendChefConfirmation } from "@/lib/domain/placement-confirmation";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeClient, makePlacement, makeShift } from "../_support/factories";
import { cookieJar, mails } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";

useDatabase();
const flags = env as Record<string, unknown>;
afterEach(() => {
  flags.I18N_ENABLED = undefined;
  cookieJar.clear();
});
const inEnglish = () => {
  flags.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
};

const HOUR = 3600_000;
const CLIENT = {
  contactName: "Directie Voorbeeld",
  phone: "06 00000001",
  arrivalInstructions: "Code van de poort is 4-2-4-2",
  parkingInfo: "Parkeren kan in de garage",
  dressCodeDefault: "Zwarte broek",
  shiftAddress: "Achterom 2",
  city: "Utrecht",
};
const FLOOR = { name: "Vloer Voorbeeld", phone: "06 00000002", email: "vloer@example.test", role: "onsite" as const };
const SHIFT = { onsiteContactName: "Dienst Voorbeeld", onsiteContactPhone: "06 00000003" };
const SECRET = /Voorbeeld|0600000|06 0000|4-2-4-2/;

async function booking(
  v: { status?: "proposed" | "accepted" | "confirmed"; client?: object; shift?: Partial<Parameters<typeof makeShift>[0]>; floor?: boolean } = {},
) {
  const { chef } = await chefLogin({ onboardingStatus: "submitted" });
  const client = await makeClient({ companyName: "Hotel Zee", ...CLIENT, ...v.client });
  if (v.floor) await db.insert(clientContacts).values({ clientId: client.id, ...FLOOR });
  const shift = await makeShift({ clientId: client.id, status: "filled", startsAt: new Date(Date.now() + 30 * 60_000), ...v.shift });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: v.status ?? "confirmed" });
  const page = async () =>
    renderToStaticMarkup(
      await ChefShiftDetailPage({ params: Promise.resolve({ placementId: placement.id }), searchParams: Promise.resolve({}) }),
    );
  const say = (status: "accepted" | "confirmed" | "cancelled" | "rejected") =>
    db.update(placements).set({ status }).where(eq(placements.id, placement.id));
  return { chef, client, shift, placement, page, say };
}

test("an offer shows the address and what is practical, but nobody's name or number and not how to get in", async () => {
  const { placement, chef, page, say } = await booking({ status: "proposed", shift: SHIFT, floor: true });
  const offer = await page();
  assert.doesNotMatch(offer, SECRET);
  assert.match(words(offer), /Achterom 2, Utrecht.*Praktisch Parkeren Parkeren kan in de garage Wat draag je Zwarte broek/);
  assert.match(words(offer), /zie je hier zodra je ja hebt gezegd/);
  assert.doesNotMatch(words(offer), /Contact/);
  assert.equal(await onsiteContact(placement.id), null);
  assert.doesNotMatch(JSON.stringify(await chefMyShifts(chef.id)), SECRET);

  await say("accepted");
  const after = await page();
  assert.match(words(after), /Waar meld je je Code van de poort is 4-2-4-2/);
  assert.match(words(after), /Contact Dienst Voorbeeld/);
  assert.match(after, /href="tel:0600000003"/);

  // Off the shift again: then it is not there any more either.
  for (const status of ["cancelled", "rejected"] as const) {
    await say(status);
    assert.doesNotMatch(await page(), SECRET, status);
  }
});

test("the person of the shift goes first, then the one on the floor, then the one we call", async () => {
  const cases: [Parameters<typeof booking>[0], string, string][] = [
    [{ shift: SHIFT, floor: true }, "Dienst Voorbeeld", "0600000003"],
    [{ floor: true }, "Vloer Voorbeeld", "0600000002"],
    [{}, "Directie Voorbeeld", "0600000001"],
  ];
  for (const [v, name, number] of cases) {
    const { chef, placement, page } = await booking(v);
    const html = await page();
    assert.match(words(html), new RegExp(name));
    assert.match(html, new RegExp(`href="tel:${number}"`));
    const others = cases.map((c) => c[1]).filter((n) => n !== name);
    for (const other of others) assert.ok(!html.includes(other), other);

    mails.length = 0;
    await sendChefConfirmation(placement.id);
    const mail = words(mails[0]!.html);
    const spaced = `${number.slice(0, 2)} ${number.slice(2)}`;
    assert.ok(mail.includes(name) && mail.includes(spaced), mail);

    const [own] = (await chefMyShifts(chef.id)).confirmed;
    assert.deepEqual(own!.contactOnSite, { name, phone: spaced });
    const home = words(await show(await ChefHomePage({ searchParams: Promise.resolve({}) })));
    assert.match(home, new RegExp(name));
  }
});

test("the number of another person is never put next to a name", async () => {
  const { placement } = await booking({ shift: { onsiteContactName: "Dienst Voorbeeld" }, floor: true });
  // Nobody gave the number of this person: the chef calls the client itself.
  assert.deepEqual(await onsiteContact(placement.id), {
    name: "Dienst Voorbeeld",
    phone: "06 00000001",
    arrival: "Code van de poort is 4-2-4-2",
  });
});

test("the mail says that the way in stands in the portal, and does not hold it", async () => {
  const { placement } = await booking({ shift: { startsAt: new Date(Date.now() + 48 * HOUR) } });
  await sendChefConfirmation(placement.id);
  const [mail] = mails;
  assert.doesNotMatch(mail!.html, /4-2-4-2/);
  assert.match(words(mail!.html), /Achterom 2, Utrecht.*Waar je je meldt, staat bij je shift in het portaal/);

  mails.length = 0;
  const without = await booking({ client: { arrivalInstructions: null } });
  await sendChefConfirmation(without.placement.id);
  assert.doesNotMatch(words(mails[0]!.html), /Waar je je meldt/);
});

test("who chose English reads the page in English", async () => {
  const { page } = await booking({ client: { bringAlong: "Eigen messen" } });
  inEnglish();
  const text = words(await page());
  assert.match(text, /Practical/);
  for (const dutch of ["Praktisch", "Waar meld je je", "Wat draag je", "Wat neem je mee", "Vergoeding", "Locatie", "Annuleren", "Voorkeur"]) {
    assert.ok(!text.includes(dutch), dutch);
  }
});

test("the assistant knows the shift of last night until it ends, with the address where chefs report", async () => {
  // Began before midnight in Amsterdam, whatever the time is now.
  const { chef } = await booking({ shift: { startsAt: new Date(Date.now() - 25 * HOUR), endsAt: new Date(Date.now() + HOUR) } });
  const { confirmed, nextConfirmed } = await chefMyShifts(chef.id);
  assert.equal(confirmed.length, 1);
  assert.equal(nextConfirmed?.where, "Achterom 2, Utrecht");
  assert.equal(nextConfirmed?.arrival, "Waar je je meldt, staat op de pagina van deze dienst bij Mijn shifts.");

  const over = await booking({ shift: { startsAt: new Date(Date.now() - 25 * HOUR), endsAt: new Date(Date.now() - HOUR) } });
  assert.deepEqual(await chefMyShifts(over.chef.id), { proposals: [], confirmed: [], nextConfirmed: null });
});

test("the assistant names a paper about who somebody is by its kind, never by the name of the file", async () => {
  const { chef } = await chefLogin();
  for (const type of ["id_copy_front", "bsn_registration", "certificate"] as const) {
    await db.insert(chefDocuments).values({ chefId: chef.id, type, filename: `${type}-123456782.pdf`, r2Key: type });
  }
  assert.deepEqual(new Map((await chefMyDocuments(chef.id)).map((d) => [d.type, d.filename])), new Map([
    ["Kopie ID voorkant", null],
    ["Uittreksel gemeente", null],
    ["Certificaat", "certificate-123456782.pdf"],
  ]));
});
