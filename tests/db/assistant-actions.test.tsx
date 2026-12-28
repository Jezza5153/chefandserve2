/** Actions the assistant prepares: what a person sees on the card, and what one click does. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";

import { recordAiFailure } from "@/lib/ai/circuit-breaker";
import { rememberSupplierBlock } from "@/lib/ai/supplier-block";
import { prepareAction } from "@/lib/ai/runtime/action-card";
import { buildRegistry } from "@/lib/ai/tools";
import { agendaRemember } from "@/lib/ai/tools/agenda";
import { readShiftChange } from "@/lib/ai/tools/shift-update";
import { db } from "@/lib/db/client";
import {
  agendaEvents,
  aiActions,
  auditLog,
  businessSettings,
  chefs,
  chefExpenseClaims,
  chefSubmissions,
  clients,
  clientShiftChangeRequests,
  clientSubmissions,
  escalations,
  placements,
  profileChangeRequests,
  rolePermissions,
  shiftHours,
} from "@/lib/db/schema";
import { saveFact } from "@/lib/domain/facts";
import { addReminder } from "@/lib/domain/office-reminders";
import { createAgendaEvent } from "@/lib/domain/agenda-events";
import { AI_AREAS, env } from "@/lib/env";

import { calls, says, type Block } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { login, mails, mailService } from "../_support/preload";
import { assistantOn, decide, open, send, settings } from "./_assistant";
import { makeWorkedJob } from "./_hours";
import { makeSentInvoice } from "./_sent-invoice";
import { crowd } from "./_shift-crowd";
import { actor, ask } from "./_tools";

useDatabase();

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/;
const body = "Beste relatie,\n\nMorgen komt er een andere chef.\n\nGroet";

/** The owner asks for a mail to a client; the assistant puts it ready. `next` is what it says after that. */
async function mailReady(t: Parameters<typeof assistantOn>[0], next: string[] = ["Goed."], more: Partial<typeof env> = {}) {
  const client = await makeClient({ companyName: "Hotel Noord", email: "planning@noord.test.invalid" });
  const input = { clientId: client.id, clientName: "Hotel Zuid", subject: "Morgen", body };
  const claude = assistantOn(t, [calls("email__send_to_client", input), ...next.map(says)], more);
  const owner = await signIn({ role: "owner" });
  const reply = await send({ text: "Mail Hotel Zuid over morgen" });
  return { client, owner, claude, reply, action: reply.actions![0]! };
}
/** The outcome, after which the assistant went on with "Goed." */
const outcomeOf = (reply: Awaited<ReturnType<typeof decide>>) => {
  const [outcome, next] = reply.messages!.slice(-2).map((m) => m.content);
  assert.equal(next, "Goed.");
  return outcome!;
};

test("the card shows who really gets the mail, and the whole text", async (t) => {
  const { owner, reply, action } = await mailReady(t);
  assert.equal(reply.actions!.length, 1);
  assert.equal(action.card.title, "Mail naar Hotel Noord");
  assert.deepEqual(action.card.recipients, ["Hotel Noord <planning@noord.test.invalid>", `Kopie: ${owner.email}`]);
  assert.equal(action.card.text, body);
  // The name the model made up is nowhere, also not in what is carried out.
  assert.ok(!JSON.stringify(reply.actions).includes("Zuid"));
  assert.equal(reply.messages!.at(-1)!.content, "Klaargezet: Mail naar Hotel Noord. Kijk het na en keur het goed of annuleer het.");
  assert.equal(mails.length, 0);

  const done = await decide(action.id, "approve");
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0]!.to, ["planning@noord.test.invalid"]);
  assert.ok(!JSON.stringify(done.messages!.slice(1)).includes("Zuid"));
  assert.deepEqual(done.actions, []);
});

test("two clicks at the same moment send one mail, and a later click only shows the outcome", async (t) => {
  const { action } = await mailReady(t);
  await Promise.all([decide(action.id, "approve"), decide(action.id, "approve")]);
  const later = await decide(action.id, "approve");
  assert.equal(mails.length, 1);
  assert.equal(later.status, 200);
  assert.ok(later.outcome);
  assert.equal(later.messages!.filter((m) => m.content === later.outcome).length, 1);
});

test("approving works without a key, without budget and during an outage", async (t) => {
  const { action, claude } = await mailReady(t, []);
  settings(t, { ANTHROPIC_API_KEY: undefined, AI_DAILY_BUDGET_USD: "1" });
  const today = new Date().toISOString().slice(0, 10);
  await db
    .insert(businessSettings)
    .values({ key: "ai_usage", value: { days: { [today]: { "gpt-5.4": { prompt: 1, completion: 1, turns: 1, usd: 9 } } } } })
    .onConflictDoUpdate({ target: businessSettings.key, set: { value: { days: { [today]: { "gpt-5.4": { prompt: 1, completion: 1, turns: 1, usd: 9 } } } } } });
  for (let i = 0; i < 5; i++) await recordAiFailure();
  assert.equal((await send({ text: "Dag" })).status, 503);

  const done = await decide(action.id, "approve");
  assert.equal(done.status, 200);
  assert.equal(mails.length, 1);
  assert.equal(claude.requests.length, 1);
});

test("cancelling works while the credit is used up, and nothing can be approved afterwards", async (t) => {
  const { action } = await mailReady(t, []);
  await rememberSupplierBlock("no_credit");
  assert.deepEqual((await open()).actions!.map((a) => a.id), [action.id]);
  const cancelled = await decide(action.id, "cancel");
  assert.equal(cancelled.messages!.at(-1)!.content, "Geannuleerd: Mail naar Hotel Noord. Er is niets uitgevoerd.");
  const late = await decide(action.id, "approve");
  assert.equal(late.outcome, "Niet uitgevoerd: geannuleerd.");
  assert.equal(mails.length, 0);
});

test("asking something else cancels what was waiting", async (t) => {
  const { action } = await mailReady(t);
  const next = await send({ text: "Laat maar. Wie werkt er morgen?" });
  assert.deepEqual(next.actions, []);
  assert.ok(next.messages!.some((m) => m.content === "Geannuleerd: Mail naar Hotel Noord. Er is niets uitgevoerd."));
  await decide(action.id, "approve");
  assert.equal(mails.length, 0);
});

test("only the person who asked can decide, with the rights of this moment", async (t) => {
  const { action } = await mailReady(t);
  await db.delete(rolePermissions);
  assert.match(outcomeOf(await decide(action.id, "approve")), /^Je hebt geen rechten voor/);
  assert.equal(mails.length, 0);
});

test("an action belongs to the chat it was prepared in, also when somebody changes jobs", async (t) => {
  const { action } = await mailReady(t, [], { AI_AUDIENCE: "owner,planner" });
  const { user } = login.session as { user: { roles: string[] } };
  user.roles = ["planner"];
  for (const decision of ["approve", "cancel"]) {
    const reply = await decide(action.id, decision);
    assert.deepEqual([reply.status, reply.messages], [404, undefined]);
  }
  assert.equal(mails.length, 0);
  user.roles = ["owner"];
  assert.deepEqual((await open()).actions!.map((a) => a.id), [action.id]);
});

test("somebody else cannot approve or cancel it", async (t) => {
  const { action } = await mailReady(t, []);
  await signIn({ role: "planner", grants: [] });
  assert.equal((await decide(action.id, "approve")).status, 404);
  assert.equal((await decide(action.id, "cancel")).status, 404);
  assert.equal(mails.length, 0);
});

test("a decision is approve or cancel, on an action that exists", async (t) => {
  const { action } = await mailReady(t, []);
  assert.equal((await decide(action.id, "ja")).status, 400);
  assert.equal((await decide("1", "approve")).status, 404);
  assert.equal((await decide(crypto.randomUUID(), "approve")).status, 404);
  assert.equal(mails.length, 0);
});

test("when the client's address changed after the card was made, nothing is sent", async (t) => {
  const { action, client } = await mailReady(t);
  await db.update(clients).set({ email: "nieuw@noord.test.invalid" }).where(eq(clients.id, client.id));
  const reply = await decide(action.id, "approve");
  assert.match(outcomeOf(reply), /niets uitgevoerd\. De gegevens zijn intussen veranderd/);
  assert.equal(mails.length, 0);
});

test("the same people in another order are the same card", async (t) => {
  const { client, shift, chef } = await makeJob({ placement: { status: "accepted" } });
  const second = await makeChef();
  await makePlacement({ shiftId: shift.id, chefId: second.id, status: "accepted" });
  const [request] = await db
    .insert(clientShiftChangeRequests)
    .values({ shiftId: shift.id, clientId: client.id, kind: "cancel", reason: "Verbouwing" })
    .returning();
  assistantOn(t, [calls("clients__decide_shift_request", { requestId: request!.id, decision: "approved" }), says("Goed.")]);
  await signIn({ role: "owner" });
  const { actions } = await send({ text: "Keur de annulering goed" });
  assert.equal(actions![0]!.card.recipients.length, 3);
  // After this the database gives the two chefs in another order.
  await db.update(placements).set({ status: "confirmed" }).where(eq(placements.chefId, chef.id));
  await decide(actions![0]!.id, "approve");
  const [row] = await db.select().from(clientShiftChangeRequests).where(eq(clientShiftChangeRequests.id, request!.id));
  assert.equal(row!.status, "approved");
});

test("what has already been decided or cannot be done gets no card", async () => {
  const { client, chef, shift, placement } = await makeJob();
  const [clientRequest] = await db
    .insert(clientShiftChangeRequests)
    .values({ shiftId: shift.id, clientId: client.id, kind: "cancel", reason: "Verbouwing", status: "rejected" })
    .returning();
  const [chefRequest] = await db
    .insert(profileChangeRequests)
    .values({ chefId: chef.id, field: "city", currentValue: "Utrecht", proposedValue: "Amsterdam", status: "approved" })
    .returning();
  const registry = buildRegistry();
  const reason = async (tool: string, input: object) => {
    const prepared = await prepareAction(registry.get(tool)!, input, "u");
    return prepared.ok ? "a card" : prepared.error;
  };
  assert.match(await reason("clients.decide_shift_request", { requestId: clientRequest!.id, decision: "approved" }), /al beslist/);
  assert.match(await reason("chefs.approve_profile_change", { requestId: chefRequest!.id }), /al beslist/);
  assert.match(await reason("placements.confirm", { placementId: placement.id }), /als de chef de dienst heeft geaccepteerd/);

  // A change is saved by a person who sees the request next to the shift.
  const [change] = await db
    .insert(clientShiftChangeRequests)
    .values({ shiftId: shift.id, clientId: client.id, kind: "change", reason: "Later beginnen" })
    .returning();
  const onPage = await reason("clients.decide_shift_request", { requestId: change!.id, decision: "approved" });
  assert.match(onPage, /'Dienst wijzigen'/);
  assert.ok(onPage.includes(`/admin/business/shifts/${shift.id}/bewerken?verzoek=${change!.id}`));
  assert.equal(await reason("clients.decide_shift_request", { requestId: change!.id, decision: "rejected" }), "a card");

  const gone = await makeClient({ deletedAt: new Date() });
  const time = { startsAt: "2027-03-01T10:00", endsAt: "2027-03-01T18:00" };
  assert.match(await reason("shifts.create", { clientId: gone.id, roleNeeded: "sous_chef", ...time }), /bestaat niet \(meer\)/);
  assert.match(await reason("shifts.update", { shiftId: shift.id, headcount: shift.headcount }), /Er verandert niets/);
});

test("the card of a new shift shows what comes from the client, and that an address is missing", async () => {
  const client = await makeClient({
    address: "Kade 1", city: "Utrecht", contactName: "Receptie", phone: "030 0000001", dressCodeDefault: "Witte buis",
  });
  const card = async (more: object) => {
    const input = { clientId: client.id, roleNeeded: "sous_chef", startsAt: "2027-03-01T10:00", endsAt: "2027-03-01T18:00", ...more };
    const prepared = await prepareAction(buildRegistry().get("shifts.create")!, input, "u");
    assert.ok(prepared.ok);
    return { lines: Object.fromEntries(prepared.card.lines.map((l) => [l.label, l.value])), warning: prepared.card.warning };
  };
  const { lines, warning } = await card({ clientReference: " PO\n12 " });
  assert.deepEqual(
    [lines["Locatie"], lines["Stad"], lines["Kleding"], lines["Melden bij"], lines["Ordernummer klant"]],
    ["Kade 1", "Utrecht", "Witte buis", "Receptie, 030 0000001", "PO 12"],
  );
  assert.doesNotMatch(warning!, /adres/);
  const elsewhere = await card({ city: "Haarlem", onsiteContactName: "Invaller" });
  assert.deepEqual([elsewhere.lines["Locatie"], elsewhere.lines["Melden bij"]], [undefined, "Invaller"]);
  assert.match(elsewhere.warning!, /nog geen adres/);
});

test("a change of only the street or only the town says on the card what stays", async () => {
  const client = await makeClient({ address: "Kade 1", city: "Utrecht" });
  const warningOf = async (at: { location: string | null; city: string }, change: object) => {
    const card = await cardOf({ shiftId: (await makeShift({ clientId: client.id, ...at })).id, ...change });
    assert.ok(typeof card === "object", String(card));
    return card.warning!;
  };
  const here = { location: "Kade 1", city: "Utrecht" };
  assert.match(await warningOf(here, { location: "Plein 3" }), /De plaats blijft Utrecht\. Kijk of dat klopt/);
  assert.doesNotMatch(await warningOf(here, { location: "Plein 3, Utrecht" }), /De plaats blijft/);
  assert.doesNotMatch(await warningOf(here, { location: "Plein 3", city: "Leiden" }), /blijft/);
  assert.match(await warningOf({ location: null, city: "Utrecht" }, { city: "Leiden" }), /nog geen adres: deze dienst is in Leiden/);
});

test("the name and the number of two people never end up together", async () => {
  const client = await makeClient({ contactName: "Receptie", phone: "030 0000001" });
  const after = async (now: object, change: object) => {
    const shift = await makeShift({ clientId: client.id, ...now });
    const { plan } = await readShiftChange({ shiftId: shift.id, ...change });
    assert.ok(plan.ok);
    return [plan.after.onsiteContactName, plan.after.onsiteContactPhone];
  };
  const own = { onsiteContactName: "Invaller", onsiteContactPhone: "06 00000002" };
  assert.deepEqual(await after(own, { onsiteContactName: "Ander" }), ["Ander", null]);
  assert.deepEqual(await after(own, { onsiteContactPhone: "06 00000003" }), ["Invaller", "06 00000003"]);
  assert.deepEqual(await after({}, { onsiteContactPhone: "06 00000003" }), ["Receptie", "06 00000003"]);
});

test("an order number holds one line, also when the assistant writes it", async () => {
  const { shift } = await makeJob();
  const { change } = await readShiftChange({ shiftId: shift.id, clientReference: " PO\n 12 " });
  assert.equal(change.set.clientReference, "PO 12");
  assert.equal((await readShiftChange({ shiftId: shift.id, headcount: 2 })).change.set.clientReference, undefined);
  const long = buildRegistry().get("shifts.update")!.input.safeParse({ shiftId: shift.id, clientReference: "P".repeat(61) });
  assert.equal(long.success, false);
});

const cardOf = async (input: object) => {
  const prepared = await prepareAction(buildRegistry().get("shifts.update")!, input, "u");
  return prepared.ok ? prepared.card : prepared.error;
};
const lineOf = (card: Awaited<ReturnType<typeof cardOf>>, label: string) => {
  assert.ok(typeof card === "object", String(card));
  return card.lines.find((l) => l.label === label)?.value;
};

test("the card of a change names the chefs who are asked again, and everybody who hears it", async (t) => {
  const { chefs: people, client, clientUser, shift } = await crowd({ clientRateCents: 4500, location: "Kade 1", city: "Utrecht" });
  settings(t, { SHIFT_NEWS_CHEF_ENABLED: "true", SHIFT_NEWS_CLIENT_ENABLED: "true" });
  await db.update(clients).set({ userId: clientUser.id }).where(eq(clients.id, client.id));
  await db.update(chefs).set({ email: null, userId: null }).where(eq(chefs.id, people.yes.chef.id));

  const card = await cardOf({ shiftId: shift.id, city: "Leiden", askAgain: "Iemand Anders" });
  assert.equal(lineOf(card, "Vragen we opnieuw"), "booked Chef, yes Chef");
  assert.equal(lineOf(card, "Krijgt een nieuw voorstel"), "asked Chef");
  assert.ok(typeof card === "object");
  assert.deepEqual([...card.recipients].sort(), [
    `${client.companyName} (melding in het portaal)`,
    `${client.companyName} <${client.email}>`,
    `asked Chef (melding in de app)`,
    `asked Chef <${people.asked.chef.email}>`,
    `booked Chef (melding in de app)`,
    `booked Chef <${people.booked.chef.email}>`,
  ]);
  for (const part of [/niet meer vast tot er een nieuw ja is/, /Geen bericht naar yes Chef: bel zelf/, /Het adres blijft Kade 1.*Leiden/]) {
    assert.match(card.warning!, part);
  }
  assert.ok(!JSON.stringify(card).includes("Iemand Anders"), "a name of the model stands nowhere");

  // What the chefs did not say yes to asks and tells nobody anything.
  const clothes = await cardOf({ shiftId: shift.id, dressCode: "Wit", clientRateCents: 5000 });
  assert.equal(lineOf(clothes, "Vragen we opnieuw"), undefined);
  assert.ok(typeof clothes === "object");
  assert.deepEqual(clothes.recipients, []);
  assert.match(clothes.warning!, /Niemand krijgt hiervan bericht.*Stem het nieuwe eerst met de klant af/);
  assert.match(lineOf(clothes, "Tarief klant")!, /45,00 per uur wordt .*50,00 per uur/);
});

test("when a chef cannot be asked again there is no card, but who, why and where", async (t) => {
  const { shift } = await crowd();
  const page = `/admin/business/shifts/${shift.id}/bewerken`;
  const off = await cardOf({ shiftId: shift.id, city: "Leiden" });
  assert.match(String(off), /booked Chef, yes Chef hebben ja gezegd.*staan uit.*'Dienst wijzigen'/);
  assert.ok(String(off).includes(page));

  settings(t, { SHIFT_NEWS_CHEF_ENABLED: "true" });
  const soon = await crowd({ startsAt: new Date(Date.now() + 20 * 3600_000) }, { planner: await makeUser() });
  assert.match(String(await cardOf({ shiftId: soon.shift.id, city: "Leiden" })), /binnen 24 uur/);
});

test("a chef who says yes while the card is open is not asked again by it", async (t) => {
  const c = await crowd();
  settings(t, { SHIFT_NEWS_CHEF_ENABLED: "true" });
  assistantOn(t, [
    calls("shifts__update", { shiftId: c.shift.id, city: "Leiden" }), says("Goed."),
    calls("shifts__update", { shiftId: c.shift.id, city: "Leiden" }), says("Goed."),
  ]);
  const first = await send({ text: "Zet de dienst in Leiden" });
  assert.equal(first.actions!.length, 1, JSON.stringify(first.messages));
  await db.update(placements).set({ status: "accepted" }).where(eq(placements.id, c.chefs.asked.placementId));
  assert.match(outcomeOf(await decide(first.actions![0]!.id, "approve")), /niets uitgevoerd\. De gegevens zijn intussen veranderd/);
  assert.equal(await c.statusOf(c.chefs.asked.placementId), "accepted");

  const second = await send({ text: "Probeer het nog eens" });
  assert.equal(second.actions![0]!.card.lines.find((l) => l.label === "Vragen we opnieuw")!.value, "asked Chef, booked Chef, yes Chef");
  assert.match(outcomeOf(await decide(second.actions![0]!.id, "approve")), /Dienst aangepast/);
  for (const chef of [c.chefs.asked, c.chefs.yes, c.chefs.booked]) assert.equal(await c.statusOf(chef.placementId), "proposed");
  // Who got a message stood on the card.
  const listed = second.actions![0]!.card.recipients.join(" ");
  for (const address of mails.flatMap((m) => m.to)) assert.ok(listed.includes(address), address);
});

test("whether an application is somebody we know is for a person to say, not for the assistant", async () => {
  const user = await signIn({ role: "owner" });
  const convert = buildRegistry().get("intake.convert")!;
  const card = async (kind: "chef" | "client", submissionId: string) => {
    const prepared = await prepareAction(convert, { kind, submissionId }, user.id);
    return prepared.ok ? "card" : prepared.error;
  };
  const chef = await makeChef({ fullName: "Sanne Voorbeeld", email: "s@test.invalid" });
  const [double, other] = await db
    .insert(chefSubmissions)
    .values([
      { externalId: "c-1", rawPayload: {}, fullName: "S. Voorbeeld", email: "S@test.invalid" },
      { externalId: "c-2", rawPayload: {}, fullName: "Iemand Anders", email: "ander@test.invalid" },
    ])
    .returning();
  assert.equal(await card("chef", other!.id), "card");
  const refused = await card("chef", double!.id);
  assert.match(refused, /Gevonden: Sanne Voorbeeld \(zelfde e-mailadres/);
  assert.match(refused, /Open de aanmelding in de inbox/);

  const client = await makeClient();
  const [known, , done] = await db
    .insert(clientSubmissions)
    .values([
      { externalId: "k-1", rawPayload: {}, source: "client_portal", status: "triaged", clientId: client.id, roleRequested: "sous_chef", segment: "fine_dining" },
      { externalId: "k-3", rawPayload: {}, companyName: "Brasserie Linde", roleRequested: "chef" },
      { externalId: "k-2", rawPayload: {}, companyName: "Restaurant Wilg", status: "rejected" },
    ])
    .returning();
  assert.match(await card("client", known!.id), /Een tweede klant is niet nodig/);
  assert.match(await card("client", done!.id), /al verwerkt/);

  // The same without a card: the tool itself refuses too.
  const ctx = {
    channel: "dashboard" as const,
    actor: {
      requestedByUserId: user.id, requestedByRole: "owner", paServiceUserId: user.id, effectivePerms: new Set(["inbox.triage"]),
    },
  };
  await assert.rejects(convert.run({ kind: "chef", submissionId: double!.id }, ctx), (e: Error) => {
    assert.match(e.message, /een chef \(zelfde e-mailadres/);
    assert.ok(!e.message.includes(chef.fullName), "no name for who may not see chefs");
    return true;
  });
  await assert.rejects(convert.run({ kind: "client", submissionId: known!.id }, ctx), /Een tweede klant is niet nodig/);
  const list = (await buildRegistry().get("intake.list")!.run({}, ctx)).data as {
    klanten: { vanBestaandeKlant: boolean; rol: string; segment: string | null }[];
  };
  assert.deepEqual(
    list.klanten.map((k) => [k.vanBestaandeKlant, k.rol, k.segment]).sort(),
    [[false, "Chef / kok", null], [true, "Sous-chef", "Fine dining"]],
  );
  assert.equal((await db.select().from(chefs)).length + (await db.select().from(clients)).length, 2);
});

test("cancelling a placement says how the chef hears it, or that nobody does", async (t) => {
  const { chef, placement } = await makeJob();
  const cancel = buildRegistry().get("placements.cancel")!;
  const card = async () => {
    const prepared = await prepareAction(cancel, { placementId: placement.id }, "u");
    assert.ok(prepared.ok);
    return prepared.card;
  };
  settings(t, { REPLACEMENT_HANDOVER_ENABLED: "true" });
  // The message goes to the app, and this chef has no account.
  assert.deepEqual((await card()).recipients, []);
  assert.match((await card()).warning!, /Niemand krijgt hiervan bericht/);

  const user = await makeUser({ kind: "chef" });
  await db.update(chefs).set({ userId: user.id }).where(eq(chefs.id, chef.id));
  assert.deepEqual((await card()).recipients, [`${chef.fullName} (melding in de app)`]);
  assert.doesNotMatch((await card()).warning!, /Niemand/);
});

test("the card names everybody who gets a message when a chef is taken off or written to", async (t) => {
  const { chef, client, placement } = await makeJob();
  await db.update(chefs).set({ userId: (await makeUser({ kind: "chef" })).id }).where(eq(chefs.id, chef.id));
  await db.update(clients).set({ userId: (await makeUser({ kind: "client" })).id }).where(eq(clients.id, client.id));
  const card = async (name: string, input: object) => {
    const prepared = await prepareAction(buildRegistry().get(name)!, { placementId: placement.id, ...input }, "u");
    assert.ok(prepared.ok);
    return prepared.card;
  };
  const recipients = async (name: string, input: object) => (await card(name, input)).recipients.join(" | ");
  const note = { body: "Tot morgen", visibility: "client_visible" };
  assert.equal(await recipients("placements.reply", note), "");
  assert.equal((await card("placements.reply", note)).warning, "Niemand krijgt hiervan bericht.");

  settings(t, { SHIFT_NEWS_CHEF_ENABLED: "true", SHIFT_NEWS_CLIENT_ENABLED: "true" });
  const off = await recipients("placements.cancel", {});
  for (const part of [chef.email!, client.email!, `${client.companyName} (melding in het portaal)`]) {
    assert.ok(off.includes(part), `${part} in ${off}`);
  }
  assert.ok((await recipients("placements.reply", note)).includes(client.email!));
  assert.equal((await card("placements.reply", note)).warning, undefined);
  assert.equal(await recipients("placements.reply", { ...note, visibility: "chef_visible" }), `${chef.fullName} (melding in de app)`);
  assert.equal(await recipients("placements.reply", { ...note, visibility: "internal" }), "");

  // Nobody can say yes to an offer that is not there any more, so the client has nothing to hear.
  await db.update(placements).set({ status: "proposed" }).where(eq(placements.id, placement.id));
  assert.ok(!(await recipients("placements.cancel", {})).includes(client.email!));

  // The client does not see a concept, so there is nothing to open.
  await db.update(placements).set({ status: "draft" }).where(eq(placements.id, placement.id));
  assert.equal(await recipients("placements.reply", note), "");
});

test("the assistant says who still has to be called, and what to look out for", async () => {
  const ctx = await actor();
  const { chef, client, shift, placement } = await makeJob();
  const cancelled = await ask("placements.cancel", { placementId: placement.id }, ctx);
  assert.match(cancelled.summary, new RegExp(`^Plaatsing geannuleerd\\. Geen bericht gestuurd aan ${chef.fullName} .*${client.companyName}.*Bel zelf\\.$`));
  const proposed = await ask("placements.propose", { shiftId: shift.id, chefId: chef.id }, ctx);
  assert.match(proposed.summary, /Let op: geen niveau ingevuld/);
  await db.update(placements).set({ status: "accepted" }).where(eq(placements.id, placement.id));
  assert.match((await ask("placements.confirm", { placementId: placement.id }, ctx)).summary, /Let op: geen niveau ingevuld/);
  const reply = await ask("placements.reply", { placementId: placement.id, body: "Tot morgen", visibility: "client_visible" }, ctx);
  assert.match(reply.summary, new RegExp(`Geen bericht gestuurd aan ${client.companyName}`));
});

test("a roster card holds for the dates on it, not for the week in which somebody says yes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T22:30:00Z") }); // zondag 23:30 in Nederland
  const client = await makeClient();
  await makeShift({ clientId: client.id, startsAt: new Date("2026-12-20T22:45:00Z") });
  await makeShift({ clientId: client.id, startsAt: new Date("2026-12-22T08:00:00Z") });
  assistantOn(t, [calls("roster__autofill", { period: "this_week" }), says("Goed.")]);
  await signIn({ role: "owner" });
  const { actions } = await send({ text: "Vul deze week" });
  const period = actions![0]!.card.lines.find((l) => l.label === "Periode")!.value;
  assert.equal(period, "maandag 14 december tot en met zondag 20 december");

  t.mock.timers.setTime(new Date("2026-12-20T23:30:00Z").getTime());
  const late = await decide(actions![0]!.id, "approve");
  assert.match(outcomeOf(late), /niets uitgevoerd\. De gegevens zijn intussen veranderd/);
});

test("a mail to an address we do not know warns, and still goes out after a yes", async (t) => {
  const mail = calls("email__send", { to: "ina@test.invalid", subject: "Morgen", body });
  assistantOn(t, [mail, mail, says("Goed.")]);
  await signIn({ role: "owner" });
  const unknown = await send({ text: "Mail Ina" });
  assert.match(unknown.actions![0]!.card.warning!, /niet in het systeem/);

  await makeChef({ fullName: "Ina Kok", email: "ina@test.invalid" });
  const known = await send({ text: "Mail Ina nog eens" });
  assert.equal(known.actions![0]!.card.warning, undefined);
  assert.ok(known.actions![0]!.card.lines.some((l) => l.value === "Ina Kok (chef)"));
  await decide(known.actions![0]!.id, "approve");
  assert.equal(mails.length, 1);
});

test("a card is valid for two hours; an action that never reported back is not run again", async (t) => {
  const { action } = await mailReady(t, []);
  const [row] = await db.select().from(aiActions);
  assert.equal(Math.round((row!.expiresAt!.getTime() - Date.now()) / 60_000), 120);
  await db.update(aiActions).set({ expiresAt: sql`now() - interval '1 second'` });
  assert.deepEqual((await open()).actions, []);
  const late = await decide(action.id, "approve");
  assert.match(late.outcome!, /stond te lang klaar/);

  await db.update(aiActions).set({ status: "running", startedAt: sql`now() - interval '7 minutes'` });
  const lost = await decide(action.id, "approve");
  assert.match(lost.outcome!, /niet zeker/);
  assert.equal(mails.length, 0);
});

test("a refused mail is told without the words of the mail service", async (t) => {
  const { action } = await mailReady(t);
  mailService.refuse = "You have reached your daily email sending quota on resend.com";
  t.after(() => void delete mailService.refuse);
  const reply = await decide(action.id, "approve");
  assert.match(outcomeOf(reply), /niet gelukt: de mail kon niet worden verstuurd/);
  assert.ok(!/quota|resend/i.test(JSON.stringify(reply)));
});

test("the hours card has the names and amounts of the database, and approving books them once", async (t) => {
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: new Date("2026-10-12T08:00:00Z") } });
  const hours = await makeHours({
    placementId: placement.id,
    shiftId: shift.id,
    chefId: chef.id,
    clientId: client.id,
    status: "client_signed",
  });
  const claude = assistantOn(t, [calls("hours__approve", { hoursId: hours.id }), says("Klaar.")]);
  await signIn({ role: "owner" });
  const { actions } = await send({ text: "Keur de uren goed" });
  const { card, id } = actions![0]!;
  assert.equal(card.risk, "financial");
  const line = (label: string) => card.lines.find((l) => l.label === label)?.value;
  assert.equal(line("Chef"), chef.fullName);
  assert.match(line("Dienst")!, /maandag 12 oktober 2026, 10:00 tot 18:00/);
  assert.equal(line("Klant"), client.companyName);
  assert.match(line("Loonkosten")!, /224,00/); // 8 uur × 28 euro
  assert.match(line("Omzet")!, /360,00/); // 8 uur × 45 euro

  await decide(id, "approve");
  // Everybody who got a mail stood on the card.
  const receivers = new Set(mails.flatMap((mail) => mail.to));
  assert.deepEqual([...receivers].sort(), card.recipients.map((r) => r.match(/<(.+)>/)![1]).sort());
  const [row] = await db.select().from(shiftHours).where(eq(shiftHours.id, hours.id));
  assert.equal(row!.status, "admin_approved");
  // The model reads what was done as the result of its own call.
  const [result] = claude.requests[1]!.body.messages.at(-1)!.content as (Block & { content: string })[];
  assert.ok(result!.content.startsWith("Uitgevoerd (") && result!.content.includes(hours.id));
  // The person does not see ids.
  assert.ok(!JSON.stringify((await open()).messages).includes(hours.id));
});

test("an action on something that does not exist gets no card, and the assistant hears why", async (t) => {
  const claude = assistantOn(t, [
    calls("placements__confirm", { placementId: crypto.randomUUID() }),
    says("Die plaatsing kan ik niet vinden."),
  ]);
  await signIn({ role: "owner" });
  const reply = await send({ text: "Bevestig hem" });
  assert.deepEqual(reply.actions, []);
  assert.deepEqual(reply.messages!.map((m) => m.content), ["Bevestig hem", "Die plaatsing kan ik niet vinden."]);
  const [result] = claude.requests[1]!.body.messages.at(-1)!.content as (Block & { content: string })[];
  assert.match(result!.content, /^Niet gelukt.* Deze plaatsing bestaat niet \(meer\)\.$/);
  assert.equal(result!.is_error, true);
});

test("two actions in one answer give two cards", async (t) => {
  const [a, b] = [await makeChef({ fullName: "Chef Een" }), await makeChef({ fullName: "Chef Twee" })];
  const mail = (chefId: string) => calls("email__send_to_chef", { chefId, subject: "Rooster", body });
  assistantOn(t, [[mail(a.id), mail(b.id), mail(crypto.randomUUID())]]);
  await signIn({ role: "owner" });
  const reply = await send({ text: "Mail beide chefs" });
  assert.deepEqual(reply.actions!.map((x) => x.card.title), ["Mail naar Chef Een", "Mail naar Chef Twee"]);
  assert.ok(reply.messages!.some((m) => /^Niet klaargezet: Deze chef bestaat niet/.test(m.content)));
  await decide(reply.actions![0]!.id, "approve");
  assert.equal(mails.length, 1);
  assert.equal((await open()).actions!.length, 1);
});

test("what was done is told as done, also when the log cannot be written", async (t) => {
  t.mock.method(console, "error", () => {});
  const { action } = await mailReady(t);
  const insert = db.insert.bind(db);
  t.mock.method(db, "insert", (table: unknown) => {
    const query = insert(table as typeof auditLog);
    if (table !== auditLog) return query;
    const values = query.values.bind(query);
    query.values = ((v: { action?: string }) => {
      if (/completed$/.test(v.action ?? "")) throw new Error("connection lost");
      return values(v as never);
    }) as never;
    return query;
  });
  const reply = await decide(action.id, "approve");
  assert.equal(mails.length, 1);
  assert.equal(outcomeOf(reply), "E-mail verstuurd naar Hotel Noord (1 ontvanger).");
});

test("everything that changes something has a card in words, without ids", async () => {
  const { client, chef, shift, placement } = await makeJob();
  const hours = await makeHours({
    placementId: placement.id,
    shiftId: shift.id,
    chefId: chef.id,
    clientId: client.id,
    status: "client_signed",
  });
  const accepted = await makeJob({ placement: { status: "accepted" } });
  const asked = await makeJob({ placement: { status: "proposed" } });
  const late = await makeJob();
  const unsigned = await makeHours({
    placementId: late.placement.id,
    shiftId: late.shift.id,
    chefId: late.chef.id,
    clientId: late.client.id,
    status: "submitted",
  });
  const chefUser = await makeUser({ kind: "chef", status: "active" });
  await db.update(chefs).set({ userId: chefUser.id }).where(eq(chefs.id, chef.id));
  const openShift = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + 3600_000) });
  await makePlacement({ shiftId: openShift.id, chefId: late.chef.id, status: "draft" });
  const [emergency] = await db.insert(escalations).values({ shiftId: openShift.id, kind: "unassigned_soon", reason: "Nog niemand" }).returning();
  const [clientRequest] = await db
    .insert(clientShiftChangeRequests)
    .values({ shiftId: shift.id, clientId: client.id, kind: "cancel", reason: "Verbouwing" })
    .returning();
  const [chefRequest] = await db
    .insert(profileChangeRequests)
    .values({ chefId: chef.id, field: "city", currentValue: "Utrecht", proposedValue: "Amsterdam" })
    .returning();
  const [application] = await db
    .insert(chefSubmissions)
    .values({ externalId: "c1", rawPayload: {}, fullName: "Nieuwe Chef", email: "nieuw@test.invalid" })
    .returning();
  const worker = await signIn({ role: "planner", user: { name: "Kantoor Een" } });
  const call = await createAgendaEvent({ type: "follow_up", title: "Terugbellen", startsAt: new Date("2027-03-01T09:00:00Z"), createdBy: worker.id });
  const own = await saveFact({ text: "Hotel Noord wil twee koks" }, { userId: worker.id, rights: new Set() });
  assert.ok(own.ok);
  const task = await addReminder({ userId: worker.id, body: "Hotel bellen", dueAt: null, wholeDay: false });
  const sent = await makeSentInvoice();
  const billable = await makeWorkedJob({ status: "admin_approved" });
  const [claim] = await db.insert(chefExpenseClaims).values({ chefId: chef.id, category: "parkeren", amountCents: 1_250 }).returning();

  const mail = { subject: "Vraag", body };
  const time = { startsAt: "2027-03-01T08:00:00Z", endsAt: "2027-03-01T16:00:00Z" };
  /** What goes in, and words a person needs to see before saying yes. */
  const actions: Record<string, [input: object, words: string[]]> = {
    "email.send": [{ to: "onbekend@test.invalid", ...mail }, ["onbekend@test.invalid", "Vraag", "andere chef", "Controleer"]],
    "email.send_to_client": [{ clientId: client.id, ...mail }, [client.companyName, client.email!, "andere chef"]],
    "email.send_to_chef": [{ chefId: chef.id, ...mail }, [chef.fullName, chef.email!, "andere chef"]],
    "contacts.log": [
      { targetType: "client", targetId: client.id, channel: "phone", outcome: "spoken", note: "Wil twee koks" },
      [client.companyName, "Telefoon", "gesproken", "Wil twee koks"],
    ],
    "placements.propose": [{ shiftId: openShift.id, chefId: chef.id }, [chef.fullName, client.companyName, "Sous", chef.email!]],
    "placements.confirm": [
      { placementId: accepted.placement.id },
      [accepted.chef.fullName, accepted.client.companyName, accepted.chef.email!, accepted.client.email!],
    ],
    "placements.cancel": [{ placementId: placement.id }, [chef.fullName, client.companyName, "niet terugdraaien", "Niemand krijgt"]],
    "placements.complete": [{ placementId: placement.id }, [chef.fullName, client.companyName]],
    "placements.reply": [{ placementId: placement.id, body: "Tot morgen" }, ["Tot morgen", `${client.companyName} (klant)`]],
    "hours.approve": [
      { hoursId: hours.id },
      [chef.fullName, client.companyName, "224,00", "360,00", chef.email!, client.email!],
    ],
    "hours.finalize": [
      { hoursIds: [hours.id] },
      [chef.fullName, client.companyName, "224,00", "360,00", chef.email!, client.email!],
    ],
    "hours.correct": [
      { hoursId: hours.id, breakMinutes: 30, reason: "Pauze vergeten" },
      [chef.fullName, client.companyName, "0 min wordt 30 min", "360,00", "Pauze vergeten", client.email!, "tekent opnieuw"],
    ],
    "hours.void": [{ hoursId: hours.id, reason: "Niet gekomen" }, [chef.fullName, client.companyName, "Niet gekomen", "360,00", "niet terugdraaien", "Niemand krijgt"]],
    "invoices.prepare": [
      { from: "2026-10-01", to: "2026-10-31", clientIds: [billable.client.id] },
      [billable.client.companyName, "435,60", "31 oktober 2026", "Niemand krijgt"],
    ],
    "invoices.send": [{ invoiceIds: [sent.id] }, [sent.client.companyName, sent.invoice.number, "459,65", "facturen@test.invalid", "kreeg deze factuur al"]],
    "invoices.change": [
      { invoiceId: sent.id, action: "payment", amountCents: 5_000, date: "2026-11-05" },
      [sent.client.companyName, sent.invoice.number, "50,00", "5 november 2026", "459,65", "409,65", "Niemand krijgt"],
    ],
    "payouts.decide": [{ kind: "claim", id: claim!.id, decision: "approve" }, [chef.fullName, "12,50", "de kosten zijn voor ons", "geen bonnetje", "nog niets betaald"]],
    "hours.reject": [{ hoursId: hours.id, reason: "Pauze ontbreekt" }, [chef.fullName, "Pauze ontbreekt", chef.email!, client.email!]],
    "hours.send_reminder": [{ hoursId: unsigned.id }, [late.client.companyName, late.client.email!]],
    "clients.decide_shift_request": [
      { requestId: clientRequest!.id, decision: "approved" },
      [client.companyName, client.email!, "Verbouwing", chef.fullName, chef.email!, "Annulering", "geannuleerd"],
    ],
    "chefs.approve_profile_change": [{ requestId: chefRequest!.id }, [chef.fullName, "Utrecht", "Amsterdam"]],
    "chefs.reject_profile_change": [{ requestId: chefRequest!.id, notes: "Eerst bellen" }, [chef.fullName, "Eerst bellen"]],
    "chefs.request_profile_data": [{ chefId: chef.id, fields: ["postcode"] }, [chef.fullName, "Postcode", chef.email!]],
    "chefs.send_availability_reminder": [{}, [chef.fullName, chef.email!]],
    "onboarding.request_missing": [{ chefId: chef.id }, [chef.fullName, chef.email!]],
    "intake.convert": [{ submissionId: application!.id, kind: "chef" }, ["Nieuwe Chef", "nieuw@test.invalid"]],
    "chefs.create": [
      { fullName: "Kees Nieuw", email: "Kees@Test.invalid", vakniveau: "sous_chef", rateMin: "27,50" },
      ["Kees Nieuw", "kees@test.invalid", "Sous", "27,50", "nog niemand", "Niemand krijgt"],
    ],
    "clients.create": [
      { companyName: "Bistro Nieuw", phone: "020 1234567", city: "Haarlem" },
      ["Bistro Nieuw", "020 1234567", "Haarlem", "nog niemand", "Niemand krijgt"],
    ],
    "clients.save_contact": [
      { clientId: client.id, role: "finance", name: "Fien Test", email: "fien@test.invalid" },
      [client.companyName, "Facturen", "niemand", "Fien Test · fien@test.invalid", `gaat nu naar ${client.email}`, "kijk of het adres klopt"],
    ],
    "shifts.create": [
      { clientId: client.id, roleNeeded: "sous_chef", ...time },
      [client.companyName, "Sous", "maandag 1 maart 2027, 09:00 tot 17:00"],
    ],
    "shifts.update": [{ shiftId: openShift.id, headcount: 3, clientRateCents: 5000 }, [client.companyName, "1 wordt 3", "50,00"]],
    "roster.publish": [
      { period: "this_month" },
      [late.chef.fullName, client.companyName, late.chef.email!, client.email!, "tot en met"],
    ],
    "roster.autofill": [{ period: "this_month" }, ["Open diensten"]],
    "roster.copy_last_week": [{ period: rosterWeekOf(openShift.startsAt) }, ["Open diensten"]],
    "roster.concept": [{ action: "clear", period: "this_month" }, [late.chef.fullName, client.companyName, "tot en met", "Niemand krijgt"]],
    "placements.confirm_accepted": [
      { placementIds: [accepted.placement.id] },
      [accepted.chef.fullName, accepted.client.companyName, accepted.chef.email!, accepted.client.email!],
    ],
    "placements.answer": [{ placementId: asked.placement.id, answer: "yes" }, [asked.chef.fullName, asked.client.companyName, "Niemand krijgt"]],
    "placements.take_off": [
      { placementId: placement.id, reason: "ziek", note: "Griep" },
      [chef.fullName, client.companyName, "telt mee", "Griep", "niet terugdraaien", `Geen bericht voor ${chef.fullName}`],
    ],
    "shifts.add": [
      { clientId: client.id, roleNeeded: "sous_chef", ...time, dates: ["2027-03-01", "2027-03-02"] },
      [client.companyName, "Sous", "maandag 1 maart 2027, 09:00 tot 17:00", "dinsdag 2 maart 2027", "Niemand krijgt"],
    ],
    "shifts.cancel": [{ shiftId: openShift.id, reason: "Verbouwing" }, [client.companyName, "Verbouwing", "niet terugdraaien", "bel zelf"]],
    "escalations.close": [{ escalationId: emergency!.id, outcome: "solved" }, [client.companyName, "Nog niemand", "Niemand krijgt"]],
    "memory.remember": [{ text: "Hotel Zon wil twee koks" }, ["Hotel Zon wil twee koks", "tekst van anderen"]],
    "memory.forget": [{ id: own.id }, ["Hotel Noord wil twee koks"]],
    "reminders.create": [{ body: "Contract mailen", dueAt: "2027-03-01T09:00" }, ["Contract mailen", "1 mrt", "09:00"]],
    "reminders.complete": [{ id: task.id }, ["Hotel bellen"]],
    "agenda.remember": [{ title: "Bellen", date: "2027-03-01", time: "10:00", linkedChefId: chef.id }, ["Bellen", "1 mrt", "10:00", chef.fullName]],
    "chefs.update_contact": [{ chefId: chef.id, phone: "0612345678" }, [chef.fullName, "0612345678"]],
    "chefs.update": [
      { chefId: chef.id, set: [{ field: "hourlyRateMinCents", value: "29,50" }, { field: "phone", value: "0612345678" }] },
      [chef.fullName, "29,50", "0612345678", "Niemand krijgt"],
    ],
    "chefs.decide_request": [
      { kind: "profile_change", requestIds: [chefRequest!.id], decision: "refuse", note: "Eerst bellen" },
      [chef.fullName, "Utrecht", "Amsterdam", "Eerst bellen", chef.email!],
    ],
    "clients.update": [
      { clientId: client.id, set: [{ field: "arrivalInstructions", value: "Achterom, bel aan" }, { field: "paymentTermsDays", value: "30" }] },
      [client.companyName, "Achterom, bel aan", "30 dagen", "Dit lezen de chefs", "Niemand krijgt"],
    ],
    "portal.invite": [{ kind: "chef", id: late.chef.id }, [late.chef.fullName, late.chef.email!, "Open portaal"]],
    "agenda.update": [{ id: call.id, action: "move", date: "2027-03-02" }, ["Terugbellen", "ma 1 mrt", "di 2 mrt"]],
    "chefs.enrich_from_cv": [{ chefId: chef.id }, [chef.fullName]],
    "chefs.set_availability": [
      { chefId: chef.id, from: "2027-03-01", to: "2027-03-05", state: "blocked" },
      [chef.fullName, "niet beschikbaar", "1 mrt 2027", "5 mrt 2027", "tekst van anderen", "Niemand krijgt"],
    ],
  };

  // With every part of the work switched on, and off: what a new tool replaces is there only then.
  const all = new Map([...buildRegistry([]).list(), ...buildRegistry(AI_AREAS).list()].map((tool) => [tool.name, tool]));
  const tools = [...all.values()].filter((tool) => tool.risk !== "read");
  const goesBack: string[] = [];
  assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(actions).sort());
  for (const tool of tools) {
    const [input, words] = actions[tool.name]!;
    const prepared = await prepareAction(tool, input, worker.id);
    assert.ok(prepared.ok, `${tool.name}: ${JSON.stringify(prepared)}`);
    const card = JSON.stringify(prepared.card);
    for (const word of words) assert.ok(card.includes(word), `${tool.name} does not show "${word}": ${card}`);
    assert.ok(!UUID.test(card), `${tool.name} shows an id: ${card}`);
    const { undo } = prepared.card;
    assert.equal(typeof undo.can, "boolean", `${tool.name} does not say whether it can be undone`);
    if (undo.can) goesBack.push(tool.name);
  }
  assert.deepEqual(goesBack.sort(), ["agenda.remember", "agenda.update", "chefs.update", "chefs.update_contact", "clients.update", "escalations.close", "invoices.change", "invoices.prepare", "memory.forget", "memory.remember", "reminders.complete", "reminders.create", "roster.concept", "shifts.add"]);
});

/** The next hour can fall in the next week. */
function rosterWeekOf(date: Date) {
  const monday = (d: Date) => Math.floor((Math.floor(d.getTime() / 86_400_000) + 3) / 7);
  return monday(new Date(date.getTime() + 3600_000)) === monday(new Date(Date.now() + 3600_000)) ? "this_week" : "next_week";
}

test("a tool without a card is refused, so it never runs on a yes to nothing", async () => {
  const user = await signIn({ role: "owner" });
  const [some] = buildRegistry().list().filter((tool) => tool.risk !== "read");
  const refused = await prepareAction({ ...some!, name: "proef.zonder_kaart" }, {}, user.id);
  assert.equal(refused.ok, false);
});

test("the log names every id that was touched, and the action it belongs to", async (t) => {
  const { action, client } = await mailReady(t);
  await decide(action.id, "approve");
  const lines = await db.select().from(auditLog).where(eq(auditLog.action, "ai.tool_completed"));
  assert.equal(lines.length, 1);
  const { detail } = lines[0]!.after as { detail: { ids: string[]; action: string } };
  assert.equal(detail.action, action.id);
  assert.ok(detail.ids.includes(client.id));
  assert.ok(!JSON.stringify(lines).includes("noord.test.invalid"), "no address in the log");
});

test("a tool weighs more for an input that says so, and then it waits for a yes", async (t) => {
  const { raise } = agendaRemember;
  t.after(() => void (agendaRemember.raise = raise));
  agendaRemember.raise = ({ title }) => (title === "Contract tekenen" ? "financial" : null);
  const put = (title: string) => calls("agenda__remember", { title, date: "2027-03-01", time: "10:00" });
  assistantOn(t, [[put("Bellen"), put("Contract tekenen")]]);
  await signIn({ role: "owner" });
  const { actions } = await send({ text: "Zet er twee dingen in" });
  assert.deepEqual(actions!.map(({ card, sure }) => [card.risk, sure !== null]), [["financial", true]]);
  assert.deepEqual((await db.select({ title: agendaEvents.title }).from(agendaEvents)).map(({ title }) => title), ["Bellen"]);
});
