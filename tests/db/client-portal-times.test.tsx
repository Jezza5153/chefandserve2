/** Days and times in the client portal: a day starts at midnight in the Netherlands, and a plain date never moves. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { ReactElement } from "react";

import InvoicePage from "@/app/(client)/client/invoices/[id]/page";
import InvoicesPage from "@/app/(client)/client/invoices/page";
import DashboardPage from "@/app/(client)/client/page";
import RequestPage from "@/app/(client)/client/request/page";
import RequestsPage from "@/app/(client)/client/requests/page";
import HubPage from "@/app/(client)/client/shifts/[shiftId]/page";
import ShiftsPage from "@/app/(client)/client/shifts/page";
import WeekPage from "@/app/(client)/client/week/page";
import { db } from "@/lib/db/client";
import { clientShiftChangeRequests, invoiceLines, invoices, placementComments } from "@/lib/db/schema";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, signIn } from "../_support/factories";
import { show, words } from "./_chef-portal";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const nowIs = (t: TestContext, day: string, time: string) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });
};
const read = async (page: Promise<ReactElement>) => words(await show(await page, "/client"));
const query = { searchParams: Promise.resolve({}) };

async function clientLogin() {
  const user = await signIn({ role: "client_user", grants: [], user: { kind: "client" } });
  return { user, client: await makeClient({ userId: user.id, onboardingStatus: "submitted" }) };
}

/** A confirmed shift of six hours, with a chef named after the start. */
async function job(clientId: string, day: string, time: string, confirmedAt?: Date) {
  const startsAt = dutch(day, time);
  const shift = await makeShift({ clientId, status: "filled", startsAt, endsAt: new Date(startsAt.getTime() + 6 * 3600_000) });
  const chef = await makeChef({ fullName: `Chef van ${day} ${time}` });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "confirmed", confirmedAt });
  return { shift, chef, placement };
}

test("the dashboard lists today and the six days after, from midnight to midnight", async (t) => {
  const { client } = await clientLogin();
  for (const [day, time] of [
    ["2027-06-30", "23:30"],
    ["2027-07-01", "00:15"],
    ["2027-07-07", "23:45"],
    ["2027-07-08", "00:00"],
  ] as const) await job(client.id, day, time);
  for (const time of ["00:30", "23:30"]) {
    nowIs(t, "2027-07-01", time);
    const text = await read(DashboardPage());
    assert.match(text, /Komende 7 dagen \(2\)/);
    assert.match(text, /Chef van 2027-07-01 00:15 · Sous-chef do 1 jul · 00:15 – 06:15/);
    assert.match(text, /Chef van 2027-07-07 23:45 · Sous-chef wo 7 jul · 23:45 – 05:45/);
    assert.doesNotMatch(text, /23:30 · Sous-chef|00:00 · Sous-chef/);
  }
  nowIs(t, "2027-08-01", "12:00");
  assert.match(await read(DashboardPage()), /Geen shifts in de komende 7 dagen\./);
});

test("what was spent in 30 days counts whole days", async (t) => {
  const { client } = await clientLogin();
  const { shift, chef, placement } = await job(client.id, "2027-05-20", "10:00");
  await makeHours({
    placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id,
    adminApprovedAt: dutch("2027-06-01", "00:30"),
  });
  for (const [day, time, amount] of [
    ["2027-07-01", "00:15", "€ 360"],
    ["2027-07-01", "23:45", "€ 360"],
    ["2027-07-02", "00:15", "€ 0"],
  ] as const) {
    nowIs(t, day, time);
    assert.equal((await read(DashboardPage())).match(/€ \d+/)?.[0] ?? "€ 0", amount, `${day} ${time}`);
  }
});

test("a night shift reads the same on every screen of the client", async (t) => {
  const { user, client } = await clientLogin();
  nowIs(t, "2027-10-29", "12:00");
  const { shift, placement } = await job(client.id, "2027-10-30", "22:00");
  await db.insert(placementComments).values({
    placementId: placement.id, authorUserId: user.id, authorKind: "client", body: "Tot dan",
    visibility: "client_visible", createdAt: dutch("2027-10-29", "00:30"),
  });
  await db.insert(clientShiftChangeRequests).values({
    clientId: client.id, shiftId: shift.id, requestedBy: user.id, kind: "change", proposedChange: { topic: "datetime" }, reason: "Later beginnen",
  });

  // Six hours of work, of which one hour is on the clock twice.
  assert.match(await read(ShiftsPage()), /za 30 okt · 22:00–03:00/);
  const week = await read(WeekPage({ searchParams: Promise.resolve({ week: "2027-10-30" }) }));
  assert.match(week, /za 30 okt .*22:00–03:00/);
  const hub = await read(HubPage({ params: Promise.resolve({ shiftId: shift.id }), searchParams: Promise.resolve({}) }));
  assert.match(hub, /zaterdag 30 oktober, 22:00–03:00/);
  assert.match(hub, /29 okt,? 00:30/);
  assert.match(await read(RequestsPage(query as never)), /za 30 okt/);
});

test("a shift just after midnight stands on its own day in the week", async () => {
  const { client } = await clientLogin();
  await job(client.id, "2027-07-05", "00:15");
  const week = (day: string) => read(WeekPage({ searchParams: Promise.resolve({ week: day }) }));
  assert.match(await week("2027-07-05"), /ma 5 jul .*00:15–06:15.* di 6 jul/);
  assert.doesNotMatch(await week("2027-07-04"), /00:15/);
});

test("the dates on an invoice are the dates that were written on it, also on a server elsewhere", async (t) => {
  t.after(() => void (process.env.TZ = "UTC"));
  const { client } = await clientLogin();
  const day = (key: string) => new Date(`${key}T00:00:00Z`);
  const [invoice] = await db.insert(invoices).values({
    number: "2027-0001", clientId: client.id, status: "sent", billToName: client.companyName,
    periodStart: day("2027-06-01"), periodEnd: day("2027-06-30"), issueDate: day("2027-07-01"), dueDate: day("2027-07-15"),
  }).returning();
  await db.insert(invoiceLines).values({
    invoiceId: invoice!.id, description: "Sous-chef", shiftDate: day("2027-06-30"), amountCents: 36000,
  });
  for (const zone of ["UTC", "America/New_York"]) {
    process.env.TZ = zone;
    const text = await read(InvoicePage({ params: Promise.resolve({ id: invoice!.id }) }));
    for (const date of ["30 juni 2027", "1 juli 2027", "15 juli 2027"]) assert.ok(text.includes(date), `${zone} ${date}: ${text}`);
    assert.doesNotMatch(text, /29 juni|14 juli/);
    assert.match(await read(InvoicesPage()), /Periode 1 juni 2027 – 30 juni 2027 Vervaldatum 15 juli 2027/);
  }
});

test("just after midnight a client can no longer ask for yesterday", async (t) => {
  await clientLogin();
  nowIs(t, "2027-07-01", "00:30");
  const html = await show(await RequestPage(query as never), "/client/request");
  const earliest = [...html.matchAll(/<input[^>]*type="date"[^>]*>/g)].map(([tag]) => tag.match(/min="([^"]*)"/)?.[1]);
  assert.ok(earliest.length > 0);
  assert.deepEqual([...new Set(earliest)], ["2027-07-01"]);
});
