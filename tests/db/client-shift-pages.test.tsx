/** What a client reads about a shift, on the four screens that show one, and what a chef sees in "Mijn shifts". */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import ChefShiftsPage from "@/app/(chef)/chef/shifts/page";
import ClientDashboardPage from "@/app/(client)/client/page";
import ClientShiftHubPage from "@/app/(client)/client/shifts/[shiftId]/page";
import ClientShiftsPage from "@/app/(client)/client/shifts/page";
import ClientWeekPage from "@/app/(client)/client/week/page";
import { db } from "@/lib/db/client";
import { clientShiftChangeRequests, shifts } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { actor, ask, refusal } from "./_tools";

useDatabase();

const flags = env as Record<string, unknown>;
const SWITCHES = ["CLIENT_TERMS_ENABLED", "WAADI_NOTICE_ENABLED", "CLIENT_CANCEL_FEE_ENABLED"];
const switches = (on: boolean) => SWITCHES.forEach((name) => (on ? (flags[name] = "true") : delete flags[name]));
afterEach(() => switches(false));

const HOUR = 3600_000;

/** The words on the screen, without tags. */
async function read(page: Promise<ReactElement>): Promise<string> {
  return renderToStaticMarkup(await page)
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[\s\u00a0]+/g, " ");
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

/* ----- what was agreed ------------------------------------------------------ */

const DETAIL = "onze.dienst_detail";
const AGREED = {
  agreedClientRateCents: 4500,
  termsVersion: "1.0",
  confirmedAt: new Date("2026-12-21T23:30:00Z"), // 22 December in Amsterdam
};

/** A shift after 2026, with everything on it that is not for the client. */
async function agreedShift(clientId: string, v: Partial<typeof shifts.$inferInsert> = {}) {
  return makeShift({
    clientId,
    startsAt: new Date("2099-03-01T09:00:00Z"),
    status: "filled",
    clientRateCents: 6111,
    chefRateCents: 2777,
    notes: "Betaalt altijd laat",
    ...v,
  });
}

test("the client reads the agreed rate, the day and the version of the terms with every chef who comes", async () => {
  switches(true);
  const client = await clientLogin();
  const shift = await agreedShift(client.id, { headcount: 4 });
  const hidden = { notes: "Liever niet sturen", agreedClientRateCents: 4999, termsVersion: "0.8" };
  const confirmed = await makeChef({ fullName: "Komt Zeker", employmentType: "payroll" });
  const invoices = await makeChef({ fullName: "Eigen Zaak", employmentType: "zzp" });
  const worked = await makeChef({ fullName: "Was Er", employmentType: "both" });
  const put = (chefId: string, hour: number, v: Partial<Parameters<typeof makePlacement>[0]>) =>
    makePlacement({ shiftId: shift.id, chefId, createdAt: new Date(Date.UTC(2026, 11, 1, hour)), ...AGREED, ...v });
  await put(confirmed.id, 9, { status: "confirmed" });
  await put(invoices.id, 10, { status: "confirmed", termsVersion: "0.9" });
  await put(worked.id, 11, { status: "completed" });
  // What an earlier booking left behind is not what was agreed now.
  for (const status of ["proposed", "accepted", "cancelled"] as const) {
    await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status, ...hidden });
  }

  const text = await hub(shift.id);
  assert.equal(text.match(/Tarief € 45,00 per uur, exclusief btw/g)?.length, 3);
  assert.equal(text.match(/Bevestigd op 22 december 2026/g)?.length, 3);
  assert.match(text, /Algemene voorwaarden versie 1\.0/);
  assert.match(text, /Algemene voorwaarden versie 0\.9\. Vraag kantoor om de tekst van deze versie/);
  assert.equal(text.match(/artikel 12c van de Waadi/g)?.length, 2);
  const html = renderToStaticMarkup(
    await ClientShiftHubPage({ params: Promise.resolve({ shiftId: shift.id }), searchParams: Promise.resolve({}) }),
  );
  assert.doesNotMatch(html, /27[.,]77|2777|61[.,]11|49[.,]99|0\.8|altijd laat|Liever niet/);

  const ctx = await actor({ kind: "client", entityId: client.id });
  const { data, summary } = await ask<{ team: Record<string, unknown>[] }>(DETAIL, { shiftId: shift.id }, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(data.team[0]).replace(/\u00a0/g, " ")), {
    chef: "Komt Zeker",
    status: "bevestigd",
    uren: null,
    tarief: "€ 45,00 per uur, exclusief btw",
    bevestigdOp: "22 december 2026",
    algemeneVoorwaarden: "versie 1.0",
  });
  assert.deepEqual(Object.keys(data.team[3]!), ["chef", "status", "uren"]);
  assert.doesNotMatch(JSON.stringify(data) + summary, /27[.,]77|2777|61[.,]11|49[.,]99|0\.8|altijd laat|Liever niet/);
});

test("with the switches off the client sees the shift as it was, also with an agreement on record", async () => {
  const client = await clientLogin();
  const shift = await agreedShift(client.id);
  const chef = await makeChef({ fullName: "Komt Zeker", employmentType: "payroll" });
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "confirmed", ...AGREED });
  assert.doesNotMatch(await hub(shift.id), /Tarief|Bevestigd op|voorwaarden|Waadi|€|Kosten|kosteloos/);

  const ctx = await actor({ kind: "client", entityId: client.id });
  const { data } = await ask<{ team: object[] }>(DETAIL, { shiftId: shift.id }, ctx);
  assert.deepEqual(data.team, [{ chef: "Komt Zeker", status: "bevestigd", uren: null }]);
  assert.ok(!("nuAnnuleren" in data));
});

test("a shift without anything on record shows no date as if the client agreed", async () => {
  switches(true);
  const client = await clientLogin();
  const shift = await agreedShift(client.id);
  const chef = await makeChef();
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed", confirmedAt: AGREED.confirmedAt });
  assert.doesNotMatch(await hub(shift.id), /Tarief|Bevestigd op|voorwaarden versie/);
});

test("the shift of another client does not exist, on the page or for the assistant", async () => {
  switches(true);
  const client = await clientLogin();
  const theirs = await agreedShift((await makeClient()).id);
  const page = (shiftId: string) => redirectOf(hub(shiftId)).catch((e: { digest?: string }) => e.digest);
  assert.match(String(await page(theirs.id)), /404|NOT_FOUND/);
  const ctx = await actor({ kind: "client", entityId: client.id });
  assert.match(await refusal(DETAIL, { shiftId: theirs.id }, ctx), /hoort niet bij jullie/);
});

test("the assistant names the same costs of cancelling as the form", async () => {
  switches(true);
  const client = await clientLogin();
  const shift = await agreedShift(client.id, { startsAt: new Date(Date.now() + 30 * HOUR) });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "confirmed", ...AGREED });
  const costs = /Kosten als je nu annuleert: € 180,00, exclusief btw\. .*? voor 1 chef\. Vanaf [^.]+ is het 100%\./;
  const onPage = (await hub(shift.id)).match(costs)?.[0];
  assert.ok(onPage);

  const ctx = await actor({ kind: "client", entityId: client.id });
  const said = async (shiftId: string) =>
    (await ask<{ nuAnnuleren?: string }>(DETAIL, { shiftId }, ctx)).data.nuAnnuleren?.replace(/\u00a0/g, " ");
  assert.equal(await said(shift.id), `${onPage} Kantoor bevestigt de annulering en de kosten.`);

  const over = await agreedShift(client.id, { startsAt: new Date(Date.now() - HOUR) });
  const off = await agreedShift(client.id, { status: "cancelled" });
  assert.deepEqual([await said(over.id), await said(off.id)], [undefined, undefined]);
});
