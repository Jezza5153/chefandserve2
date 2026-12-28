/** The page where the office changes a shift, and the roads that lead there: the inbox and the assistant. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { and, eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import InboxPage from "@/app/(admin)/admin/business/inbox/page";
import EditShiftPage from "@/app/(admin)/admin/business/shifts/[id]/bewerken/page";
import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, clientShiftChangeRequests, permissions, placements, rolePermissions, roles, shifts } from "@/lib/db/schema";
import { dutchInputValue, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeClient, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login } from "../_support/preload";
import { formOn } from "./_browser-form";
import { actionOf, words } from "./_chef-portal";
import { crowd, newsSwitches, type Crowd } from "./_shift-crowd";
import { actor, ask, refusal } from "./_tools";

useDatabase();
afterEach(() => newsSwitches(false));

type Query = Record<string, string>;
const open = (shiftId: string, query: Query = {}) =>
  EditShiftPage({ params: Promise.resolve({ id: shiftId }), searchParams: Promise.resolve(query) });
const read = async (shiftId: string, query?: Query) => {
  const html = renderToStaticMarkup(await open(shiftId, query));
  return { html, text: words(html) };
};
const queryOf = (url: string) => Object.fromEntries(new URL(url, "https://test.invalid").searchParams);

/** Open the page, type something, and save: the sentence that says why not, or where it goes. */
async function save(shiftId: string, typed: Query, query: Query = {}, page?: Awaited<ReturnType<typeof open>>): Promise<string> {
  const shown = page ?? (await open(shiftId, query));
  const form = formOn(renderToStaticMarkup(shown));
  for (const [name, value] of Object.entries(typed)) form.set(name, value);
  const action = actionOf(shown, { button: query.verzoek ? "akkoord geven" : "Wijziging opslaan" }) as unknown as (
    was: null,
    form: FormData,
  ) => Promise<string>;
  return action(null, form).catch((e) => redirectOf(Promise.reject(e)));
}
const shiftNow = async (c: Crowd) => (await db.select().from(shifts).where(eq(shifts.id, c.shift.id)))[0]!;
const anHourLater = (c: Crowd) => ({
  startsAt: dutchInputValue(new Date(c.shift.startsAt.getTime() + 3600_000)),
  endsAt: dutchInputValue(new Date(c.shift.endsAt.getTime() + 3600_000)),
});
const everyChef = (c: Crowd, choice: string) => ({
  [`chef:${c.chefs.yes.placementId}`]: choice,
  [`chef:${c.chefs.booked.placementId}`]: choice,
});

test("the page opens with the shift as it is, and saving it untouched changes nothing", async () => {
  const c = await crowd({
    location: "Kade 1",
    city: "Utrecht",
    clientRateCents: 4550,
    clientReference: "PO-1",
    dressCode: "Zwart & wit",
    soloOrTeam: "team",
    serviceStyle: "à la minute",
    parkingAvailable: true,
    mealIncluded: false,
    minExperience: 3,
    chefVisibleNotes: "Neem mee:\n- messen",
  });
  const { html, text } = await read(c.shift.id);
  assert.match(html, /name="clientRateEur"[^>]*value="45,50"|value="45,50"[^>]*name="clientRateEur"/);
  assert.match(text, /yes Chef, zei ja, nog niet bevestigd.*booked Chef, bevestigd|booked Chef, bevestigd.*yes Chef, zei ja/);
  assert.match(text, /Nog geen antwoord van asked Chef/);
  const before = await shiftNow(c);
  const answer = await save(c.shift.id, {});
  assert.equal(answer, `/admin/business/shifts/${c.shift.id}/bewerken?ok=same`);
  assert.deepEqual(await shiftNow(c), before);
  assert.match((await read(c.shift.id, queryOf(answer))).text, /Er is niets gewijzigd: alles stond al zo/);
});

test("the contact can be another one for this shift, and is the one of the client until then", async () => {
  const c = await crowd();
  await db.update(clients).set({ phone: "030 0000001" }).where(eq(clients.id, c.client.id));
  const contact = async () => {
    const { onsiteContactName, onsiteContactPhone } = await shiftNow(c);
    return [onsiteContactName, onsiteContactPhone];
  };
  const page = await open(c.shift.id);
  const form = formOn(renderToStaticMarkup(page));
  assert.deepEqual([form.get("onsiteContactName"), form.get("onsiteContactPhone")], ["Contact Persoon", "030 0000001"]);

  // Saving something else does not write the contact down, so a new contact of the client counts here too.
  await db.update(clients).set({ contactName: "Nieuwe Persoon" }).where(eq(clients.id, c.client.id));
  await save(c.shift.id, { dressCode: "Wit" }, {}, page);
  assert.deepEqual(await contact(), [null, null]);

  const saved = await save(c.shift.id, { onsiteContactName: "Chef van de dag", onsiteContactPhone: "06 00000002" });
  assert.deepEqual(await contact(), ["Chef van de dag", "06 00000002"]);
  assert.match((await read(c.shift.id, queryOf(saved))).text, /De dienst is gewijzigd.*melden bij: aangepast/);
  // Nobody said yes to a contact.
  assert.equal(await c.statusOf(c.chefs.booked.placementId), "confirmed");
  const log = JSON.stringify(await db.select().from(auditLog));
  assert.ok(!log.includes("Chef van de dag") && !log.includes("06 00000002"), "the log does not say who it is");

  await save(c.shift.id, { onsiteContactName: "", onsiteContactPhone: "" });
  assert.deepEqual(await contact(), [null, null]);
});

test("a contact that the client wrote with spaces to spare is still the client's", async () => {
  const c = await crowd();
  await db.update(clients).set({ contactName: "Chef  Keuken", phone: " 030  0000001 " }).where(eq(clients.id, c.client.id));
  const form = formOn((await read(c.shift.id)).html);
  assert.deepEqual([form.get("onsiteContactName"), form.get("onsiteContactPhone")], ["Chef Keuken", "030 0000001"]);
  const before = await shiftNow(c);
  assert.equal(await save(c.shift.id, {}), `/admin/business/shifts/${c.shift.id}/bewerken?ok=same`);
  assert.deepEqual(await shiftNow(c), before);
});

test("after saving the office reads what changed, who heard it and who did not", async () => {
  newsSwitches(true);
  const c = await crowd({ clientRateCents: 4500, clientReference: "PO-1" });
  await db.update(chefs).set({ email: null }).where(eq(chefs.id, c.chefs.asked.chef.id));
  await db.update(placements).set({ clientConfirmationSentAt: new Date() }).where(eq(placements.id, c.chefs.booked.placementId));
  const answer = await save(c.shift.id, {
    ...anHourLater(c),
    clientRateEur: "50,00",
    clientReference: " PO-2  b ",
    [`chef:${c.chefs.yes.placementId}`]: "ask_again",
    [`chef:${c.chefs.booked.placementId}`]: "agreed",
  });
  assert.doesNotMatch(answer, /Chef|Hotel/, "no names in an address");
  const { text } = await read(c.shift.id, queryOf(answer));
  for (const part of [
    /De dienst is gewijzigd\. Bericht gestuurd aan [^.]*booked Chef/,
    /Geen bericht gestuurd aan asked Chef \(geen mailadres bekend\)\. Bel zelf/,
    /starttijd: was .* is nu/,
    /tarief klant: was € 45,00, is nu € 50,00/,
    /ordernummer klant: was PO-1, is nu PO-2 b/,
    /We wachten op antwoord van asked Chef, yes Chef\./,
    /Het tarief van de klant is gewijzigd.*vertel het de klant zelf/,
    /De bevestiging aan de klant over booked Chef gaat nog over de oude dienst/,
  ]) {
    assert.match(text, part);
  }
});

test("without a choice for a chef who said yes nothing is saved, and the sentence names them", async () => {
  const c = await crowd();
  const before = await shiftNow(c);
  assert.match(await save(c.shift.id, anHourLater(c)), /^(booked|yes) Chef en (booked|yes) Chef hebben ja gezegd/);
  assert.match(await save(c.shift.id, { ...anHourLater(c), ...everyChef(c, "toch maar") }), /hebben ja gezegd/);
  assert.deepEqual(await shiftNow(c), before);
});

test("while the messages are off the page offers only the phone, with the number", async () => {
  const c = await crowd();
  await db.update(chefs).set({ phone: "06 00000000" }).where(eq(chefs.id, c.chefs.booked.chef.id));
  const off = await read(c.shift.id);
  assert.doesNotMatch(off.html, /value="ask_again"/);
  assert.match(off.html, /href="tel:0600000000"/);
  assert.match(off.text, /Opnieuw vragen via het portaal kan nu niet: berichten aan chefs over een gewijzigde dienst staan uit/);
  assert.match(await save(c.shift.id, { ...anHourLater(c), ...everyChef(c, "agreed") }), /ok=saved&missed=/);

  newsSwitches(true);
  assert.match((await read(c.shift.id)).html, /value="ask_again"/);
});

test("a chef who said yes after the page was opened is not on it, so the sentence says to open it again", async () => {
  const c = await crowd();
  await db.update(placements).set({ status: "proposed" }).where(eq(placements.id, c.chefs.yes.placementId));
  const mine = await open(c.shift.id);
  await db.update(placements).set({ status: "accepted" }).where(eq(placements.id, c.chefs.yes.placementId));
  const typed = { ...anHourLater(c), [`chef:${c.chefs.booked.placementId}`]: "agreed" };
  assert.match(await save(c.shift.id, typed, {}, mine), /^yes Chef heeft ja gezegd.*kwam net binnen: open deze pagina opnieuw/);
  assert.doesNotMatch(await save(c.shift.id, typed), /kwam net binnen/, "here the chef is on the page");
});

test("after a new time the office reads what the check says about each chef", async () => {
  const c = await crowd();
  const early = await makeShift({
    clientId: (await makeClient()).id,
    startsAt: new Date(c.shift.endsAt.getTime() + 15 * 3600_000),
    endsAt: new Date(c.shift.endsAt.getTime() + 20 * 3600_000),
  });
  await makePlacement({ shiftId: early.id, chefId: c.chefs.booked.chef.id });
  const later = {
    startsAt: dutchInputValue(new Date(c.shift.startsAt.getTime() + 6 * 3600_000)),
    endsAt: dutchInputValue(new Date(c.shift.endsAt.getTime() + 6 * 3600_000)),
  };
  const moved = await save(c.shift.id, { ...later, ...everyChef(c, "agreed") });
  assert.match((await read(c.shift.id, queryOf(moved))).text, /Let op, booked Chef: .*rust/);
  const other = await save(c.shift.id, { dressCode: "Wit" });
  assert.doesNotMatch((await read(c.shift.id, queryOf(other))).text, /Let op/, "this change has nothing to do with it");
});

test("a page that is drawn again after a colleague saved starts a new form", async () => {
  const c = await crowd();
  const form = (page: unknown): { key: string | null } | undefined => {
    if (Array.isArray(page)) return page.map(form).find(Boolean);
    const node = page as { key: string | null; props?: { action?: unknown; children?: unknown } } | null;
    return typeof node?.props?.action === "function" ? node : node?.props && form(node.props.children);
  };
  const keyNow = async () => form(await open(c.shift.id))!.key;
  const before = await keyNow();
  assert.ok(before);
  assert.equal(await keyNow(), before);
  assert.match(await save(c.shift.id, { headcount: "4" }), /ok=saved/);
  // Otherwise the old fields go out with the time stamp of the new shift, and undo what the colleague did.
  assert.notEqual(await keyNow(), before);
});

test("a page that stood open while a colleague saved does not undo that", async () => {
  const c = await crowd();
  const mine = await open(c.shift.id);
  assert.match(await save(c.shift.id, { headcount: "4" }), /ok=saved/);
  const answer = await save(c.shift.id, { dressCode: "Wit" }, {}, mine);
  assert.match(answer, /^Er is niets opgeslagen: deze dienst is net gewijzigd door .* \(aantal personen: was 2, is nu 4\)/);
  const now = await shiftNow(c);
  assert.deepEqual([now.headcount, now.dressCode], [4, null]);
});

test("a field that cannot be right gets a sentence with its name", async () => {
  const c = await crowd();
  const tries: [Query, RegExp][] = [
    [{ startsAt: "" }, /^Starttijd: vul een datum en een tijd in/],
    [{ startsAt: "2027-03-28T02:30" }, /^Starttijd: 02:30 bestaat niet op 28 maart/],
    [{ clientReference: "9".repeat(61) }, /^Ordernummer klant: dit is te lang\. Het mag hooguit 60 tekens zijn/],
    [{ chefRateEur: "veel" }, /^Tarief chef: /],
    [{ chefRateEur: "" }, /"tarief chef" kan niet leeg worden/],
    [{ headcount: "0" }, /^Aantal personen: vul een heel getal in/],
    [{ serviceStyle: "staand" }, /^Servicestijl: maak een keuze uit de lijst/],
  ];
  for (const [typed, why] of tries) assert.match(await save(c.shift.id, typed), why);
});

test("a shift in the hour that comes twice keeps its time when something else changes", async () => {
  // 02:30 in winter time; the field cannot show which of the two it is.
  const startsAt = new Date("2099-10-25T01:30:00Z");
  assert.equal(dutchInputValue(startsAt), "2099-10-25T02:30");
  assert.notEqual(parseDutchDateTime("2099-10-25T02:30")!.getTime(), startsAt.getTime());
  const c = await crowd({ startsAt, endsAt: new Date("2099-10-25T09:00:00Z") });
  assert.match(await save(c.shift.id, { dressCode: "Wit" }), /ok=saved/);
  assert.deepEqual((await shiftNow(c)).startsAt, startsAt);
});

test("a shift that is cancelled or done shows no form", async () => {
  const c = await crowd();
  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, c.shift.id));
  const { html, text } = await read(c.shift.id);
  assert.match(text, /geannuleerd en kan niet meer worden gewijzigd/);
  assert.doesNotMatch(html, /<form/);
});

test("somebody without the right to change shifts gets neither the page nor the button", async () => {
  const c = await crowd();
  const page = await open(c.shift.id);
  const before = await shiftNow(c);
  const action = actionOf(page, { button: "Wijziging opslaan" }) as unknown as (was: null, form: FormData) => Promise<string>;
  const form = formOn(renderToStaticMarkup(page));
  form.set("headcount", "5");
  await signIn({ role: "reader", grants: [] });
  // Looking at a shift is another right than changing it.
  const [reader] = await db.select().from(roles).where(eq(roles.key, "reader"));
  const [look] = await db.select().from(permissions).where(and(eq(permissions.resource, "shifts"), eq(permissions.action, "read")));
  await db.insert(rolePermissions).values({ roleId: reader!.id, permissionId: look!.id });
  assert.match(await redirectOf(open(c.shift.id)), /forbidden|denied|admin/);
  assert.match(await redirectOf(action(null, form)), /forbidden|denied|admin/);
  login.session = null;
  assert.match(await redirectOf(action(null, form)), /^\/login/);
  assert.deepEqual(await shiftNow(c), before);
});

test("while looking along as somebody else no shift changes and no request is decided", async () => {
  const me = await signIn({ role: "super_admin" });
  const c = await crowd({}, { planner: me });
  const request = await requested(c);
  await db.update(clientShiftChangeRequests).set({ kind: "cancel" });
  const [page, list] = [await open(c.shift.id), (await inbox()).page];
  const before = await shiftNow(c);
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  assert.match(await save(c.shift.id, { headcount: "5" }, {}, page), /niets opgeslagen.*met iemand meekijkt/);
  const form = new FormData();
  form.set("requestId", request.id);
  form.set("decision", "approved");
  const answer = await redirectOf(actionOf(list, { button: "Afwijzen" })(form));
  cookieJar.clear();
  assert.match((await inbox(queryOf(answer))).text, /Er is niets veranderd: dit kan niet terwijl je met iemand meekijkt/);
  assert.equal(await request.status(), "pending");
  assert.deepEqual(await shiftNow(c), before);
});

/* ----- a request of the client ----------------------------------------------------- */

async function requested(c: Crowd) {
  const [row] = await db
    .insert(clientShiftChangeRequests)
    .values({ shiftId: c.shift.id, clientId: c.client.id, kind: "change", reason: "Het diner begint later", proposedChange: { topic: "datetime" } })
    .returning();
  const status = async () => (await db.select().from(clientShiftChangeRequests).where(eq(clientShiftChangeRequests.id, row!.id)))[0]!.status;
  return { id: row!.id, status };
}
const inbox = async (query: Query = {}) => {
  const page = await InboxPage({ searchParams: Promise.resolve(query) });
  const html = renderToStaticMarkup(page);
  return { page, html, text: words(html) };
};

test("from the inbox a change request leads to the page, and saving there settles it", async () => {
  const c = await crowd();
  const request = await requested(c);
  const { html } = await inbox();
  assert.doesNotMatch(html, /value="approved"/);
  const href = html.match(/href="(\/admin\/business\/shifts\/[^"]*bewerken[^"]*)"/)![1]!;
  assert.equal(href, `/admin/business/shifts/${c.shift.id}/bewerken?verzoek=${request.id}`);

  const query = { verzoek: request.id };
  const { text } = await read(c.shift.id, query);
  assert.match(text, /Verzoek van de klant Het diner begint later Onderwerp: Datum of tijd/);
  const answer = await save(c.shift.id, { ...anHourLater(c), ...everyChef(c, "agreed"), decisionNotes: "Geregeld" }, query);
  assert.match(answer, /ok=saved-for-client&told=/);
  assert.equal(await request.status(), "approved");
  assert.match((await read(c.shift.id, queryOf(answer))).text, /het verzoek van de klant is akkoord\. Bericht gestuurd aan Hotel/);
  assert.match(await c.textFor("client"), /Geregeld/);
});

test("a request that a colleague settled is not on the page any more, and it says so", async () => {
  const c = await crowd();
  const request = await requested(c);
  const settled = /Dit verzoek van de klant is al behandeld/;
  assert.doesNotMatch((await read(c.shift.id, { verzoek: request.id })).text, settled);
  await db.update(clientShiftChangeRequests).set({ status: "rejected" });
  assert.match((await read(c.shift.id, { verzoek: request.id })).text, settled);
  assert.doesNotMatch((await read(c.shift.id)).text, settled);
});

test("saving something else leaves the request of the client open, and the page keeps showing it", async () => {
  const c = await crowd();
  const request = await requested(c);
  assert.match(await save(c.shift.id, { dressCode: "Wit" }), /ok=saved$/);
  assert.equal(await request.status(), "pending");
  const { html, text } = await read(c.shift.id);
  assert.match(text, /De klant vraagt om een wijziging: Het diner begint later/);
  assert.match(html, new RegExp(`href="\\?verzoek=${request.id}"`));
});

test("after a decision in the inbox the office reads who heard it", async () => {
  const c = await crowd();
  const request = await requested(c);
  const decide = async (id: string, decision: string) => {
    const form = new FormData();
    form.set("requestId", id);
    form.set("decision", decision);
    return redirectOf(actionOf((await inbox()).page, { button: "Afwijzen" })(form));
  };
  // A page from before, with a button to agree.
  assert.equal(await decide(request.id, "approved"), `/admin/business/shifts/${c.shift.id}/bewerken?verzoek=${request.id}`);
  assert.equal(await request.status(), "pending");

  const refused = await decide(request.id, "rejected");
  assert.match((await inbox(queryOf(refused))).text, /blijft zoals hij was\. Bericht gestuurd aan Hotel \d+\./);

  await db.update(clientShiftChangeRequests).set({ status: "pending", kind: "cancel" });
  await db.update(chefs).set({ email: null }).where(eq(chefs.id, c.chefs.booked.chef.id));
  const cancelled = await decide(request.id, "approved");
  const { text } = await inbox(queryOf(cancelled));
  assert.match(text, /De dienst is geannuleerd\. Bericht gestuurd aan .*Geen bericht gestuurd aan booked Chef \(geen mailadres bekend\)/);
});

test("who may answer requests but not change shifts is sent to a colleague", async () => {
  await signIn({ role: "reader", grants: ["inbox.triage"] });
  const c = await crowd({}, { planner: await makeUser() });
  const request = await requested(c);
  const before = await shiftNow(c);
  for (const kind of ["change", "cancel"] as const) {
    await db.update(clientShiftChangeRequests).set({ kind });
    const { html, text } = await inbox();
    assert.doesNotMatch(html, /bewerken|value="approved"/);
    assert.match(text, /Vraag dit aan een collega die diensten mag wijzigen/);
  }
  const form = new FormData();
  form.set("requestId", request.id);
  form.set("decision", "approved");
  const answer = await redirectOf(actionOf((await inbox()).page, { button: "Afwijzen" })(form));
  assert.match((await inbox(queryOf(answer))).text, /Er is niets veranderd: jij mag geen diensten wijzigen of annuleren/);
  assert.equal(await request.status(), "pending");
  assert.deepEqual(await shiftNow(c), before);
});

/* ----- the assistant --------------------------------------------------------------- */

test("the assistant changes a shift with only an asked chef, and says who does not know it", async () => {
  const ctx = await actor();
  const c = await crowd({}, { planner: await makeUser() });
  await db.delete(placements).where(eq(placements.id, c.chefs.booked.placementId));
  await db.delete(placements).where(eq(placements.id, c.chefs.yes.placementId));
  const { summary } = await ask("shifts.update", { shiftId: c.shift.id, headcount: 3, city: "Leiden" }, ctx);
  assert.match(summary, /Dienst aangepast \(aantal personen: was 2, is nu 3, stad: was leeg, is nu Leiden\)/);
  assert.match(summary, /Geen bericht gestuurd aan asked Chef/);
  assert.equal((await shiftNow(c)).headcount, 3);
});

test("the assistant asks a chef who said yes again only when their name was on the card", async () => {
  const ctx = await actor();
  const c = await crowd({}, { planner: await makeUser() });
  const page = `/admin/business/shifts/${c.shift.id}/bewerken`;
  const attempt = async (input: object) => (await ask<{ ok: boolean }>("shifts.update", { shiftId: c.shift.id, ...input }, ctx));
  // Nobody said yes to what the chef wears.
  assert.equal((await attempt({ dressCode: "Wit" })).data.ok, true);

  const before = await shiftNow(c);
  const off = await attempt({ city: "Leiden", askAgain: "booked Chef, yes Chef" });
  assert.match(off.summary, /booked Chef, yes Chef hebben ja gezegd.*berichten aan chefs over een gewijzigde dienst staan uit/);
  assert.ok(off.summary.includes(page));

  newsSwitches(true);
  for (const askAgain of [undefined, "yes Chef"]) {
    const { data, summary } = await attempt({ city: "Leiden", askAgain });
    assert.equal(data.ok, false);
    assert.match(summary, /er is niets gewijzigd.*booked Chef, yes Chef/);
  }
  assert.deepEqual(await shiftNow(c), before);
  assert.equal(await c.statusOf(c.chefs.yes.placementId), "accepted");

  const done = await attempt({ city: "Leiden", askAgain: "booked Chef, yes Chef" });
  assert.match(done.summary, /Opnieuw gevraagd: booked Chef, yes Chef\. Tot er een nieuw ja is, staat dat niet vast/);
  assert.equal((await shiftNow(c)).city, "Leiden");
  for (const chef of [c.chefs.yes, c.chefs.booked]) assert.equal(await c.statusOf(chef.placementId), "proposed");
});

test("a planner whose page stood open while the assistant changed the shift reads what changed, and undoes nothing", async () => {
  newsSwitches(true);
  const ctx = await actor();
  const c = await crowd({}, { planner: await makeUser() });
  const page = await open(c.shift.id);
  await ask("shifts.update", { shiftId: c.shift.id, city: "Leiden", askAgain: "booked Chef, yes Chef" }, ctx);
  const after = await shiftNow(c);
  const answer = await save(c.shift.id, { dressCode: "Wit", ...everyChef(c, "agreed") }, {}, page);
  assert.match(answer, /niets opgeslagen.*stad: was .* is nu Leiden/i);
  assert.deepEqual(await shiftNow(c), after);
  assert.equal(await c.statusOf(c.chefs.booked.placementId), "proposed");
});

test("the assistant goes on against nothing that stands in the way of a chef", async () => {
  newsSwitches(true);
  const ctx = await actor();
  const c = await crowd({}, { planner: await makeUser() });
  const at = (hours: number) => new Date(c.shift.startsAt.getTime() + hours * 3600_000);
  const elsewhere = await makeShift({ clientId: (await makeClient()).id, startsAt: at(12), endsAt: at(18) });
  await makePlacement({ shiftId: elsewhere.id, chefId: c.chefs.yes.chef.id });
  const before = await shiftNow(c);
  const input = { shiftId: c.shift.id, startsAt: at(10).toISOString(), endsAt: at(18).toISOString(), askAgain: "booked Chef, yes Chef" };
  const { summary } = await ask("shifts.update", input, ctx);
  assert.match(summary, /Niet opgeslagen\. yes Chef:/);
  assert.ok(summary.includes(`/admin/business/shifts/${c.shift.id}/bewerken`));
  assert.deepEqual(await shiftNow(c), before);
});

test("the assistant cannot approve a change, and leads to the page", async () => {
  const ctx = await actor();
  const c = await crowd({}, { planner: await makeUser() });
  const request = await requested(c);
  const why = await refusal("clients.decide_shift_request", { requestId: request.id, decision: "approved" }, ctx);
  assert.ok(why.includes(`/admin/business/shifts/${c.shift.id}/bewerken?verzoek=${request.id}`), why);
  assert.equal(await request.status(), "pending");
  const { summary } = await ask("clients.decide_shift_request", { requestId: request.id, decision: "rejected" }, ctx);
  assert.match(summary, /De dienst blijft zoals hij was\. Bericht gestuurd aan Hotel/);
});
