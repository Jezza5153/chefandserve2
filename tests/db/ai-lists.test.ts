/** A list in an answer: how many there really are, in a fixed order, and the rest can be asked for. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ZodTypeAny } from "zod";

import { forModel } from "@/lib/ai/runtime/tool-result";
import type { ToolContext } from "@/lib/ai/types";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefExpenseClaims,
  chefInvoices,
  chefSubmissions,
  clientShiftChangeRequests,
  clientSubmissions,
  inboundMessages,
  invoices,
  legacyOpsMonths,
  payrollBatches,
} from "@/lib/db/schema";
import { getQuietClients, getReactivationChefs } from "@/lib/domain/intel";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift } from "../_support/factories";
import { actor, ask, refusal, run, tools } from "./_tools";

useDatabase();

/** The answer as the model hears it, with our line about the list at the end. */
const hear = async (name: string, input: object, ctx: ToolContext) => forModel(tools.get(name)!, await run(name, input, ctx));

test("every row that waits for approval can be read, page after page", async () => {
  const office = await actor();
  const client = await makeClient();
  const startsAt = new Date(Date.now() - 48 * 3600_000);
  const made: string[] = [];
  // All at the same time, so only the last sort key keeps the order.
  for (let i = 0; i < 40; i++) {
    const chef = await makeChef();
    const shift = await makeShift({ clientId: client.id, startsAt });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    const hours = await makeHours({ shiftId: shift.id, chefId: chef.id, clientId: client.id, placementId: placement.id, status: "client_signed" });
    made.push(hours.id);
  }

  const read: string[] = [];
  for (let skip: number | undefined = 0, pages = 0; skip !== undefined; pages++) {
    assert.ok(pages < 10, "the pages come to an end");
    const text = await hear("hours.list_awaiting_approval", skip ? { skip } : {}, office);
    assert.match(text, /^40 urenregel\(s\) wachten/, "the total stands on every page");
    const { rows } = JSON.parse(/Data \(JSON\): (.*)/.exec(text)![1]!) as { rows: { hoursId: string }[] };
    read.push(...rows.map((r) => r.hoursId));
    const next = /van 40\. De rest: dezelfde vraag met skip (\d+)\.$/.exec(text);
    if (!next) assert.match(text, /tot en met 40 van 40\.$/);
    skip = next ? Number(next[1]) : undefined;
  }
  assert.deepEqual(read, made.sort());
});

test("a lookup that also answers about one person gives no list then", async () => {
  const office = await actor();
  const [chef] = [await makeChef(), await makeChef()];
  assert.match(await hear("onboarding.missing", {}, office), /Lijst: compleet, 2 regels\.$/);
  assert.doesNotMatch(await hear("onboarding.missing", { chefId: chef.id }, office), /Lijst/);
});

test("every lookup that gives its whole list can be asked for the rest", async () => {
  const office = await actor();
  const paged = [...tools.values()].filter((t) => t.pages);
  assert.ok(paged.length >= 9);
  for (const tool of paged) {
    assert.equal(tool.risk, "read", tool.name);
    const { data } = await ask(tool.name, { skip: 5 }, office);
    assert.deepEqual(data[tool.pages!], [], `${tool.name}.${tool.pages}`);
  }
});

const DAY = 24 * 3600_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
const times = <T>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i));

/** A chef with two finished shifts, the last one `days` ago. */
async function chefWhoWorked(clientId: string, days: number) {
  const chef = await makeChef();
  for (const ago of [days, days + 7]) {
    const shift = await makeShift({ clientId, startsAt: daysAgo(ago), status: "completed" });
    await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
  }
  return chef;
}

test("silent chefs: all of them are counted, the longest silent comes first, and who has a booking is not in the way", async () => {
  const office = await actor();
  const client = await makeClient();
  // Fifteen worked the last, and are booked again. They are no reason to stop looking.
  for (let i = 0; i < 15; i++) {
    const chef = await chefWhoWorked(client.id, 22);
    const next = await makeShift({ clientId: client.id });
    await makePlacement({ shiftId: next.id, chefId: chef.id, status: "proposed" });
  }
  const silent = [];
  for (let i = 0; i < 12; i++) silent.push((await chefWhoWorked(client.id, 30 + i * 10)).id);

  const { data, summary } = await ask<{ count: number; chefs: { chefId: string }[] }>("chefs.at_risk", {}, office);
  assert.equal(data.count, 12);
  assert.deepEqual(data.chefs.map((c) => c.chefId), [...silent].reverse().slice(0, 10));
  assert.match(summary, /^12 chef\(s\) .*Het langst stil: .*\(140d stil\)/);
  assert.match(await hear("chefs.at_risk", {}, office), /Lijst: 10 van 12\./);
  const recent = await ask<{ chefs: { chefId: string }[] }>("chefs.at_risk", { sort: "recent", limit: 3 }, office);
  assert.deepEqual(recent.data.chefs.map((c) => c.chefId), silent.slice(0, 3));
  // The reporting page keeps its own order.
  assert.equal((await getReactivationChefs()).rows[0]!.chefId, silent[0]);
});

test("the client who has been silent the longest comes first, and the page keeps its order", async () => {
  const office = await actor();
  const made = [];
  for (const days of [40, 300, 90]) {
    const client = await makeClient();
    await makeShift({ clientId: client.id, startsAt: daysAgo(days), status: "completed" });
    made.push(client);
  }
  const { data, summary } = await ask<{ count: number; clients: { clientId: string }[] }>("clients.stil", { limit: 2 }, office);
  assert.equal(data.count, 3);
  assert.deepEqual(data.clients.map((c) => c.clientId), [made[1]!.id, made[2]!.id]);
  assert.match(summary, new RegExp(`^3 klant.*Het langst stil: ${made[1]!.companyName} \\(\\d+ dagen\\)`));
  assert.equal((await getQuietClients()).rows[0]!.clientId, made[0]!.id);
});

test("a page of requests or applications is not told as all of them", async () => {
  const office = await actor();
  const client = await makeClient();
  for (let i = 0; i < 6; i++) {
    const shift = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + (i + 1) * DAY) });
    await db.insert(clientShiftChangeRequests).values({ shiftId: shift.id, clientId: client.id, kind: i < 2 ? "change" : "cancel", reason: "Later" });
  }
  await db.insert(chefSubmissions).values(times(4, (i) => ({ externalId: `c${i}`, rawPayload: {}, fullName: `Kok ${i}`, email: `kok${i}@test.invalid` })));
  await db.insert(clientSubmissions).values(times(3, (i) => ({ externalId: `k${i}`, rawPayload: {}, companyName: `Zaak ${i}`, email: `zaak${i}@test.invalid` })));

  const requests = await ask<{ count: number; requests: object[] }>("clients.shift_requests", { limit: 2 }, office);
  assert.deepEqual([requests.data.count, requests.data.requests.length], [6, 2]);
  assert.match(requests.summary, /^6 openstaand.*4 annulering/, "also those that are not on the page");
  const intake = await ask<{ totaal: number; chefs: object[]; klanten: object[] }>("intake.list", { limit: 2 }, office);
  assert.deepEqual([intake.data.totaal, intake.data.chefs.length, intake.data.klanten.length], [7, 2, 2]);
  assert.match(intake.summary, /^7 openstaande aanmelding\(en\): 4 chef\(s\) \+ 3 klant\(en\)/);
  assert.match(await hear("intake.list", { limit: 2 }, office), /Lijst chefs: 2 van 4\..*\nLijst klanten: 2 van 3\./);
});

test("in a long table nobody counts, but it is clear that there is more", async () => {
  const office = await actor();
  await db.insert(auditLog).values(times(4, () => ({ action: "proef.gedaan", resource: "proef" })));
  await db.insert(inboundMessages).values(times(4, (i) => ({ fromEmail: `van${i}@test.invalid`, subject: `Mail ${i}` })));
  const log = (limit: number) => hear("audit.search", { resource: "proef", limit }, office);
  assert.match(await log(3), /^Meer dan 3 auditregel[\s\S]*Lijst: 3 regels, en er zijn er meer\./);
  assert.match(await log(4), /^4 auditregel[\s\S]*Lijst: compleet, 4 regels\.$/);
  const mail = (limit: number) => hear("inbound.list", { limit }, office);
  assert.match(await mail(3), /Meer dan 3 bericht[\s\S]*Lijst: 3 regels, en er zijn er meer\./);
  assert.match(await mail(4), /Lijst: compleet, 4 regels\.$/);
});

test("the watchdog says when there are more than the ten it shows", async () => {
  const office = await actor();
  const client = await makeClient();
  for (let i = 0; i < 11; i++) await makeShift({ clientId: client.id, createdAt: daysAgo(3) });
  const text = await hear("watchdog.findings", {}, office);
  assert.match(text, /Meer dan 10 dienst\(en\) lang open/);
  assert.match(text, /Lijst staleOpenShifts: 10 regels, en er zijn er meer\./);
});

test("drafts that wait to be sent are counted beyond the page", async () => {
  const office = await actor();
  const client = await makeClient();
  await db.insert(invoices).values(times(5, (i) => ({ clientId: client.id, number: `concept-${i}`, billToName: "Hotel", status: "draft" as const, totalCents: 1000, periodStart: daysAgo(30 + i), periodEnd: daysAgo(1), issueDate: daysAgo(1), dueDate: daysAgo(-13) })));
  const { data, summary } = await ask<{ count: number; invoices: object[] }>("invoicing.open", { limit: 2 }, office);
  assert.deepEqual([data.count, data.invoices.length], [5, 2]);
  assert.match(summary, /Daarnaast 5 nog te versturen/);
});

test("every lookup with a limit says how many there are", async () => {
  const office = await actor();
  const { chef } = await makeJob();
  await db.insert(legacyOpsMonths).values({ month: "2025-07-01", orders: 1 });
  /** These give the best few of all chefs, so there is no list with an end. */
  const best = ["shifts.suggest_chefs", "chefs.match_requirement"];
  const input: Record<string, object> = {
    "contacts.timeline": { targetType: "chef", targetId: chef.id },
    "knowledge.search": { queries: ["parkeren"] },
    "ops.history": { view: "per_klant" },
  };
  const limited = [...tools.values()].filter((t) => "limit" in (t.input as unknown as { shape: Record<string, ZodTypeAny> }).shape);
  assert.ok(limited.length > 15);
  for (const { name } of limited.filter((t) => !best.includes(t.name))) {
    const result = await run(name, { ...input[name], limit: 1 }, office);
    assert.equal(result.status, "ok", `${name}: ${JSON.stringify(result)}`);
    const { lists = [], data } = result as { lists?: { field: string }[]; data: Record<string, unknown> };
    assert.ok(lists.length > 0, `${name} does not say how many there are`);
    for (const { field } of lists) assert.ok(Array.isArray(data[field]), `${name}: ${field} is no list`);
  }
});

test("the shifts of one chef, with how it stands with that chef", async () => {
  const office = await actor();
  const [north, south] = [await makeClient(), await makeClient()];
  const [me, other] = [await makeChef({ fullName: "Bo Bakker" }), await makeChef()];
  const at = (hours: number) => new Date(Date.now() + hours * 3600_000);
  const on = async (clientId: string, chefId: string, hours: number, status: "confirmed" | "proposed" | "rejected" | "cancelled") => {
    const shift = await makeShift({ clientId, startsAt: at(hours) });
    return { shift, placement: await makePlacement({ shiftId: shift.id, chefId, status }) };
  };
  const sure = await on(north.id, me.id, 24, "confirmed");
  const asked = await on(south.id, me.id, 48, "proposed");
  await on(north.id, me.id, 72, "rejected");
  await on(north.id, me.id, 73, "cancelled");
  await on(north.id, other.id, 74, "confirmed");

  type Found = { totalMatched: number; shifts: { id: string; placementId?: string; chefStatus?: string }[] };
  const from = at(-24).toISOString().slice(0, 10);
  const mine = await ask<Found>("shifts.find", { chefId: me.id, from }, office);
  assert.deepEqual(
    mine.data.shifts.map(({ id, placementId, chefStatus }) => ({ id, placementId, chefStatus })),
    [
      { id: sure.shift.id, placementId: sure.placement.id, chefStatus: "bevestigd" },
      { id: asked.shift.id, placementId: asked.placement.id, chefStatus: "voorgesteld" },
    ],
  );
  assert.equal(mine.summary, "2 diensten van Bo Bakker gevonden: 1 bevestigd, 1 voorgesteld.");
  const both = await ask<Found>("shifts.find", { chefId: me.id, clientId: south.id }, office);
  assert.deepEqual(both.data.shifts.map((s) => s.id), [asked.shift.id]);
  const ofClient = await ask<Found>("shifts.find", { clientId: north.id, limit: 1 }, office);
  assert.deepEqual([ofClient.data.shifts.length, ofClient.data.totalMatched], [1, 4]);
  assert.ok(!("placementId" in ofClient.data.shifts[0]!), "without a chef it is not about anybody's place");
  assert.match(await refusal("shifts.find", { chefId: north.id }, office), /deze chef bestaat niet/);
});

test("who plans finds a client by name or town, and reads nothing more", async () => {
  const office = await actor();
  const planner: ToolContext = { ...office, actor: { ...office.actor, requestedByRole: "planner", effectivePerms: new Set(ROLE_GRANTS.planner) } };
  const hotel = await makeClient({ companyName: "Hotel Duin", contactName: "Fien Visser", city: "Zandvoort", segment: "hotel" });
  const found = (query: string) => ask<{ clients?: object[]; bedoel_je?: object[] }>("clients.find", { query }, planner);

  for (const query of ["duin", "Zandvoort"]) {
    const { data, summary } = await found(query);
    assert.deepEqual(data.clients, [{ id: hotel.id, companyName: "Hotel Duin", city: "Zandvoort" }]);
    assert.match(summary, /alleen de naam en de plaats/);
  }
  for (const query of ["Fien Visser", "Fien Viser"]) {
    const answer = await found(query);
    assert.doesNotMatch(JSON.stringify(answer), /Fien|Duin/, "a contact person leads nowhere, and is not named");
  }
  assert.match(await refusal("clients.find", { segment: "hotel" }, planner), /alleen op naam of plaats/);
  const owner = await ask<{ clients: { contactName: string }[] }>("clients.find", { query: "Fien Visser" }, office);
  assert.equal(owner.data.clients[0]!.contactName, "Fien Visser");
});

test("what waits for a payment or stands in a batch has an id for the next step", async () => {
  const office = await actor();
  const chef = await makeChef();
  const [invoice] = await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 10_000, status: "submitted" }).returning();
  const [claim] = await db.insert(chefExpenseClaims).values({ chefId: chef.id, category: "parkeren", description: "Parkeren", amountCents: 900 }).returning();
  const [batch] = await db.insert(payrollBatches).values({ periodStart: new Date("2027-02-22"), periodEnd: new Date("2027-02-28"), rowCount: 1 }).returning();
  const pay = await ask<{ chefInvoices: { invoiceId: string }[]; expenses: { requestId: string }[] }>("chefs.uitbetalingen", {}, office);
  assert.equal(pay.data.chefInvoices[0]!.invoiceId, invoice!.id);
  assert.equal(pay.data.expenses[0]!.requestId, claim!.id);
  const { data } = await ask<{ batches: { batchId: string }[] }>("payroll.read", {}, office);
  assert.equal(data.batches[0]!.batchId, batch!.id);
});

test("one lookup tells about the platform and about what goes out", async () => {
  const office = await actor();
  const { data, summary } = await ask<{ errorsTotal: number; koppelingen: object }>("system.health", {}, office);
  assert.equal(data.errorsTotal, 0);
  assert.deepEqual(Object.keys(data.koppelingen).sort(), [
    "emailBouncesLast7d", "emailDeliveredLast7d", "emailTotalLast7d", "lastBackupAt", "lastRunPerProvider", "outboxFailed", "outboxPending",
  ]);
  assert.match(summary, /^Geen fouten in de laatste 24 uur\. Koppelingen: niets in de wachtrij, 0 mislukt, 0 van 0 mails aangekomen in 7 dagen\./);
});
