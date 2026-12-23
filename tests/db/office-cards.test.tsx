/** The cards and drawers of the office: who gets which button, and what is counted. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ReactNode } from "react";

import { Klant360 } from "@/app/(admin)/admin/business/clients/[id]/_components/Klant360";
import { BeschikbareChefsTable } from "@/app/(admin)/admin/business/roster/_components/BeschikbareChefsTable";
import PlanbordPage from "@/app/(admin)/admin/business/roster/planbord/page";
import { ChefCard } from "@/components/ChefCard";
import { EmergencyDrawer } from "@/components/dashboard/drawer/EmergencyDrawer";
import { OpenShiftDrawer } from "@/components/dashboard/drawer/OpenShiftDrawer";
import { QueueDrawer } from "@/components/dashboard/drawer/QueueDrawer";
import { OpsCard } from "@/components/dashboard/OpsCard";
import { chefHistoryAtClientForAi } from "@/lib/ai/read-model/chef-client-history";
import { db } from "@/lib/db/client";
import { chefEvents, chefs, chefSubmissions, escalations } from "@/lib/db/schema";
import { getChefCards } from "@/lib/domain/chef-cards";
import { getChefWorkSummary } from "@/lib/domain/chef-history";
import { buildClientTrends, getClientSummary } from "@/lib/domain/client-history";
import { countNoShows } from "@/lib/domain/platform-rollups";
import { getPlannerCockpit, getPlannerReport } from "@/lib/domain/planner-intel";
import { addDaysToKey, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, signIn } from "../_support/factories";
import { show, words } from "./_chef-portal";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
const html = (part: ReactNode) => show(part, "/admin/business");
const buttons = (page: string) => [...page.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map((m) => words(m[1]!).trim());
/** Sees the dashboard, but plans nothing and approves nothing. */
const viewer = () => signIn({ role: "boekhouder", grants: ["cockpit.read", "hours.read"] });

/** What the first of these components on a page is given. */
function propsOf(node: unknown, component: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map((part) => propsOf(part, component)).find(Boolean);
  const { type, props } = (node ?? {}) as { type?: unknown; props?: Record<string, unknown> };
  return type === component ? props : props && propsOf(props.children, component);
}

/** One of every thing that waits in a drawer. */
async function waiting() {
  const signed = await makeJob({ placement: { status: "completed" } });
  await makeHours({
    placementId: signed.placement.id, shiftId: signed.shift.id, chefId: signed.chef.id, clientId: signed.client.id,
    status: "client_signed",
  });
  const accepted = await makeJob({ shift: { status: "open" }, placement: { status: "accepted" } });
  const proposed = await makeJob({ shift: { status: "open" }, placement: { status: "proposed" } });
  const [alarm] = await db
    .insert(escalations)
    .values({ shiftId: proposed.shift.id, kind: "unassigned_soon", reason: "Nog niemand" })
    .returning();
  const candidate = await makeChef({ vakniveau: "sous_chef" });
  const drawers = async () => {
    const pages = [
      await QueueDrawer({ kind: "hours_to_approve" }),
      await QueueDrawer({ kind: "accepted_unconfirmed" }),
      await QueueDrawer({ kind: "proposed_no_response" }),
      await EmergencyDrawer({ escalationId: alarm!.id }),
      await OpenShiftDrawer({ shiftId: proposed.shift.id }),
    ];
    return Promise.all(pages.map(html));
  };
  return { drawers, signed, accepted, proposed, candidate };
}

/* ----- buttons ------------------------------------------------------------- */

test("somebody who only looks along sees who is waiting, without the buttons", async () => {
  const w = await waiting();
  await viewer();
  const pages = await w.drawers();
  assert.ok(words(pages[0]!).includes(w.signed.chef.fullName));
  assert.ok(words(pages[1]!).includes(w.accepted.chef.fullName));
  assert.ok(words(pages[2]!).includes(w.proposed.chef.fullName));
  assert.ok(words(pages[4]!).includes(w.candidate.fullName));
  assert.deepEqual(pages.flatMap(buttons), []);
  // The page of a shift is only open to who may plan.
  assert.ok(!pages.join("").includes("/admin/business/shifts/"));
  assert.ok(!pages.join("").includes("/admin/business/chefs/"), "nor the page of a chef");
  assert.doesNotMatch(words(pages[2]!), /log telt mee/);
});

test("approving hours and planning are two rights", async () => {
  const w = await waiting();
  await signIn({ role: "urencontrole", grants: ["cockpit.read", "hours.approve"] });
  assert.deepEqual((await w.drawers()).map((page) => new Set(buttons(page)).size), [1, 0, 0, 0, 0]);
});

test("the owner has every button", async () => {
  const w = await waiting();
  await signIn({ role: "owner" });
  const [hours, accepted, proposed, alarm, open] = (await w.drawers()).map(buttons);
  assert.deepEqual(hours, ["Keur uren"]);
  assert.deepEqual(accepted, ["Bevestig"]);
  assert.deepEqual(proposed, ["Log"]);
  assert.deepEqual(alarm, ["Markeer opgelost", "Sluit als loos alarm"]);
  assert.ok(open!.includes("Stel voor") && open!.includes("Log"));
  for (const i of [2, 4]) assert.match((await w.drawers())[i]!, />Wil teruggebeld worden</);
  assert.ok((await w.drawers())[4]!.includes(`/admin/business/chefs/${w.candidate.id}`));
});

for (const [role, grants, mayOpen] of [
  ["meekijker", ["roster.read"], false],
  ["owner", undefined, true],
] as const) {
  test(`free chefs on the roster: the ${role} ${mayOpen ? "can" : "cannot"} open the page of a chef`, async () => {
    const chef = await makeChef();
    await signIn({ role, grants: grants && [...grants] });
    const rows = [{ id: chef.id, fullName: chef.fullName, niveau: null, skills: [], locatie: null, phone: null }];
    const table = (cards?: Awaited<ReturnType<typeof getChefCards>>) => BeschikbareChefsTable({ rows, total: 1, cards });
    const page = await html(await table());
    assert.ok(words(page).includes(chef.fullName));
    assert.equal(page.includes(`/admin/business/chefs/${chef.id}`), mayOpen);
    // The pop-up only opens in a browser; this is what it gets.
    assert.equal(propsOf(await table(await getChefCards([chef.id])), ChefCard)?.mayOpen, mayOpen);
  });
}

test("a number written as 06 opens the right WhatsApp chat", async () => {
  await signIn({ role: "owner" });
  const phone = "06-00000000";
  const { shift } = await makeJob({ shift: { status: "open" }, placement: { status: "proposed" } });
  await db.update(chefs).set({ phone });
  await makeChef({ vakniveau: "sous_chef", phone });
  const link = 'href="https://wa.me/31600000000"';
  assert.ok((await html(await QueueDrawer({ kind: "proposed_no_response" }))).includes(link));
  assert.ok((await html(await OpenShiftDrawer({ shiftId: shift.id }))).includes(link));
});

test("a card without an address is only the number", async () => {
  const card = { icon: "clock", label: "Uren", value: 3, cta: "Naar uren" } as const;
  assert.match(await html(<OpsCard {...card} href="/admin/business/hours" />), /<a [^>]*href="\/admin\/business\/hours".*Naar uren/s);
  const plain = await html(<OpsCard {...card} />);
  assert.equal(words(plain).trim(), "Uren 3");
  assert.ok(!plain.includes("<a "));
});

/* ----- cancelled shifts ---------------------------------------------------- */

test("a cancelled shift asks nobody for anything any more", async () => {
  await signIn({ role: "owner" });
  const accepted = await makeJob({ shift: { status: "cancelled" }, placement: { status: "accepted" } });
  await makeJob({ shift: { status: "cancelled" }, placement: { status: "proposed" } });
  await makeChef({ vakniveau: "sous_chef" });
  const [alarm] = await db
    .insert(escalations)
    .values({ shiftId: accepted.shift.id, kind: "unassigned_soon", reason: "Nog niemand" })
    .returning();

  assert.match(words(await html(await QueueDrawer({ kind: "accepted_unconfirmed" }))), /Niets meer te bevestigen/);
  assert.match(words(await html(await QueueDrawer({ kind: "proposed_no_response" }))), /Geen openstaande voorstellen/);
  const open = await html(await OpenShiftDrawer({ shiftId: accepted.shift.id }));
  assert.match(words(open), /geannuleerd/);
  assert.deepEqual(buttons(open), []);
  const emergency = await html(await EmergencyDrawer({ escalationId: alarm!.id }));
  assert.match(words(emergency), /geen vervanger meer nodig/);
  assert.ok(!emergency.includes("drawer=open-shift"));
  assert.ok(buttons(emergency).includes("Markeer opgelost"), "the alarm itself can still be closed");

  const c = await getPlannerCockpit();
  assert.deepEqual([c.acceptedUnconfirmed, c.proposedPending, c.toConfirm.length, c.awaitingChef.length], [0, 0, 0, 0]);
});

/* ----- words for money ----------------------------------------------------- */

test("revenue minus the hourly rate of the chef is called tariefmarge", async (t) => {
  await signIn({ role: "owner" });
  const settings = env as Record<string, unknown>;
  settings.MATCHING_MARGIN_GUARD_ENABLED = "true";
  t.after(() => void delete settings.MATCHING_MARGIN_GUARD_ENABLED);
  const place = { latitude: "52.37", longitude: "4.89" };
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, clientRateCents: 4500, chefRateCents: 2800, ...place });
  await makeChef({ vakniveau: "sous_chef", hourlyRateMinCents: 2800 });
  await makeChef({ vakniveau: "sous_chef", hourlyRateMinCents: 6000 });
  await makeChef({ vakniveau: "sous_chef", hourlyRateMinCents: 2800, latitude: "52.09", longitude: "5.12", transportMode: "car" });
  const drawer = words(await html(await OpenShiftDrawer({ shiftId: shift.id })));
  assert.match(drawer, /tariefmarge €136,00/);
  assert.match(drawer, /tariefmarge na reiskosten €/);
  assert.match(drawer, /tariefmarge negatief bij 1 kandidaat/);
  assert.match(drawer, /Tariefmarge negatief — toch voorstellen/);
  assert.doesNotMatch(drawer, /\bmarge\b/i);

  const job = await makeJob({ placement: { status: "completed" } });
  await makeHours({ placementId: job.placement.id, shiftId: job.shift.id, chefId: job.chef.id, clientId: job.client.id });
  const card = words(await html(<Klant360 clientSummary={await getClientSummary(job.client.id)} clientTrends={buildClientTrends([])} />));
  assert.match(card, /Tariefmarge € ?136,00 uurtarief chefs € ?224,00/);
  assert.doesNotMatch(card, /\bmarge\b|loonkost|gefactureerd/i);
});

/* ----- figures ------------------------------------------------------------- */

test("a no-show the office reported is one on the chef's page, and not a cancellation too", async () => {
  const past = { startsAt: new Date(Date.now() - 5 * 86_400_000) };
  const job = await makeJob({ shift: past, placement: { status: "cancelled" } });
  await db.insert(chefEvents).values({
    chefId: job.chef.id, eventType: "shift_cancelled_by_chef", entityType: "placement", entityId: job.placement.id,
    payload: { reason: "no_show" },
  });
  const cancelled = await makeShift({ clientId: job.client.id, ...past });
  await makePlacement({ shiftId: cancelled.id, chefId: job.chef.id, status: "cancelled" });

  const s = await getChefWorkSummary(job.chef.id);
  assert.deepEqual([s.noShowCount, s.cancelledCount], [1, 1]);
  assert.equal(s.noShowCount, await countNoShows(new Date(0), new Date(), job.chef.id));
  const at = (clientId: string) => countNoShows(new Date(0), new Date(), job.chef.id, clientId);
  const other = await makeClient();
  assert.deepEqual([await at(job.client.id), await at(other.id)], [1, 0]);
  const told = async (clientId: string) => (await chefHistoryAtClientForAi(job.chef.id, clientId))!;
  const [here, there] = [await told(job.client.id), await told(other.id)];
  assert.deepEqual([here.noShows, here.geannuleerd, there.noShows, there.geannuleerd], [1, 1, 0, 0]);
});

test("open places: what was asked minus who is confirmed, up to midnight of the seventh day", async () => {
  const now = dutch("2027-03-25", "15:00");
  const client = await makeClient();
  const shift = (day: string, time: string, v: object = {}) => makeShift({ clientId: client.id, startsAt: dutch(day, time), ...v });
  const tonight = await shift("2027-03-25", "18:00", { headcount: 3 });
  for (const status of ["confirmed", "accepted", "cancelled"] as const) {
    await makePlacement({ shiftId: tonight.id, chefId: (await makeChef()).id, status });
  }
  // More chefs than asked for: the extra one fills no place of another shift.
  const full = await shift("2027-03-26", "18:00");
  for (let i = 0; i < 2; i++) await makePlacement({ shiftId: full.id, chefId: (await makeChef()).id });
  await shift("2027-03-26", "18:00", { status: "cancelled" });
  await shift("2027-03-31", "23:30");
  await shift("2027-04-01", "00:30");

  const c = await getPlannerCockpit(now);
  assert.deepEqual(c.open48h.map((s) => [s.id, s.confirmed, s.open]), [[tonight.id, 1, 2]]);
  assert.equal(c.open48hSlots, 2);
  assert.equal(c.open7dCount, 2);
});

test("the drawer of a shift counts a chef who already worked as a filled place", async () => {
  await signIn({ role: "owner" });
  const { shift } = await makeJob({ shift: { status: "open", headcount: 3 }, placement: { status: "completed" } });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "confirmed" });
  const page = words(await html(await OpenShiftDrawer({ shiftId: shift.id })));
  assert.match(page, /Mist 1 chef · 2\/3 bevestigd/);
});

test("the plan board asks a chef only for places that are still free", async () => {
  await signIn({ role: "owner" });
  const day = { startsAt: dutch("2027-07-06", "18:00"), endsAt: dutch("2027-07-06", "23:00") };
  const worked = await makeJob({ shift: { ...day, status: "completed" }, placement: { status: "completed" } });
  const cancelled = await makeJob({ shift: { ...day, status: "cancelled" }, placement: { status: "cancelled" } });
  const board = async () => words(await html(await PlanbordPage({ searchParams: Promise.resolve({ week: "2027-07-06" }) })));
  const page = await board();
  assert.ok(page.includes(worked.chef.fullName));
  assert.match(page, /Gewerkt/);
  assert.ok(!page.includes(cancelled.client.companyName));
  assert.doesNotMatch(page, /sleep chef/);

  await makeShift({ ...day, clientId: worked.client.id });
  assert.match(await board(), /sleep chef/);
});

test("the planner's report is about whole Dutch days, and cancelled shifts and requests are not in it", async () => {
  // The clock goes forward in the last week and in the thirty days.
  const now = dutch("2027-04-02", "11:00");
  const today = "2027-04-02";
  const client = await makeClient();
  const on = (day: string, time: string, v: object = {}) => makeShift({ clientId: client.id, startsAt: dutch(day, time), ...v });
  const yesterday = await on(addDaysToKey(today, -1), "23:30", { headcount: 1 });
  for (let i = 0; i < 2; i++) await makePlacement({ shiftId: yesterday.id, chefId: (await makeChef()).id, status: "completed" });
  await on(addDaysToKey(today, -30), "00:30");
  await on(addDaysToKey(today, -31), "23:30");
  await on(today, "00:30");
  await on(addDaysToKey(today, -3), "12:00", { status: "cancelled" });
  await on(addDaysToKey(today, -3), "12:00", { status: "request" });

  const applied = (day: string, time: string) =>
    db.insert(chefSubmissions).values({ externalId: `${day} ${time}`, rawPayload: {}, createdAt: dutch(day, time) });
  await applied(today, "00:30");
  await applied(addDaysToKey(today, -1), "23:30");
  await applied(addDaysToKey(today, -7), "00:30");
  await applied(addDaysToKey(today, -8), "23:30");
  await applied(addDaysToKey(today, -15), "23:30");

  const chef = await makeChef();
  const answered = (day: string, time: string, responseSeconds: number) =>
    db.insert(chefEvents).values({ chefId: chef.id, eventType: "proposal_accepted", responseSeconds, occurredAt: dutch(day, time) });
  await answered(addDaysToKey(today, -30), "00:30", 600);
  await answered(addDaysToKey(today, -31), "23:30", 60_000);
  await answered(today, "00:30", 60_000);

  const r = await getPlannerReport(now);
  assert.deepEqual([r.fillFilled, r.fillSlots, r.fillRate30d], [1, 2, 0.5]);
  assert.deepEqual([r.intakeThis7d, r.intakePrev7d], [2, 1]);
  assert.equal(r.medianResponseMin, 10);
});
