/**
 * Days on which a chef cannot work: who may set and free them, and what planning does with them.
 * It is Wednesday 30 June 2027 in every test; the time off runs from Monday 5 to Friday 9 July.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { eq } from "drizzle-orm";

import RequestsPage from "@/app/(admin)/admin/business/chef-requests/page";
import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import ShiftDetailPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import ChefAvailabilityPage from "@/app/(chef)/chef/availability/page";
import ChefOpenPage from "@/app/(chef)/chef/open/page";
import { db } from "@/lib/db/client";
import { auditLog, chefAvailability, chefEvents, chefVacationRequests, placements, shiftInterests } from "@/lib/db/schema";
import { setChefDays } from "@/lib/domain/chef-availability";
import { createVacationRequest, decideVacationRequest } from "@/lib/domain/chef-requests";
import { draftPlacement, findMatchesForShift, proposePlacement } from "@/lib/domain/matching";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { copyLastWeek } from "@/lib/domain/roster-autofill";
import { confirmAcceptedForPeriod, publishDraftsForPeriod } from "@/lib/domain/roster-publish";
import { amsterdamMidnightUtc, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { nl } from "@/lib/i18n/dictionaries/nl";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, transaction } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";

useDatabase();
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime("2027-06-30T12:00")! });
  env.CHEF_OPEN_SHIFTS_ENABLED = "true";
});
afterEach(() => {
  mock.timers.reset();
  env.CHEF_OPEN_SHIFTS_ENABLED = undefined;
});

const MONDAY = "2027-07-05";
const FRIDAY = "2027-07-09";
const WEEK = ["2027-07-05", "2027-07-06", "2027-07-07", "2027-07-08", "2027-07-09"];
const PERIOD = { startUtc: amsterdamMidnightUtc(MONDAY), endUtc: amsterdamMidnightUtc("2027-07-12") };

/** Every day on file: "2027-07-05 time_off", with a plus when the chef can work. */
const daysOnFile = async (chefId: string) =>
  (await db.select().from(chefAvailability).where(eq(chefAvailability.chefId, chefId)).orderBy(chefAvailability.date))
    .map((r) => `${r.date.toISOString().slice(0, 10)} ${r.source}${r.available ? "+" : ""}`);
const offDays = (source: string, days = WEEK) => days.map((d) => `${d} ${source}`);

async function requestTimeOff(chefId: string, startDate = MONDAY, endDate: string | null = FRIDAY) {
  const [row] = await db.insert(chefVacationRequests).values({ chefId, kind: "time_off", startDate, endDate }).returning();
  const decide = async (decision: "approved" | "rejected" = "approved") =>
    decideVacationRequest({ id: row!.id, decidedBy: (await makeUser()).id, decision, mayDecidePayout: false });
  return { id: row!.id, decide };
}
const shiftOn = async (day: string, time = "10:00", v: { clientId?: string; headcount?: number } = {}) => {
  const startsAt = parseDutchDateTime(day, time)!;
  return makeShift({ clientId: v.clientId ?? (await makeClient()).id, headcount: v.headcount ?? 1, startsAt });
};
const setDays = async (chefId: string, from: string, to: string, state: "blocked" | "free", source: "chef" | "office" = "office") =>
  setChefDays({ chefId, from, to, state, source, actorUserId: (await makeUser()).id });

const calendar = async () => ChefAvailabilityPage({ searchParams: Promise.resolve({}) });
const calendarText = async () => words(await show(await calendar()));

/* ----- time off ---------------------------------------------------------------- */

test("approved time off blocks every day of it, and planning leaves the chef alone", async () => {
  const { chef } = await chefLogin({ vakniveau: "sous_chef" });
  const { decide } = await requestTimeOff(chef.id);
  const clientId = (await makeClient()).id;
  const shift = await shiftOn("2027-07-07", "10:00", { clientId });
  const lastWeek = await shiftOn("2027-06-30", "10:00", { clientId });
  await makePlacement({ shiftId: lastWeek.id, chefId: chef.id, status: "completed" });
  const matches = async () => (await findMatchesForShift(shift.id)).map((m) => m.chef.id);
  const board = async () => words(await show(await ChefOpenPage({ searchParams: Promise.resolve({}) })));
  assert.deepEqual(await matches(), [chef.id]);
  assert.ok(!(await board()).includes(nl.shifts.emptyOpen));

  assert.deepEqual(await decide(), { ok: true });
  assert.deepEqual(await daysOnFile(chef.id), offDays("time_off"));
  assert.deepEqual(await matches(), []);
  assert.ok((await board()).includes(nl.shifts.emptyOpen));

  const actorUserId = (await makeUser()).id;
  const copied = await copyLastWeek({ ...PERIOD, actorUserId });
  assert.deepEqual([copied.filled, copied.passedOver], [0, { away: 1 }]);

  const proposed = await proposePlacement(shift.id, chef.id, { proposedBy: actorUserId });
  assert.equal(proposed.status, "blocked");
  assert.match((proposed as { blockers: string[] }).blockers[0]!, /^heeft wo 7 jul vrij gevraagd en gekregen: bel eerst/);

  await draftPlacement(shift.id, chef.id, { proposedBy: actorUserId });
  const published = await publishDraftsForPeriod({ ...PERIOD, actorUserId });
  assert.deepEqual([published.published, published.skipped.map((s) => s.reason)], [0, ["blocked"]]);
  assert.match(published.skipped[0]!.label, /vrij gevraagd en gekregen/);
});

test("refusing time off blocks nothing", async () => {
  const chef = await makeChef();
  const { decide } = await requestTimeOff(chef.id);
  assert.deepEqual(await decide("rejected"), { ok: true });
  assert.deepEqual(await daysOnFile(chef.id), []);
});

test("two people decide at the same moment: the first decision counts, and days follow it", async () => {
  const chef = await makeChef();
  const { decide } = await requestTimeOff(chef.id);
  const run = transaction.run;
  transaction.run = async (fn) => {
    transaction.run = run;
    await decide("rejected");
    return run(fn);
  };
  try {
    assert.deepEqual(await decide("approved"), { ok: false, reason: "not-pending" });
  } finally {
    transaction.run = run;
  }
  assert.deepEqual(await daysOnFile(chef.id), []);
});

test("when the days cannot be saved, the request is still waiting", async (t) => {
  const chef = await makeChef();
  const { id, decide } = await requestTimeOff(chef.id);
  const run = transaction.run;
  t.after(() => void (transaction.run = run));
  transaction.run = (fn) =>
    run(async (tx) => {
      await fn(tx);
      throw new Error("connection lost");
    });
  await assert.rejects(decide(), /connection lost/);
  const [row] = await db.select().from(chefVacationRequests).where(eq(chefVacationRequests.id, id));
  assert.equal(row!.status, "pending");
  assert.deepEqual(await daysOnFile(chef.id), []);
});

test("time off goes over what the chef had set, and a day without an end is one day", async () => {
  const chef = await makeChef();
  await db.insert(chefAvailability).values([
    { chefId: chef.id, date: new Date("2027-07-05"), available: true },
    { chefId: chef.id, date: new Date("2027-07-06"), available: false },
  ]);
  await (await requestTimeOff(chef.id, "2027-07-05", "2027-07-06")).decide();
  await (await requestTimeOff(chef.id, "2027-07-20", null)).decide();
  assert.deepEqual(await daysOnFile(chef.id), offDays("time_off", ["2027-07-05", "2027-07-06", "2027-07-20"]));
});

test("time off that is approved after it began blocks from today on", async () => {
  const chef = await makeChef();
  await (await requestTimeOff(chef.id, "2027-06-28", "2027-07-01")).decide();
  assert.deepEqual(await daysOnFile(chef.id), offDays("time_off", ["2027-06-30", "2027-07-01"]));
});

test("a request needs days that can be granted", async () => {
  const chef = await makeChef();
  const requestedBy = (await makeUser()).id;
  const ask = async (startDate: string, endDate?: string) => {
    const res = await createVacationRequest({ chefId: chef.id, requestedBy, kind: "time_off", startDate, endDate });
    return res.reason ?? "ok";
  };
  assert.equal(await ask("2027-07-09", "2027-07-05"), "bad-dates");
  assert.equal(await ask("2027-02-30"), "bad-dates");
  assert.equal(await ask("2027-06-29", "2027-07-05"), "in-the-past");
  assert.equal(await ask("2027-07-01", "2028-07-01"), "too-many-days");
  assert.equal(await ask("2027-07-01", "2028-06-30"), "ok");
  assert.equal(await ask("2027-06-30"), "ok");
  const rows = await db.select().from(chefVacationRequests).orderBy(chefVacationRequests.endDate);
  assert.deepEqual(rows.map((r) => [r.startDate, r.endDate]), [["2027-06-30", "2027-06-30"], ["2027-07-01", "2028-06-30"]]);
});

test("time off and holiday money are for chefs on payroll, whoever asks for a freelancer", async () => {
  const requestedBy = (await makeUser()).id;
  const ask = async (employmentType: "zzp" | "both" | null) => {
    const chefId = (await makeChef({ employmentType })).id;
    const days = await createVacationRequest({ chefId, requestedBy, kind: "time_off", startDate: "2027-07-01" });
    const money = await createVacationRequest({ chefId, requestedBy, kind: "payout", amountCents: 5000 });
    return [days.ok, money.ok, await db.$count(chefVacationRequests, eq(chefVacationRequests.chefId, chefId))];
  };
  assert.deepEqual(await ask("zzp"), [false, false, 0]);
  assert.deepEqual(await ask("both"), [true, true, 2]);
  assert.deepEqual(await ask(null), [true, true, 2]);
});

test("the office sees who is already booked in that period before it decides", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  await requestTimeOff(chef.id);
  const place = async (day: string, name: string, status: "confirmed" | "proposed" = "confirmed") => {
    const client = await makeClient({ companyName: name });
    await makePlacement({ shiftId: (await shiftOn(day, "10:00", { clientId: client.id })).id, chefId: chef.id, status });
  };
  await place("2027-07-09", "Hotel Vrijdag");
  await place("2027-07-10", "Hotel Zaterdag");
  await place("2027-07-06", "Hotel Voorstel", "proposed");
  const text = words(await show(await RequestsPage({ searchParams: Promise.resolve({}) })));
  assert.match(text, /Vrij: ma 5 jul 2027 t\/m vr 9 jul 2027/);
  assert.match(text, /al ingepland\. Goedkeuren haalt de chef daar niet af: Hotel Vrijdag, vr 9 jul · 10:00–18:00/);
  assert.doesNotMatch(text, /Hotel Zaterdag|Hotel Voorstel/);
});

test("a decision that was not saved says so", async () => {
  await signIn({ role: "owner" });
  const { id, decide } = await requestTimeOff((await makeChef()).id, "2027-07-09", "2027-07-05");
  const page = (error?: string) => RequestsPage({ searchParams: Promise.resolve({ error }) });
  const buttons = await page();
  const form = new FormData();
  form.set("id", id);
  form.set("decision", "approved");
  const press = () => redirectOf(decideButton(buttons)(form));
  const say = async (url: string) =>
    words(await show(await page(new URL(url, "http://x").searchParams.get("error") ?? undefined)));
  assert.match(await say(await press()), /Niet goedgekeurd: de laatste vrije dag ligt voor de eerste/);
  await decide("rejected");
  assert.match(await say(await press()), /al beslist/);
});
/** The buttons are a component of their own, so look for the prop. */
const decideButton = (page: unknown) => {
  const search = (node: unknown): ((data: FormData) => Promise<unknown>) | undefined => {
    if (Array.isArray(node)) return node.map(search).find(Boolean);
    const props = (node as { props?: { action?: unknown; children?: unknown } } | null)?.props;
    if (!props) return undefined;
    return typeof props.action === "function" ? (props.action as never) : search(props.children);
  };
  return search(page)!;
};

/* ----- whose days --------------------------------------------------------------- */

test("a chef frees own days only, also with a period over the days of the office", async () => {
  const { chef } = await chefLogin();
  await setDays(chef.id, "2027-07-01", "2027-07-01", "blocked", "chef");
  await setDays(chef.id, "2027-07-02", "2027-07-02", "blocked", "office");
  await (await requestTimeOff(chef.id, "2027-07-03", "2027-07-03")).decide();
  const page = await calendar();
  const toggle = actionOf(page, { prop: "toggleDate" }) as unknown as (day: string, blocked: boolean) => Promise<void>;
  const period = actionOf(page, { prop: "setRange" }) as unknown as (from: string, to: string, blocked: boolean) => Promise<void>;
  const held = ["2027-07-02 office", "2027-07-03 time_off"];

  await toggle("2027-07-02", false);
  await toggle("2027-07-03", false);
  assert.deepEqual(await daysOnFile(chef.id), ["2027-07-01 chef", ...held]);
  await period("2027-07-01", "2027-07-04", false);
  assert.deepEqual(await daysOnFile(chef.id), held);
  // Blocking over them does not make them the chef's own.
  await period("2027-07-01", "2027-07-04", true);
  assert.deepEqual(await daysOnFile(chef.id), ["2027-07-01 chef", ...held, "2027-07-04 chef"]);
  const text = await calendarText();
  assert.ok(text.includes(nl.availability.heldLegend));
});

test("the office may free every day, and a block of the office does not hide time off", async () => {
  const chef = await makeChef();
  await (await requestTimeOff(chef.id, "2027-07-05", "2027-07-05")).decide();
  await setDays(chef.id, "2027-07-05", "2027-07-06", "blocked");
  assert.deepEqual(await daysOnFile(chef.id), ["2027-07-05 time_off", "2027-07-06 office"]);
  const res = await setDays(chef.id, "2027-07-05", "2027-07-06", "free");
  assert.deepEqual(res, { ok: true, days: 2, kept: 0, booked: [] });
  assert.deepEqual(await daysOnFile(chef.id), []);
});

test("freeing days leaves the days a chef confirmed, and says which days stay blocked", async () => {
  const chef = await makeChef();
  await db.insert(chefAvailability).values({ chefId: chef.id, date: new Date("2027-07-01"), available: true });
  await setDays(chef.id, "2027-07-02", "2027-07-02", "blocked", "office");
  assert.deepEqual(await setDays(chef.id, "2027-07-01", "2027-07-02", "free", "chef"), {
    ok: true,
    days: 0,
    kept: 1,
    booked: [],
  });
  assert.deepEqual(await daysOnFile(chef.id), ["2027-07-01 chef+", "2027-07-02 office"]);
});

test("'herhaal vorige week' copies the own days of the chef, not the time off", async () => {
  const { chef } = await chefLogin();
  await db.insert(chefAvailability).values([
    { chefId: chef.id, date: new Date("2027-06-23"), available: false, source: "chef" },
    { chefId: chef.id, date: new Date("2027-06-24"), available: false, source: "time_off" },
    { chefId: chef.id, date: new Date("2027-06-25"), available: false, source: "office" },
    { chefId: chef.id, date: new Date("2027-06-26"), available: true, source: "chef" },
    { chefId: chef.id, date: new Date("2027-06-29"), available: false, source: "chef" },
  ]);
  await actionOf(await calendar(), { button: nl.availability.repeatLastWeek })(new FormData());
  assert.deepEqual((await daysOnFile(chef.id)).filter((d) => d >= "2027-06-30"), ["2027-06-30 chef", "2027-07-06 chef"]);
});

test("days before today are left alone, and a period has a beginning, an end and a limit", async () => {
  const chef = await makeChef();
  assert.deepEqual(await setDays(chef.id, "2027-06-28", "2027-07-01", "blocked"), { ok: true, days: 2, kept: 0, booked: [] });
  assert.deepEqual(await daysOnFile(chef.id), offDays("office", ["2027-06-30", "2027-07-01"]));
  assert.deepEqual(await setDays(chef.id, "2027-07-02", "2027-07-01", "blocked"), { ok: false, error: "bad-dates" });
  assert.deepEqual(await setDays(chef.id, "2027-07-01", "morgen", "blocked"), { ok: false, error: "bad-dates" });
  assert.deepEqual(await setDays(chef.id, "2027-07-01", "2028-07-01", "blocked"), { ok: false, error: "too-many-days" });
  assert.equal((await daysOnFile(chef.id)).length, 2);
});

test("every change is on record with who did it; only the chef's own count as the chef's", async () => {
  const chef = await makeChef();
  await setDays(chef.id, "2027-07-01", "2027-07-02", "blocked", "office");
  await setDays(chef.id, "2027-07-01", "2027-07-02", "free", "chef");
  await setDays(chef.id, "2027-07-04", "2027-07-04", "blocked", "chef");
  const lines = await db.select().from(auditLog).orderBy(auditLog.createdAt);
  assert.deepEqual(lines.map((l) => [l.action, l.after]), [
    ["chef.availability_range_updated", { from: "2027-07-01", to: "2027-07-02", state: "blocked", source: "office", days: 2 }],
    ["chef.availability_updated", { from: "2027-07-04", to: "2027-07-04", state: "blocked", source: "chef", days: 1 }],
  ]);
  assert.ok(lines.every((l) => l.userId && l.resourceId === chef.id));
  assert.equal(await db.$count(chefEvents), 1);
});

/* ----- booked already ------------------------------------------------------------- */

test("blocking a day takes nobody off a shift, and names the shift", async () => {
  const { chef } = await chefLogin();
  const client = await makeClient({ companyName: "Hotel Zee" });
  const shift = await shiftOn("2027-07-01", "10:00", { clientId: client.id });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  const res = await setDays(chef.id, "2027-07-01", "2027-07-02", "blocked");
  assert.deepEqual(res.ok && res.booked.map((b) => [b.shiftId, b.client]), [[shift.id, "Hotel Zee"]]);
  assert.equal((await db.select().from(placements).where(eq(placements.id, placement.id)))[0]!.status, "accepted");
  assert.match(
    await calendarText(),
    /je bent al ingepland op do 1 jul · 10:00–18:00 \(Hotel Zee\)\. Een dag blokkeren meldt je niet af/,
  );
  await setDays(chef.id, "2027-07-01", "2027-07-02", "free");
  assert.doesNotMatch(await calendarText(), /Hotel Zee/);
});

test("the office may still book a chef who is away, with a reason, for the offer and for the confirm", async () => {
  const owner = await signIn({ role: "owner" });
  const chef = await makeChef({ fullName: "Chef Weg", vakniveau: "sous_chef" });
  const shift = await shiftOn("2027-07-05");
  await db.insert(shiftInterests).values({ shiftId: shift.id, chefId: chef.id });
  await setDays(chef.id, "2027-07-05", "2027-07-05", "blocked", "chef");
  const page = async () =>
    words(await show(await ShiftDetailPage({ params: Promise.resolve({ id: shift.id }), searchParams: Promise.resolve({}) })));
  assert.match(await page(), /Voorstellen kan alleen met reden heeft ma 5 jul geblokkeerd: bel eerst/);

  const override = { overriddenBy: owner.id, reason: "Gebeld: deze dag kan toch" };
  assert.equal((await proposePlacement(shift.id, chef.id, { proposedBy: owner.id, override })).status, "proposed");
  await db.update(placements).set({ status: "accepted" });
  assert.match(await page(), /Bevestigen kan alleen met reden heeft ma 5 jul geblokkeerd/);
  const [{ id }] = (await db.select().from(placements)) as [typeof placements.$inferSelect];
  const confirm = (extra = {}) => transitionPlacement({ placementId: id, newStatus: "confirmed", actorUserId: owner.id, ...extra });
  const week = await confirmAcceptedForPeriod({ ...PERIOD, actorUserId: owner.id });
  assert.deepEqual([week.confirmed, week.skipped.length], [0, 1]);
  assert.equal((await confirm()).ok, false);
  assert.deepEqual(await confirm({ override }), { ok: true, changed: true });
});

test("a night shift belongs to the day it starts", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const night = await shiftOn("2027-07-01", "23:00");
  const away = async () => !(await findMatchesForShift(night.id)).some((m) => m.chef.id === chef.id);
  await setDays(chef.id, "2027-07-02", "2027-07-02", "blocked");
  assert.equal(await away(), false);
  await setDays(chef.id, "2027-07-01", "2027-07-01", "blocked");
  assert.equal(await away(), true);
});

test("a period over a night the clock changes has every day once", async () => {
  const chef = await makeChef({ vakniveau: "sous_chef" });
  await setDays(chef.id, "2027-10-30", "2027-11-01", "blocked");
  await setDays(chef.id, "2028-03-25", "2028-03-27", "blocked");
  assert.deepEqual(
    await daysOnFile(chef.id),
    offDays("office", ["2027-10-30", "2027-10-31", "2027-11-01", "2028-03-25", "2028-03-26", "2028-03-27"]),
  );
  for (const [day, time] of [["2027-10-31", "00:30"], ["2027-10-31", "23:30"], ["2028-03-26", "00:30"], ["2028-03-26", "23:30"]] as const) {
    const shift = await shiftOn(day, time);
    assert.deepEqual(await findMatchesForShift(shift.id), [], `${day} ${time}`);
  }
});

/* ----- the office does it on the page of the chef ------------------------------- */

const officePage = async (id: string, query: Record<string, string> = {}) =>
  ChefPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
/** Fill in the card: the refusal, or what the page says after saving. */
async function fillIn(page: unknown, chefId: string, fields: { from: string; to?: string; state?: string }) {
  const action = actionOf(page, { prop: "setDays" }) as unknown as (was: null, form: FormData) => Promise<string>;
  const form = new FormData();
  for (const [name, value] of Object.entries({ to: "", state: "blocked", ...fields })) form.set(name, value);
  const done = await action(null, form).catch((e) => redirectOf(Promise.reject(e)));
  if (!done.startsWith("/")) return done;
  return words(await show(await officePage(chefId, Object.fromEntries(new URL(done, "https://x.test").searchParams)), "/admin"));
}

test("the office blocks days for a chef: the shift stays and is named, and the chef sees who did it", async () => {
  await signIn({ role: "owner" });
  const user = await makeUser({ kind: "chef", status: "active" });
  const chef = await makeChef({ userId: user.id });
  const client = await makeClient();
  const placement = await makePlacement({ shiftId: (await shiftOn("2027-07-06", "10:00", { clientId: client.id })).id, chefId: chef.id });
  assert.match(words(await show(await officePage(chef.id), "/admin")), /Er is nog niets ingevuld\. We weten dus niet of deze chef kan\./);

  const text = await fillIn(await officePage(chef.id), chef.id, { from: MONDAY, to: FRIDAY });
  assert.deepEqual(await daysOnFile(chef.id), offDays("office"));
  assert.match(text, /ma 5 jul 2027 t\/m vr 9 jul 2027: kan niet werken \(door het kantoor\)/);
  assert.match(text, new RegExp(`al ingepland\\. Blokkeren haalt de chef daar niet af: ${client.companyName}, `));
  assert.equal((await db.select().from(placements).where(eq(placements.id, placement.id)))[0]!.status, "confirmed");

  // One day free again, without a last day.
  await fillIn(await officePage(chef.id), chef.id, { from: "2027-07-07", state: "free" });
  assert.deepEqual(await daysOnFile(chef.id), offDays("office", WEEK.filter((d) => d !== "2027-07-07")));

  login.session = { ...(login.session as object), user: { id: user.id, email: user.email, name: user.name, kind: "chef", roles: [] } };
  assert.match(await calendarText(), /kantoor/i);
});

test("the office blocks a day the chef confirmed, and a cancelled shift on it is not called planned", async () => {
  const chef = await makeChef();
  await db.insert(chefAvailability).values({ chefId: chef.id, date: new Date("2027-07-01"), available: true });
  const startsAt = parseDutchDateTime("2027-07-01", "10:00")!;
  const cancelled = await makeShift({ clientId: (await makeClient()).id, startsAt, status: "cancelled" });
  await makePlacement({ shiftId: cancelled.id, chefId: chef.id, status: "confirmed" });
  assert.deepEqual(await setDays(chef.id, "2027-07-01", "2027-07-01", "blocked"), { ok: true, days: 1, kept: 0, booked: [] });
  assert.deepEqual(await daysOnFile(chef.id), ["2027-07-01 office"]);
});

test("while looking along as somebody else the office changes no days", async () => {
  const me = await signIn({ role: "owner" });
  const chef = await makeChef();
  const page = await officePage(chef.id);
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  assert.match(await fillIn(page, chef.id, { from: MONDAY }), /terwijl je met iemand meekijkt/);
  assert.deepEqual(await daysOnFile(chef.id), []);
});

test("the page says who set which day: the chef, the office or time off", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  await setDays(chef.id, "2027-07-01", "2027-07-02", "blocked", "chef");
  await setDays(chef.id, "2027-07-03", "2027-07-03", "blocked", "office");
  await (await requestTimeOff(chef.id)).decide();
  await db.insert(chefAvailability).values({ chefId: chef.id, date: new Date("2027-07-20"), available: true });
  const text = words(await show(await officePage(chef.id), "/admin"));
  assert.match(text, /do 1 jul 2027 t\/m vr 2 jul 2027: kan niet werken \(door de chef\)/);
  assert.match(text, /za 3 jul 2027: kan niet werken \(door het kantoor\)/);
  assert.match(text, /ma 5 jul 2027 t\/m vr 9 jul 2027: kan niet werken \(goedgekeurd vrij\)/);
  assert.match(text, /di 20 jul 2027: kan werken \(door de chef\)/);
});

test("wrong or past days are refused in words, and without the right nothing changes", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const page = await officePage(chef.id);
  assert.match(await fillIn(page, chef.id, { from: "2027-06-01", to: "2027-06-10" }), /al voorbij/);
  assert.match(await fillIn(page, chef.id, { from: FRIDAY, to: MONDAY }), /laatste kan niet voor de eerste/);
  assert.match(await fillIn(page, chef.id, { from: "" }), /Kies een eerste/);
  await signIn();
  const action = actionOf(page, { prop: "setDays" }) as unknown as (was: null, form: FormData) => Promise<string>;
  const form = new FormData();
  form.set("from", MONDAY);
  await redirectOf(action(null, form));
  assert.deepEqual(await daysOnFile(chef.id), []);
});
