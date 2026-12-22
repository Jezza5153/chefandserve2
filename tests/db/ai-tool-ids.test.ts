/** The assistant may only ask for an id that one of its own lookups has just given. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import type { ZodTypeAny } from "zod";

import { executeTool } from "@/lib/ai/runtime/execute";
import { buildRegistry } from "@/lib/ai/tools";
import { buildChefRegistry, buildClientRegistry } from "@/lib/ai/tools/portal-index";
import type { AiActor, AnyTool, ToolContext } from "@/lib/ai/types";
import { db } from "@/lib/db/client";
import {
  chefs,
  chefSubmissions,
  clients,
  clientShiftChangeRequests,
  clientSubmissions,
  escalations,
  inboxes,
  invoices,
  profileChangeRequests,
  shiftHours,
} from "@/lib/db/schema";
import { CATALOG } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeHours, makeJob, makePlacement, makeShift, signIn } from "../_support/factories";
import { mails } from "../_support/preload";

useDatabase();

const lists = [buildRegistry(), buildChefRegistry(), buildClientRegistry()];
const tools = new Map<string, AnyTool>(lists.flatMap((r) => r.list()).map((t) => [t.name, t]));

async function actor(subject?: AiActor["subject"]): Promise<ToolContext> {
  const user = await signIn({ role: "owner" });
  const effectivePerms = new Set(CATALOG.map((p) => p.key));
  return {
    channel: "dashboard",
    actor: { requestedByUserId: user.id, requestedByRole: "owner", paServiceUserId: user.id, effectivePerms, ...(subject ? { subject } : {}) },
  };
}

/** Use a tool the way the assistant does, and say yes when it asks. */
async function use<T = Record<string, unknown>>(name: string, input: object, ctx: ToolContext): Promise<T> {
  const opts = { auditSink: async () => {}, confirmSecret: "test-secret" };
  let result = await executeTool(tools.get(name)!, input, ctx, opts);
  if (result.status === "needs_confirmation") {
    result = await executeTool(tools.get(name)!, input, { ...ctx, confirmation: result.confirmation.token }, opts);
  }
  assert.equal(result.status, "ok", `${name}: ${JSON.stringify(result)}`);
  return JSON.parse(JSON.stringify((result as { data: unknown }).data)) as T;
}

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
    "intake.list": application!.id,
    "reminders.list": /"id":"[^"]+"/,
    "memory.list": /"id":"[^"]+"/,
  } as Record<string, string | RegExp | Record<string, string>>;
}

/** These fields do not name their lookup yet. Take one off the list when its tool does. */
const LOOKUP_OF_BARE_FIELD: Record<string, string> = {
  "placements.propose.shiftId": "shifts.find",
  "placements.propose.chefId": "chefs.find",
  "placements.confirm.placementId": "shifts.detail",
  "placements.cancel.placementId": "shifts.detail",
  "placements.complete.placementId": "shifts.detail",
  "shifts.create.clientId": "clients.find",
};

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
      const named = [...(zod.description ?? LOOKUP_OF_BARE_FIELD[path] ?? "").matchAll(/\b[a-z_]+\.[a-z_]+\b/g)].map(([n]) => n);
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

  type Open = { submissionId: string; kind: "chef" | "client"; naam: string };
  const { omzetten } = await use<{ omzetten: Open[] }>("intake.list", {}, ctx);
  assert.deepEqual(omzetten.map(({ kind, naam }) => [kind, naam]), [["chef", "Nieuwe Chef"], ["client", "Nieuw Hotel"]]);
  for (const { submissionId, kind } of omzetten) await use("intake.convert", { submissionId, kind }, ctx);

  assert.deepEqual((await db.select().from(chefs)).map((c) => c.fullName), ["Nieuwe Chef"]);
  assert.deepEqual((await db.select().from(clients)).map((c) => c.companyName), ["Nieuw Hotel"]);
  assert.deepEqual((await use<{ omzetten: Open[] }>("intake.list", {}, ctx)).omzetten, []);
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
  const { omzetten } = await use<{ omzetten: Open[] }>("intake.list", {}, ctx);
  assert.deepEqual(omzetten.map((o) => o.aangevraagd), ["maandag 14 december", "dinsdag 1 december"]);
  assert.equal(omzetten[1]!.submissionId, old!.id);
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

  const refused = await executeTool(tools.get("onze.dienst_detail")!, { shiftId: other.shift.id }, ctx, {
    auditSink: async () => {},
    confirmSecret: "test-secret",
  });
  assert.equal(refused.status, "error");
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

  const { escalations: open } = await use<{ escalations: { shiftId: string }[] }>("escalations.list", {}, ctx);
  assert.equal(open[0]!.shiftId, shift.id);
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
      periodStart: day,
      periodEnd: day,
      issueDate: day,
      dueDate: day,
    })
    .returning();
  const ctx = await actor();

  const open = await use<{ invoices: { invoiceId: string; clientId: string }[] }>("invoicing.open", {}, ctx);
  assert.deepEqual(open.invoices.map((i) => [i.invoiceId, i.clientId]), [[invoice!.id, client.id]]);
  const ran = await use<{ items: { shiftId: string; placementId: string }[] }>("reports.planned_vs_actual", {}, ctx);
  assert.deepEqual(ran.items.map((i) => [i.shiftId, i.placementId]), [[shift.id, placement.id]]);
});
