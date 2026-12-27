/** A chef changed through the assistant: the rules of the chef page, and a way back for each field. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefAvailability, chefs, chefVacationRequests, notifications, profileChangeRequests, profileSuggestions } from "@/lib/db/schema";
import { changeChef } from "@/lib/domain/chef-edit";
import { amsterdamDayKey } from "@/lib/dutch-time";

import { calls, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeJob, makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { assistantOn, decide, send, undo } from "./_assistant";
import { actor, ask } from "./_tools";

useDatabase();

type Reply = Awaited<ReturnType<typeof send>>;
const plain = (text: string) => text.replaceAll("\u00a0", " ");
const said = ({ messages }: Reply) => plain(JSON.stringify(messages));
const buttonOf = ({ messages }: Reply) => messages!.findLast((m) => m.undo)!.undo!.id;
const chefNow = async (id: string) => (await db.select().from(chefs).where(eq(chefs.id, id)))[0]!;

async function askFor(t: TestContext, name: string, input: object) {
  const claude = assistantOn(t, [calls(name.replace(".", "__"), input), says("Klaar.")], { AI_ACTS: "chefs" });
  const reply = await send({ text: "Doe dit voor de chef" });
  const action = reply.actions?.[0];
  return {
    reply,
    id: action?.id ?? "",
    card: action?.card,
    lines: Object.fromEntries((action?.card.lines ?? []).map((line) => [line.label, plain(String(line.value))])),
    heard: () => plain(JSON.stringify(claude.requests[1]!.body.messages.at(-1))),
  };
}
type Change = { field: string; value: string; how?: string };
const change = (t: TestContext, chefId: string, ...set: Change[]) => askFor(t, "chefs.update", { chefId, set });

test("a phone number and a skill are saved at once, and each goes back by itself", async (t) => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ phone: "06 11", skillTags: ["grill"], segments: ["hotel"], city: "Utrecht" });
  const { reply } = await change(t, chef.id, { field: "phone", value: "06 22" }, { field: "skillTags", value: "Patisserie, halal", how: "add" }, { field: "segments", value: "Fine dining" });
  assert.deepEqual(reply.actions, []);
  assert.partialDeepStrictEqual(await chefNow(chef.id), { phone: "06 22", skillTags: ["grill", "patisserie", "halal"], segments: ["fine_dining"], city: "Utrecht" });

  // Somebody works on the skills: those stay, the others go back.
  await db.update(chefs).set({ skillTags: ["wereldkeuken"] }).where(eq(chefs.id, chef.id));
  const back = await undo(buttonOf(reply));
  assert.match(String(back.outcome), /het veld "Vaardigheden" van .* is daarna veranderd/);
  assert.partialDeepStrictEqual(await chefNow(chef.id), { phone: "06 11", skillTags: ["wereldkeuken"], segments: ["hotel"] });
});

test("a rate asks twice, shows old and new, and both go back together", async (t) => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ hourlyRateMinCents: 2_800, hourlyRateMaxCents: 3_000 });
  const asked = await change(t, chef.id, { field: "hourlyRateMinCents", value: "35,00" }, { field: "hourlyRateMaxCents", value: "40" });
  assert.equal(asked.card!.risk, "financial");
  assert.deepEqual([asked.lines["Tarief van"], asked.lines["Tarief tot"]], ["€ 28,00 wordt € 35,00", "€ 30,00 wordt € 40,00"]);
  assert.match(asked.card!.warning!, /diensten die al staan verandert niet mee/);
  const done = await decide(asked.id, "approve");
  assert.partialDeepStrictEqual(await chefNow(chef.id), { hourlyRateMinCents: 3_500, hourlyRateMaxCents: 4_000 });
  await undo(buttonOf(done));
  assert.partialDeepStrictEqual(await chefNow(chef.id), { hourlyRateMinCents: 2_800, hourlyRateMaxCents: 3_000 });

  assert.match((await change(t, chef.id, { field: "hourlyRateMinCents", value: "veel" })).heard(), /Tarief van: dit is geen bedrag/);
  await decide((await change(t, chef.id, { field: "hourlyRateMinCents", value: "31" })).id, "approve");
  assert.equal((await chefNow(chef.id)).hourlyRateMinCents, 2_800, "from above to is refused");
});

test("the status and the mail address wait for a yes that says what follows", async (t) => {
  await signIn({ role: "owner" });
  const { chef, client } = await makeJob({ placement: { status: "confirmed" } });
  const user = await makeUser({ kind: "chef", email: "login@test.invalid" });
  await db.update(chefs).set({ userId: user.id, email: "oud@test.invalid" }).where(eq(chefs.id, chef.id));
  const paused = await change(t, chef.id, { field: "status", value: "gepauzeerd" });
  assert.equal(paused.lines.Status, "Actief wordt Gepauzeerd");
  assert.match(paused.lines["Blijft ingepland"]!, new RegExp(client.companyName));
  await decide(paused.id, "cancel");

  const mail = await change(t, chef.id, { field: "email", value: "Nieuw@Test.invalid" });
  assert.equal(mail.lines["E-mail"], "oud@test.invalid wordt nieuw@test.invalid");
  assert.match(mail.card!.warning!, /Inloggen blijft met login@test\.invalid/);
  await decide(mail.id, "approve");
  assert.partialDeepStrictEqual(await chefNow(chef.id), { status: "active", email: "nieuw@test.invalid" });

  const other = await makeChef({ fullName: "Kees Ander", email: "kees@test.invalid" });
  assert.match((await change(t, chef.id, { field: "email", value: other.email! })).heard(), /staat ook bij Kees Ander/);
});

test("what cannot be right is refused in the words of the chef page", async (t) => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ phone: "06 11" });
  const heard = async (...set: Change[]) => (await change(t, chef.id, ...set)).heard();
  assert.match(await heard({ field: "vakniveau", value: "tovenaar" }), /Vakniveau: .*staat niet in de lijst\. Kies uit: .*Sous-chef/);
  assert.match(await heard({ field: "yearsExperience", value: "lang" }), /Jaren ervaring: vul een heel getal in/);
  assert.match(await heard({ field: "fullName", value: " " }), /Volledige naam: vul dit veld in/);
  assert.match(await heard({ field: "city", value: "x", how: "add" }), /dit veld is geen lijst/);
  // One mistake and nothing is saved.
  await heard({ field: "phone", value: "06 22" }, { field: "travelRadiusKm", value: "ver" });
  assert.equal((await chefNow(chef.id)).phone, "06 11");
  assert.match(await heard({ field: "ibanEncrypted", value: "x" }), /Niet gelukt|ongeldig|Invalid/i);
});

test("with nothing switched on a phone number is put right by the older tool, which says of whom", async () => {
  const chef = await makeChef({ phone: "06 11" });
  const { data } = await ask<{ chefId: string; changed: string[] }>("chefs.update_contact", { chefId: chef.id, phone: "06 22" }, await actor());
  assert.deepEqual([data.chefId, data.changed, (await chefNow(chef.id)).phone], [chef.id, ["telefoon"], "06 22"]);
});

test("the judgement of the office changes one sentence, keeps the others and is signed", async (t) => {
  const { id } = await signIn({ role: "owner" });
  const chef = await makeChef({ intel: { bestUsedFor: "Ontbijt", motivatedBy: "Vast team" }, ownerTags: ["vip"] });
  const { reply } = await change(t, chef.id, { field: "bestUsedFor", value: "Banqueting" }, { field: "ownerTags", value: "VIP, reist ver", how: "add" });
  assert.partialDeepStrictEqual(await chefNow(chef.id), { intel: { bestUsedFor: "Banqueting", motivatedBy: "Vast team" }, ownerTags: ["vip", "reist ver"] });
  await undo(buttonOf(reply));
  assert.partialDeepStrictEqual(await chefNow(chef.id), { intel: { bestUsedFor: "Ontbijt", motivatedBy: "Vast team" }, ownerTags: ["vip"] });
  const signed = await db.select().from(auditLog).where(eq(auditLog.action, "chefs.update"));
  assert.deepEqual(signed.map((line) => line.userId), [id, id, id]);
  // An empty sentence goes away, and without any the column is empty again.
  const editorUserId = id;
  await changeChef({ chefId: chef.id, set: { bestUsedFor: null, motivatedBy: null }, editorUserId });
  assert.equal((await chefNow(chef.id)).intel, null);
});

/** A chef with a login, and what waits for the office. */
async function waiting() {
  const { chef, client, shift } = await makeJob({ placement: { status: "confirmed" } });
  const user = await makeUser({ kind: "chef" });
  await db.update(chefs).set({ userId: user.id, fullName: "Daniel Test", vakniveau: "commis" }).where(eq(chefs.id, chef.id));
  const day = amsterdamDayKey(shift.startsAt);
  const [off] = await db.insert(chefVacationRequests).values({ chefId: chef.id, kind: "time_off", startDate: day, endDate: day, note: "Bruiloft" }).returning();
  const [level] = await db.insert(profileChangeRequests).values({ chefId: chef.id, field: "vakniveau", currentValue: "commis", proposedValue: "sous_chef" }).returning();
  const proposals = await db
    .insert(profileSuggestions)
    .values([
      { chefId: chef.id, field: "languages", fieldClass: "safe", currentValue: null, proposedValue: ["NL", "EN"], source: "cv" },
      { chefId: chef.id, field: "yearsExperience", fieldClass: "safe", currentValue: null, proposedValue: 12, source: "cv" },
    ])
    .returning();
  return { chef, client, day, userId: user.id, off: off!, level: level!, proposals };
}
const decideFor = (t: TestContext, input: object) => askFor(t, "chefs.decide_request", input);

test("days off stand in the list of what waits, and the card names the shift that stays", async (t) => {
  const { chef, client, off, userId, day } = await waiting();
  const owner = await actor();
  type Waits = { requests: object[]; timeOff: { requestId: string; from: string; bookedThen: { client: string }[] }[] };
  const { data } = await ask<Waits>("chefs.list_profile_changes", {}, owner);
  assert.deepEqual([data.requests.length, data.timeOff[0]!.requestId, data.timeOff[0]!.bookedThen[0]!.client], [1, off.id, client.companyName]);

  const input = { kind: "time_off", requestIds: [off.id] };
  assert.match((await decideFor(t, { ...input, decision: "refuse" })).heard(), /de chef leest de reden/);
  const asked = await decideFor(t, { ...input, decision: "approve" });
  assert.match(asked.card!.items![0]!.label, new RegExp(`Daniel Test: vrij .*blijft staan: ${client.companyName}`));
  assert.deepEqual([asked.lines["Reden van de chef"], asked.card!.recipients], ["Bruiloft", ["Daniel Test (melding in de app)"]]);
  await decide(asked.id, "approve");
  const [blocked] = await db.select().from(chefAvailability).where(eq(chefAvailability.chefId, chef.id));
  assert.deepEqual([blocked!.available, blocked!.date.toISOString().slice(0, 10)], [false, day]);
  assert.equal((await db.select().from(notifications).where(eq(notifications.userId, userId))).length, 1);
});

test("a change that a chef asked for is saved and mailed, and a second decision is refused", async (t) => {
  await signIn({ role: "owner" });
  const { chef, level } = await waiting();
  const input = { kind: "profile_change", requestIds: [level.id], decision: "approve", note: "Gefeliciteerd" };
  const asked = await decideFor(t, input);
  assert.equal(asked.card!.items![0]!.label, "Daniel Test: Vakniveau van Commis naar Sous-chef");
  assert.match(said(await decide(asked.id, "approve")), /1 van 1/);
  assert.equal((await chefNow(chef.id)).vakniveau, "sous_chef");
  assert.equal(mails.length, 1);
  assert.match((await decideFor(t, input)).heard(), /al beslist/);
});

test("proposals from a cv are taken over together, one can be left out, and nobody hears of it", async (t) => {
  const { chef, proposals } = await waiting();
  const owner = await actor();
  const { data } = await ask<{ suggestions: { suggestionId: string }[] }>("chefs.pending_cv_suggestions", { chefId: chef.id }, owner);
  const requestIds = data.suggestions.map((s) => s.suggestionId);
  assert.deepEqual(requestIds.toSorted(), proposals.map((p) => p.id).toSorted());
  const asked = await decideFor(t, { kind: "cv_proposal", requestIds, decision: "approve" });
  assert.ok(asked.card!.items!.some((item) => item.label === "Daniel Test: Talen van leeg naar NL, EN"));
  await decide(asked.id, "approve", undefined, [asked.card!.items!.findIndex((item) => item.label.includes("Jaren ervaring"))]);
  assert.partialDeepStrictEqual(await chefNow(chef.id), { languages: ["NL", "EN"], yearsExperience: null });
  assert.equal(mails.length, 0);
});
