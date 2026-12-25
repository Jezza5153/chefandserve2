/** The shift page of the office: what a planner sees and can press. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import ShiftDetailPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import { db } from "@/lib/db/client";
import { auditLog, chefAvailability, placementComments, placements, shiftInterests, shifts } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";

useDatabase();

const open = (shiftId: string, search: Record<string, string> = {}) =>
  ShiftDetailPage({ params: Promise.resolve({ id: shiftId }), searchParams: Promise.resolve(search) });
const show = async (shiftId: string, search?: Record<string, string>) =>
  renderToStaticMarkup(await open(shiftId, search)).replace(/&amp;/g, "&");

type Action = (form: FormData) => Promise<void>;
/** Press a button: find the action the page hands to its parts, and send the form. */
async function press(
  shiftId: string,
  action: string,
  fields: Record<string, string>,
  page?: Awaited<ReturnType<typeof open>>,
): Promise<string> {
  const find = (node: unknown): Action | undefined => {
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    const props = (node as { props?: Record<string, unknown> } | null)?.props;
    if (!props) return undefined;
    return (props[action] as Action | undefined) ?? find(props.children);
  };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return redirectOf(find(page ?? (await open(shiftId)))!(form));
}

const statusOf = async (id: string) =>
  (await db.select().from(placements).where(eq(placements.id, id)))[0]!.status;

afterEach(() => void delete (env as Record<string, unknown>).KLANT_BLACKLIST_GATE_ENABLED);

test("the confirm button checks the client's block list, and the office can go on with a reason", async () => {
  (env as Record<string, unknown>).KLANT_BLACKLIST_GATE_ENABLED = "true";
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const client = await makeClient({ blockedChefIds: [chef.id] });
  const shift = await makeShift({ clientId: client.id });
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  assert.match(await show(shift.id), /door deze klant geblokkeerd/);

  const confirm = (overrideReason = "") =>
    press(shift.id, "setPlacementStatus", { placementId: p.id, newStatus: "confirmed", overrideReason });
  assert.equal(await confirm(), `/admin/business/shifts/${shift.id}?err=geblokkeerd`);
  assert.equal(await statusOf(p.id), "accepted");
  assert.equal(mails.length, 0);

  assert.equal(await confirm("Klant heeft de blokkade vandaag ingetrokken"), `/admin/business/shifts/${shift.id}?ok=confirmed`);
  assert.equal(await statusOf(p.id), "confirmed");
  assert.equal(mails.length, 2, "one for the client, one for the chef");
  assert.equal(await confirm(), `/admin/business/shifts/${shift.id}?err=placement-terminal`);
  assert.equal(mails.length, 2, "a second click sends nothing");
});

test("a chef who can be confirmed has a confirm button", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const html = await show(shift.id);
  assert.match(html, /name="newStatus" value="confirmed"/);
  assert.doesNotMatch(html, /alleen met reden/);
});

test("what stands in the way is on the page, and going on takes a reason", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const volunteer = await makeChef();
  await db.insert(shiftInterests).values({ shiftId: shift.id, chefId: volunteer.id });
  const html = await show(shift.id, { err: "geblokkeerd" });
  assert.match(html, /Bevestigen kan alleen met reden/);
  const confirm = html.match(/<form[\s\S]*?<\/form>/g)!.filter((f) => f.includes('value="confirmed"'));
  assert.equal(confirm.length, 1, "no plain confirm button next to it");
  assert.match(confirm[0]!, /<input(?=[^>]*required)[^>]*name="overrideReason"/);
  assert.match(html, /Voorstellen kan alleen met reden/);
  assert.equal(html.match(/dienst is al vol: 1 van 1 chefs bevestigd/g)!.length, 2);
  assert.match(html, /Niet doorgevoerd/);
});

test("an offer that ran out says so, with a button to send it again", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const chef = await makeChef();
  const offer = (expiresAt: Date) =>
    db.update(placements).set({ expiresAt }).where(eq(placements.shiftId, shift.id));
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "proposed" });
  await offer(new Date(Date.now() + 3600_000));
  assert.doesNotMatch(await show(shift.id), /Opnieuw voorstellen|reactietijd/);
  await offer(new Date(Date.now() - 1000));
  assert.match(await show(shift.id), /De reactietijd is voorbij[\s\S]*Opnieuw voorstellen/);

  assert.equal(await press(shift.id, "propose", { chefId: chef.id }), `/admin/business/shifts/${shift.id}?ok=proposed`);
  assert.ok(mails.some((m) => m.to.includes(chef.email!)));
  assert.equal(await statusOf(p.id), "proposed");
  assert.doesNotMatch(await show(shift.id), /Opnieuw voorstellen/);
});

test("finishing a shift too early says when it can", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const to = await press(shift.id, "completePlacementAction", { placementId: p.id });
  const html = await show(shift.id, { err: new URL(to, "https://x.test").searchParams.get("err")! });
  assert.match(html, /een uur na het einde van de dienst/);
});

test("a chef without a level who is already on the shift is not listed as left out", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "proposed" });
  assert.doesNotMatch(await show(shift.id), /niet in de matches/);
});

test("a chef without a level is named next to the matches, with a link to the profile", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ vakniveau: null, fullName: "Zonder Niveau" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const html = await show(shift.id);
  assert.match(html, /1 chef staat niet in de matches/);
  assert.match(html, new RegExp(`href="/admin/business/chefs/${chef.id}"[^>]*>Zonder Niveau`));
});

test("a place is filled by a chef who is confirmed or has worked, not by one who only said yes", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const other = await makeChef({ vakniveau: "sous_chef", phone: "06-00000000" });
  const filled = async () => (await show(shift.id)).match(/Bevestigd[\s\S]*?(\d+ \/ \d+)/)?.[1];

  assert.equal(await filled(), "0 / 1");
  const html = await show(shift.id);
  assert.ok(html.includes(other.fullName), "somebody else can still be asked");
  assert.match(html, /href="https:\/\/wa\.me\/31600000000"/);
  assert.match(html, /afstand × tariefmarge × historie/);
  for (const status of ["confirmed", "completed"] as const) {
    await db.update(placements).set({ status }).where(eq(placements.id, p.id));
    assert.equal(await filled(), "1 / 1", status);
    assert.ok(!(await show(shift.id)).includes(other.fullName));
  }
});

/* ----- taking a chef off, and writing to somebody ------------------------------------ */

const flags = env as Record<string, unknown>;
const NEWS = ["SHIFT_NEWS_CHEF_ENABLED", "SHIFT_NEWS_CLIENT_ENABLED"];
afterEach(() => {
  for (const name of [...NEWS, "WORKING_TIME_HARDGATE_ENABLED", "COMPLIANCE_HARDGATE_ENABLED"]) delete flags[name];
  delete mailService.refuse;
});
const queryOf = (url: string) => Object.fromEntries(new URL(url, "https://x.test").searchParams);

test("a chef drops out: when everybody knows it, straight on to a replacement", async () => {
  for (const name of NEWS) flags[name] = "true";
  await signIn({ role: "owner" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id });
  const chef = await makeChef();
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id });
  const url = new URL(await press(shift.id, "chefValtUit", { placementId: p.id, reason: "ziek", note: "Koorts" }), "https://x.test");
  assert.equal(url.pathname, "/admin/business");
  const { told, ...drawer } = queryOf(url.href);
  assert.deepEqual(drawer, { drawer: "open-shift", shiftId: shift.id });
  assert.deepEqual(told!.split(" ").sort(), [client.id, p.id].sort(), "who was told goes along");
  assert.equal(await statusOf(p.id), "cancelled");
  assert.deepEqual(mails.flatMap((m) => m.to).sort(), [chef.email, client.email].sort());
  for (const m of mails) assert.doesNotMatch(m.html, /ziek|Koorts/i);
});

test("a chef drops out: when somebody does not know it, the page says who, next to the way to a replacement", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id });
  const chef = await makeChef();
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id });
  const url = await press(shift.id, "chefValtUit", { placementId: p.id, reason: "ziek" });
  const html = await show(shift.id, queryOf(url));
  assert.match(html, /role="alert"[^>]*>Deze chef staat niet meer op de dienst\./);
  assert.match(html, new RegExp(`Geen bericht gestuurd aan ${chef.fullName} [^<]*, ${client.companyName} [^<]*Bel zelf`));
  assert.match(html, new RegExp(`href="/admin/business\\?drawer=open-shift&shiftId=${shift.id}"[^>]*>Zoek vervanging`));
});

test("an offer that is taken back: the page says when the chef does not know it", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const chef = await makeChef();
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "proposed" });
  const url = await press(shift.id, "setPlacementStatus", { placementId: p.id, newStatus: "rejected" });
  assert.equal(await statusOf(p.id), "rejected");
  assert.match(await show(shift.id, queryOf(url)), new RegExp(`Geen bericht gestuurd aan ${chef.fullName} [^<]*Bel zelf`));
});

test("a page that was still open does not refuse a chef who has said yes since", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const url = await press(shift.id, "setPlacementStatus", { placementId: p.id, newStatus: "rejected" });
  assert.match(url, /placement-terminal/);
  assert.equal(await statusOf(p.id), "accepted");
});

test("a chef who did not turn up gets no message, the client does", async () => {
  for (const name of NEWS) flags[name] = "true";
  await signIn({ role: "owner" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  await press(shift.id, "chefValtUit", { placementId: p.id, reason: "no_show" });
  assert.deepEqual(mails.flatMap((m) => m.to), [client.email]);
});

test("a message in the thread says whether the reader was told", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const write = async (visibility: string, body = "Tot morgen") =>
    show(shift.id, queryOf(await press(shift.id, "replyComment", { placementId: p.id, body, visibility })));
  assert.match(await write("client_visible"), new RegExp(`Bericht geplaatst\\. (<!-- -->)?Geen bericht gestuurd aan ${client.companyName}`));
  assert.doesNotMatch(await write("internal"), /bericht gestuurd aan/i);
  flags.SHIFT_NEWS_CLIENT_ENABLED = "true";
  assert.match(await write("client_visible", "Tot vrijdag"), new RegExp(`Bericht gestuurd aan ${client.companyName}`));
  assert.equal(mails.length, 1);
});

test("the same message to the same person within two minutes is placed and sent once, and the page says so", async () => {
  flags.SHIFT_NEWS_CLIENT_ENABLED = flags.SHIFT_NEWS_CHEF_ENABLED = "true";
  await signIn({ role: "owner" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, headcount: 2 });
  const [one, two] = [
    await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id }),
    await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id }),
  ];
  const write = (placementId: string, visibility: string, body = "Tot morgen") =>
    press(shift.id, "replyComment", { placementId, body, visibility });
  const placed = /ok=comment-placed/;

  // Two tabs, at the same moment.
  const answers = await Promise.all([write(one.id, "client_visible"), write(one.id, "client_visible")]);
  assert.equal(answers.filter((url) => placed.test(url)).length, 1);
  const refused = answers.find((url) => !placed.test(url))!;
  assert.match(await show(shift.id, queryOf(refused)), /role="alert"[^>]*>Dit bericht staat er al/);
  assert.equal(mails.length, 1);
  assert.doesNotMatch(await write(two.id, "client_visible", " Tot morgen "), placed, "the client reads the whole shift");
  assert.equal(mails.length, 1);

  assert.match(await write(one.id, "chef_visible"), placed, "another reader");
  assert.match(await write(two.id, "chef_visible"), placed, "another chef");
  assert.match(await write(one.id, "client_visible", "Tot vrijdag"), placed, "other words");
  await db.update(placementComments).set({ createdAt: new Date(Date.now() - 121_000) });
  assert.match(await write(one.id, "client_visible"), placed, "two minutes later");
});

/* ----- what a check found -------------------------------------------------------------- */

test("a warning stands next to the chef and stops nothing; what no reason gets past has no button", async () => {
  await signIn({ role: "owner" });
  const START = new Date("2099-07-01T08:00:00Z");
  const { id: clientId } = await makeClient();
  const shift = await makeShift({ clientId, startsAt: START });
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const before = await makeShift({ clientId, startsAt: new Date(START.getTime() - 14 * 3600_000) });
  await makePlacement({ shiftId: before.id, chefId: chef.id });
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  const volunteer = await makeChef({ vakniveau: "commis" });
  await db.insert(shiftInterests).values({ shiftId: shift.id, chefId: volunteer.id });

  const warned = await show(shift.id);
  assert.match(warned, /Let op: [^<]*rust/);
  assert.match(warned, /Let op: [^<]*niveau lager dan gevraagd/);
  assert.match(warned, /name="newStatus" value="confirmed"/);

  flags.WORKING_TIME_HARDGATE_ENABLED = "true";
  const stopped = await show(shift.id);
  assert.match(stopped, /Bevestigen kan niet/);
  assert.match(stopped, /Dit kan ook niet met een reden[\s\S]*Een reden helpt hier niet\. Kies een andere chef of andere tijden/);
  assert.doesNotMatch(stopped, /name="newStatus" value="confirmed"/);
  assert.doesNotMatch(stopped, /name="overrideReason"/);

  const p = (await db.select().from(placements).where(eq(placements.shiftId, shift.id)))[0]!;
  const refused = await press(shift.id, "setPlacementStatus", { placementId: p.id, newStatus: "confirmed", overrideReason: "De klant wil het toch graag" });
  assert.equal(await statusOf(p.id), "accepted");
  assert.match(await show(shift.id, queryOf(refused)), /werktijd en rust[\s\S]*Bij een harde grens voor werktijd helpt een reden niet/);
});

test("a chef who got busy while the page was open: the page says who and why, and asks for the reason there", async () => {
  await signIn({ role: "planner" });
  const START = new Date("2099-07-01T08:00:00Z");
  const { id: clientId } = await makeClient();
  const shift = await makeShift({ clientId, startsAt: START });
  const chef = await makeChef({ vakniveau: "sous_chef", fullName: "Net Bezet" });
  const before = await open(shift.id);
  await makePlacement({ shiftId: (await makeShift({ clientId, startsAt: START })).id, chefId: chef.id });

  const address = await press(shift.id, "propose", { chefId: chef.id }, before);
  const html = await show(shift.id, queryOf(address));
  assert.match(html, /Niet doorgevoerd[\s\S]*>Net Bezet<[\s\S]*Voorstellen kan alleen met reden[\s\S]*staat al op een andere dienst/);
  const [form, ...more] = html.match(/<form[\s\S]*?<\/form>/g)!.filter((f) => f.includes(`name="chefId" value="${chef.id}"`));
  assert.match(form!, /name="overrideReason"/);
  assert.equal(more.length, 0, "no plain button next to it");
  assert.doesNotMatch(await show(shift.id), /Net Bezet/, "only for whoever was asked for");
  for (const nobody of ["x", shift.id]) assert.doesNotMatch(await show(shift.id, { chef: nobody }), /wilt voorstellen/);

  const reason = { chefId: chef.id, overrideReason: "De andere dienst gaat niet door" };
  assert.match(await press(shift.id, "propose", reason, await open(shift.id, queryOf(address))), /ok=proposed/);
  const after = await show(shift.id, queryOf(address));
  assert.equal(after.match(/>Net Bezet</g)!.length, 1, "on the shift now, so not above it as well");
});

test("a refused chef who is still among the matches stands there only", async () => {
  await signIn({ role: "owner" });
  flags.COMPLIANCE_HARDGATE_ENABLED = "true";
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const html = await show(shift.id, queryOf(await press(shift.id, "propose", { chefId: chef.id })));
  assert.equal(html.match(/papieren of status niet in orde/g)!.length, 1);
});

test("a cancelled shift looks for nobody", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const chef = await makeChef({ vakniveau: "sous_chef", fullName: "Vrije Chef" });
  await db.insert(shiftInterests).values({ shiftId: shift.id, chefId: chef.id });
  await makeChef({ vakniveau: null, fullName: "Zonder Niveau" });
  const before = await open(shift.id);
  assert.match(await show(shift.id), /Vrije Chef[\s\S]*Zonder Niveau/);

  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, shift.id));
  const html = await show(shift.id, queryOf(await press(shift.id, "propose", { chefId: chef.id }, before)));
  assert.match(html, /Deze dienst was al geannuleerd/);
  assert.doesNotMatch(html, /Vrije Chef|Zonder Niveau|Voorstel<|Geen geschikte chefs|Niet doorgevoerd/);
  assert.equal(mails.length, 0);
});

test("what came in the way of a confirmed chef stands there too", async () => {
  await signIn({ role: "owner" });
  const START = new Date("2099-07-01T08:00:00Z");
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: START });
  const { chefId } = await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ vakniveau: "sous_chef" })).id });
  assert.doesNotMatch(await show(shift.id), /Let op/);
  await db.insert(chefAvailability).values({ chefId, date: new Date("2099-07-01"), available: false });
  const html = await show(shift.id);
  assert.match(html, /Let op: heeft wo 1 jul geblokkeerd/);
  assert.doesNotMatch(html, /name="overrideReason"/);
});

test("a planned concept says what stands in the way, and goes to the chef from here", async () => {
  await signIn({ role: "owner" });
  const START = new Date("2099-07-01T08:00:00Z");
  const { id: clientId } = await makeClient();
  const shift = await makeShift({ clientId, startsAt: START, headcount: 2 });
  const elsewhere = await makeShift({ clientId, startsAt: START });
  const [free, busy] = [await makeChef({ vakniveau: "sous_chef" }), await makeChef({ vakniveau: "sous_chef" })];
  await makePlacement({ shiftId: elsewhere.id, chefId: busy.id });
  const draft = await makePlacement({ shiftId: shift.id, chefId: free.id, status: "draft" });
  await makePlacement({ shiftId: shift.id, chefId: busy.id, status: "draft" });
  const html = await show(shift.id);
  assert.equal(html.match(/>Stel voor</g)!.length, 1);
  assert.match(html, /Voorstellen kan alleen met reden[\s\S]*staat al op een andere dienst/);

  assert.match(await press(shift.id, "propose", { chefId: free.id }), /ok=proposed/);
  assert.equal(await statusOf(draft.id), "proposed");
});

test("the papers of a chef stand in one line, and what is known about a chef stands there once", async () => {
  await signIn({ role: "owner" });
  flags.COMPLIANCE_HARDGATE_ENABLED = flags.KLANT_BLACKLIST_GATE_ENABLED = "true";
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId: (await makeClient({ blockedChefIds: [chef.id] })).id });
  const text = (await show(shift.id)).replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "|");
  assert.equal(text.match(/papieren of status niet in orde \([^|]*ontbreekt: [^|]*, [^|]*\): werk het chefprofiel bij of kies een andere chef/g)?.length, 1);
  assert.equal(text.match(/BSN/g)?.length, 1);
  assert.equal(text.match(/door (deze )?klant geblokkeerd/gi)?.length, 1);
});

test("a chef who asked for a call back is written down as such", async () => {
  await signIn({ role: "owner" });
  await makeChef({ vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  assert.match(await show(shift.id), /<option value="callback_requested"[^>]*>Wil teruggebeld worden</);
});

test("a shift can be changed until it is over", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const link = new RegExp(`href="/admin/business/shifts/${shift.id}/bewerken"[^>]*>Bewerken<`);
  for (const status of ["request", "open", "filled", "completed", "cancelled"] as const) {
    await db.update(shifts).set({ status }).where(eq(shifts.id, shift.id));
    assert.equal(link.test(await show(shift.id)), !["completed", "cancelled"].includes(status), status);
  }
});

/* ----- what was agreed with the client ------------------------------------------------- */

const RESEND = /Bevestiging opnieuw sturen/;
const plain = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/[\s\u00a0]+/g, " ");

test("a confirmed chef: the rate, the terms, the mail, and the shift that costs something else now", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id, clientRateCents: 5000 });
  const p = await makePlacement({
    shiftId: shift.id,
    chefId: (await makeChef()).id,
    agreedClientRateCents: 4500,
    termsVersion: "1.0",
    clientConfirmationSentAt: new Date("2026-12-22T13:05:00Z"),
  });
  const html = plain(await show(shift.id));
  assert.match(html, /Met de klant afgesproken: € 45,00 per uur, exclusief btw, algemene voorwaarden versie 1\.0\./);
  assert.match(html, /Bevestiging gemaild op 22 december 14:05/);
  assert.match(html, /Afgesproken € 45,00, de dienst staat nu op € 50,00\./);
  assert.match(html, RESEND);

  await db.update(shifts).set({ clientRateCents: 4500 }).where(eq(shifts.id, shift.id));
  await db
    .update(placements)
    .set({ clientConfirmationSentAt: null, termsVersion: null })
    .where(eq(placements.id, p.id));
  const older = plain(await show(shift.id));
  assert.doesNotMatch(older, /de dienst staat nu op/);
  assert.match(older, /geen versie van de voorwaarden vastgelegd/);
  assert.match(older, /Niet gemaild/);

  // Before the chef is confirmed nothing is agreed.
  await db.update(placements).set({ status: "accepted" }).where(eq(placements.id, p.id));
  assert.doesNotMatch(plain(await show(shift.id)), /Met de klant afgesproken/);
});

test("the button sends the confirmation again, and the page says whether the client got it", async () => {
  const user = await signIn({ role: "planner" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, clientRateCents: 5000 });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const send = async () => show(shift.id, queryOf(await press(shift.id, "resendConfirmation", { placementId: p.id })));

  assert.match(await send(), /role="status"[^>]*>De bevestiging is opnieuw naar de klant gemaild/);
  assert.deepEqual(mails.map((m) => m.to), [[client.email]]);
  assert.match(plain(await show(shift.id)), /€ 50,00 per uur[\s\S]*Bevestiging gemaild op/);
  const [record] = await db.select().from(auditLog).where(eq(auditLog.action, "placements.client_confirmation_resent"));
  assert.deepEqual([record!.userId, record!.resourceId], [user.id, p.id]);

  mailService.refuse = "limit";
  assert.match(await send(), /role="alert"[^>]*>Er is geen mail naar de klant gegaan/);
});

test("sending again is for whoever may confirm, for a confirmed chef, until the shift starts", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const page = await open(shift.id);
  const send = () => press(shift.id, "resendConfirmation", { placementId: p.id }, page);

  await db.update(shifts).set({ startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 3600_000) });
  assert.doesNotMatch(await show(shift.id), RESEND);
  assert.match(await show(shift.id, queryOf(await send())), /Er is niets gestuurd/);
  await db.update(shifts).set({ startsAt: new Date(Date.now() + 3600_000), endsAt: new Date(Date.now() + 7200_000) });
  await db.update(placements).set({ status: "accepted" });
  assert.doesNotMatch(await show(shift.id), RESEND);
  assert.match(await send(), /err=confirmation-refused/);
  await db.update(placements).set({ status: "confirmed" });

  // Somebody who may not plan any more, with the page still open.
  await signIn({ role: "meekijker", grants: [] });
  assert.doesNotMatch(await send(), /confirmation-/);
  assert.equal(mails.length, 0);
});

test("the page names the stage of every chef in words", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const statuses = ["draft", "proposed", "accepted", "rejected", "confirmed", "completed", "cancelled"] as const;
  for (const status of statuses) await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status });
  const text = (await show(shift.id)).replace(/<[^>]+>/g, "|");
  for (const word of ["Concept", "Gevraagd", "Zei ja", "Afgewezen", "Bevestigd", "Afgerond", "Geannuleerd"]) {
    assert.ok(text.includes(`|${word}|`), word);
  }
  for (const status of statuses) assert.ok(!text.includes(`|${status}|`), status);
});

test("what was agreed about a shift stands on the page, with what comes from the client", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ address: "Kade 1", city: "Utrecht", contactName: "Receptie", phone: "030 0000001", dressCodeDefault: "Witte buis" });
  const summary = async (v: Partial<typeof shifts.$inferInsert> = {}) => {
    const shift = await makeShift({ clientId: client.id, clientRateCents: 4250, chefRateCents: 3010, ...v });
    return (await show(shift.id)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  };
  const usual = await summary({ clientReference: "PO 12" });
  for (const part of ["Tarief klant €42,50/u", "Tarief chef €30,10/u", "Locatie Kade 1", "Melden bij Receptie, 030 0000001", "Ordernummer klant PO 12", "Kledingeis Witte buis"]) {
    assert.ok(usual.includes(part), part);
  }
  assert.doesNotMatch(usual, /nog geen adres/);
  const elsewhere = await summary({ city: "Haarlem", onsiteContactName: "Invaller", dressCode: "Zwart" });
  assert.ok(elsewhere.includes("Kledingeis Zwart"));
  assert.match(elsewhere, /Locatie — Melden bij Invaller/);
  assert.match(elsewhere, /Er is nog geen adres: deze dienst is in Haarlem/);
});
