/** The page of one shift, as the chef sees it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import ChefShiftDetailPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import { RejectWithReason } from "@/app/(chef)/chef/shifts/[placementId]/RejectWithReason";
import { db } from "@/lib/db/client";
import { chefClientPrefs, placements, shiftHours, shiftSignals } from "@/lib/db/schema";
import { completePlacement } from "@/lib/domain/hours-admin";
import { BRIEFING_CHEF_LABEL } from "@/lib/domain/klant-briefing";
import { env } from "@/lib/env";
import { nl } from "@/lib/i18n/dictionaries/nl";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import { site } from "@/lib/site";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actionOf, chefLogin, words } from "./_chef-portal";
import { actionOn } from "./_hours";

useDatabase();

type Offer = { status?: "draft" | "proposed" | "confirmed"; expiresAt?: Date; startsAt?: Date };
async function show(v: Offer, error?: string) {
  const user = await signIn({ user: { kind: "chef" } });
  const chef = await makeChef({ userId: user.id });
  const shift = await makeShift({
    clientId: (await makeClient()).id,
    startsAt: v.startsAt ?? new Date(Date.now() + 24 * 3600_000),
    notes: "Alleen voor kantoor",
  });
  const p = await makePlacement({
    shiftId: shift.id,
    chefId: chef.id,
    status: v.status ?? "proposed",
    expiresAt: v.expiresAt ?? new Date(Date.now() + 3600_000),
  });
  const page = await ChefShiftDetailPage({
    params: Promise.resolve({ placementId: p.id }),
    searchParams: Promise.resolve({ error }),
  });
  return renderToStaticMarkup(page);
}
const ACCEPT = /name="decision" value="accepted"/;

test("a draft of the office does not exist for the chef", async () => {
  await assert.rejects(show({ status: "draft" }), (e: { digest?: string }) => /404|NOT_FOUND/.test(e.digest ?? ""));
});

test("an open offer can be accepted", async () => {
  const html = await show({});
  assert.match(html, ACCEPT);
  assert.doesNotMatch(html, /Alleen voor kantoor/);
});

test("an offer that is too late says so once, and what to do", async () => {
  const html = await show({ expiresAt: new Date(Date.now() - 1000) }, "expired");
  assert.doesNotMatch(html, ACCEPT);
  assert.equal(html.match(/De reactietijd voor dit aanbod is voorbij/g)!.length, 1);
  assert.match(html, /Niet beschikbaar/);
});

test("a shift that has started cannot be accepted", async () => {
  const html = await show({ startsAt: new Date(Date.now() - 3600_000) });
  assert.doesNotMatch(html, ACCEPT);
  assert.match(html, /al begonnen of voorbij/);
});

test("a refused yes is explained", async () => {
  assert.match(await show({}, "overlap"), /Je hebt al een dienst op dit tijdstip/);
  assert.match(await show({}, "full"), /door een andere chef ingevuld/);
  assert.match(await show({}, "working-time"), /werk je te lang of krijg je te weinig rust volgens de wet\..*Kantoor weet dat je wilde/);
});

test("a message that could not be passed on is not called sent", async (t) => {
  const settings = env as Record<string, unknown>;
  const was = settings.SHIFT_SIGNALS_ENABLED;
  t.after(() => void (settings.SHIFT_SIGNALS_ENABLED = was));
  settings.SHIFT_SIGNALS_ENABLED = "true";
  const { chef } = await chefLogin();
  const { placement } = await makeJob({ placement: { chefId: chef.id } });
  const open = (query: Record<string, string> = {}) =>
    ChefShiftDetailPage({ params: Promise.resolve({ placementId: placement.id }), searchParams: Promise.resolve(query) });
  const send = actionOf(await open(), { prop: "recordAction" });
  const late = () => {
    const form = new FormData();
    form.set("placementId", placement.id);
    form.set("kind", "onderweg");
    return redirectOf(send(form));
  };
  const read = async (address: string) =>
    renderToStaticMarkup(await open(Object.fromEntries(new URL(address, "https://x.test").searchParams)));
  const REFUSED = new RegExp(`Je bericht is niet aangekomen\\..*href="tel:\\${site.phone}"`);
  assert.doesNotMatch(await read(await late()), REFUSED);
  // The office cancels while the page is still open.
  await db.update(placements).set({ status: "cancelled" }).where(eq(placements.id, placement.id));
  assert.match(await read(await late()), REFUSED);
  assert.equal(await db.$count(shiftSignals), 1);

  t.after(() => void (settings.I18N_ENABLED = undefined));
  settings.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
  assert.match(await read(await late()), /Your message did not arrive\..*>Call /);
});

/** The page of a confirmed shift of the chef who is logged in. */
async function confirmed(more: { client?: object; shift?: object; placement?: object }) {
  const { chef } = await chefLogin();
  const client = await makeClient(more.client);
  const shift = await makeShift({ clientId: client.id, status: "filled", chefRateCents: 2800, clientRateCents: 4500, ...more.shift });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, ...more.placement });
  const html = renderToStaticMarkup(
    await ChefShiftDetailPage({ params: Promise.resolve({ placementId: placement.id }), searchParams: Promise.resolve({}) }),
  );
  return { html, text: words(html), placement, shift };
}

test("what the office released about the place is there, also when it is the only thing", async () => {
  const { text } = await confirmed({ client: { parkingInfo: "Parkeren kan in de garage", notes: "Alleen voor kantoor" } });
  assert.match(text, /Praktisch Parkeren Parkeren kan in de garage/);
  assert.doesNotMatch(text, /Waar meld je je|Wat draag je|Alleen voor kantoor/);
  assert.doesNotMatch((await confirmed({})).text, /Praktisch/);
});

test("what to wear stands there once, and the shift goes before the client", async () => {
  const client = { dressCodeDefault: "Zwarte broek", arrivalInstructions: "Meld je bij de receptie", bringAlong: "Eigen messen" };
  const { text } = await confirmed({ client, shift: { dressCode: "Volledig wit", languageRequired: "Engels" } });
  assert.match(text, /Waar meld je je Meld je bij de receptie Wat draag je Volledig wit Wat neem je mee Eigen messen/);
  assert.equal(text.match(/Volledig wit/g)!.length, 1);
  assert.doesNotMatch(text, /Zwarte broek/);
  assert.match((await confirmed({ client })).text, /Wat draag je Zwarte broek/);
});

test("the office sees the same headings as the chef", () => {
  assert.deepEqual(nl.shiftDetail.practicalLines, BRIEFING_CHEF_LABEL);
});

test("a chef with a rate of his own reads that rate, and gets it on the hours", async () => {
  const own = await confirmed({ placement: { chefRateCents: 3150 }, shift: { startsAt: new Date(Date.now() - 10 * 3600_000) } });
  assert.match(own.text, /Vergoeding € 31,50 per uur/);
  assert.doesNotMatch(own.text, /28,00|45,00/);
  const actorUserId = (await signIn({ role: "owner" })).id;
  assert.equal((await completePlacement({ placementId: own.placement.id, actorUserId })).ok, true);
  assert.equal((await db.select().from(shiftHours))[0]!.chefRateCents, 3150);
  assert.match((await confirmed({})).text, /Vergoeding € 28,00 per uur/);
});

test("the way to the client can be hit with a thumb", async () => {
  const { html } = await confirmed({ client: { phone: "06 00000000", shiftAddress: "Achterom 2", city: "Utrecht" } });
  const buttons = [...html.matchAll(/<a href="(tel:0600000000|https:\/\/wa\.me[^"]*|https:\/\/maps[^"]*)"[^>]*class="([^"]*)"/g)];
  assert.equal(buttons.length, 3);
  for (const [, , classes] of buttons) assert.match(classes!, /min-h-11/);
});

/* ----- an offer that changed ------------------------------------------------ */

/** A chef who was asked for 10:00 to 18:00 in Utrecht for 28 euro, and now reads something else. */
async function changedOffer() {
  const { chef } = await chefLogin();
  const client = await makeClient({ shiftAddress: "Achterom 2", city: "Utrecht" });
  const shift = await makeShift({
    clientId: client.id,
    startsAt: new Date("2099-07-01T09:00:00Z"),
    endsAt: new Date("2099-07-01T17:00:00Z"),
    location: "Kade 9, Leiden",
    chefRateCents: 2600,
    clientRateCents: 4500,
  });
  const placement = await makePlacement({
    shiftId: shift.id,
    chefId: chef.id,
    status: "proposed",
    changedFrom: {
      startsAt: "2099-07-01T08:00:00.000Z",
      endsAt: "2099-07-01T16:00:00.000Z",
      location: null,
      city: null,
      roleNeeded: "sous_chef",
      chefRateCents: 2800,
    },
  });
  const open = (query: Record<string, string> = {}) =>
    ChefShiftDetailPage({ params: Promise.resolve({ placementId: placement.id }), searchParams: Promise.resolve(query) });
  return { placement, open };
}

test("a changed offer shows the old and the new side by side, and nothing that stayed the same", async () => {
  const { open } = await changedOffer();
  const html = renderToStaticMarkup(await open());
  const rows = [...html.matchAll(/<tr[^>]*><th scope="row".*?<\/tr>/g)].map(([row]) => words(row).trim().replace(/ +/g, " "));
  assert.deepEqual(rows, [
    "Wanneer woensdag 1 juli 2099, 10:00–18:00 woensdag 1 juli 2099, 11:00–19:00",
    "Locatie Achterom 2, Utrecht Kade 9, Leiden",
    "Vergoeding € 28,00 per uur € 26,00 per uur",
  ]);
  assert.match(words(html), /Dit is gewijzigd.*Een eerder antwoord telt niet meer/);
  assert.doesNotMatch(html, /45,00/);
  // The copy on the phone holds no pay.
  assert.doesNotMatch(renderToStaticMarkup(await open({ offline: "1" })), /28,00|26,00/);
});

test("an offer that did not change shows no comparison", async () => {
  assert.doesNotMatch(words(await show({})), /Dit is gewijzigd/);
});

test("a yes from a page with the old offer does not count, and the chef reads why", async () => {
  const { placement, open } = await changedOffer();
  const accept = actionOf(await open(), { button: "Ja, ik kom" });
  const send = (proposedAt?: string) => {
    const form = new FormData();
    form.set("placementId", placement.id);
    form.set("decision", "accepted");
    if (proposedAt) form.set("proposedAt", proposedAt);
    return redirectOf(accept(form));
  };
  const url = `/chef/shifts/${placement.id}?error=changed`;
  assert.equal(await send(), url, "a page from before the change");
  assert.equal(await send(new Date(placement.proposedAt.getTime() - 1000).toISOString()), url);
  assert.match(words(renderToStaticMarkup(await open({ error: "changed" }))), /Je antwoord telt nog niet: de dienst is net gewijzigd/);

  const typed = renderToStaticMarkup(await open()).match(/name="proposedAt" value="([^"]+)"/)![1]!;
  assert.equal(await send(typed), "/chef?accepted=1");
  assert.equal((await db.select().from(placements))[0]!.status, "accepted");
});

test("a chef says how he likes a client only for one he said yes to, whatever the form sends along", async () => {
  const { chef } = await chefLogin();
  const [client, elsewhere] = [await makeClient(), await makeClient()];
  const shift = await makeShift({ clientId: client.id });
  const mine = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "confirmed" });
  const other = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "confirmed" });
  const page = await ChefShiftDetailPage({ params: Promise.resolve({ placementId: mine.id }), searchParams: Promise.resolve({}) });
  const press = (placementId: string, pref = "favourite") => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ placementId, pref, clientId: elsewhere.id })) data.set(name, value);
    return redirectOf(actionOn(page, "setClientPref")(data));
  };
  const stored = async () => (await db.select().from(chefClientPrefs)).map((p) => [p.chefId, p.clientId, p.pref]);

  assert.equal(await press(other.id), "/chef?gone=1");
  assert.deepEqual(await stored(), []);
  assert.equal(await press(mine.id), `/chef/shifts/${mine.id}?ok=pref`);
  assert.deepEqual(await stored(), [[chef.id, client.id, "favourite"]]);
  await db.update(placements).set({ status: "proposed" }).where(eq(placements.id, mine.id));
  assert.equal(await press(mine.id, "none"), "/chef?gone=1");
  assert.equal((await stored()).length, 1);
});

test("saying no can be hit with a thumb", () => {
  const html = renderToStaticMarkup(
    <LocaleProvider locale="nl">
      <RejectWithReason placementId="p" proposedAt="2099-07-01T08:00:00.000Z" respondAction={() => {}} />
    </LocaleProvider>,
  );
  assert.match(html, /<button[^>]*class="min-h-11 /);
});
