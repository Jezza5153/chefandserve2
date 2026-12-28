/** The assistant may only ask for an id that one of its own lookups has just given. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import type { ZodTypeAny } from "zod";

import type { ToolContext } from "@/lib/ai/types";
import { db } from "@/lib/db/client";
import {
  agendaEvents,
  chefDocuments,
  chefExpenseClaims,
  chefInvoices,
  chefs,
  chefSubmissions,
  chefVacationRequests,
  clientContacts,
  clients,
  clientMetricsDaily,
  clientShiftChangeRequests,
  clientSubmissions,
  escalations,
  inboundMessages,
  inboxAccess,
  inboxes,
  invoices,
  privacyRequests,
  profileChangeRequests,
  ratings,
  shiftHours,
} from "@/lib/db/schema";
import { amsterdamDayKey } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift } from "../_support/factories";
import { mails } from "../_support/preload";
import { actor, ask, refusal, tools } from "./_tools";

useDatabase();

/** The data of an answer, as the model reads it. */
const use = async <T = Record<string, unknown>>(name: string, input: object, ctx: ToolContext) => (await ask<T>(name, input, ctx)).data;

/** One of everything that has an id. */
async function makeWorld(ctx: ToolContext) {
  const { client, chef, shift, placement } = await makeJob();
  const ids = { placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id };
  const hours = await makeHours({ ...ids, status: "client_signed" });
  const [clientRequest] = await db
    .insert(clientShiftChangeRequests)
    .values({ shiftId: shift.id, clientId: client.id, kind: "cancel", reason: "Verbouwing" })
    .returning();
  const [chefRequest] = await db
    .insert(profileChangeRequests)
    .values({ chefId: chef.id, field: "fullName", currentValue: "A", proposedValue: "B" })
    .returning();
  const [inbox] = await db.insert(inboxes).values({ address: "planning@test.invalid", label: "Planning" }).returning();
  const [mail] = await db.insert(inboundMessages).values({ fromEmail: "iemand@test.invalid", toEmail: "planning@test.invalid" }).returning();
  await db.insert(inboxAccess).values({ inboxId: inbox!.id, userId: ctx.actor.requestedByUserId });
  const [application] = await db
    .insert(chefSubmissions)
    .values({ externalId: "c1", rawPayload: {}, fullName: "Nieuwe Chef", email: "nieuw@test.invalid" })
    .returning();
  await use("reminders.create", { body: "Offerte nakijken" }, ctx);
  await use("memory.remember", { text: "Hotel X wil altijd twee koks" }, ctx);
  return {
    "chefs.find": chef.id,
    "clients.find": client.id,
    "shifts.find": shift.id,
    "onze.diensten": shift.id,
    "hours.list_awaiting_approval": hours.id,
    "shifts.detail": { placementId: placement.id, hoursId: hours.id },
    "clients.shift_requests": clientRequest!.id,
    "chefs.list_profile_changes": chefRequest!.id,
    "inboxes.list": inbox!.id,
    "inbound.list": mail!.id,
    "intake.list": application!.id,
    "reminders.list": /"id":"[^"]+"/,
    "memory.list": /"id":"[^"]+"/,
  } as Record<string, string | RegExp | Record<string, string>>;
}

test("every id a tool asks for is given by the lookup it names", async () => {
  const ctx = await actor();
  const world = await makeWorld(ctx);
  const shiftId = world["shifts.find"] as string;
  ctx.actor.subject = { kind: "client", entityId: world["clients.find"] as string };

  const answers = new Map<string, string>();
  for (const lookup of Object.keys(world)) {
    answers.set(lookup, JSON.stringify(await use(lookup, lookup === "shifts.detail" ? { shiftId } : {}, ctx)));
  }

  let checked = 0;
  for (const tool of tools.values()) {
    for (const [field, zod] of Object.entries((tool.input as unknown as { shape: Record<string, ZodTypeAny> }).shape)) {
      if (!/Id$|^id$/.test(field)) continue;
      const path = `${tool.name}.${field}`;
      const named = [...(zod.description ?? "").matchAll(/\b[a-z_]+\.[a-z_]+\b/g)].map(([n]) => n);
      assert.ok(named.length > 0, `${path} does not say where the id comes from`);
      for (const lookup of named) {
        const wanted = world[lookup];
        assert.ok(wanted, `${path} names ${lookup}, which gives no id here`);
        const id = typeof wanted === "string" || wanted instanceof RegExp ? wanted : wanted[field];
        assert.ok(id, `${lookup} gives no ${field} (${path})`);
        const answer = answers.get(lookup)!;
        assert.ok(id instanceof RegExp ? id.test(answer) : answer.includes(id), `${lookup} leaves out the ${field} of ${path}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 40, `only ${checked} ids checked`);
});

test("a new application can be found and turned into a profile", async () => {
  const ctx = await actor();
  await db
    .insert(chefSubmissions)
    .values({ externalId: "c1", rawPayload: {}, fullName: "Nieuwe Chef", email: "nieuw@test.invalid" });
  await db
    .insert(clientSubmissions)
    .values({ externalId: "k1", rawPayload: {}, companyName: "Nieuw Hotel", email: "hotel@test.invalid" });

  type Open = { submissionId: string; kind: "chef" | "client"; naam?: string; bedrijf?: string };
  type Intake = { chefs: Open[]; klanten: Open[] };
  const { chefs: people, klanten } = await use<Intake>("intake.list", {}, ctx);
  assert.deepEqual([...people, ...klanten].map((o) => [o.kind, o.naam ?? o.bedrijf]), [["chef", "Nieuwe Chef"], ["client", "Nieuw Hotel"]]);
  for (const { submissionId, kind } of [...people, ...klanten]) await use("intake.convert", { submissionId, kind }, ctx);

  assert.deepEqual((await db.select().from(chefs)).map((c) => c.fullName), ["Nieuwe Chef"]);
  assert.deepEqual((await db.select().from(clients)).map((c) => c.companyName), ["Nieuw Hotel"]);
  const left = await use<Intake>("intake.list", {}, ctx);
  assert.deepEqual([left.chefs, left.klanten], [[], []]);
});

test("two applications with the same name can be told apart", async () => {
  const ctx = await actor();
  const values = { rawPayload: {}, fullName: "Nieuwe Chef", email: "nieuw@test.invalid" };
  const [old] = await db
    .insert(chefSubmissions)
    .values({ ...values, externalId: "c1", createdAt: new Date("2026-12-01T10:00:00Z") })
    .returning();
  await db.insert(chefSubmissions).values({ ...values, externalId: "c2", createdAt: new Date("2026-12-14T10:00:00Z") });

  type Open = { submissionId: string; aangevraagd: string };
  const { chefs: people } = await use<{ chefs: Open[] }>("intake.list", {}, ctx);
  assert.deepEqual(people.map((o) => o.aangevraagd), ["maandag 14 december", "dinsdag 1 december"]);
  assert.equal(people[1]!.submissionId, old!.id);
});

test("a client opens its own shift from its own list, and never sees another's", async () => {
  const mine = await makeJob();
  const other = await makeJob();
  const clientId = mine.client.id;
  await makePlacement({ shiftId: mine.shift.id, chefId: other.chef.id, status: "accepted" });
  const inThreeWeeks = new Date(Date.now() + 21 * 24 * 3600_000);
  const waiting = await makeShift({ clientId, startsAt: inThreeWeeks });
  await makePlacement({ shiftId: waiting.id, chefId: other.chef.id, status: "proposed" });
  await makeShift({ clientId, startsAt: inThreeWeeks, status: "cancelled" });
  const ctx = await actor({ kind: "client", entityId: clientId });

  const { diensten } = await use<{ diensten: { shiftId: string; chefs: string[] }[] }>("onze.diensten", {}, ctx);
  assert.deepEqual(diensten.map((d) => [d.shiftId, d.chefs]), [
    [mine.shift.id, [mine.chef.fullName, other.chef.fullName].sort()],
    [waiting.id, []],
  ]);
  const later = await use<{ bezetting: string }>("onze.dienst_detail", { shiftId: waiting.id }, ctx);
  assert.equal(later.bezetting, "0/1");
  const detail = await use<{ team: { chef: string }[] }>("onze.dienst_detail", { shiftId: diensten[0]!.shiftId }, ctx);
  assert.equal(detail.team[0]!.chef, mine.chef.fullName);

  await refusal("onze.dienst_detail", { shiftId: other.shift.id }, ctx);
});

test("from a shift the assistant can remind the one who still has to sign", async () => {
  const { client, chef, shift, placement } = await makeJob();
  const hours = await makeHours({
    placementId: placement.id,
    shiftId: shift.id,
    chefId: chef.id,
    clientId: client.id,
    status: "submitted",
  });
  const ctx = await actor();

  type Detail = { clientId: string; team: { chefId: string; placementId: string; hoursId: string | null; chef: string }[] };
  const detail = await use<Detail>("shifts.detail", { shiftId: shift.id }, ctx);
  assert.equal(detail.clientId, client.id);
  const [member] = detail.team;
  assert.deepEqual(
    [member!.chef, member!.chefId, member!.placementId, member!.hoursId],
    [chef.fullName, chef.id, placement.id, hours.id],
  );

  await use("hours.send_reminder", { hoursId: member!.hoursId! }, ctx);
  assert.deepEqual(mails.map((m) => m.to).flat(), [client.email]);
});

test("an open emergency leads to the chefs who can take over", async () => {
  const { client } = await makeJob();
  const shift = await makeShift({ clientId: client.id });
  await db.insert(escalations).values({ shiftId: shift.id, kind: "unassigned_soon", reason: "Nog niemand" });
  const ctx = await actor();

  const { escalations: open } = await use<{ escalations: { shiftId: string; clientId: string }[] }>("escalations.list", {}, ctx);
  assert.deepEqual([open[0]!.shiftId, open[0]!.clientId], [shift.id, client.id]);
  await use("shifts.suggest_chefs", { shiftId: open[0]!.shiftId }, ctx);
});

test("an open invoice and a shift that ran over carry the ids behind them", async () => {
  const { client, chef, shift, placement } = await makeJob();
  const hours = await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id });
  await db.update(shiftHours).set({ workedMinutes: 600, submittedAt: new Date() }).where(eq(shiftHours.id, hours.id));
  const day = new Date("2026-10-12T00:00:00Z");
  const [invoice] = await db
    .insert(invoices)
    .values({
      number: "2026-0001",
      clientId: client.id,
      status: "sent",
      sentAt: day,
      billToName: client.companyName,
      totalCents: 12_100,
      periodStart: day,
      periodEnd: day,
      issueDate: day,
      dueDate: day,
    })
    .returning();
  const ctx = await actor();

  const open = await use<{ invoices: { invoiceId: string; clientId: string }[] }>("invoicing.open", {}, ctx);
  assert.deepEqual(open.invoices.map((i) => [i.invoiceId, i.clientId]), [[invoice!.id, client.id]]);
  type Ran = { shiftId: string; placementId: string; chefId: string; clientId: string };
  const ran = await use<{ items: Ran[] }>("reports.planned_vs_actual", {}, ctx);
  assert.deepEqual(ran.items.map((i) => [i.shiftId, i.placementId, i.chefId, i.clientId]), [[shift.id, placement.id, chef.id, client.id]]);
});

test("a shift that stays open and a low rating carry the id of the client", async () => {
  const { client, chef, placement } = await makeJob({ placement: { status: "completed" } });
  await db.insert(ratings).values({ placementId: placement.id, chefId: chef.id, clientId: client.id, stars: 1 });
  const day = 86_400_000;
  const open = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + 3 * day), createdAt: new Date(Date.now() - 3 * day) });
  type Found = { staleOpenShifts: { shiftId: string; clientId: string }[]; lowRatings: { chefId: string; clientId: string }[] };
  const found = await use<Found>("watchdog.findings", {}, await actor());
  assert.deepEqual(found.staleOpenShifts.map((s) => [s.shiftId, s.clientId]), [[open.id, client.id]]);
  assert.deepEqual(found.lowRatings.map((r) => [r.chefId, r.clientId]), [[chef.id, client.id]]);
});

test("a list that names a chef, client, shift or request gives its id too", async () => {
  const day = 86_400_000;
  const ago = (days: number) => new Date(Date.now() - days * day);
  // Two shifts of months ago: one not billed yet, and one the client still has to sign for.
  const { client, chef, shift, placement } = await makeJob({ shift: { startsAt: ago(60), status: "completed" }, placement: { status: "completed" } });
  const ids = { clientId: client.id, chefId: chef.id };
  const row = { ...ids, shiftId: shift.id, placementId: placement.id };
  const hours = await makeHours({ ...row, adminApprovedAt: ago(20) });
  await db
    .insert(clientMetricsDaily)
    .values({ clientId: client.id, snapshotDate: amsterdamDayKey(ago(20)), spendCents: 100, chefPayCents: 150, marginCents: -50 });
  const last = await makeShift({ clientId: client.id, startsAt: ago(50), status: "completed" });
  const lastPlacement = await makePlacement({ shiftId: last.id, chefId: chef.id, status: "completed" });
  await makeHours({ ...ids, shiftId: last.id, placementId: lastPlacement.id, status: "submitted", submittedAt: ago(9) });
  // Tomorrow: a shift with a free place, a request for it, and a chef whose certificate runs out.
  const next = await makeShift({ clientId: client.id, startsAt: ago(-1), headcount: 2 });
  const other = await makeChef();
  await makePlacement({ shiftId: next.id, chefId: other.id, status: "confirmed" });
  await db.insert(chefDocuments).values({ chefId: other.id, type: "certificate", filename: "haccp.pdf", r2Key: "chefs/haccp.pdf", expiresAt: ago(-10) });
  await db.insert(clientContacts).values({ clientId: client.id, role: "planning", name: "Plan Test", email: "plan@test.invalid" });
  await db.insert(clientShiftChangeRequests).values({ shiftId: next.id, clientId: client.id, kind: "change", reason: "Later" });
  const [privacy] = await db.insert(privacyRequests).values({ type: "access", requesterEmail: "vraag@test.invalid", dueDate: ago(-30) }).returning();
  await db.insert(agendaEvents).values({ type: "follow_up", title: "Bellen", startsAt: new Date(), linkedChefId: chef.id, linkedClientId: client.id });
  const ctx = await actor();

  const lists: [tool: string, input: object, wanted: Record<string, string>][] = [
    ["shifts.find", {}, { shiftId: next.id, clientId: client.id }],
    ["clients.shift_requests", {}, { shiftId: next.id, clientId: client.id }],
    ["agenda.vandaag", {}, ids],
    ["documents.expiring", {}, { chefId: other.id }],
    ["documents.to_review", {}, { chefId: other.id }],
    ["clients.contacts", {}, { clientId: client.id }],
    ["privacy.list_requests", {}, { requestId: privacy!.id }],
    ["clients.loss_making", {}, { clientId: client.id }],
    ["clients.signoff_backlog", {}, { clientId: client.id }],
    ["invoicing.unbilled", {}, { clientId: client.id }],
    ["chefs.at_risk", {}, { chefId: chef.id }],
    ["shifts.margin", { shiftId: next.id }, { clientId: client.id }],
    ["hours.detail", { hoursId: hours.id }, { ...ids, shiftId: shift.id }],
    ["risks.scan", {}, { shiftId: next.id, clientId: client.id, chefId: other.id }],
  ];
  for (const [tool, input, wanted] of lists) {
    const answer = JSON.stringify(await use(tool, input, ctx));
    for (const [field, id] of Object.entries(wanted)) assert.ok(answer.includes(id), `${tool} gives no ${field}: ${answer}`);
  }
});

test("the work of today leads on to the client, the chef and the shift", async () => {
  const hour = 3_600_000;
  const { client, chef, shift, placement } = await makeJob({
    shift: { startsAt: new Date(Date.now() + 20 * hour), headcount: 3 },
    placement: { status: "accepted" },
  });
  const asked = await makeChef();
  const proposal = await makePlacement({ shiftId: shift.id, chefId: asked.id, status: "proposed" });
  await db.insert(clientShiftChangeRequests).values({ shiftId: shift.id, clientId: client.id, kind: "change", reason: "Later" });
  const ctx = await actor();

  type Row = { shiftId: string; clientId: string; chefId?: string; placementId?: string };
  const here = { shiftId: shift.id, clientId: client.id };
  const only = ({ shiftId, clientId, chefId, placementId }: Row) =>
    JSON.parse(JSON.stringify({ shiftId, clientId, chefId, placementId })) as object;
  type Cockpit = Record<"open48h" | "toConfirm" | "awaitingChef" | "pendingChangeRequests", Row[]> & { topMatches: { shift: Row }[] };
  const cockpit = await use<Cockpit>("planner.cockpit", {}, ctx);
  assert.deepEqual(cockpit.open48h.map(only), [here]);
  assert.deepEqual(cockpit.topMatches.map((m) => only(m.shift)), [here]);
  assert.deepEqual(cockpit.toConfirm.map(only), [{ ...here, chefId: chef.id, placementId: placement.id }]);
  assert.deepEqual(cockpit.awaitingChef.map(only), [{ ...here, chefId: asked.id, placementId: proposal.id }]);
  assert.deepEqual(cockpit.pendingChangeRequests.map(only), [here]);
});

test("the figures of a chef name his clients with their id, and the other way round", async () => {
  const { client, chef, shift, placement } = await makeJob({ shift: { status: "completed" }, placement: { status: "completed" } });
  const ids = { shiftId: shift.id, chefId: chef.id, clientId: client.id };
  await makeHours({ ...ids, placementId: placement.id });
  await db.insert(ratings).values({ ...ids, placementId: placement.id, stars: 5 });
  const again = await makeShift({ clientId: client.id, status: "completed" });
  await makePlacement({ shiftId: again.id, chefId: chef.id, status: "completed" });
  const ctx = await actor();

  type Named = { clientId?: string; chefId?: string }[];
  const work = await use<{ topClients: Named }>("chefs.work_summary", { chefId: chef.id }, ctx);
  const said = await use<{ recent: Named }>("chefs.feedback", { chefId: chef.id }, ctx);
  const earned = await use<{ earningsPerClient: Named }>("chefs.intel_snapshot", { chefId: chef.id }, ctx);
  for (const list of [work.topClients, said.recent, earned.earningsPerClient]) assert.deepEqual(list.map((c) => c.clientId), [client.id]);
  const here = await use<{ topChefs: Named }>("clients.history", { clientId: client.id }, ctx);
  const regulars = await use<{ repeatChefs: Named }>("clients.intel_snapshot", { clientId: client.id }, ctx);
  for (const list of [here.topChefs, regulars.repeatChefs]) assert.deepEqual(list.map((c) => c.chefId), [chef.id]);

  // Two clients with one name are one line in the figures, so there is no id to give.
  const namesake = await makeClient({ companyName: client.companyName });
  const there = await makeShift({ clientId: namesake.id, status: "completed" });
  await makePlacement({ shiftId: there.id, chefId: chef.id, status: "completed" });
  const both = await use<{ topClients: Named }>("chefs.work_summary", { chefId: chef.id }, ctx);
  assert.deepEqual(both.topClients.map((c) => c.clientId), [null]);
});

test("money that waits for a chef leads to that chef", async () => {
  const chef = await makeChef();
  await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 100, status: "submitted" });
  await db.insert(chefVacationRequests).values({ chefId: chef.id, kind: "payout", status: "pending" });
  await db.insert(chefExpenseClaims).values({ chefId: chef.id, category: "parkeren", amountCents: 100, status: "pending" });
  type Waits = Record<"chefInvoices" | "vacation" | "expenses", { chefId: string }[]>;
  const waits = await use<Waits>("chefs.uitbetalingen", {}, await actor());
  for (const list of [waits.chefInvoices, waits.vacation, waits.expenses]) assert.deepEqual(list.map((r) => r.chefId), [chef.id]);
});

test("the shifts that stay open are the ones that still miss a chef", async () => {
  const day = 86_400_000;
  const client = await makeClient();
  const posted = (headcount: number, inDays: number) =>
    makeShift({ clientId: client.id, headcount, startsAt: new Date(Date.now() + inDays * day), createdAt: new Date(Date.now() - 3 * day) });
  const place = async (shiftId: string, ...statuses: ("confirmed" | "completed" | "accepted")[]) => {
    for (const status of statuses) await makePlacement({ shiftId, chefId: (await makeChef()).id, status });
  };
  // More full ones than the list is long, all of them sooner.
  for (let i = 0; i < 10; i++) await place((await posted(1, 1)).id, "confirmed");
  await place((await posted(2, 2)).id, "confirmed", "completed");
  const half = await posted(3, 3);
  await place(half.id, "completed", "accepted");
  type Found = { staleOpenShifts: { shiftId: string; openSlots: number }[] };
  const found = await use<Found>("watchdog.findings", {}, await actor());
  assert.deepEqual(found.staleOpenShifts.map((s) => [s.shiftId, s.openSlots]), [[half.id, 2]]);
});
