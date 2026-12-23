/** The cards and drawers of the office: who gets which button, and what is counted. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";

import { approveHoursFromDashboard, confirmFromDashboard, proposeFromDashboard } from "@/app/(admin)/admin/business/_actions";
import { Klant360 } from "@/app/(admin)/admin/business/clients/[id]/_components/Klant360";
import { BeschikbareChefsTable } from "@/app/(admin)/admin/business/roster/_components/BeschikbareChefsTable";
import { confirmWeekAction, draftChefAction, matchesForShiftAction, publishWeekAction } from "@/app/(admin)/admin/business/roster/planbord/actions";
import RosterPage from "@/app/(admin)/admin/business/roster/page";
import PlanbordPage from "@/app/(admin)/admin/business/roster/planbord/page";
import ShiftDetailPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import { ChefCard } from "@/components/ChefCard";
import { EmergencyDrawer } from "@/components/dashboard/drawer/EmergencyDrawer";
import { OpenShiftDrawer } from "@/components/dashboard/drawer/OpenShiftDrawer";
import { QueueDrawer } from "@/components/dashboard/drawer/QueueDrawer";
import { OpsCard } from "@/components/dashboard/OpsCard";
import { chefHistoryAtClientForAi } from "@/lib/ai/read-model/chef-client-history";
import { shiftDetailForAi } from "@/lib/ai/read-model/shift-detail";
import { suggestChefsForShift } from "@/lib/ai/read-model/staffing";
import { db } from "@/lib/db/client";
import { chefAvailability, chefEvents, chefs, chefSubmissions, escalations, placements, shiftHours } from "@/lib/db/schema";
import { getChefCards } from "@/lib/domain/chef-cards";
import { getChefWorkSummary } from "@/lib/domain/chef-history";
import { buildClientTrends, getClientSummary } from "@/lib/domain/client-history";
import { countNoShows } from "@/lib/domain/platform-rollups";
import { getPlannerCockpit, getPlannerReport } from "@/lib/domain/planner-intel";
import { getShiftTimeline } from "@/lib/domain/shift-timeline";
import { addDaysToKey, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails, transaction } from "../_support/preload";
import { show, words } from "./_chef-portal";

useDatabase();

/** A reader without a single right. */
const NOBODY = { userId: "", rights: new Set<string>() };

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

/* ----- what a check found -------------------------------------------------- */

const settings = env as Record<string, unknown>;
const hardLimits = (t: TestContext) => {
  settings.WORKING_TIME_HARDGATE_ENABLED = "true";
  t.after(() => void delete settings.WORKING_TIME_HARDGATE_ENABLED);
};
const DAY = "2027-07-06";
/** A shift on 6 July from ten to six, and a chef who worked until four that night. */
async function tired(v: Parameters<typeof makePlacement>[0]["status"] | null) {
  const chef = await makeChef({ vakniveau: "sous_chef", fullName: "Weinig Rust" });
  const client = await makeClient();
  const before = await makeShift({ clientId: client.id, startsAt: dutch("2027-07-05", "20:00"), endsAt: dutch(DAY, "04:00") });
  await makePlacement({ shiftId: before.id, chefId: chef.id });
  const shift = await makeShift({ clientId: client.id, startsAt: dutch(DAY, "10:00"), endsAt: dutch(DAY, "18:00"), headcount: 2 });
  const placement = v && (await makePlacement({ shiftId: shift.id, chefId: chef.id, status: v }));
  return { chef, client, shift, placement };
}
const board = async () => words(await html(await PlanbordPage({ searchParams: Promise.resolve({ week: DAY }) })));
const RUST = /rust[^.]*volgens dit systeem/;
const times = (text: string, pattern: RegExp) => text.match(new RegExp(pattern, "g"))?.length ?? 0;

test("too little rest stands once next to the chef in every drawer and on the plan board, and stops nothing yet", async () => {
  await signIn({ role: "owner" });
  const asked = await tired(null);
  const open = await html(await OpenShiftDrawer({ shiftId: asked.shift.id }));
  assert.equal(times(words(open), RUST), 1, words(open));
  assert.match(words(open), /Let op: [^.]*rust/);
  assert.ok(buttons(open).includes("Stel voor"));

  await makePlacement({ shiftId: asked.shift.id, chefId: asked.chef.id, status: "accepted" });
  const queue = await html(await QueueDrawer({ kind: "accepted_unconfirmed" }));
  assert.equal(times(words(queue), RUST), 1);
  assert.deepEqual(buttons(queue), ["Bevestig"]);

  await db.update(placements).set({ status: "draft" }).where(eq(placements.shiftId, asked.shift.id));
  const cards = await board();
  assert.equal(times(cards, RUST), 1);
  assert.match(cards, /Let op: [^.]*rust/);
  assert.doesNotMatch(cards, /Zo wordt dit niet gepubliceerd/);
});

test("over a hard limit no screen offers a reason, and each says that it would not help", async (t) => {
  hardLimits(t);
  await signIn({ role: "owner" });
  const { chef, shift } = await tired(null);
  const open = await html(await OpenShiftDrawer({ shiftId: shift.id }));
  assert.match(words(open), /Voorstellen kan niet .*Dit kan ook niet met een reden Een reden helpt hier niet\. Kies een andere chef of andere tijden/);
  assert.ok(!buttons(open).some((b) => /voor/i.test(b)), buttons(open).join());

  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  const queue = await html(await QueueDrawer({ kind: "accepted_unconfirmed" }));
  assert.match(words(queue), /Bevestigen kan niet .*Een reden helpt hier niet/);
  assert.deepEqual(buttons(queue), []);

  await db.update(placements).set({ status: "draft" }).where(eq(placements.shiftId, shift.id));
  assert.match(await board(), /Zo wordt dit niet gepubliceerd: [^.]*rust.*Open de dienst/);
});

for (const [is, gate] of [
  ["asks for a reason", "true"],
  ["is only something to know", undefined],
] as const) {
  test(`with the switch of the block list ${gate ? "on" : "off"}, a blocked chef ${is} on every screen, once and in the same words`, async (t) => {
    settings.KLANT_BLACKLIST_GATE_ENABLED = gate;
    t.after(() => {
      delete settings.KLANT_BLACKLIST_GATE_ENABLED;
      delete settings.MATCHING_FAVORITES_ENABLED;
    });
    await signIn({ role: "owner" });
    const chef = await makeChef({ vakniveau: "sous_chef" });
    const shift = await makeShift({
      clientId: (await makeClient({ blockedChefIds: [chef.id] })).id,
      startsAt: new Date(Date.now() + 20 * 3600_000),
    });
    const WORDS = "door deze klant geblokkeerd";
    for (const favorites of [undefined, "true"]) {
      settings.MATCHING_FAVORITES_ENABLED = favorites;
      const screens = {
        shift: await ShiftDetailPage({ params: Promise.resolve({ id: shift.id }), searchParams: Promise.resolve({}) }),
        drawer: await OpenShiftDrawer({ shiftId: shift.id }),
        planning: await PlanningPage({ searchParams: Promise.resolve({}) }),
      };
      for (const [name, screen] of Object.entries(screens)) {
        const text = words(await html(screen));
        assert.equal(times(text, /door deze klant geblokkeerd/), 1, name);
        assert.match(text, new RegExp(gate ? `Voorstellen kan alleen met reden ${WORDS}` : `Let op: ${WORDS}`), name);
      }
      const { matches: [match] } = await matchesForShiftAction(shift.id);
      assert.deepEqual(match!.check[gate ? "blockers" : "warnings"], [WORDS]);
      const [advice] = (await suggestChefsForShift(shift.id, 5, NOBODY))!.matches;
      assert.deepEqual(advice!.warnings, [gate ? `Staat in de weg: ${WORDS}` : WORDS]);
    }
  });
}

test("a day off asks for a reason on every screen, and the answer goes back to where that can be given", async () => {
  await signIn({ role: "owner" });
  const { chef, shift, placement } = await tired("accepted");
  await db.insert(chefAvailability).values({ chefId: chef.id, date: new Date(DAY), available: false });
  const queue = await html(await QueueDrawer({ kind: "accepted_unconfirmed" }));
  assert.match(words(queue), /Bevestigen kan alleen met reden heeft di 6 jul geblokkeerd: bel eerst of kies een andere chef/);
  assert.match(queue, /<input(?=[^>]*name="overrideReason")(?=[^>]*required)/);
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  };
  assert.equal(
    await redirectOf(confirmFromDashboard(form({ placementId: placement!.id }))),
    "/admin/business?drawer=queue&kind=accepted_unconfirmed&done=geblokkeerd",
  );
  const confirmed = confirmFromDashboard(form({ placementId: placement!.id, overrideReason: "Gebeld, de chef kan toch" }));
  assert.equal(await redirectOf(confirmed), "/admin/business?done=bevestigd");

  await db.update(placements).set({ status: "cancelled" }).where(eq(placements.id, placement!.id));
  // Somebody who is away is not in the drawer, so the page of the shift says it.
  assert.ok(!words(await html(await OpenShiftDrawer({ shiftId: shift.id }))).includes(chef.fullName));
  const address = await redirectOf(proposeFromDashboard(form({ shiftId: shift.id, chefId: chef.id })));
  assert.equal(address, `/admin/business/shifts/${shift.id}?err=geblokkeerd&chef=${chef.id}`);
  const page = await ShiftDetailPage({
    params: Promise.resolve({ id: shift.id }),
    searchParams: Promise.resolve(Object.fromEntries(new URL(address, "https://x.test").searchParams)),
  });
  assert.match(words(await html(page)), /Voorstellen kan alleen met reden heeft di 6 jul geblokkeerd/);
});

test("the plan board: the drag, the publish and the confirm give the same words", async () => {
  await signIn({ role: "owner" });
  const { chef, shift } = await tired(null);
  const { matches: [match] } = await matchesForShiftAction(shift.id);
  assert.match(match!.check.warnings.join(), RUST);
  const drafted = await draftChefAction({ shiftId: shift.id, chefId: chef.id });
  assert.equal(drafted.ok, true);
  assert.deepEqual(drafted.warnings, match!.check.warnings);
  const published = await publishWeekAction(DAY);
  assert.deepEqual([published.published, published.warned.map((w) => w.label)], [1, [match!.check.warnings.join("; ")]]);
  await db.update(placements).set({ status: "accepted" }).where(eq(placements.shiftId, shift.id));
  const confirmed = await confirmWeekAction(DAY);
  assert.deepEqual([confirmed.confirmed, confirmed.warned.map((w) => w.label)], [1, [match!.check.warnings.join("; ")]]);
});

test("the week mail to a chef: where the shift is, and who receives the chef only after a yes", async () => {
  await signIn({ role: "owner" });
  const login = await makeUser({ kind: "chef", email: "kok@test.invalid" });
  const chef = await makeChef({ vakniveau: "sous_chef", userId: login.id, email: "kok@test.invalid" });
  const client = await makeClient({
    companyName: "Hotel Een", contactName: "Sam Ontvanger", phone: "020 555 01 02", email: "klant@test.invalid",
    shiftAddress: "Achterom 2", city: "Utrecht",
  });
  const at = { clientId: client.id, startsAt: dutch(DAY, "10:00"), endsAt: dutch(DAY, "18:00"), location: null };
  const [here, elsewhere] = [
    await makeShift({ ...at, city: null }),
    await makeShift({ ...at, city: "Amsterdam", startsAt: dutch(addDaysToKey(DAY, 1), "10:00"), endsAt: dutch(addDaysToKey(DAY, 1), "18:00") }),
  ];
  for (const { id } of [here, elsewhere]) await makePlacement({ shiftId: id, chefId: chef.id, status: "draft" });
  assert.equal((await publishWeekAction(DAY)).published, 2);

  const mail = mails.find((m) => [m.to].flat().join().includes("kok@test.invalid"))!;
  const text = words(mail.html);
  assert.match(text, /Achterom 2, Utrecht/);
  assert.match(text, /Amsterdam, adres nog niet bekend/);
  assert.match(text, /staat in je portaal zodra je ja hebt gezegd/);
  const [file] = mail.attachments!;
  const calendar = Buffer.from((file!.content as { data: number[] }).data).toString().replaceAll("\\,", ",");
  assert.match(calendar, /LOCATION:Achterom 2, Utrecht/);
  assert.match(calendar, /LOCATION:Amsterdam, adres nog niet bekend/);
  for (const read of [mail.html, text, calendar]) assert.doesNotMatch(read, /Sam Ontvanger|555 01 02/);
});

test("the plan board: a chef with two concepts at one time is no problem yet, and it says what publishing does with them", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ vakniveau: "sous_chef", fullName: "Twee Concepten" });
  const clientId = (await makeClient({ companyName: "Hotel Een" })).id;
  const [first, second] = [
    await makeShift({ clientId, startsAt: dutch(DAY, "10:00"), endsAt: dutch(DAY, "18:00") }),
    await makeShift({ clientId, startsAt: dutch(DAY, "12:00"), endsAt: dutch(DAY, "20:00") }),
  ];
  const SKIPS = /van twee concepten op dezelfde tijd gaat bij publiceren alleen de eerste weg, de tweede wordt overgeslagen/;
  const alone = await draftChefAction({ shiftId: first.id, chefId: chef.id });
  assert.doesNotMatch(alone.warnings.join(), SKIPS);

  const { matches: [match] } = await matchesForShiftAction(second.id);
  assert.deepEqual([match!.chefId, match!.check.blockers], [chef.id, []]);
  assert.match(match!.check.warnings.join(), /staat als concept op een andere dienst: Hotel Een/);
  const drafted = await draftChefAction({ shiftId: second.id, chefId: chef.id });
  assert.deepEqual([drafted.ok, drafted.blockers], [true, []]);
  assert.match(drafted.warnings.join(), SKIPS);

  const cards = await board();
  assert.equal(times(cards, SKIPS), 2);
  assert.doesNotMatch(cards, /Zo wordt dit niet gepubliceerd/);
  const published = await publishWeekAction(DAY);
  assert.deepEqual([published.published, published.skipped.map((s) => s.reason)], [1, ["conflict"]]);
  assert.equal((await db.select().from(placements).where(eq(placements.shiftId, first.id)))[0]!.status, "proposed");
});

test("the assistant names what stands in the way first, in the words of the screens and each thing once", async (t) => {
  hardLimits(t);
  const { shift } = await tired(null);
  const [match] = (await suggestChefsForShift(shift.id, 5, NOBODY))!.matches;
  assert.match(match!.warnings[0]!, /^Staat in de weg: .*rust.*Dit kan ook niet met een reden$/);
  assert.equal(match!.warnings.filter((w) => /rust/.test(w)).length, 1);
});

test("the chefs of one shift stand in the same order everywhere, by name", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt: dutch(DAY, "10:00"), headcount: 3 });
  const proposedAt = dutch("2027-07-01", "10:00");
  for (const fullName of ["Zeta Test", "Alfa Test", "Mara Test"]) {
    await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ fullName })).id, proposedAt });
  }
  const inOrder = (text: string) => [...new Set([...text.matchAll(/(Alfa|Mara|Zeta) Test/g)].map((m) => m[1]))];
  const NAMES = ["Alfa", "Mara", "Zeta"];
  const roster = await RosterPage({ searchParams: Promise.resolve({ view: "day", date: DAY }) });
  assert.deepEqual(inOrder(await html(roster)), NAMES, "the bars, each with the whole name in its title");
  assert.deepEqual(inOrder(await board()), NAMES);
  assert.deepEqual(inOrder((await getShiftTimeline(shift.id)).map((e) => e.label).join("; ")), NAMES);
  assert.deepEqual((await shiftDetailForAi(shift.id))!.team.map((c) => c.chef.split(" ")[0]), NAMES);
});

/* ----- what the last button did --------------------------------------------- */

const at = (search: string, part: ReactNode) =>
  html(<SearchParamsContext.Provider value={new URLSearchParams(search)}>{part}</SearchParamsContext.Provider>);

test("after a chef drops out the drawer names who was told", async () => {
  await signIn({ role: "owner" });
  const { shift, client, chef, placement } = await makeJob({ shift: { status: "open" }, placement: { status: "cancelled" } });
  const other = await makeJob({ shift: { status: "open" } });
  const drawer = async (told: string) =>
    words(await at(`drawer=open-shift&shiftId=${shift.id}&told=${told}`, await OpenShiftDrawer({ shiftId: shift.id })));
  assert.match(await drawer(`${placement.id}+${client.id}`), new RegExp(`Bericht gestuurd aan ${chef.fullName}, ${client.companyName}\\.`));
  assert.doesNotMatch(await drawer(""), /Bericht gestuurd/);
  assert.doesNotMatch(await drawer(other.placement.id), /Bericht gestuurd/, "somebody of another shift");
});

test("an approval that breaks off names the chef and the shift, and the hours stay in the queue", async (t) => {
  await signIn({ role: "owner" });
  const w = await waiting();
  const [row] = await db.select().from(shiftHours);
  const run = transaction.run;
  t.after(() => void (transaction.run = run));
  t.mock.method(console, "error", () => undefined);
  const approve = async () => {
    const data = new FormData();
    data.set("hoursId", row!.id);
    return redirectOf(approveHoursFromDashboard(data));
  };

  transaction.run = async () => {
    throw new Error("connection lost");
  };
  const url = await approve();
  transaction.run = run;
  assert.match(url, /drawer=queue&kind=hours_to_approve/);
  const queue = await at(url.split("?")[1]!, await QueueDrawer({ kind: "hours_to_approve" }));
  assert.match(
    words(queue),
    new RegExp(`De uren van ${w.signed.chef.fullName} bij ${w.signed.client.companyName} \\([^)]+\\) zijn niet goedgekeurd`),
  );
  assert.ok(queue.includes(`href="/admin/business/hours/${row!.id}"`));
  assert.deepEqual(buttons(queue), ["Keur uren"]);

  // It broke off after the hours were stored as approved.
  transaction.run = async (fn) => {
    await run(fn);
    throw new Error("connection lost");
  };
  assert.equal(await approve(), "/admin/business?done=uren-goedgekeurd");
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
