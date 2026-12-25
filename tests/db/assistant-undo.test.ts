/**
 * The button "Ongedaan maken". Only what is still as the assistant left it goes back, once, for the
 * person who let it do that, and the model hears no more than that it happened.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import { DELETE as clearChat } from "@/app/api/ai/conversation/route";
import { UNDO_KINDS } from "@/lib/ai/runtime/undo";
import { db } from "@/lib/db/client";
import { agendaEvents, aiActions, aiThreads, auditLog, chefs, rolePermissions } from "@/lib/db/schema";
import { changeChef, type ChefSet } from "@/lib/domain/chef-edit";
import { env } from "@/lib/env";
import { CATALOG } from "@/lib/rbac/catalog";

import { calls, newConversation, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeUser, signIn } from "../_support/factories";
import { cookieJar, login } from "../_support/preload";
import { assistantOn, decide, open, openAiOn, send, undo } from "./_assistant";

useDatabase();

const OLD = "06 11 11 11 11";
const NEW = "06 22 22 22 22";
const person = () => (login.session as { user: { id: string } }).user.id;
const chefNow = async (id: string) => (await db.select({ phone: chefs.phone, city: chefs.city }).from(chefs).where(eq(chefs.id, id)))[0]!;
const logged = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const rowOf = async (id: string) => (await db.select().from(aiActions).where(eq(aiActions.id, id)))[0]!;

/** The owner lets the assistant change the phone number of a chef, and the town with it when `city` is given. */
async function changed(t: TestContext, { city, next = [] }: { city?: string; next?: Parameters<typeof assistantOn>[1] } = {}) {
  const chef = await makeChef({ fullName: "Chef Een", phone: OLD, city: "Oudewater" });
  const claude = assistantOn(t, [calls("chefs__update_contact", { chefId: chef.id, phone: NEW, ...(city && { city }) }), says("Aangepast."), ...next]);
  await signIn({ role: "owner" });
  const reply = await send({ text: "Het nummer klopt niet" });
  const note = reply.messages!.find((m) => m.undo)!;
  assert.deepEqual(note.undo!.said, null);
  return { chef, claude, reply, id: note.undo!.id };
}

/* ----- one click ------------------------------------------------------------- */

const suppliers = {
  Claude: (t: TestContext, call: [string, object], ...answers: string[]) => {
    const claude = assistantOn(t, [calls(call[0].replace(".", "__"), call[1] as Record<string, unknown>), ...answers.map((a) => says(a))]);
    return () => claude.requests.map(({ body }) => JSON.stringify(body));
  },
  OpenAI: (t: TestContext, call: [string, object], ...answers: string[]) => {
    const asked = openAiOn(t, [{ tools: [call] }, ...answers]);
    return () => asked.map((body) => JSON.stringify(body));
  },
};

for (const [supplier, plays] of Object.entries(suppliers)) {
  test(`with ${supplier}: the old values are back after one click, and the model hears only that`, async (t) => {
    const chef = await makeChef({ fullName: "Chef Een", phone: OLD, city: "Oudewater" });
    const sent = plays(t, ["chefs.update_contact", { chefId: chef.id, phone: NEW, city: "Haarlem" }], "Aangepast.", "Dat is teruggezet.", "Graag gedaan.");
    const owner = await signIn({ role: "owner" });
    const reply = await send({ text: "Het nummer klopt niet" });
    assert.deepEqual(await chefNow(chef.id), { phone: NEW, city: "Haarlem" });
    const { id } = reply.messages!.find((m) => m.undo)!.undo!;

    const after = await undo(id);
    assert.deepEqual([after.status, after.outcome], [200, "Ongedaan gemaakt: de woonplaats van Chef Een; het telefoonnummer van Chef Een."]);
    assert.deepEqual(await chefNow(chef.id), { phone: OLD, city: "Oudewater" });
    assert.match(after.messages!.find((m) => m.undo)!.undo!.said!, /^Ongedaan gemaakt om \d\d:\d\d\.$/);

    const [line, ...more] = await logged("ai.tool_undone");
    assert.deepEqual([more.length, line!.userId, line!.resourceId], [0, owner.id, id]);
    assert.deepEqual((line!.after as { ids: string[]; tool: string }).ids, [chef.id]);
    assert.ok(![OLD, NEW, "Oudewater"].some((value) => JSON.stringify(line).includes(value)), "no values in the log");
    assert.equal((await rowOf(id)).undo, null, "the old values are gone");

    await send({ text: "Klopt het nu?" });
    await send({ text: "Mooi" });
    const requests = sent();
    assert.equal(requests.length, 4);
    const told = "Sinds je vorige antwoord is ongedaan gemaakt: de woonplaats van Chef Een; het telefoonnummer van Chef Een.";
    assert.deepEqual(requests.map((body) => body.split(told).length - 1), [0, 0, 1, 1], "said once, with the next question");
    assert.ok(requests[1]!.includes("met de knop Ongedaan maken"), "the model can say where the button is");
    for (const body of requests) assert.ok(!body.includes(OLD) && !body.includes("Oudewater") && !body.includes("chef_fields"), "an old value went to the model");
  });
}

test("an item on the agenda goes off again, and one that was changed since then stays", async (t) => {
  const promise = (title: string) => calls("agenda__remember", { title, date: "2027-03-01", time: "10:00" });
  assistantOn(t, [[promise("Hotel bellen"), promise("Chef bellen")], says("Staat erin.")]);
  await signIn({ role: "owner" });
  const { messages } = await send({ text: "Zet er twee dingen in" });
  const [first, second] = messages!.flatMap((m) => m.undo ?? []);
  await db.update(agendaEvents).set({ notes: "Neem het contract mee", updatedAt: new Date() }).where(eq(agendaEvents.title, "Chef bellen"));

  assert.equal((await undo(first!.id)).outcome, 'Ongedaan gemaakt: het agendapunt "Hotel bellen".');
  const stays = await undo(second!.id);
  assert.deepEqual([stays.status, stays.error], [409, 'Er is niets teruggezet. Niet teruggezet: het agendapunt "Chef bellen" is daarna veranderd.']);
  const items = await db.select({ title: agendaEvents.title, status: agendaEvents.status }).from(agendaEvents).orderBy(agendaEvents.title);
  assert.deepEqual(items, [{ title: "Chef bellen", status: "open" }, { title: "Hotel bellen", status: "cancelled" }]);
});

/* ----- once, and only what is still the same --------------------------------- */

test("two clicks at the same moment undo once, and a later one only says how it stands", async (t) => {
  const { chef, id } = await changed(t);
  const both = await Promise.all([undo(id), undo(id)]);
  assert.ok(both.some(({ status }) => status === 200));
  assert.equal((await logged("ai.tool_undone")).length, 1);
  assert.deepEqual([(await logged("chefs.contact_updated")).length, (await logged("chefs.update")).length], [1, 1], "there and back");

  // Somebody puts the new number in again. A third click leaves that alone.
  await db.update(chefs).set({ phone: NEW }).where(eq(chefs.id, chef.id));
  const third = await undo(id);
  assert.equal(third.status, 200);
  assert.match(third.outcome!, /^Ongedaan gemaakt om /);
  assert.equal((await chefNow(chef.id)).phone, NEW);
});

test("what somebody changed after it stays, the rest goes back, and the chat says which", async (t) => {
  const { chef, id } = await changed(t, { city: "Haarlem" });
  await db.update(chefs).set({ phone: "06 33 33 33 33" }).where(eq(chefs.id, chef.id));
  const after = await undo(id);
  const kept = "Niet teruggezet: het telefoonnummer van Chef Een is daarna veranderd.";
  assert.equal(after.outcome, `Ongedaan gemaakt: de woonplaats van Chef Een. ${kept}`);
  assert.ok(after.messages!.find((m) => m.undo)!.undo!.said!.endsWith(kept));
  assert.deepEqual(await chefNow(chef.id), { phone: "06 33 33 33 33", city: "Oudewater" });
});

test("when nothing could go back the button stays, and works once it is as the assistant left it", async (t) => {
  const { chef, id } = await changed(t);
  await db.update(chefs).set({ phone: null }).where(eq(chefs.id, chef.id));
  const refused = await undo(id);
  assert.deepEqual([refused.status, refused.error], [409, "Er is niets teruggezet. Niet teruggezet: het telefoonnummer van Chef Een is daarna veranderd."]);
  assert.equal((await logged("ai.tool_undone")).length, 0);
  assert.equal((await open()).messages!.find((m) => m.undo)!.undo!.said, null);

  await db.update(chefs).set({ phone: NEW }).where(eq(chefs.id, chef.id));
  assert.equal((await undo(id)).status, 200);
  assert.equal((await chefNow(chef.id)).phone, OLD);
});

test("a change that comes in between the look and the putting back stays as well", async (t) => {
  const { chef, id } = await changed(t);
  const { still } = UNDO_KINDS.chef_fields!;
  t.mock.method(UNDO_KINDS.chef_fields!, "still", async (...of: Parameters<typeof still>) => {
    const same = await still(...of);
    await db.update(chefs).set({ phone: "06 44 44 44 44" }).where(eq(chefs.id, chef.id));
    return same;
  });
  assert.equal((await undo(id)).status, 409);
  assert.equal((await chefNow(chef.id)).phone, "06 44 44 44 44");
});

test("a chef who is gone is not brought back", async (t) => {
  const { chef, id } = await changed(t);
  await db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, chef.id));
  assert.equal((await undo(id)).status, 409);
  assert.equal((await chefNow(chef.id)).phone, NEW);
});

test("a fault says that somebody has to look, without the words of the fault", async (t) => {
  t.mock.method(console, "error", () => {});
  const { chef, id } = await changed(t);
  const { mock } = t.mock.method(UNDO_KINDS.chef_fields!, "back", async () => {
    throw new Error("connection 5432 refused");
  });
  const failed = await undo(id);
  assert.equal(failed.status, 409);
  assert.equal(failed.error, "Niet zeker: bij het telefoonnummer van Chef Een ging iets mis. Kijk na hoe het nu staat.");
  const [line] = await logged("ai.tool_undone");
  assert.deepEqual((({ ids, back, kept }) => [ids, back, kept])(line!.after as { ids: string[]; back: number; kept: number }), [[chef.id], 0, 1]);

  mock.restore();
  assert.equal((await undo(id)).status, 200);
  assert.equal((await chefNow(chef.id)).phone, OLD);
});

test("when it broke off halfway it can be tried again after a while, and not before", async (t) => {
  const { chef, id } = await changed(t);
  await db.update(aiActions).set({ undoneAt: new Date() }).where(eq(aiActions.id, id));
  assert.deepEqual([(await undo(id)).status, (await chefNow(chef.id)).phone], [409, NEW]);
  await db.update(aiActions).set({ undoneAt: sql`now() - interval '7 minutes'` }).where(eq(aiActions.id, id));
  assert.deepEqual([(await undo(id)).status, (await chefNow(chef.id)).phone], [200, OLD]);
});

/* ----- who, and until when --------------------------------------------------- */

test("somebody who lost the right since then is refused, and nothing changes", async (t) => {
  const { chef, id } = await changed(t);
  const rights = await db.delete(rolePermissions).returning();
  const refused = await undo(id);
  assert.deepEqual([refused.status, refused.error], [403, "Je hebt geen toestemming (meer) om dit te wijzigen. Er is niets teruggezet."]);
  assert.equal((await chefNow(chef.id)).phone, NEW);
  await db.insert(rolePermissions).values(rights);
  assert.equal((await undo(id)).status, 200);
});

test("only the person who let it be done can undo it, and only something that was done", async (t) => {
  const { chef, id } = await changed(t);
  const mine = login.session;
  await signIn({ role: "planner", grants: [] });
  assert.deepEqual([(await undo(id)).status, (await undo(crypto.randomUUID())).status, (await undo("1")).status], [404, 404, 404]);
  login.session = null as never;
  assert.equal((await undo(id)).status, 401);
  login.session = mine;
  assert.equal((await chefNow(chef.id)).phone, NEW);
  assert.equal((await undo(id)).status, 200);
});

test("nothing goes back while viewing as somebody else, and there is no button then", async (t) => {
  const { chef, id } = await changed(t);
  cookieJar.set("cs_impersonate_target", (await makeUser()).id);
  cookieJar.set("cs_impersonate_actor", person());
  assert.ok(!(await open()).messages!.some((m) => m.undo));
  const refused = await undo(id);
  assert.deepEqual([refused.status, refused.error], [403, "Er is niets uitgevoerd. Je bekijkt het systeem als iemand anders. Stop daarmee om iets uit te voeren."]);
  assert.equal((await chefNow(chef.id)).phone, NEW);
  cookieJar.clear();
  assert.equal((await undo(id)).status, 200);
});

test("it can be undone for thirty days", async (t) => {
  const { chef, id } = await changed(t);
  const { undoUntil, finishedAt } = await rowOf(id);
  assert.equal(Math.round((undoUntil!.getTime() - finishedAt!.getTime()) / 86_400_000), 30);
  await db.update(aiActions).set({ undoUntil: sql`now() - interval '1 second'` }).where(eq(aiActions.id, id));
  assert.ok(!(await open()).messages!.some((m) => m.undo));
  const late = await undo(id);
  assert.deepEqual([late.status, late.error], [409, "Dit kan niet (meer) ongedaan worden gemaakt."]);
  assert.equal((await chefNow(chef.id)).phone, NEW);
});

test("also with the assistant switched off", async (t) => {
  const { chef, id } = await changed(t);
  env.AI_ENABLED = "false";
  assert.equal((await undo(id)).status, 200);
  assert.equal((await chefNow(chef.id)).phone, OLD);
});

/* ----- the chat around it ---------------------------------------------------- */

test("clearing the chat takes the old values away, and the button with it", async (t) => {
  const { chef, id } = await changed(t);
  assert.ok(JSON.stringify(await rowOf(id)).includes(OLD));
  await clearChat();
  assert.ok(!JSON.stringify(await rowOf(id)).includes(OLD));
  assert.equal((await undo(id)).status, 404);
  assert.equal((await chefNow(chef.id)).phone, NEW);
});

test("a new chat still has the button for what was done in the one before it, and hears of it", async (t) => {
  const { chef, claude, id } = await changed(t, { next: [newConversation, says("Dag."), says("Het oude nummer staat er weer.")] });
  await db.update(aiThreads).set({ lastUsedAt: sql`now() - interval '13 hours'` });
  const { before, messages } = await send({ text: "Goedemorgen" });
  assert.ok(!messages!.some((m) => m.undo));
  assert.deepEqual(before!.map(({ undo: button }) => button), [{ id, said: null }]);
  assert.match(before![0]!.text, /: Chef Een bijgewerkt \(telefoon\)\.$/);

  const after = await undo(id);
  assert.deepEqual([after.status, after.before], [200, []]);
  assert.equal((await chefNow(chef.id)).phone, OLD);
  await send({ text: "Klopt het nu?" });
  assert.match(JSON.stringify(claude.requests.at(-1)!.body.messages), /Sinds je vorige antwoord is ongedaan gemaakt: het telefoonnummer van Chef Een\./);
});

test("a change that first waited for a yes can be undone too, and the card says so", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een", phone: OLD });
  assistantOn(t, [
    calls("inbound__list"),
    calls("chefs__update_contact", { chefId: chef.id, phone: NEW }),
    says("Aangepast."),
  ]);
  await signIn({ role: "owner" });
  const [action] = (await send({ text: "Kijk in de mail en pas het nummer aan" })).actions!;
  assert.equal(action!.after, "Je kunt dit 30 dagen ongedaan maken.");
  assert.equal(action!.undo, null, "nothing was done yet");
  assert.equal((await undo(action!.id)).status, 409);
  const done = await decide(action!.id, "approve");
  assert.deepEqual(done.messages!.flatMap((m) => m.undo ?? []), [{ id: action!.id, said: null }]);
  assert.equal((await undo(action!.id)).status, 200);
  assert.equal((await chefNow(chef.id)).phone, OLD);
});

/* ----- the pieces ------------------------------------------------------------ */

test("every way back asks for a right that exists", () => {
  const known = new Set(CATALOG.map(({ key }) => key));
  assert.ok(Object.keys(UNDO_KINDS).length >= 2);
  for (const [kind, { right }] of Object.entries(UNDO_KINDS)) {
    if (right) assert.ok(known.has(`${right.resource}.${right.action}`), kind);
  }
});

test("a correction of a chef only goes over what was there when somebody looked", async () => {
  const chef = await makeChef({ fullName: "Chef Een", phone: OLD, city: "Oudewater" });
  const editorUserId = (await makeUser()).id;
  const change = (set: ChefSet, onlyIf?: ChefSet) => changeChef({ chefId: chef.id, editorUserId, set, onlyIf });
  assert.equal((await change({ phone: NEW }, { phone: "06 00 00 00 00" })).ok, false);
  assert.equal((await chefNow(chef.id)).phone, OLD);
  const done = await change({ phone: NEW, city: "Oudewater" });
  assert.deepEqual(done, { ok: true, id: chef.id, name: "Chef Een", changed: ["phone"], was: { phone: OLD }, now: { phone: NEW } });
  assert.deepEqual((await change({ phone: null })).ok && (await chefNow(chef.id)).phone, null);
  // A chef always has a name.
  assert.equal((await change({ fullName: "" })).ok, false);
});

test("of two corrections of a chef at the same moment the second one does not go over the first", async () => {
  const chef = await makeChef({ phone: OLD });
  const editorUserId = (await makeUser()).id;
  const both = await Promise.all([NEW, "06 33 33 33 33"].map((phone) => changeChef({ chefId: chef.id, editorUserId, set: { phone } })));
  assert.deepEqual(both.map(({ ok }) => ok), [true, false]);
  assert.equal((await chefNow(chef.id)).phone, NEW);
});

/* ----- from another place than where it was done ------------------------------ */

test("what was done in an earlier chat has no button either while viewing as somebody else", async (t) => {
  await changed(t, { next: [newConversation, says("Dag.")] });
  await db.update(aiThreads).set({ lastUsedAt: sql`now() - interval '13 hours'` });
  await send({ text: "Goedemorgen" });
  assert.equal((await open()).before!.length, 1);
  cookieJar.set("cs_impersonate_target", (await makeUser()).id);
  cookieJar.set("cs_impersonate_actor", person());
  assert.deepEqual((await open()).before, []);
});

test("an undo belongs to the job in which it was done", async (t) => {
  const { chef, id } = await changed(t);
  env.AI_AUDIENCE = "owner,planner";
  const { user } = login.session as { user: { roles: string[] } };
  user.roles = ["planner"];
  assert.equal((await undo(id)).status, 404);
  assert.equal((await chefNow(chef.id)).phone, NEW);
  user.roles = ["owner"];
  assert.equal((await undo(id)).status, 200);
});
