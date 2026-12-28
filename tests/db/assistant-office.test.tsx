/** The agenda through the assistant and on its own page: one way of changing an item, and a way back. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { desc, eq } from "drizzle-orm";

import {
  completeAgendaEventAction,
  moveAgendaEventAction,
  reopenAgendaEventAction,
} from "@/app/(admin)/admin/business/agenda/_actions";
import AgendaPage from "@/app/(admin)/admin/business/agenda/page";
import { db } from "@/lib/db/client";
import { agendaEvents, auditLog } from "@/lib/db/schema";
import { createAgendaEvent, setChecklistItem } from "@/lib/domain/agenda-events";
import { addReminder } from "@/lib/domain/office-reminders";
import { dutchInputValue, parseDutchDateTime } from "@/lib/dutch-time";
import { subjectsIn } from "@/lib/ai/runtime/subjects";

import { calls, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { assistantOn, send, undo } from "./_assistant";
import { formOn } from "./_browser-form";
import { show } from "./_chef-portal";
import { actor, ask, refusal } from "./_tools";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
/** Tuesday 22 December 2026, ten in the morning. */
const onTuesday = (t: TestContext) => t.mock.timers.enable({ apis: ["Date"], now: dutch("2026-12-22", "10:00") });
const itemNow = async (id: string) => (await db.select().from(agendaEvents).where(eq(agendaEvents.id, id)))[0]!;
const logOf = async (id: string) =>
  (await db.select().from(auditLog).where(eq(auditLog.resourceId, id)).orderBy(desc(auditLog.createdAt))).map(({ action, userId }) => [action, userId]);

const intake = (createdBy: string, more: Partial<Parameters<typeof createAgendaEvent>[0]> = {}) =>
  createAgendaEvent({
    type: "intake_call",
    title: "Intake Sofie",
    startsAt: dutch("2026-12-24", "10:00"),
    endsAt: dutch("2026-12-24", "11:00"),
    checklist: ["Contract", "Uniform", "Uniform passen"].map((label) => ({ label, done: false })),
    createdBy,
    ...more,
  });

/** What the assistant did about one item, with the button to take it back. */
async function update(t: TestContext, id: string, input: object) {
  const claude = assistantOn(t, [calls("agenda__update", { id, ...input }), says("Klaar.")], { AI_ACTS: "office" });
  const reply = await send({ text: "Werk dit bij" });
  assert.deepEqual(reply.actions, [], "nothing leaves the building, so nobody has to say yes");
  return {
    heard: JSON.stringify(claude.requests[1]!.body.messages.at(-1)),
    back: async () => undo(reply.messages!.findLast((m) => m.undo)!.undo!.id),
  };
}

test("an appointment gets its kind, its end, a list and the colleague who does it", async (t) => {
  onTuesday(t);
  const ctx = await actor();
  const gina = await makeUser({ name: "Gina Vermeer", status: "active" });
  await makeUser({ name: "Gina Vertrokken", status: "disabled" });
  const { summary } = await ask(
    "agenda.remember",
    { title: "Intake Sofie", kind: "intake_call", date: "2026-12-24", time: "10:00", endTime: "11:30", checklist: ["Contract"], assignedTo: "gina" },
    ctx,
  );
  assert.match(summary, /Vastgelegd voor Gina Vermeer/);
  const [item] = await db.select().from(agendaEvents);
  assert.partialDeepStrictEqual(item, { type: "intake_call", assignedTo: gina.id, checklist: [{ label: "Contract", done: false }] });
  assert.deepEqual([dutchInputValue(item!.startsAt), dutchInputValue(item!.endsAt!)], ["2026-12-24T10:00", "2026-12-24T11:30"]);

  const add = (more: object) => refusal("agenda.remember", { title: "Intake Noor", date: "2026-12-24", time: "10:00", ...more }, ctx);
  assert.match(await add({ endTime: "09:00" }), /eindtijd na het begin/);
  assert.match(await add({ assignedTo: "Pietje" }), /niemand op kantoor met de naam/);
  await makeUser({ name: "Gina de Boer", status: "active" });
  assert.match(await add({ assignedTo: "Gina" }), /meer collega's met die naam: Gina de Boer, Gina Vermeer/);
  assert.equal((await db.select().from(agendaEvents)).length, 1);
});

test("the agenda of the days somebody asks for, with the own tasks of those days and what is late", async (t) => {
  onTuesday(t);
  const ctx = await actor();
  const { requestedByUserId: me } = ctx.actor;
  await intake(me);
  await createAgendaEvent({ type: "follow_up", title: "Hotel terugbellen", startsAt: dutch("2026-12-22", "15:00"), createdBy: me });
  for (const [body, day] of [["Printer bestellen", "2026-12-21"], ["Offerte nakijken", "2026-12-24"]] as const) {
    await addReminder({ userId: me, body, dueAt: dutch(day, "12:00"), wholeDay: true });
  }
  await addReminder({ userId: (await makeUser()).id, body: "Van een ander", dueAt: dutch("2026-12-22", "12:00"), wholeDay: true });

  type Day = { items: { title: string; day: string; until: string | null; checklist: { label: string }[] | null }[]; tasks: { body: string; day: string; late: boolean }[] };
  const today = (await ask<Day>("agenda.vandaag", {}, ctx)).data;
  assert.deepEqual(today.items.map(({ title, day }) => [title, day]), [["Hotel terugbellen", "vandaag"]]);
  assert.deepEqual(today.tasks.map(({ body, day, late }) => [body, day, late]), [["Printer bestellen", "gisteren", true]]);

  const thursday = (await ask<Day>("agenda.vandaag", { from: "2026-12-24" }, ctx)).data;
  assert.deepEqual(thursday.items.map(({ title, until, checklist }) => [title, until, checklist?.length]), [["Intake Sofie", "11:00", 3]]);
  assert.deepEqual(thursday.tasks.map(({ body }) => body), ["Offerte nakijken"]);
  assert.match(await refusal("agenda.vandaag", { from: "2026-12-24", until: "2026-12-23" }, ctx), /na de eerste liggen/);

  cookieJar.set("cs_impersonate_target", (await makeUser()).id);
  cookieJar.set("cs_impersonate_actor", me);
  assert.deepEqual((await ask<Day>("agenda.vandaag", {}, ctx)).data.tasks, [], "a list is private");
});

test("moving keeps the length, rings again and goes back with one click", async (t) => {
  onTuesday(t);
  const user = await signIn({ role: "owner" });
  const { id } = await intake(user.id);
  await db.update(agendaEvents).set({ remindedAt: new Date() }).where(eq(agendaEvents.id, id));

  const moved = await update(t, id, { action: "move", date: "2026-12-28", time: "14:00" });
  const now = await itemNow(id);
  assert.deepEqual([dutchInputValue(now.startsAt), dutchInputValue(now.endsAt!), now.remindedAt], ["2026-12-28T14:00", "2026-12-28T15:00", null]);
  assert.match(moved.heard, /verzet naar ma 28 dec/);
  assert.deepEqual((await logOf(id)).filter(([action]) => action === "agenda_event.moved"), [["agenda_event.moved", user.id]]);

  await moved.back();
  assert.equal(dutchInputValue((await itemNow(id)).startsAt), "2026-12-24T10:00");

  for (const [input, why] of [
    [{ action: "move" }, /Naar welke dag of tijd/],
    [{ action: "move", date: "2026-12-21" }, /is al voorbij/],
    [{ action: "move", date: "2026-12-24" }, /staat al op dat moment/],
    [{ action: "move", endTime: "09:00" }, /eindtijd na het begin/],
  ] as const) {
    assert.match((await update(t, id, input)).heard, why);
  }
  assert.equal(dutchInputValue((await itemNow(id)).startsAt), "2026-12-24T10:00");
});

test("done, called off, open again and handed over: each once, and each goes back", async (t) => {
  onTuesday(t);
  const user = await signIn({ role: "owner", user: { name: "Maarten" } });
  const gina = await makeUser({ name: "Gina", status: "active" });
  const { id } = await intake(user.id);

  const done = await update(t, id, { action: "done" });
  assert.equal((await itemNow(id)).status, "done");
  assert.match((await update(t, id, { action: "done" })).heard, /is al afgerond/);
  assert.match((await update(t, id, { action: "move", date: "2026-12-29" })).heard, /eerst weer open/);
  await done.back();
  assert.equal((await itemNow(id)).status, "open");

  const given = await update(t, id, { action: "assign", assignedTo: "Gina" });
  assert.equal((await itemNow(id)).assignedTo, gina.id);
  await given.back();
  assert.equal((await itemNow(id)).assignedTo, user.id);

  await update(t, id, { action: "cancel" });
  await update(t, id, { action: "reopen" });
  assert.equal((await itemNow(id)).status, "open");
  assert.match((await update(t, "geen-id", { action: "done" })).heard, /staat niet op de agenda/);
});

test("a point of the list is ticked by its words, and a change after it stands in the way of undo", async (t) => {
  onTuesday(t);
  const user = await signIn({ role: "owner" });
  const { id } = await intake(user.id);
  const ticked = async () => (await itemNow(id)).checklist!.flatMap(({ label, done }) => (done ? [label] : []));

  await update(t, id, { action: "check", item: "contract" });
  const uniform = await update(t, id, { action: "check", item: "Uniform" });
  assert.deepEqual(await ticked(), ["Contract", "Uniform"], "the whole word goes before a part of another one");
  assert.match((await update(t, id, { action: "check", item: "Tarief" })).heard, /Er staat: Contract, Uniform, Uniform passen/);
  assert.match((await update(t, id, { action: "check", item: "Contract" })).heard, /is al afgevinkt/);

  t.mock.timers.tick(1_000);
  await setChecklistItem({ id, index: 2, done: true, actorUserId: user.id });
  assert.match(JSON.stringify(await uniform.back()), /daarna veranderd/);
  assert.deepEqual(await ticked(), ["Contract", "Uniform", "Uniform passen"]);
});

test("what somebody said about an item can be erased with the chef and the client it is about", async () => {
  const user = await signIn({ role: "owner" });
  const [chef, client] = [await makeChef(), await makeClient()];
  const { id } = await intake(user.id, { linkedChefId: chef.id, linkedClientId: client.id });
  const found = (await subjectsIn(`agenda ${id}`)).map(({ kind, id: about }) => `${kind} ${about}`);
  assert.deepEqual(found.sort(), [`chef ${chef.id}`, `client ${client.id}`]);
});

test("the page moves and reopens too, and only for who may write in the planning", async () => {
  const user = await signIn({ role: "owner" });
  const start = new Date(Date.now() + 26 * 3_600_000);
  const { id } = await intake(user.id, { startsAt: start, endsAt: null });
  /** Fills in the form behind a button as it stands on the page now, and sends it. */
  const press = async (button: string, send: (form: FormData) => Promise<unknown>, fields: Record<string, string> = {}) => {
    const html = await show(await AgendaPage({ searchParams: Promise.resolve({ view: "maand" }) }));
    const form = formOn(html.match(/<form[\s\S]*?<\/form>/g)!.find((f) => f.includes(`>${button}</button>`))!);
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    return redirectOf(send(form));
  };
  const later = dutchInputValue(new Date(start.getTime() + 24 * 3_600_000));
  assert.match(await press("Verzetten", (form) => moveAgendaEventAction(null, form), { startsAt: later }), /done=agenda-verzet/);
  assert.equal(dutchInputValue((await itemNow(id)).startsAt), later);
  assert.match(await press("Markeer afgerond", completeAgendaEventAction), /done=agenda-afgerond/);
  assert.match(await press("Weer openzetten", reopenAgendaEventAction), /done=agenda-heropend/);
  assert.deepEqual((await logOf(id)).map(([action]) => action), ["agenda_event.reopened", "agenda_event.completed", "agenda_event.moved"]);
});

test("who only looks at the agenda gets no buttons, and a press is refused", async () => {
  const user = await signIn({ role: "watcher", grants: ["cockpit.read", "planning.read"] });
  const { id } = await intake(user.id, { startsAt: new Date(Date.now() + 26 * 3_600_000), endsAt: null });
  const html = await show(await AgendaPage({ searchParams: Promise.resolve({ view: "maand" }) }));
  assert.match(html, /Intake Sofie/);
  for (const button of ["Verzetten", "Markeer afgerond", "Annuleren", "Afspraak opslaan"]) assert.doesNotMatch(html, new RegExp(button));

  const form = new FormData();
  form.set("eventId", id);
  await assert.rejects(completeAgendaEventAction(form));
  assert.equal((await itemNow(id)).status, "open");
});
