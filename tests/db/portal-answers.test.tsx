/** Both portals answer every tap: a button says that it is busy, and the next page what happened. Also when nothing happened. */
import { sending } from "./_sending";
import "./_storage";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";

import { KeepOnlyCopies } from "@/app/(chef)/chef/KeepOnlyCopies";
import DeclaratiesPage from "@/app/(chef)/chef/declaraties/page";
import DocumentenPage from "@/app/(chef)/chef/documenten/page";
import FacturenPage from "@/app/(chef)/chef/facturen/page";
import ChefHoursPage from "@/app/(chef)/chef/hours/[placementId]/page";
import ChefHoursListPage from "@/app/(chef)/chef/hours/page";
import OpenShiftsPage from "@/app/(chef)/chef/open/page";
import ChefHomePage from "@/app/(chef)/chef/page";
import ShiftGone from "@/app/(chef)/chef/shifts/[placementId]/not-found";
import ChefShiftPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import ClientHoursPage from "@/app/(client)/client/shifts/[shiftId]/hours/page";
import ClientShiftPage from "@/app/(client)/client/shifts/[shiftId]/page";
import RatePage from "@/app/(client)/client/shifts/[shiftId]/rate/page";
import { ConsentGate } from "@/components/ConsentGate";
import { ChefHelp } from "@/components/chef/ChefHelp";
import { db } from "@/lib/db/client";
import { chefDocuments, chefEvents, clients, placementComments, placements, ratings, shiftHours, shiftInterests, shifts } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";
import { forgetKeptPage, keepOnlyPages } from "@/lib/kept-pages";
import { site } from "@/lib/site";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";
import { actionOn, form, makeWorkedJob } from "./_hours";

useDatabase();
const flags = env as Record<string, unknown>;
const OURS = ["CHEF_OPEN_SHIFTS_ENABLED", "SHIFT_SIGNALS_ENABLED", "I18N_ENABLED"];
afterEach(() => {
  sending.now = false;
  for (const name of OURS) delete flags[name];
  cookieJar.clear();
});
const inEnglish = () => {
  flags.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
};
const HOUR = 3600_000;

type Page = (props: never) => Promise<ReactNode>;
type Query = Record<string, string>;
/** A page as it is at this address, with the query of the address and the language of the layout. */
const at = (page: Page, params: object = {}) => {
  const load = (query: Query = {}) =>
    page({ params: Promise.resolve(params), searchParams: Promise.resolve(query) } as never);
  const html = async (query: Query = {}) =>
    show(
      <LocaleProvider locale={flags.I18N_ENABLED ? "en" : "nl"}>
        <SearchParamsContext.Provider value={new URLSearchParams(query)}>{await load(query)}</SearchParamsContext.Provider>
      </LocaleProvider>,
    );
  return { load, html };
};
const queryOf = (address: string): Query => Object.fromEntries(new URL(address, "https://x.test").searchParams);

/** What is read out loud: good news waits for its turn, what went wrong does not. */
const told = (html: string, role: "status" | "alert") =>
  [...html.matchAll(new RegExp(`<(p|div)[^>]* role="${role}"[^>]*>(.*?)</\\1>`, "gs"))].map((m) => words(m[2]!).trim()).join(" | ");

/** The buttons that send a form. */
const senders = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)]
    .filter(([, attributes]) => !/type="button"/.test(attributes!))
    .map(([, attributes, text]) => ({ off: /disabled=""/.test(attributes!), text: words(text!).trim() }));

async function offer(v: { status?: "proposed" | "confirmed"; startsAt?: Date } = {}) {
  const { chef, user } = await chefLogin({ onboardingStatus: "submitted" });
  const client = await makeClient({ companyName: "Hotel Zee" });
  const shift = await makeShift({ clientId: client.id, status: "filled", ...(v.startsAt ? { startsAt: v.startsAt } : {}) });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: v.status ?? "proposed" });
  return { chef, user, client, shift, placement, page: at(ChefShiftPage as Page, { placementId: placement.id }) };
}

/* ---------- while it is on its way ---------- */

test("every button that sends something says that it is busy, and cannot be pressed again", async () => {
  Object.assign(flags, { CHEF_OPEN_SHIFTS_ENABLED: "true", SHIFT_SIGNALS_ENABLED: "true" });
  const check = async (name: string, page: ReturnType<typeof at>, query: Query, least: number, busy = "Even geduld…") => {
    sending.now = false;
    const before = senders(await page.html(query));
    assert.ok(before.length > 0 && before.every((b) => !b.text.includes("…")), `${name}: ${JSON.stringify(before)}`);
    sending.now = true;
    const during = senders(await page.html(query));
    sending.now = false;
    assert.ok(during.length >= least, `${name}: ${during.length} buttons`);
    assert.deepEqual([...new Set(during.map((b) => `${b.off} ${b.text}`))], [`true ${busy}`], name);
  };

  const proposed = await offer();
  await makeShift({ clientId: proposed.client.id, startsAt: new Date(Date.now() + 80 * HOUR) });
  await check("offer", proposed.page, {}, 2);
  await check("open shifts", at(OpenShiftsPage as Page), {}, 2);
  const { user, chef } = await chefLogin({ employmentType: "both" });
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "cv", filename: "cv.pdf", r2Key: "cv", uploadedBy: user.id });
  await check("documents", at(DocumentenPage as Page), {}, 1);
  await check("invoices", at(FacturenPage as Page), {}, 1);
  await check("claims and holiday pay", at(DeclaratiesPage as Page), {}, 2);

  const coming = await offer({ status: "confirmed" });
  await check("a shift that is coming", coming.page, {}, 2);
  const worked = await makeWorkedJob({ status: "draft" });
  await worked.asChef();
  const hours = at(ChefHoursPage as Page, { placementId: worked.placement.id });
  await check("hours", hours, {}, 1);
  await check("a shift that is over", at(ChefShiftPage as Page, { placementId: worked.placement.id }), {}, 2);
  await db.update(shiftHours).set({ status: "submitted" });
  await check("how it went", hours, {}, 1);
  inEnglish();
  await check("how it went, in English", hours, {}, 1, "One moment…");
  cookieJar.clear();

  await worked.asClient();
  const shiftId = worked.shift.id;
  await check("hours to sign", at(ClientHoursPage as Page, { shiftId }), {}, 2);
  await check("feedback", at(RatePage as Page, { shiftId }), {}, 1);
  const ahead = await makeShift({ clientId: worked.client.id });
  await makePlacement({ shiftId: ahead.id, chefId: worked.chef.id, status: "proposed" });
  await check("the shift of a client", at(ClientShiftPage as Page, { shiftId: ahead.id }), {}, 3);
});

/* ---------- the chef: yes, no, too late ---------- */

test("after a yes or a no the chef reads what happens next, in his own language", async () => {
  const home = at(ChefHomePage as Page);
  const answer = async (decision: "accepted" | "rejected") => {
    const { placement, page } = await offer();
    const reason = { declineReason: "te_ver", rejectionReason: "Het is me te ver weg" };
    const proposedAt = placement.proposedAt?.toISOString() ?? "";
    return redirectOf(actionOn(await page.load(), "respond")(form({ placementId: placement.id, decision, proposedAt, ...reason })));
  };
  const yes = await answer("accepted");
  assert.match(told(await home.html(queryOf(yes)), "status"), /^Je hebt ja gezegd\. Kantoor bevestigt de dienst/);
  const no = await answer("rejected");
  assert.match(told(await home.html(queryOf(no)), "status"), /^Je hebt deze dienst afgeslagen/);
  assert.equal(told(await home.html(), "status"), "");
  inEnglish();
  assert.match(told(await home.html(queryOf(yes)), "status"), /^You said yes\. The office confirms the shift/);
  assert.match(told(await home.html(queryOf(no)), "status"), /^You turned this shift down/);
});

test("a button that did nothing says so", async () => {
  const { placement, page } = await offer();
  const respond = actionOn(await page.load(), "respond");
  const data = { placementId: placement.id, decision: "accepted", proposedAt: placement.proposedAt?.toISOString() ?? "" };
  // The office took the offer back while the page was open.
  await db.update(placements).set({ status: "cancelled" }).where(eq(placements.id, placement.id));
  const back = await redirectOf(respond(form(data)));
  assert.match(back, /\?error=/);
  assert.notEqual(told(await page.html(queryOf(back)), "alert"), "");

  // Of another chef: nothing about that shift, but not silence either.
  await chefLogin();
  const gone = await redirectOf(respond(form(data)));
  assert.equal(gone, "/chef?gone=1");
  assert.match(told(await at(ChefHomePage as Page).html(queryOf(gone)), "alert"), /^Er is niets veranderd/);
});

test("a shift that is no longer there leads on, in the language of the chef", async () => {
  await chefLogin();
  const page = async () => words(await show(await ShiftGone()));
  assert.match(await page(), /Deze dienst staat hier niet meer .* Naar Mijn shifts/);
  assert.match(await show(await ShiftGone()), /href="\/chef\/shifts"/);
  inEnglish();
  assert.match(await page(), /This shift is no longer here .* Go to My shifts/);
});

test("the phone loses its copy of a shift that is no longer there, and keeps the others", async (t) => {
  const stores = new Map([["cs-chef-1", new Set(["/chef/shifts/a", "/chef/shifts/b"])], ["other", new Set(["/chef/shifts/a"])]]);
  const caches = {
    keys: async () => [...stores.keys()],
    open: async (name: string) => ({ delete: async (path: string) => stores.get(name)!.delete(path) }),
  };
  Object.assign(globalThis, { caches });
  t.after(() => void delete (globalThis as { caches?: unknown }).caches);
  await forgetKeptPage("/chef/shifts/a");
  assert.deepEqual([...stores].map(([name, pages]) => [name, [...pages]]), [
    ["cs-chef-1", ["/chef/shifts/b"]],
    ["other", ["/chef/shifts/a"]],
  ]);
});

/** The shifts of which the phone may still hold a copy, as the first page says it. */
function keptBy(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(keptBy);
  const { type, props } = (node ?? {}) as { type?: unknown; props?: { children?: unknown; placementIds: string[] } };
  if (type === KeepOnlyCopies) return props!.placementIds;
  return props ? keptBy(props.children) : [];
}

test("a chef who is no longer on a shift loses the copy of it on the first page, also when the office took him off", async (t) => {
  const { chef, client, shift, placement, page } = await offer({ status: "confirmed" });
  const home = at(ChefHomePage as Page);
  const on = async (v: { startsAt?: Date; status?: "proposed" | "accepted" | "completed" }) =>
    makePlacement({ shiftId: (await makeShift({ clientId: client.id, ...(v.startsAt && { startsAt: v.startsAt }) })).id, chefId: chef.id, status: v.status });
  const asked = await on({ status: "proposed" });
  const later = await on({ status: "accepted", startsAt: new Date(Date.now() + 240 * HOUR) });
  await on({ status: "completed" });
  await on({ status: "accepted", startsAt: new Date(Date.now() - 72 * HOUR) });
  const other = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "confirmed" });
  assert.deepEqual(keptBy(await home.load()).sort(), [placement.id, asked.id, later.id].sort());

  const cancel = actionOn(await page.load(), "cancel");
  const reason = { cancelReason: "ziek", reason: "Ik heb koorts" };
  assert.equal(await redirectOf(cancel(form({ placementId: placement.id, ...reason }))), "/chef?cancelled=1");
  await db.update(placements).set({ status: "cancelled" }).where(eq(placements.id, asked.id));
  assert.deepEqual(keptBy(await home.load({ cancelled: "1" })), [later.id]);

  const kept = new Map([["cs-chef-1", [placement, later, other]], ["cs-files-v2", [placement]]].map(
    ([name, on]) => [name as string, new Set((on as { id: string }[]).map((p) => `${site.url}/chef/shifts/${p.id}`))],
  ));
  const caches = {
    keys: async () => [...kept.keys()],
    open: async (name: string) => ({
      keys: async () => [...kept.get(name)!].map((url) => ({ url })),
      delete: async (page: { url: string }) => kept.get(name)!.delete(page.url),
    }),
  };
  Object.assign(globalThis, { caches });
  t.after(() => void delete (globalThis as { caches?: unknown }).caches);
  await keepOnlyPages([`/chef/shifts/${later.id}`]);
  assert.deepEqual([...kept.values()].map((pages) => pages.size), [1, 1]);
  assert.ok(kept.get("cs-chef-1")!.has(`${site.url}/chef/shifts/${later.id}`));
  await keepOnlyPages([]);
  assert.equal(kept.get("cs-chef-1")!.size, 0);
});

test("interest in a shift that just closed is refused with a sentence, and not kept", async () => {
  flags.CHEF_OPEN_SHIFTS_ENABLED = "true";
  const { chef } = await chefLogin({ onboardingStatus: "submitted" });
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: new Date(Date.now() + 80 * HOUR) });
  const open = at(OpenShiftsPage as Page);
  const press = async (name: string, fields: Query = {}, on?: ReactNode) =>
    redirectOf(actionOn(on ?? (await open.load()), name)(form({ shiftId: shift.id, ...fields })));

  assert.match(told(await open.html(queryOf(await press("interestAction"))), "status"), /^Je interesse is doorgegeven/);
  assert.match(told(await open.html(queryOf(await press("withdrawAction"))), "status"), /^Je interesse is ingetrokken/);
  const stillOpen = await open.load();
  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, shift.id));
  await db.delete(shiftInterests);
  const refused = await press("interestAction", {}, stillOpen);
  assert.match(refused, /claim=/);
  const html = await open.html(queryOf(refused));
  assert.notEqual(told(html, "alert"), "");
  assert.equal(told(html, "status"), "");
  assert.deepEqual(await db.select().from(shiftInterests).where(eq(shiftInterests.chefId, chef.id)), []);
  // An empty question is not sent.
  assert.match(told(await open.html(queryOf(await press("askAction", { question: "  " }, stillOpen))), "alert"), /^Je vraag is niet verstuurd/);
});

/* ---------- the hours of a chef ---------- */

test("after sending his hours the chef reads that they are on their way, and can still open them", async () => {
  const job = await makeWorkedJob({ status: "draft" });
  await job.asChef();
  const page = at(ChefHoursPage as Page, { placementId: job.placement.id });
  const list = at(ChefHoursListPage as Page);
  const submit = actionOn(await page.load(), "submitHours");
  const data = () => form({ placementId: job.placement.id, startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T18:00", breakMinutes: "0", chefNotes: "" });
  const sent = await redirectOf(submit(data()));
  assert.equal(sent, "/chef/hours?ok=submitted");
  const html = await list.html(queryOf(sent));
  assert.match(told(html, "status"), /^Je uren zijn verstuurd\. De klant kijkt ze na/);
  assert.equal(told(await list.html(), "status"), "");
  assert.match(html, new RegExp(`href="/chef/hours/${job.placement.id}"`));

  // Open them again: to read, not to change.
  const view = words(await page.html());
  assert.match(view, /10:00/);
  assert.match(view, /€ 224,00/);
  assert.doesNotMatch(await page.html(), /name="startedAt"/);

  // The same page was still open in another tab.
  const again = await redirectOf(submit(data()));
  assert.match(told(await page.html(queryOf(again)), "alert"), /^Je uren zijn niet verstuurd: er is intussen iets mee gebeurd/);
  inEnglish();
  assert.match(told(await list.html({ ok: "submitted" }), "status"), /^Your hours have been sent/);
  assert.match(told(await page.html(queryOf(again)), "alert"), /^Your hours were not sent/);
});

test("the questions after a shift are answered once, and the chef reads whether that worked", async () => {
  const job = await makeWorkedJob({ status: "submitted" });
  await job.asChef();
  const page = at(ChefHoursPage as Page, { placementId: job.placement.id });
  const send = actionOn(await page.load(), "submitReview");
  const saved = await redirectOf(send(form({ placementId: job.placement.id, gotBreak: "ja" })));
  assert.match(told(await page.html(queryOf(saved)), "status"), /Bedankt voor je terugkoppeling/);
  assert.match(told(await page.html({ error: "review" }), "alert"), /^Je antwoorden zijn niet opgeslagen/);
});

/* ---------- the client ---------- */

test("a client who signs reads that it went, and one who is late that nothing was sent", async () => {
  const job = await makeWorkedJob({ status: "submitted" });
  await job.asClient();
  const page = at(ClientHoursPage as Page, { shiftId: job.shift.id });
  const [sign, reject] = [actionOn(await page.load(), "sign"), actionOn(await page.load(), "reject")];
  const data = { hoursId: job.hours.id, shiftId: job.shift.id };
  const short = await redirectOf(reject(form({ ...data, clientNotes: "nee" })));
  assert.match(told(await page.html(queryOf(short)), "alert"), /^Geef een reden/);
  const signed = await redirectOf(sign(form(data)));
  assert.match(told(await page.html(queryOf(signed)), "status"), /Akkoord verstuurd/);
  const late = [
    () => sign(form(data)),
    () => reject(form({ ...data, clientNotes: "Er klopt iets niet" })),
    () => sign(form({ shiftId: job.shift.id })),
  ];
  for (const press of late) {
    const html = await page.html(queryOf(await redirectOf(press())));
    assert.match(told(html, "alert"), /^Er is niets verstuurd: deze uren zijn in de tussentijd al verwerkt/);
  }
});

test("feedback without stars is refused with what to do, and feedback given twice is thanked for once", async () => {
  const job = await makeWorkedJob({ status: "exported" });
  await job.asClient();
  const page = at(RatePage as Page, { shiftId: job.shift.id });
  const hub = at(ClientShiftPage as Page, { shiftId: job.shift.id });
  const submit = actionOn(await page.load(), "submitRatingAction");
  const send = (stars: string) => redirectOf(submit(form({ placementId: job.placement.id, stars, comment: "" })));

  const none = await page.html(queryOf(await send("0")));
  assert.match(told(none, "alert"), /^Je feedback is niet verstuurd\. Kies eerst een aantal sterren/);
  assert.equal(senders(none).length, 1);

  assert.match(told(await hub.html(queryOf(await send("5"))), "status"), /Bedankt voor je feedback/);
  const twice = await page.html(queryOf(await send("5")));
  assert.match(told(twice, "status"), /^Je hebt al feedback gegeven/);
  assert.equal(senders(twice).length, 0, "no form that can only be refused");
  assert.equal(await db.$count(ratings), 1);
  // Anything else: say that it did not go, and who to call.
  const wrong = await page.html({ err: "not_found" });
  assert.match(told(wrong, "alert"), /niet verstuurd.*Bel /);
  assert.ok(wrong.includes(`href="tel:${site.phone}"`));
});

test("a favourite is only thanked for when it was one", async () => {
  const job = await makeWorkedJob({ status: "exported" });
  await job.asClient();
  const hub = at(ClientShiftPage as Page, { shiftId: job.shift.id });
  await redirectOf(
    actionOn(await at(RatePage as Page, { shiftId: job.shift.id }).load(), "submitRatingAction")(
      form({ placementId: job.placement.id, stars: "5", comment: "" }),
    ),
  );
  const favourite = actionOn(await hub.load({ ok: "rated" }), "setFavoriteChefAction");
  await db.update(clients).set({ blockedChefIds: [job.chef.id] }).where(eq(clients.id, job.client.id));
  const refused = await hub.html(queryOf(await redirectOf(favourite(form({})))));
  assert.match(told(refused, "alert"), /^Er is niets veranderd/);
  assert.equal(told(refused, "status"), "");
  await db.update(clients).set({ blockedChefIds: [] }).where(eq(clients.id, job.client.id));
  assert.match(told(await hub.html(queryOf(await redirectOf(favourite(form({}))))), "status"), /Vastgelegd/);
  assert.deepEqual((await db.query.clients.findFirst())!.favoriteChefIds, [job.chef.id]);
});

test("a request of a client that did not go says why", async () => {
  const user = await signIn({ user: { kind: "client" } });
  const client = await makeClient({ userId: user.id });
  const shift = await makeShift({ clientId: client.id });
  const hub = at(ClientShiftPage as Page, { shiftId: shift.id });
  for (const [err, sentence] of Object.entries({
    invalid: /^Je verzoek is niet verstuurd\. Vul een reden in/,
    duplicate: /^Je hebt al een verzoek/,
    comment: /^Er ging iets mis bij het versturen/,
  })) {
    const html = await hub.html({ err });
    assert.match(told(html, "alert"), sentence, err);
    assert.equal(told(html, "status"), "", err);
  }
});

test("a remark about a chef is sent for who is logged in now, not for who opened the page", async () => {
  const user = await signIn({ user: { kind: "client" } });
  const shift = await makeShift({ clientId: (await makeClient({ userId: user.id })).id });
  const { id: placementId } = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "proposed" });
  const mine = login.session;
  const send = actionOn(await at(ClientShiftPage as Page, { shiftId: shift.id }).load(), "sendChefComment");
  const press = () => redirectOf(send(form({ placementId, body: "Graag iemand met ervaring" })));

  login.session = null;
  assert.match(await press(), /^\/login/);
  await makeClient({ userId: (await signIn({ user: { kind: "client" } })).id });
  assert.match(await press(), /err=not_found/);
  assert.equal(await db.$count(placementComments), 0);
  login.session = mine;
  assert.match(await press(), /ok=comment/);
  assert.equal(await db.$count(placementComments), 1);
});

/* ---------- somebody else's shift ---------- */

test("the pages of another chef or client are not there, and a button does nothing with their hours", async () => {
  const [mine, theirs] = [await makeWorkedJob({ status: "submitted" }), await makeWorkedJob({ status: "submitted" })];
  const notThere = (page: Promise<unknown>) =>
    assert.rejects(page, (e: { digest?: string }) => /404|NOT_FOUND/.test(e.digest ?? ""));
  const status = async () => (await db.query.shiftHours.findFirst({ where: eq(shiftHours.id, theirs.hours.id) }))!.status;

  await mine.asClient();
  for (const page of [ClientShiftPage, ClientHoursPage, RatePage]) {
    for (const shiftId of [theirs.shift.id, "bestaat-niet"]) await notThere(at(page as Page, { shiftId }).load());
  }
  const toSign = await at(ClientHoursPage as Page, { shiftId: mine.shift.id }).load();
  const data = { hoursId: theirs.hours.id, shiftId: theirs.shift.id, clientNotes: "Er klopt iets niet" };
  for (const name of ["sign", "reject"]) assert.match(await redirectOf(actionOn(toSign, name)(form(data))), /error=stale/);
  assert.equal(await status(), "submitted");

  await db.update(shiftHours).set({ status: "draft" }).where(eq(shiftHours.id, mine.hours.id));
  await mine.asChef();
  for (const page of [ChefShiftPage, ChefHoursPage]) {
    for (const placementId of [theirs.placement.id, "bestaat-niet"]) await notThere(at(page as Page, { placementId }).load());
  }
  await db.update(shiftHours).set({ status: "client_rejected" }).where(eq(shiftHours.id, theirs.hours.id));
  const submit = actionOn(await at(ChefHoursPage as Page, { placementId: mine.placement.id }).load(), "submitHours");
  const typed = { startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T18:00", breakMinutes: "0" };
  assert.equal(await redirectOf(submit(form({ placementId: theirs.placement.id, ...typed }))), "/chef/hours");
  assert.equal(await status(), "client_rejected");
});

/* ---------- around the pages ---------- */

test("the question for the agreement does not lie over the page on which it is taken back", async () => {
  const gate = (enforce: boolean, path: string) =>
    show(<ConsentGate enforce={enforce} privacyHref="/privacy-chef" acceptAction={async () => {}} />, path);
  for (const path of ["/chef/privacy", "/client/privacy"]) {
    assert.equal(await gate(false, path), "");
    // When it is required the portal is closed: there has to be a way back in.
    assert.match(await gate(true, path), /Akkoord en doorgaan/);
  }
  assert.match(await gate(false, "/chef"), /Akkoord en doorgaan/);
});

test("the questions chefs ask most are there in both languages, with the number of the office", async () => {
  const help = async (locale: "nl" | "en") =>
    show(
      <LocaleProvider locale={locale}>
        <ChefHelp />
      </LocaleProvider>,
    );
  assert.match(words(await help("nl")), /Ik ben ziek of kan niet komen\. Wat nu\?.*Er niet uit\? Bel /);
  const english = await help("en");
  assert.match(words(english), /m ill or can.* make it\. What now\?/);
  assert.match(words(english), /Still stuck\? Call /);
  assert.doesNotMatch(words(english), /\b(ik|je|uren|kantoor|bel)\b/i);
  assert.ok(english.includes(`href="tel:${site.phone}"`));
});

test("taking a document away says whether it is gone", async () => {
  const { user, chef } = await chefLogin();
  const [cv] = await db
    .insert(chefDocuments)
    .values({ chefId: chef.id, type: "cv", filename: "cv.pdf", r2Key: "cv", uploadedBy: user.id })
    .returning();
  const page = at(DocumentenPage as Page);
  const remove = actionOn(await page.load(), "deleteDoc");
  const press = async () => page.html(queryOf(await redirectOf(remove(form({ documentId: cv!.id })))));
  assert.match(told(await press(), "status"), /^Document verwijderd/);
  // From a second tab: it is gone already, and nothing is left to do.
  assert.match(told(await press(), "alert"), /stond er al niet meer/);
});

test("a chef who chose English reads no Dutch on the first page and with the open shifts", async () => {
  flags.CHEF_OPEN_SHIFTS_ENABLED = "true";
  const { chef } = await chefLogin({
    onboardingStatus: "submitted", vakniveau: "sous_chef", yearsExperience: 8, city: "Utrecht", languages: ["Engels"],
  });
  const did = { chefId: chef.id, entityType: "placement" as const, entityId: crypto.randomUUID() };
  await db.insert(chefEvents).values(
    (["proposal_accepted", "hours_submitted"] as const).flatMap((eventType) =>
      Array.from({ length: 3 }, () => ({ ...did, eventType, responseSeconds: 60 })),
    ),
  );
  const client = await makeClient({ companyName: "Hotel Zee" });
  await makeShift({
    clientId: client.id, roleNeeded: "sous_chef", city: "Utrecht", startsAt: new Date(Date.now() + 80 * HOUR), chefRateCents: 2800,
  });
  const [home, open] = [at(ChefHomePage as Page), at(OpenShiftsPage as Page)];
  const [dutchHome, dutchOpen] = [words(await home.html()), words(await open.html())];
  assert.match(dutchHome, /Je profiel is sterk Reageert snel Vaak inzetbaar Altijd komen opdagen 3 diensten gedraaid/);
  assert.match(dutchHome, /Vul nog aan: /);
  assert.match(dutchOpen, /Precies het gevraagde niveau: Sous-chef .*8 jaar ervaring .*Zelfde stad \(Utrecht\)/);
  inEnglish();
  const [english, shifts] = [words(await home.html()), words(await open.html())];
  assert.match(english, /Your profile is strong Quick to reply Often available Always showed up 3 shifts worked/);
  assert.match(shifts, /Exactly the level asked for: Sous-chef .*8 years of experience .*Same city \(Utrecht\)/);
  const dutch = /\b(de|het|een|je|jij|niet|geen|uur|uren|dienst|diensten|nog|voor|met|naar|kantoor|bel|klant|vakniveau|uurtarief|talen|vervoer|plaats)\b/i;
  for (const text of [english, shifts]) assert.equal(dutch.exec(text)?.[0], undefined, text);
});
