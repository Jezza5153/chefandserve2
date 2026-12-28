/** Approving many hours, putting times right and taking hours out of the count, each on one card. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { whenTicked } from "@/lib/ai/runtime/card-words";
import { db } from "@/lib/db/client";
import { auditLog, shiftHourCorrections, shiftHours, surchargeRules } from "@/lib/db/schema";

import { calls, says, type Step } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { assistantOn, decide, send } from "./_assistant";
import { makeWorkedJob } from "./_hours";

useDatabase();

const office = (t: TestContext, script: Step[]) => assistantOn(t, script, { AI_ACTS: "hours" });
const signed = (over: Parameters<typeof makeWorkedJob>[0] = {}) => makeWorkedJob({ status: "client_signed", clientSignedAt: new Date(), ...over });
const rowOf = async (id: string) => (await db.select().from(shiftHours).where(eq(shiftHours.id, id)))[0]!;
const statusOf = async (id: string) => (await rowOf(id)).status;
type Reply = Awaited<ReturnType<typeof send>>;
const outcomeOf = ({ messages }: Reply) => JSON.stringify(messages);

/** One question, and the card or the refusal that comes of it. */
async function askFor(t: TestContext, name: string, input: object, after = "Klaar.") {
  const claude = office(t, [calls(name.replace(".", "__"), input), says(after)]);
  const reply = await send({ text: "Doe dit met de uren" });
  return { action: reply.actions?.[0], refused: () => JSON.stringify(claude.requests[1]!.body.messages.at(-1)) };
}
/** An amount has a hard space in it. */
const plain = (text: string) => text.replaceAll("\u00a0", " ");
const line = (card: { lines: { label: string; value: string }[] }, label: string) => {
  const found = card.lines.find((l) => l.label === label);
  return found && plain(found.value);
};

test("many hours on one card: what is off stays, and one that is refused does not stop the rest", async (t) => {
  await signIn({ role: "owner" });
  const good = [await signed(), await signed(), await signed()];
  const late = await signed({ endedAt: new Date("2026-10-12T16:47:00Z") });
  const waits = await makeWorkedJob({ status: "submitted" });
  const { action } = await askFor(t, "hours.finalize", { hoursIds: [...good, late, waits].map((job) => job.hours.id) });
  const { card } = action!;
  assert.deepEqual([card.title, card.risk, card.items!.length], ["Uren goedkeuren", "financial", 5]);
  assert.deepEqual(card.items!.map((i) => i.leftOut), [undefined, undefined, undefined, "rooster-afwijking: einde 47 min later dan gepland", 'staat op "Wacht op klant"']);
  assert.equal(card.items![0]!.amountCents, 22_400);
  assert.match(plain(card.items![0]!.label), /ma 12 okt.*8 uur.*omzet € 360,00$/);
  assert.match(plain(whenTicked(action!, []).sure!.question), /Aantal: 3 van 5 · Samen: € 672,00/);
  assert.match(plain(whenTicked(action!, [0]).sure!.question), /Aantal: 2 van 5 · Samen: € 448,00/);

  // Somebody sends one back while the card is open: this is money, so the person has to look again.
  await db.update(shiftHours).set({ status: "admin_rejected" }).where(eq(shiftHours.id, good[1]!.hours.id));
  assert.match(outcomeOf(await decide(action!.id, "approve")), /intussen veranderd/);
  const statuses = () => Promise.all([...good, late, waits].map((job) => statusOf(job.hours.id)));
  assert.deepEqual(await statuses(), ["client_signed", "admin_rejected", "client_signed", "client_signed", "submitted"]);

  const again = (await askFor(t, "hours.finalize", { hoursIds: [good[0]!, good[2]!, late].map((job) => job.hours.id) })).action!;
  assert.match(outcomeOf(await decide(again.id, "approve", undefined, [0])), /1 van 3 gedaan.*niet aangevinkt/);
  assert.deepEqual(await statuses(), ["client_signed", "admin_rejected", "admin_approved", "client_signed", "submitted"]);
  assert.equal(mails.some((m) => m.to.includes(good[0]!.chef.email!)), false);
});

test("without a signature it is one row, with the reason of the person on the card and in the log", async (t) => {
  await signIn({ role: "owner" });
  const [job, other] = [await makeWorkedJob({ status: "submitted" }), await signed()];
  const without = await askFor(t, "hours.finalize", { hoursIds: [job.hours.id] });
  assert.match(without.refused(), /Door klant akkoord/);
  const many = await askFor(t, "hours.finalize", { hoursIds: [job.hours.id, other.hours.id], unsignedReason: "Manager belde" });
  assert.match(many.refused(), /één regel tegelijk/);

  const { action } = await askFor(t, "hours.finalize", { hoursIds: [job.hours.id], unsignedReason: "Manager belde" });
  assert.deepEqual([action!.card.title, action!.card.text], ["Uren goedkeuren zonder handtekening", "Manager belde"]);
  assert.match(action!.card.warning!, /niet getekend: ze staan op "Wacht op klant"/);
  await decide(action!.id, "approve");
  const row = await rowOf(job.hours.id);
  assert.deepEqual([row.status, row.unsignedReason], ["admin_approved", "Manager belde"]);
});

test("the amounts on the card hold the surcharge that the approval adds", async (t) => {
  await signIn({ role: "owner" });
  await db.insert(surchargeRules).values({
    code: "eve", label: "Avondtoeslag", kind: "time_window", startMinuteOfDay: 17 * 60, endMinuteOfDay: 23 * 60, clientPctBps: 5000, chefPctBps: 5000, enabled: true,
  });
  const job = await signed();
  const { action } = await askFor(t, "hours.finalize", { hoursIds: [job.hours.id] });
  assert.deepEqual([line(action!.card, "Loonkosten"), line(action!.card, "Omzet")], ["€ 238,00", "€ 382,50"]);
  await decide(action!.id, "cancel");
});

test("other times before the approval: old and new on the card, and the client signs again", async (t) => {
  const me = await signIn({ role: "owner" });
  const job = await signed();
  const { action } = await askFor(t, "hours.correct", { hoursId: job.hours.id, endsAt: "2026-10-12T17:30", reason: "Eerder klaar" });
  const { card } = action!;
  assert.deepEqual(
    ["Tijd", "Pauze", "Gewerkt", "Chef samen", "Klant samen"].map((label) => line(card, label)),
    ["10:00 – 18:00 wordt 10:00 – 17:30", undefined, "8 uur wordt 7 uur 30 min", "€ 224,00 wordt € 210,00", "€ 360,00 wordt € 337,50"],
  );
  assert.match(card.warning!, /tekent opnieuw/);
  assert.deepEqual(card.recipients, [`${job.client.companyName} <${job.client.email}>`]);
  await decide(action!.id, "approve");
  const row = await rowOf(job.hours.id);
  assert.deepEqual([row.status, row.workedMinutes, row.clientSignedAt], ["submitted", 450, null]);
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "shift_hours.admin_edited"));
  assert.deepEqual([log!.userId, (log!.after as { reason: string }).reason], [me.id, "Eerder klaar"]);
});

test("after the approval it is a correction, for the amounts that stood on the card", async (t) => {
  await signIn({ role: "owner" });
  const job = await makeWorkedJob({ status: "admin_approved" });
  const { action } = await askFor(t, "hours.correct", { hoursId: job.hours.id, endsAt: "2026-10-12T17:30", reason: "Eerder klaar" });
  assert.equal(line(action!.card, "Klant samen"), "€ 360,00 wordt € 337,50");
  assert.match(plain(action!.card.warning!), /Verschil voor de chef: € -14,00.*eerstvolgende factuur.*Vertel het zelf/);
  const done = await decide(action!.id, "approve");
  assert.match(outcomeOf(done), /Correctie vastgelegd/);
  const [made] = await db.select().from(shiftHourCorrections);
  assert.deepEqual([made!.deltaChefAmountCents, made!.deltaClientAmountCents, made!.reason], [-1400, -2250, "Eerder klaar"]);
  assert.equal(await statusOf(job.hours.id), "admin_approved");
});

test("a correction that makes no sense gets no card, in words", async (t) => {
  await signIn({ role: "owner" });
  const { hours } = await signed();
  const refused = async (input: object) => (await askFor(t, "hours.correct", { hoursId: hours.id, reason: "Eerder klaar", ...input })).refused();
  assert.match(await refused({}), /Er verandert niets/);
  assert.match(await refused({ endsAt: "2026-10-12T09:00" }), /ná het begin/);
  assert.match(await refused({ breakMinutes: 480 }), /blijft er geen werktijd over/);
  assert.match(await refused({ startsAt: "2026-10-14T10:00", endsAt: "2026-10-14T18:00" }), /andere dag/);
  assert.match(await refused({ notWorked: true }), /laat ze dan vervallen/);
  assert.match(await refused({ endsAt: "2026-10-12T17:30", reason: "ja" }), /min\. 3 tekens/);
  assert.equal(await statusOf(hours.id), "client_signed");
});

test("hours lapse after a second yes, and not when they are billed", async (t) => {
  await signIn({ role: "owner" });
  const job = await signed();
  const { action } = await askFor(t, "hours.void", { hoursId: job.hours.id, reason: "Niet gekomen" });
  assert.deepEqual([action!.card.risk, action!.card.recipients, action!.card.text], ["financial", [], "Niet gekomen"]);
  assert.ok(action!.sure);
  await decide(action!.id, "approve");
  assert.equal(await statusOf(job.hours.id), "void");
  assert.equal(mails.length, 0);
  assert.match((await askFor(t, "hours.void", { hoursId: job.hours.id, reason: "Niet gekomen" })).refused(), /al vervallen/);
});

test("a planner, who may not approve hours, has none of this", async (t) => {
  await signIn({ role: "planner" });
  const claude = assistantOn(t, [says("Dag.")], { AI_ACTS: "hours", AI_AUDIENCE: "owner,planner" });
  await send({ text: "Dag" });
  const names = (claude.requests[0]!.body.tools as { name: string }[]).map((tool) => tool.name);
  assert.deepEqual(names.filter((name) => ["hours__finalize", "hours__correct", "hours__void", "hours__approve"].includes(name)), []);
});
