/** Actions the assistant prepares: what a person sees on the card, and what one click does. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import { runAgent } from "@/lib/ai/runtime/agent";
import { recordAiFailure } from "@/lib/ai/circuit-breaker";
import { rememberSupplierBlock } from "@/lib/ai/supplier-block";
import { prepareAction } from "@/lib/ai/runtime/action-card";
import { buildRegistry } from "@/lib/ai/tools";
import { db } from "@/lib/db/client";
import {
  aiConversations,
  auditLog,
  businessSettings,
  chefs,
  chefSubmissions,
  clients,
  clientShiftChangeRequests,
  inboxes,
  placements,
  profileChangeRequests,
  rolePermissions,
  shiftHours,
} from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { login, mails, mailService } from "../_support/preload";
import { assistantOn, decide, open, send, settings } from "./_assistant";

useDatabase();

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/;
const body = "Beste relatie,\n\nMorgen komt er een andere chef.\n\nGroet";

/** The owner asks for a mail to a client; the assistant puts it ready. */
async function mailReady(t: Parameters<typeof assistantOn>[0], more: Partial<typeof env> = {}) {
  const client = await makeClient({ companyName: "Hotel Noord", email: "planning@noord.test.invalid" });
  const calls = assistantOn(
    t,
    [{ tools: [["email.send_to_client", { clientId: client.id, clientName: "Hotel Zuid", subject: "Morgen", body }]] }, "Goed."],
    more,
  );
  await signIn({ role: "owner" });
  const reply = await send({ text: "Mail Hotel Zuid over morgen" });
  return { client, calls, reply, action: reply.actions![0]! };
}

test("the card shows who really gets the mail, and the whole text", async (t) => {
  const { reply, action } = await mailReady(t);
  assert.equal(reply.actions!.length, 1);
  assert.equal(action.card.title, "Mail naar Hotel Noord");
  assert.deepEqual(action.card.recipients, ["Hotel Noord <planning@noord.test.invalid>", "Kopie: owner@test.invalid"]);
  assert.equal(action.card.text, body);
  // The name the model made up is nowhere, also not in what is carried out.
  assert.ok(!JSON.stringify(reply.actions).includes("Zuid"));
  assert.equal(reply.messages!.at(-1)!.content, "Klaargezet: Mail naar Hotel Noord. Kijk het na en keur het goed of annuleer het.");
  assert.equal(mails.length, 0);

  const done = await decide(action.id, "approve");
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0]!.to, ["planning@noord.test.invalid"]);
  assert.ok(!JSON.stringify(done.messages!.at(-1)).includes("Zuid"));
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
  const { action, calls } = await mailReady(t);
  const asked = calls.length;
  settings(t, { OPENAI_API_KEY: undefined, AI_DAILY_BUDGET_USD: "1" });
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
  assert.equal(calls.length, asked);
});

test("cancelling works while the credit is used up, and nothing can be approved afterwards", async (t) => {
  const { action } = await mailReady(t);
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
  assert.ok(next.messages!.some((m) => m.content === "Niet uitgevoerd: Mail naar Hotel Noord."));
  await decide(action.id, "approve");
  assert.equal(mails.length, 0);
});

test("only the person who asked can decide, with the rights of this moment", async (t) => {
  const { action } = await mailReady(t);
  await db.delete(rolePermissions);
  assert.match((await decide(action.id, "approve")).messages!.at(-1)!.content, /^Je hebt geen rechten voor/);
  assert.equal(mails.length, 0);
});

test("an action belongs to the chat it was prepared in, also when somebody changes jobs", async (t) => {
  const { action } = await mailReady(t, { AI_AUDIENCE: "owner,planner" });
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
  const { action } = await mailReady(t);
  await signIn({ role: "planner", grants: [] });
  assert.equal((await decide(action.id, "approve")).status, 404);
  assert.equal((await decide(action.id, "cancel")).status, 404);
  assert.equal(mails.length, 0);
});

test("a decision is approve or cancel, on an action that exists", async (t) => {
  const { action } = await mailReady(t);
  assert.equal((await decide(action.id, "ja")).status, 400);
  assert.equal((await decide("1", "approve")).status, 404);
  assert.equal((await decide(crypto.randomUUID(), "approve")).status, 404);
  assert.equal(mails.length, 0);
});

test("when the client's address changed after the card was made, nothing is sent", async (t) => {
  const { action, client } = await mailReady(t);
  await db.update(clients).set({ email: "nieuw@noord.test.invalid" }).where(eq(clients.id, client.id));
  const reply = await decide(action.id, "approve");
  assert.match(reply.messages!.at(-1)!.content, /niets uitgevoerd\. De gegevens zijn intussen veranderd/);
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
  assistantOn(t, [{ tools: [["clients.decide_shift_request", { requestId: request!.id, decision: "approved" }]] }]);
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
    const prepared = await prepareAction(registry.get(tool)!, input);
    return prepared.ok ? "a card" : prepared.error;
  };
  assert.match(await reason("clients.decide_shift_request", { requestId: clientRequest!.id, decision: "approved" }), /al beslist/);
  assert.match(await reason("chefs.approve_profile_change", { requestId: chefRequest!.id }), /al beslist/);
  assert.match(await reason("placements.confirm", { placementId: placement.id }), /als de chef de dienst heeft geaccepteerd/);
});

test("cancelling a placement says how the chef hears it, or that nobody does", async (t) => {
  const { chef, placement } = await makeJob();
  const cancel = buildRegistry().get("placements.cancel")!;
  const card = async () => {
    const prepared = await prepareAction(cancel, { placementId: placement.id });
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

test("a roster card holds for the dates on it, not for the week in which somebody says yes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T22:30:00Z") }); // zondag 23:30 in Nederland
  const client = await makeClient();
  await makeShift({ clientId: client.id, startsAt: new Date("2026-12-20T22:45:00Z") });
  await makeShift({ clientId: client.id, startsAt: new Date("2026-12-22T08:00:00Z") });
  assistantOn(t, [{ tools: [["roster.autofill", { period: "this_week" }]] }]);
  await signIn({ role: "owner" });
  const { actions } = await send({ text: "Vul deze week" });
  const period = actions![0]!.card.lines.find((l) => l.label === "Periode")!.value;
  assert.equal(period, "maandag 14 december tot en met zondag 20 december");

  t.mock.timers.setTime(new Date("2026-12-20T23:30:00Z").getTime());
  const late = await decide(actions![0]!.id, "approve");
  assert.match(late.messages!.at(-1)!.content, /niets uitgevoerd\. De gegevens zijn intussen veranderd/);
});

test("a mail to an address we do not know warns, and still goes out after a yes", async (t) => {
  assistantOn(t, [{ tools: [["email.send", { to: "ina@test.invalid", subject: "Morgen", body }]] }]);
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
  const { action } = await mailReady(t);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: now + 2 * 3600_000 + 1000 });
  assert.deepEqual((await open()).actions, []);
  const late = await decide(action.id, "approve");
  assert.match(late.outcome!, /stond te lang klaar/);

  t.mock.timers.setTime(now + 7 * 60_000);
  const [row] = await db.select().from(aiConversations).where(eq(aiConversations.id, action.id));
  await db
    .update(aiConversations)
    .set({ messages: { ...(row!.messages as object), status: "running", startedAt: now } })
    .where(eq(aiConversations.id, action.id));
  const lost = await decide(action.id, "approve");
  assert.match(lost.outcome!, /niet zeker/);
  assert.equal(mails.length, 0);
});

test("a refused mail is told without the words of the mail service", async (t) => {
  const { action } = await mailReady(t);
  mailService.refuse = "You have reached your daily email sending quota on resend.com";
  t.after(() => void delete mailService.refuse);
  const reply = await decide(action.id, "approve");
  const said = reply.messages!.at(-1)!.content;
  assert.match(said, /niet gelukt: de mail kon niet worden verstuurd/);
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
  const calls = assistantOn(t, [{ tools: [["hours.approve", { hoursId: hours.id }]] }, "Klaar."]);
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
  // The model reads what was done in the server's record.
  await send({ text: "Is het gelukt?" });
  const read = calls.at(-1)!.messages.map((m) => m.content).join("\n");
  assert.ok(read.includes("Goedgekeurd en uitgevoerd: hours.approve") && read.includes(hours.id));
  // The person does not see ids.
  assert.ok(!JSON.stringify((await open()).messages).includes(hours.id));
});

test("an action on something that does not exist gets no card, and the assistant hears why", async (t) => {
  const calls = assistantOn(t, [
    { tools: [["placements.confirm", { placementId: crypto.randomUUID() }]] },
    "Die plaatsing kan ik niet vinden.",
  ]);
  await signIn({ role: "owner" });
  const reply = await send({ text: "Bevestig hem" });
  assert.deepEqual(reply.actions, []);
  assert.equal(reply.messages!.at(-1)!.content, "Die plaatsing kan ik niet vinden.");
  assert.ok(calls[1]!.messages.some((m) => m.content?.includes("Deze plaatsing bestaat niet (meer).")));
});

test("two actions in one answer give two cards", async (t) => {
  const [a, b] = [await makeChef({ fullName: "Chef Een" }), await makeChef({ fullName: "Chef Twee" })];
  const mail = (chefId: string) => ["email.send_to_chef", { chefId, subject: "Rooster", body }] as [string, object];
  assistantOn(t, [{ tools: [mail(a.id), mail(b.id), mail(crypto.randomUUID())] }]);
  await signIn({ role: "owner" });
  const reply = await send({ text: "Mail beide chefs" });
  assert.deepEqual(reply.actions!.map((x) => x.card.title).sort(), ["Mail naar Chef Een", "Mail naar Chef Twee"]);
  assert.match(reply.messages!.at(-1)!.content, /Niet klaargezet: Deze chef bestaat niet/);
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
  assert.ok(!/niet gelukt|niet zeker/.test(reply.messages!.at(-1)!.content), reply.messages!.at(-1)!.content);
});

test("every action that needs approval has a card in words, without ids", async () => {
  const { client, chef, shift, placement } = await makeJob();
  const hours = await makeHours({
    placementId: placement.id,
    shiftId: shift.id,
    chefId: chef.id,
    clientId: client.id,
    status: "client_signed",
  });
  const accepted = await makeJob({ placement: { status: "accepted" } });
  const late = await makeJob();
  const unsigned = await makeHours({
    placementId: late.placement.id,
    shiftId: late.shift.id,
    chefId: late.chef.id,
    clientId: late.client.id,
    status: "submitted",
  });
  const chefUser = await makeUser({ kind: "chef" });
  await db.update(chefs).set({ userId: chefUser.id }).where(eq(chefs.id, chef.id));
  const openShift = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + 3600_000) });
  await makePlacement({ shiftId: openShift.id, chefId: late.chef.id, status: "draft" });
  const [clientRequest] = await db
    .insert(clientShiftChangeRequests)
    .values({ shiftId: shift.id, clientId: client.id, kind: "cancel", reason: "Verbouwing" })
    .returning();
  const [chefRequest] = await db
    .insert(profileChangeRequests)
    .values({ chefId: chef.id, field: "city", currentValue: "Utrecht", proposedValue: "Amsterdam" })
    .returning();
  const [inbox] = await db.insert(inboxes).values({ address: "planning@test.invalid", label: "Planning" }).returning();
  const [application] = await db
    .insert(chefSubmissions)
    .values({ externalId: "c1", rawPayload: {}, fullName: "Nieuwe Chef", email: "nieuw@test.invalid" })
    .returning();
  const worker = await makeUser({ name: "Kantoor Een" });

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
    "inboxes.grant_access": [{ inboxId: inbox!.id, userEmail: worker.email }, ["Planning", "Kantoor Een", worker.email]],
    "inboxes.revoke_access": [{ inboxId: inbox!.id, userEmail: worker.email }, ["Planning", "Kantoor Een", worker.email]],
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
  };

  const tools = buildRegistry().list().filter((tool) => tool.risk === "outbound" || tool.risk === "financial");
  assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(actions).sort());
  for (const tool of tools) {
    const [input, words] = actions[tool.name]!;
    const prepared = await prepareAction(tool, input);
    assert.ok(prepared.ok, `${tool.name}: ${JSON.stringify(prepared)}`);
    const card = JSON.stringify(prepared.card);
    for (const word of words) assert.ok(card.includes(word), `${tool.name} does not show "${word}": ${card}`);
    assert.ok(!UUID.test(card), `${tool.name} shows an id: ${card}`);
  }
});

/** The next hour can fall in the next week. */
function rosterWeekOf(date: Date) {
  const monday = (d: Date) => Math.floor((Math.floor(d.getTime() / 86_400_000) + 3) / 7);
  return monday(new Date(date.getTime() + 3600_000)) === monday(new Date(Date.now() + 3600_000)) ? "this_week" : "next_week";
}

test("the loop without cards still pauses on an action", async () => {
  // The scripts that check the tools use it this way.
  const registry = buildRegistry();
  const outcome = await runAgent({
    brain: { plan: async () => ({ kind: "tool_call", tool: "email.send", input: { to: "a@test.invalid", subject: "s", body: "b" } }) },
    registry,
    messages: [{ role: "user", content: "mail" }],
    ctx: {
      channel: "dashboard",
      actor: { requestedByUserId: "u", requestedByRole: "owner", paServiceUserId: "u", effectivePerms: new Set(registry.list().flatMap((x) => (x.permission ? [`${x.permission.resource}.${x.permission.action}`] : []))) },
    },
    executeOptions: { auditSink: async () => {}, confirmSecret: "test" },
  });
  assert.equal(outcome.kind, "awaiting_confirmation");
});
