/** How many hours wait for a client's signature: the same in the menu, on the page, on the dashboard and for the assistant. */
import { newPageView } from "./_request-cache";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import ClientDashboardPage from "@/app/(client)/client/page";
import ClientHoursToSignPage from "@/app/(client)/client/hours/page";
import ClientLayout from "@/app/(client)/layout";
import { db } from "@/lib/db/client";
import { shiftHours, shiftHourSurcharges } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { onFetch } from "../_support/preload";
import { show, words } from "./_chef-portal";
import { actor, ask } from "./_tools";

useDatabase();
const settings = env as Record<string, unknown>;
afterEach(() => void delete settings.CLIENT_PORTAL_NEW_ENABLED);
const newPortal = () => void (settings.CLIENT_PORTAL_NEW_ENABLED = "true");

async function clientLogin() {
  const user = await signIn({ user: { kind: "client" } });
  return makeClient({ userId: user.id, onboardingStatus: "submitted" });
}
type Hours = Parameters<typeof makeHours>[0];
/** Hours on a shift of this client, by a chef with this name. */
async function hours(clientId: string, day: string, chefName: string, more: Partial<Hours> = {}) {
  const startsAt = parseDutchDateTime(day, "17:00")!;
  const endsAt = parseDutchDateTime(day, "23:00")!;
  const shift = await makeShift({ clientId, status: "completed", startsAt, endsAt });
  const chef = await makeChef({ fullName: chefName });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
  await makeHours({
    placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId, status: "submitted",
    startedAt: startsAt, endedAt: endsAt, workedMinutes: 330, ...more,
  });
  return shift;
}
const inMenu = async (path = "/client", children: React.ReactNode = <p>Pagina</p>) => {
  newPageView();
  return show(await ClientLayout({ children }), path);
};
const page = async () => {
  newPageView();
  return show(await ClientHoursToSignPage(), "/client/hours");
};
/** The bar at the bottom of a phone. */
const bar = (html: string) => html.match(/<nav class="fixed.*?<\/nav>/s)?.[0] ?? "";

test("menu, page, dashboard and assistant say the same number, without the hours of another client", async () => {
  newPortal();
  const client = await clientLogin();
  const other = await makeClient();
  await hours(client.id, "2026-10-05", "Chef Oud");
  const newest = await hours(client.id, "2026-10-12", "Chef Nieuw");
  await hours(client.id, "2026-10-19", "Chef Klaar", { status: "client_signed" });
  await hours(other.id, "2026-10-19", "Chef Elders");

  assert.match(words(bar(await inMenu())), /Vandaag Uren tekenen 2 , 2 wachten op je Shifts Aanvragen Meer/);
  const list = await page();
  assert.match(words(list), /2 uurbriefjes wachten op je akkoord.*Chef Nieuw ma 12 okt · 17:00–23:00 5 uur 30 min gewerkt.*Chef Oud/);
  assert.doesNotMatch(list, /Klaar|Elders/);
  assert.match(list, new RegExp(`href="/client/shifts/${newest.id}/hours"[^>]*>Bekijk en teken`));
  newPageView();
  const dashboard = await show(await ClientDashboardPage(), "/client");
  assert.match(words(dashboard), / 2 Uren te tekenen .*2 uurbriefjes wachten op akkoord/);
  assert.match(dashboard, /href="\/client\/hours"[^>]*>Uren tekenen/);
  newPageView();
  const { data } = await ask("onze.uren", {}, await actor({ kind: "client", entityId: client.id }));
  assert.deepEqual((data.toSign as { chef: string }[]).map((r) => r.chef), ["Chef Oud", "Chef Nieuw"]);
});

test("with nothing to sign the menu shows no number and the page says so", async () => {
  newPortal();
  await clientLogin();
  assert.match(words(bar(await inMenu())), /Vandaag Uren tekenen Shifts/);
  assert.match(words(await page()), /Er wachten geen uren op je/);
});

test("a login without a client has the menu without a number, and nothing to sign", async () => {
  newPortal();
  await hours((await makeClient()).id, "2026-10-05", "Chef Elders");
  await signIn({ user: { kind: "client" } });
  assert.match(words(bar(await inMenu())), /Vandaag Uren tekenen Shifts/);
  newPageView();
  assert.equal(await redirectOf(ClientHoursToSignPage()), "/client");
});

test("the number in the menu costs no second look at the same hours", async (t) => {
  newPortal();
  const client = await clientLogin();
  await hours(client.id, "2026-10-12", "Chef Nieuw");
  let looked = 0;
  t.after(onFetch((_url, init) => {
    const { query = "", params = [] } = JSON.parse(String(init?.body)) as { query?: string; params?: unknown[] };
    if (query.includes('"shift_hours"."status"') && params.includes("submitted")) looked++;
    return undefined;
  }));
  newPageView();
  await ClientHoursToSignPage();
  await ClientLayout({ children: null });
  assert.equal(looked, 1);
});

test("the menu says which page is open, also on the pages under it", async () => {
  newPortal();
  await clientLogin();
  const current = (html: string) => [...html.matchAll(/<a[^>]*aria-current="page"[^>]*href="([^"]*)"|<a[^>]*href="([^"]*)"[^>]*aria-current="page"/g)].map((m) => m[1] ?? m[2]);
  for (const [path, tab] of [
    ["/client", "/client"],
    ["/client/hours", "/client/hours"],
    ["/client/shifts/0/hours", "/client/shifts"],
    ["/client/requests", "/client/requests"],
    ["/client/request", "/client/request"],
  ] as const) {
    assert.deepEqual([...new Set(current(await inMenu(path)))], [tab], path);
  }
});

test("every page of the client is in the menu, and 'Meer' is a dialog that closes", async () => {
  newPortal();
  await clientLogin();
  const html = await inMenu();
  const sheet = html.match(/<dialog[^>]*>.*<\/dialog>/s)![0];
  const links = (part: string) => [...part.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(links(bar(html)), ["/client", "/client/hours", "/client/shifts", "/client/requests"]);
  assert.deepEqual(links(sheet).sort(), [
    "/client/calendar", "/client/invoices", "/client/notifications", "/client/privacy", "/client/profile",
    "/client/request", "/client/templates", "/client/week",
  ]);
  assert.match(sheet, /aria-labelledby="([^"]+)".*id="\1"[^>]*>Meer</s);
  assert.match(sheet, /<button[^>]*>Sluiten/);
});

test("with the switch off the menu is as it was and the new page is not there", async () => {
  await clientLogin();
  const html = await inMenu();
  assert.equal(bar(html), "");
  assert.match(words(html), /Dashboard Mijn week Komende shifts Vaste shifts Mijn aanvragen Nieuwe aanvraag Facturen Agenda Meldingen Mijn profiel Privacy/);
  assert.doesNotMatch(html, /\/client\/hours/);
  await assert.rejects(ClientHoursToSignPage(), /404|NOT_FOUND/i);
  newPageView();
  assert.doesNotMatch(await show(await ClientDashboardPage(), "/client"), /\/client\/hours/);
});

test("what the assistant calls spent holds the surcharges, as the dashboard does", async () => {
  const client = await clientLogin();
  await hours(client.id, "2026-12-01", "Chef Nieuw", { status: "admin_approved", adminApprovedAt: new Date(), workedMinutes: 480, clientRateCents: 4500 });
  const [row] = await db.select({ id: shiftHours.id }).from(shiftHours);
  await db.insert(shiftHourSurcharges).values({
    shiftHoursId: row!.id, ruleCode: "zondag", label: "Zondag", minutes: 480, clientPctBps: 5000, chefPctBps: 0,
    baseClientRateCents: 4500, baseChefRateCents: 2800, clientAmountCents: 18000, chefAmountCents: 0,
  });
  newPageView();
  assert.match(words(await show(await ClientDashboardPage(), "/client")), /€ 540/);
  const { data } = await ask("onze.uren", {}, await actor({ kind: "client", entityId: client.id }));
  assert.equal(data.spend30dEur, "€ 540");
});
