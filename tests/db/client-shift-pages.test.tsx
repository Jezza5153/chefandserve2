/** What a client reads about a shift, on the four screens that show one, and what a chef sees in "Mijn shifts". */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import ChefShiftsPage from "@/app/(chef)/chef/shifts/page";
import ClientDashboardPage from "@/app/(client)/client/page";
import ClientShiftHubPage from "@/app/(client)/client/shifts/[shiftId]/page";
import ClientShiftsPage from "@/app/(client)/client/shifts/page";
import ClientWeekPage from "@/app/(client)/client/week/page";
import { db } from "@/lib/db/client";
import { clientShiftChangeRequests } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, signIn } from "../_support/factories";

useDatabase();

const HOUR = 3600_000;

/** The words on the screen, without tags. */
async function read(page: Promise<ReactElement>): Promise<string> {
  return renderToStaticMarkup(await page)
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

async function clientLogin() {
  const user = await signIn({ role: "client_user", grants: [], user: { kind: "client" } });
  return makeClient({ userId: user.id, onboardingStatus: "submitted" });
}

const list = () => read(ClientShiftsPage());
const dashboard = () => read(ClientDashboardPage());
const week = (startsAt: Date) =>
  read(ClientWeekPage({ searchParams: Promise.resolve({ week: startsAt.toISOString().slice(0, 10) }) }));
const hub = (shiftId: string, query: { ok?: string; err?: string } = {}) =>
  read(ClientShiftHubPage({ params: Promise.resolve({ shiftId }), searchParams: Promise.resolve(query) }));

test("a chef who declined does not hide the chef who is confirmed", async () => {
  const client = await clientLogin();
  const shift = await makeShift({ clientId: client.id, status: "filled" });
  const declined = await makeChef({ fullName: "Weg Gezegd" });
  const confirmed = await makeChef({ fullName: "Komt Zeker" });
  await makePlacement({ shiftId: shift.id, chefId: confirmed.id, status: "confirmed" });
  await makePlacement({ shiftId: shift.id, chefId: declined.id, status: "rejected" });

  for (const text of [await list(), await week(shift.startsAt), await dashboard()]) {
    assert.match(text, /Komt Zeker/);
    assert.match(text, /Shift bevestigd/);
    assert.doesNotMatch(text, /Weg Gezegd|niet beschikbaar/);
  }
  assert.match(await hub(shift.id), /Shift bevestigd Wat gebeurt er nu\?/);
});

test("hours to sign show up although another chef dropped out", async () => {
  const client = await clientLogin();
  const startsAt = new Date(Date.now() - 10 * HOUR);
  const shift = await makeShift({ clientId: client.id, status: "filled", startsAt });
  const worked = await makeChef();
  const cancelled = await makeChef();
  const placement = await makePlacement({ shiftId: shift.id, chefId: worked.id, status: "completed" });
  await makePlacement({ shiftId: shift.id, chefId: cancelled.id, status: "cancelled" });
  await makeHours({
    placementId: placement.id,
    shiftId: shift.id,
    chefId: worked.id,
    clientId: client.id,
    status: "submitted",
  });

  assert.match(await list(), /Uren wachten op jouw akkoord/);
  assert.match(await week(startsAt), /Uren wachten op jouw akkoord/);
  const text = await hub(shift.id);
  assert.match(text, /Uren wachten op jouw akkoord/);
  assert.match(text, /Bekijk & controleer uren/);
});

test("hours of a chef who no longer works the shift do not set its status", async () => {
  const client = await clientLogin();
  const shift = await makeShift({ clientId: client.id, status: "filled" });
  const before = await makeChef();
  const now = await makeChef();
  const old = await makePlacement({ shiftId: shift.id, chefId: before.id, status: "cancelled" });
  await makePlacement({ shiftId: shift.id, chefId: now.id, status: "confirmed" });
  await makeHours({
    placementId: old.id,
    shiftId: shift.id,
    chefId: before.id,
    clientId: client.id,
    status: "draft",
  });

  assert.match(await list(), /Shift bevestigd/);
  assert.match(await week(shift.startsAt), /Shift bevestigd/);
});

test("a cancelled shift reads as cancelled everywhere, whatever its chefs did", async () => {
  const client = await clientLogin();
  const shift = await makeShift({ clientId: client.id, status: "cancelled" });
  const chef = await makeChef();
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "rejected" });

  const text = await hub(shift.id);
  for (const page of [await list(), await week(shift.startsAt), text]) {
    assert.match(page, /Geannuleerd/);
    assert.doesNotMatch(page, /zoekt/);
  }
  assert.doesNotMatch(text, /Wijziging aanvragen|Annulering aanvragen|na de shift/);
  assert.match(
    await hub(shift.id, { err: "closed" }),
    /Je verzoek is niet verstuurd\. Deze shift is geannuleerd/,
  );
});

test("hours that were dropped do not hide the hours that wait for the client", async () => {
  const client = await clientLogin();
  const startsAt = new Date(Date.now() - 10 * HOUR);
  const shift = await makeShift({ clientId: client.id, status: "completed", startsAt });
  for (const status of ["submitted", "void"] as const) {
    const chef = await makeChef();
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    await makeHours({
      placementId: placement.id,
      shiftId: shift.id,
      chefId: chef.id,
      clientId: client.id,
      status,
    });
  }
  for (const text of [await list(), await week(startsAt), await hub(shift.id)]) {
    assert.match(text, /Uren wachten op jouw akkoord/);
  }
});

test("the role is written in words", async () => {
  const client = await clientLogin();
  const shift = await makeShift({ clientId: client.id, roleNeeded: "sous_chef", segment: "fine_dining" });
  const chef = await makeChef();
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "confirmed", confirmedAt: new Date() });
  for (const text of [await dashboard(), await hub(shift.id), await list(), await week(shift.startsAt)]) {
    assert.match(text, /Sous-chef/);
    assert.doesNotMatch(text, /sous_chef|fine_dining/);
  }
});

test("a concept is invisible to the client", async () => {
  const client = await clientLogin();
  const shift = await makeShift({ clientId: client.id });
  const chef = await makeChef({ fullName: "Alleen Idee" });
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "draft" });

  for (const text of [await list(), await week(shift.startsAt), await dashboard(), await hub(shift.id)]) {
    assert.doesNotMatch(text, /Alleen Idee|draft/);
  }
  assert.match(await hub(shift.id), /Wacht op planning/);
});

test("a concept is invisible to the chef", async () => {
  const user = await signIn({ user: { kind: "chef" } });
  const chef = await makeChef({ userId: user.id });
  const idea = await makeClient({ companyName: "Hotel Idee" });
  const real = await makeClient({ companyName: "Hotel Echt" });
  const [a, b] = [await makeShift({ clientId: idea.id }), await makeShift({ clientId: real.id })];
  await makePlacement({ shiftId: a.id, chefId: chef.id, status: "draft" });
  await makePlacement({ shiftId: b.id, chefId: chef.id, status: "proposed" });

  const text = await read(ChefShiftsPage());
  assert.match(text, /Hotel Echt/);
  assert.doesNotMatch(text, /Hotel Idee|draft/);
});

test("a shift that has begun offers no change or cancel form, and says why", async () => {
  const client = await clientLogin();
  const shift = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() - HOUR) });
  const text = await hub(shift.id);
  assert.doesNotMatch(text, /Wijziging aanvragen|Annulering aanvragen/);
  assert.match(text, /al begonnen of voorbij/);
  assert.match(
    await hub(shift.id, { err: "closed" }),
    /Je verzoek is niet verstuurd\. Deze shift is al begonnen of voorbij/,
  );
});

test("'verstuurd' is only shown while there is a request", async () => {
  const client = await clientLogin();
  const shift = await makeShift({ clientId: client.id });
  assert.doesNotMatch(await hub(shift.id, { ok: "cancel" }), /is verstuurd/);
  await db
    .insert(clientShiftChangeRequests)
    .values({ shiftId: shift.id, clientId: client.id, kind: "cancel", reason: "Evenement gaat niet door" });
  assert.match(await hub(shift.id, { ok: "cancel" }), /annuleringsverzoek is verstuurd/);
});
