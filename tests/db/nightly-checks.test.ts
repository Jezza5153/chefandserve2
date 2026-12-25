/** The night looks for differences in money: both amounts, to the cent, and it changes nothing. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { and, eq } from "drizzle-orm";

import { GET } from "@/app/api/cron/nightly-checks/route";
import { db } from "@/lib/db/client";
import {
  clients,
  invoiceLines,
  invoices,
  notificationRoutes,
  notifications,
  permissions,
  placements,
  rolePermissions,
  roles,
  shiftHourCorrections,
  shiftHours,
  shifts,
  surchargeRules,
  userRoles,
} from "@/lib/db/schema";
import { approveHoursRow } from "@/lib/domain/hours";
import { correctApprovedHours } from "@/lib/domain/hours-corrections";
import { createCreditInvoice } from "@/lib/domain/invoice-credit";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { generateInvoiceForPeriod } from "@/lib/domain/invoicing";
import { nightlyChecks } from "@/lib/domain/nightly-checks";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeHours, makeJob, makeUser, signIn } from "../_support/factories";
import { fillCompany } from "./_company";

useDatabase();

const dutch = (day: string, time = "09:00") => parseDutchDateTime(day, time)!;
const on = (t: TestContext, day: string, time?: string) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
};
/** "€ 42,00", as a person types it. */
const plain = (text: string) => text.replace(/\u00a0/g, " ");
const findings = async () => (await nightlyChecks(new Date())).map((f) => ({ ...f, title: plain(f.title), why: plain(f.why) }));

/** Hours of a shift on 3 January 2027: eight hours, of a client who agreed to € 45,00 an hour. */
async function worked(v: { rate?: number; agreed?: number | null; hours?: Partial<typeof shiftHours.$inferInsert> } = {}) {
  const startsAt = dutch("2027-01-03");
  const { rate = 4500, agreed = 4500 } = v;
  const job = await makeJob({
    shift: { startsAt, endsAt: dutch("2027-01-03", "17:00"), clientRateCents: rate },
    placement: { status: "completed", agreedClientRateCents: agreed },
  });
  const hours = await makeHours({
    placementId: job.placement.id,
    shiftId: job.shift.id,
    chefId: job.chef.id,
    clientId: job.client.id,
    startedAt: startsAt,
    clientRateCents: rate,
    adminApprovedAt: dutch("2027-01-04"),
    ...v.hours,
  });
  return { ...job, hours };
}
const bill = async (clientId: string) => {
  const day = new Date("2027-01-01T00:00:00Z");
  const { id } = await makeUser();
  const made = await generateInvoiceForPeriod({ clientId, periodStart: day, periodEnd: new Date("2027-01-31T00:00:00Z"), actorUserId: id });
  assert.equal(made.ok && made.status, "created");
  const [invoice] = await db.select().from(invoices).where(eq(invoices.clientId, clientId));
  return invoice!;
};

test("a rate that is not the agreed one is found, with both amounts; the right one is not", async (t) => {
  on(t, "2027-01-05");
  await worked();
  await worked({ agreed: null, rate: 4200 });
  const { client, chef, hours } = await worked({ rate: 4200 });
  const [found, ...more] = await findings();
  assert.deepEqual(more, []);
  assert.equal(found!.title, `${client.companyName}, 3 januari: tarief op de uren € 42,00, afgesproken € 45,00.`);
  assert.equal(
    found!.why,
    `Uren van ${chef.fullName}. Afgesproken is het tarief dat is vastgelegd toen de chef werd bevestigd. Op de dienst staat nu € 42,00.`,
  );
  assert.equal(found!.href, `/admin/business/hours/${hours.id}`);
});

test("the rate counts as it stands after a correction, and hours that lapsed or were sent to the client do not", async (t) => {
  on(t, "2027-01-05");
  const corrected = await worked({ rate: 4200 });
  await db.insert(shiftHourCorrections).values({
    originalShiftHoursId: corrected.hours.id, correctionType: "rate_change", reason: "Tarief hersteld", status: "approved",
    newClientRateCents: 4500, deltaClientAmountCents: 2400,
  });
  await worked({ rate: 4200, hours: { status: "void" } });
  const sent = await worked({ rate: 4200 });
  const invoice = await bill(sent.client.id);
  assert.equal((await findings()).length, 1, "on a draft it can still be changed");
  await db.update(invoices).set({ status: "sent", issuedAt: new Date() }).where(eq(invoices.id, invoice.id));
  assert.deepEqual(await findings(), []);
});

test("a draft invoice that says something else than its hours is found; one that is right is not", async (t) => {
  on(t, "2027-01-05");
  const { client, hours } = await worked({ hours: { workedMinutes: 475 } });
  const invoice = await bill(client.id);
  assert.deepEqual(await findings(), []);

  const { id: userId } = await signIn({ role: "owner" });
  const saved = await correctApprovedHours({
    hoursId: hours.id, actorUserId: userId, reason: "Later begonnen", basedOn: null,
    startedAt: dutch("2027-01-03", "10:05"), endedAt: hours.endedAt, breakMinutes: 0, chefRateCents: hours.chefRateCents, clientRateCents: 4500,
  });
  assert.equal(saved.ok, true, JSON.stringify(saved));

  const [found, ...more] = await findings();
  assert.deepEqual(more, []);
  // 475 minutes on the draft, 415 after the correction, for € 45,00 an hour.
  assert.equal(found!.title, `${client.companyName}, 3 januari: op de conceptfactuur € 356,25, volgens de uren € 311,25.`);
  assert.match(found!.why, /De uren zijn gecorrigeerd\. Annuleer het concept en maak het opnieuw/);
  assert.equal(found!.href, `/admin/business/invoices/${invoice.id}`);

  // The correction on the same draft makes it right again.
  const [correction] = await db.select().from(shiftHourCorrections);
  await db.insert(invoiceLines).values({ invoiceId: invoice.id, description: "Correctie", kind: "other", amountCents: -4500, correctionId: correction!.id });
  assert.deepEqual(await findings(), []);
});

test("approved hours that are on no invoice after two weeks are found per client, with what they add up to", async (t) => {
  on(t, "2027-01-26");
  const { client, chef } = await worked({ hours: { adminApprovedAt: dutch("2027-01-04") } });
  for (const adminApprovedAt of [dutch("2027-01-10"), dutch("2027-01-20")]) {
    const [shift] = await db.insert(shifts).values({ clientId: client.id, startsAt: dutch("2027-01-08"), endsAt: dutch("2027-01-08", "17:00"), roleNeeded: "sous_chef" }).returning();
    const [placement] = await db.insert(placements).values({ shiftId: shift!.id, chefId: chef.id, status: "completed" }).returning();
    await makeHours({ placementId: placement!.id, shiftId: shift!.id, chefId: chef.id, clientId: client.id, workedMinutes: 100, adminApprovedAt });
  }
  const [found, ...more] = await findings();
  assert.deepEqual(more, []);
  // 8 hours and 100 minutes for € 45,00. The third sheet waits six days, that is not long.
  assert.equal(found!.title, `${client.companyName}: 2 goedgekeurde urenbriefjes staan op geen factuur, samen € 435,00.`);
  assert.match(found!.why, /^Het oudste is 22 dagen geleden goedgekeurd\. Zonder btw/);
  await bill(client.id);
  assert.deepEqual(await findings(), []);
});

/* ----- the bell -------------------------------------------------------------- */

const run = async (path = "x"): Promise<Record<string, unknown>> => {
  const answer = await GET(cronRequest(path));
  return { status: answer.status, ...((await answer.json()) as Record<string, unknown>) };
};
const switchOn = (t: TestContext) => {
  const settings = env as { NIGHTLY_CHECKS_ENABLED?: string };
  settings.NIGHTLY_CHECKS_ENABLED = "true";
  t.after(() => void delete settings.NIGHTLY_CHECKS_ENABLED);
  invalidateCache();
};
/** An owner who sees invoices, and one from whom that right was taken. */
async function office() {
  const owner = await signIn({ role: "owner" });
  const [role] = await db.insert(roles).values({ key: "viewer", label: "Kijker" }).returning();
  const viewer = await makeUser({ status: "active" });
  await db.insert(userRoles).values({ userId: viewer.id, roleId: role!.id });
  return { owner, viewer };
}
const bells = async () =>
  (await db.select().from(notifications)).map((n) => ({ to: n.userId, title: n.title, body: plain(n.body ?? ""), url: n.actionUrl }));

test("the night rings once for a difference, and again only when it changes or comes back", async (t) => {
  on(t, "2027-01-05", "05:10");
  switchOn(t);
  const { owner } = await office();
  const { client, hours } = await worked({ rate: 4200 });
  const before = JSON.stringify(await db.select().from(shiftHours));

  assert.deepEqual(await run(), { status: 200, ok: true, found: 1, new: 1, told: 1 });
  const [bell, ...more] = await bells();
  assert.deepEqual(more, []);
  assert.equal(bell!.to, owner.id);
  assert.equal(bell!.title, "Nachtcontrole: 1 ding om na te kijken");
  assert.equal(bell!.body, `${client.companyName}, 3 januari: tarief op de uren € 42,00, afgesproken € 45,00.`);
  assert.equal(bell!.url, `/admin/business/hours/${hours.id}`);
  assert.deepEqual(await run(), { status: 200, ok: true, found: 1, new: 0, told: 0 });
  assert.equal((await bells()).length, 1);
  assert.equal(JSON.stringify(await db.select().from(shiftHours)), before, "it changes nothing");

  const rate = (clientRateCents: number) => db.update(shiftHours).set({ clientRateCents }).where(eq(shiftHours.id, hours.id));
  await rate(4000);
  assert.equal((await run()).new, 1, "another amount is news");
  await rate(4500);
  assert.deepEqual(await run(), { status: 200, ok: true, found: 0, new: 0, told: 0 });
  await rate(4000);
  assert.equal((await run()).new, 1, "it was right in between");
});

test("a client whose hours stay off an invoice rings once, also when a sheet is added", async (t) => {
  on(t, "2027-01-26", "05:10");
  switchOn(t);
  await office();
  const { client } = await worked();
  assert.equal((await run()).new, 1);
  const second = await worked();
  await db.update(shiftHours).set({ clientId: client.id }).where(eq(shiftHours.id, second.hours.id));
  assert.deepEqual(await run(), { status: 200, ok: true, found: 1, new: 0, told: 0 });
});

test("off it does nothing, and a look says what it would tell without ringing", async (t) => {
  on(t, "2027-01-05", "05:10");
  invalidateCache();
  await office();
  await worked({ rate: 4200 });
  assert.deepEqual(await run(), { status: 200, ok: true, skipped: "disabled" });
  const look = await run("nightly-checks?dryRun=1");
  assert.equal(look.found, 1);
  assert.match(plain(String((look.lines as string[])[0])), /€ 42,00, afgesproken € 45,00/);
  assert.deepEqual(await bells(), []);
  switchOn(t);
  assert.equal((await run()).new, 1, "a look does not count as told");
  assert.equal((await GET(new Request("https://app.test.invalid/x"))).status, 401);
});

test("without anybody who sees invoices nothing counts as told", async (t) => {
  on(t, "2027-01-05", "05:10");
  switchOn(t);
  const owner = await signIn({ role: "owner", grants: ["cockpit.read", "hours.read"] });
  await worked({ rate: 4200 });
  const answer = await run();
  assert.match(String(answer.skipped), /^Niemand die facturen mag zien/);
  assert.deepEqual(await bells(), []);

  const [right] = await db.insert(permissions).values({ resource: "invoices", action: "read" }).returning();
  const [given] = await db.select().from(userRoles).where(eq(userRoles.userId, owner.id));
  await db.insert(rolePermissions).values({ roleId: given!.roleId, permissionId: right!.id });
  assert.equal((await run()).told, 1);
});

/* ----- surcharges, corrections and credit invoices ------------------------------ */

const titles = async () => (await findings()).map((f) => f.title);

test("hours without a rate say so, and not that the rate is zero", async (t) => {
  on(t, "2027-01-05");
  const { client } = await worked({ rate: 0 });
  assert.deepEqual(await titles(), [`${client.companyName}, 3 januari: op de uren staat geen tarief, afgesproken € 45,00.`]);
});

test("hours that turned out not to be worked ask for nothing, so their rate does not matter", async (t) => {
  on(t, "2027-01-05");
  const { id: actorUserId } = await signIn({ role: "owner" });
  const { hours } = await worked({ rate: 4200 });
  const saved = await correctApprovedHours({
    hoursId: hours.id, actorUserId, reason: "Niet gewerkt", basedOn: null, notWorked: true,
    startedAt: hours.startedAt, endedAt: hours.endedAt, breakMinutes: 0, chefRateCents: 2800, clientRateCents: 4200,
  });
  assert.ok(saved.ok, JSON.stringify(saved));
  assert.deepEqual(await titles(), []);
  on(t, "2027-02-25");
  assert.deepEqual(await titles(), []);
});

/**
 * Approved on 5 January: a night from 18:00 to 02:00 with half an hour break, for € 45,00 an hour. That is
 * € 337,50, and € 42,38 surcharge for the 113 minutes at night.
 */
async function night() {
  const { id: actorUserId } = await signIn({ role: "owner" });
  await fillCompany();
  await db.insert(surchargeRules).values({
    code: "night", label: "Nachttoeslag", kind: "time_window", startMinuteOfDay: 0, endMinuteOfDay: 360, clientPctBps: 5000, chefPctBps: 5000, enabled: true,
  });
  const times = { startsAt: dutch("2027-01-03", "18:00"), endsAt: dutch("2027-01-04", "02:00") };
  const { client, chef, shift, placement } = await makeJob({ shift: times, placement: { status: "completed", agreedClientRateCents: 4500 } });
  await db.update(clients).set({ address: "Kade 2", city: "Teststad", billingEmail: "facturen@test.invalid" }).where(eq(clients.id, client.id));
  const { id: hoursId } = await makeHours({
    placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id,
    startedAt: times.startsAt, endedAt: times.endsAt, breakMinutes: 30, workedMinutes: 450, status: "client_signed",
  });
  assert.deepEqual(await approveHoursRow({ hoursId, approverUserId: actorUserId }), { ok: true });

  const draft = async () => {
    const made = await generateInvoiceForPeriod({
      clientId: client.id, periodStart: new Date("2027-01-01"), periodEnd: new Date("2027-01-31"), actorUserId,
    });
    assert.ok(made.ok && made.status !== "empty" && made.status !== "exists", JSON.stringify(made));
    return made.invoiceId;
  };
  const issue = async (invoiceId: string) => assert.ok((await issueInvoice({ invoiceId, actorUserId })).ok);
  const credit = async (invoiceId: string, billAgain: boolean, kind?: "hours" | "surcharge" | "other") => {
    const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
    const lineIds = kind && lines.filter((line) => line.kind === kind).map((line) => line.id);
    const made = await createCreditInvoice({ invoiceId, lineIds, billAgain, reason: "Klopt niet", actorUserId });
    assert.ok(made.ok, JSON.stringify(made));
    return made.invoiceId;
  };
  /** An hour less: € 292,50, and € 21,00 for 56 minutes at night. */
  const hourLess = async () => {
    const saved = await correctApprovedHours({
      hoursId, actorUserId, reason: "Eerder klaar", basedOn: null, startedAt: times.startsAt, endedAt: dutch("2027-01-04", "01:00"),
      breakMinutes: 30, chefRateCents: 2800, clientRateCents: 4500,
    });
    assert.ok(saved.ok, JSON.stringify(saved));
  };
  return { client, draft, issue, credit, hourLess };
}

test("a surcharge and a correction count on both sides, also when the work is credited and billed again", async (t) => {
  on(t, "2027-01-05");
  const { client, draft, issue, credit, hourLess } = await night();
  on(t, "2027-01-25");
  const waits = (cents: string) => [`${client.companyName}: 1 goedgekeurd urenbriefje staat op geen factuur, € ${cents}.`];
  assert.deepEqual(await titles(), waits("379,88"));
  const invoiceId = await draft();
  assert.deepEqual(await titles(), []);
  await hourLess();
  assert.deepEqual(await titles(), [`${client.companyName}, 3 januari: op de conceptfactuur € 379,88, volgens de uren € 313,50.`]);
  assert.equal(await draft(), invoiceId, "the correction comes on the same draft");
  assert.deepEqual(await titles(), []);

  await issue(invoiceId);
  const back = await credit(invoiceId, true);
  assert.deepEqual(await titles(), [], "a draft of a credit invoice takes nothing back yet");
  await issue(back);
  assert.deepEqual(await titles(), waits("313,50"));
  await issue(await draft());
  assert.deepEqual(await titles(), []);
});

test("work that is credited for good waits for nothing", async (t) => {
  on(t, "2027-01-05");
  const { draft, issue, credit } = await night();
  const invoiceId = await draft();
  await issue(invoiceId);
  await issue(await credit(invoiceId, false));
  on(t, "2027-02-25");
  assert.deepEqual(await titles(), []);
});

test("the amount of a draft is what stands on that draft, not what an earlier invoice asked", async (t) => {
  on(t, "2027-01-05");
  const { client, draft, issue, credit, hourLess } = await night();
  const first = await draft();
  await issue(first);
  // The surcharge is taken back for good, then the hours are billed again: without it.
  await issue(await credit(first, false, "surcharge"));
  await issue(await credit(first, true, "hours"));
  const again = await draft();
  assert.deepEqual(await titles(), []);

  await hourLess();
  const [found, ...more] = await findings();
  assert.deepEqual(more, []);
  assert.equal(found!.title, `${client.companyName}, 3 januari: op de conceptfactuur € 337,50, volgens de uren € 292,50.`);
  assert.match(found!.why, /Van deze uren staat € 42,38 op een andere factuur, dat telt hier niet mee\./);
  // What it says is what the draft becomes.
  assert.equal(await draft(), again);
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, again));
  assert.equal(invoice!.subtotalCents, 29_250, "the hours only: the surcharge was given back already");
  assert.deepEqual(await titles(), []);
});

test("a correction that was credited for good stays off a new draft, and that is no difference", async (t) => {
  on(t, "2027-01-05");
  const { draft, issue, credit, hourLess } = await night();
  await hourLess();
  const first = await draft();
  await issue(first);
  await issue(await credit(first, false, "other"));
  await issue(await credit(first, true, "hours"));
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, await draft()));
  assert.equal(invoice!.subtotalCents, 37_988);
  assert.deepEqual(await titles(), []);
});

test("two runs at the same moment tell it once", async (t) => {
  on(t, "2027-01-05", "05:10");
  switchOn(t);
  await office();
  await worked({ rate: 4200 });
  const told = (await Promise.all([run(), run()])).map((answer) => answer.told);
  assert.deepEqual(told.sort(), [0, 1]);
  assert.equal((await bells()).length, 1);
});

test("the bell leads to the hours for whoever may open them, and to the invoices for others", async (t) => {
  on(t, "2027-01-05", "05:10");
  switchOn(t);
  const { owner } = await office();
  const books = await makeUser({ status: "active" });
  const [role] = await db.insert(roles).values({ key: "books", label: "Boekhouding" }).returning();
  const [right] = await db.select().from(permissions).where(and(eq(permissions.resource, "invoices"), eq(permissions.action, "read")));
  await db.insert(rolePermissions).values({ roleId: role!.id, permissionId: right!.id });
  await db.insert(userRoles).values({ userId: books.id, roleId: role!.id });
  await db.insert(notificationRoutes).values({ event: "client_signal", recipients: [owner.email, books.email] });
  invalidateCache();
  const { hours } = await worked({ rate: 4200 });
  assert.equal((await run()).told, 2);
  assert.deepEqual(new Map((await bells()).map((bell) => [bell.to, bell.url])), new Map([
    [owner.id, `/admin/business/hours/${hours.id}`],
    [books.id, "/admin/business/invoices"],
  ]));
});

test("hours without an invoice are another finding when their amount changes, and no second bell", async (t) => {
  on(t, "2027-01-05");
  switchOn(t);
  const { hourLess } = await night();
  on(t, "2027-01-25", "05:10");
  const [before] = await findings();
  assert.equal((await run()).told, 1);
  await hourLess();
  const [after, ...more] = await findings();
  assert.deepEqual(more, []);
  assert.match(after!.title, /€ 313,50/);
  assert.equal(after!.key, before!.key);
  assert.notEqual(after!.fingerprint, before!.fingerprint, "put away for the old amount, it shows again");
  assert.equal((await run()).told, 0);
});
