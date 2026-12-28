/** "Klaar voor jou": five lines at most, only what this person may see, and nothing that stands above it. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import DashboardPage from "@/app/(admin)/admin/business/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import { PreparedWork } from "@/components/dashboard/PreparedWork";
import { scanRisksForAi } from "@/lib/ai/read-model/risks";
import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, dashboardSignalState, placements, ratings, shiftHours, shifts } from "@/lib/db/schema";
import { preparedWork } from "@/lib/domain/prepared-work";
import { addDaysToKey, amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { CATALOG, ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makeShift, makeUser, signIn } from "../_support/factories";
import { cookieJar, login } from "../_support/preload";
import { assistantOn, settings } from "./_assistant";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

const ALL = new Set<string>(CATALOG.map((p) => p.key));
const PLANNER = new Set<string>(ROLE_GRANTS.planner);
const TODAY = "2027-01-12";
/** So many days from today, at this Dutch time. */
const day = (n: number, time = "12:00") => parseDutchDateTime(addDaysToKey(TODAY, n), time)!;
function today(t: TestContext) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: day(0) });
}
const work = (rights: ReadonlySet<string>, more: { userId?: string; alreadyShown?: string[] } = {}) =>
  preparedWork({ userId: "u", rights, now: new Date(), ...more });
const plain = (text: string) => text.replace(/\u00a0/g, " ");
const lines = (items: { title: string; why: string }[]) => items.map((i) => plain(`${i.title} ${i.why}`));

/** Hours of a shift last week, in the state somebody left them in. */
async function hours(clientId: string, v: Partial<typeof shiftHours.$inferInsert>) {
  const chef = await makeChef();
  const shift = await makeShift({ clientId, status: "completed", startsAt: day(-12), endsAt: day(-12, "20:00") });
  const [placement] = await db.insert(placements).values({ shiftId: shift.id, chefId: chef.id, status: "completed" }).returning();
  const row = await makeHours({ placementId: placement!.id, shiftId: shift.id, chefId: chef.id, clientId, startedAt: day(-12), ...v });
  return { chef, row };
}
const unsigned = (clientId: string, waits: number, time?: string) =>
  hours(clientId, { status: "submitted", submittedAt: day(-waits, time), createdAt: day(-12) });
const openShift = (clientId: string, inDays: number) =>
  makeShift({ clientId, status: "open", startsAt: day(inDays, "17:00"), endsAt: day(inDays, "23:00"), createdAt: day(-3) });

test("two sheets a client did not sign are one line, with how long the oldest waits", async (t) => {
  today(t);
  const client = await makeClient({ companyName: "Hotel Noord" });
  await unsigned(client.id, 6, "20:00");
  await unsigned(client.id, 6);
  await unsigned(client.id, 2);
  const items = await work(ALL);
  assert.deepEqual(lines(items), ["Hotel Noord heeft 2 urenbriefjes nog niet getekend. Het oudste wacht 6 dagen."]);
  assert.equal(items[0]!.href, "/admin/business/hours?filter=wacht_op_klant");
});

test("seven findings give five: what begins first, then what waits longest", async (t) => {
  today(t);
  const client = await makeClient({ companyName: "Hotel Noord" });
  const near = await openShift(client.id, 4);
  const booked = await makeJob({ shift: { startsAt: day(3), endsAt: day(3, "20:00") }, placement: { status: "confirmed" } });
  await db.insert(chefDocuments).values({
    chefId: booked.chef.id, type: "certificate", r2Key: "x", filename: "x.pdf", mimeType: "application/pdf", sizeBytes: 1, status: "verified", expiresAt: day(-1),
  });
  const wait = async (days: number) => {
    const { id } = await makeClient();
    await unsigned(id, days);
    return `hours_unsigned:${id}`;
  };
  const [w6, w9, w7, w8] = [await wait(6), await wait(9), await wait(7), await wait(8)];
  const { chef } = await hours(client.id, { status: "draft", createdAt: day(-10) });

  const items = await work(ALL);
  assert.deepEqual(items.map((i) => i.key), [`paper:${booked.chef.id}`, `open_shift:${near.id}`, `hours_not_sent:${chef.id}`, w9, w8]);
  assert.ok(![w6, w7].some((key) => items.some((i) => i.key === key)));
  assert.deepEqual(lines(items.slice(0, 3)), [
    `${booked.chef.fullName} werkt op 15 januari, maar dan is een document niet meer geldig. Geldig: Certificaat tot en met 11 januari.`,
    "Hotel Noord wacht nog op een chef voor za 16 jan, 17:00. Gevraagd: Sous-chef. De dienst staat al 3 dagen open.",
    `${chef.fullName} heeft 1 urenbriefje nog niet ingediend. Het wacht 10 dagen.`,
  ]);
});

test("a planner sees no money, no hours and no ratings; the owner does", async (t) => {
  today(t);
  const { client, chef, shift, placement } = await makeJob({
    shift: { startsAt: day(-2), endsAt: day(-2, "20:00"), clientRateCents: 4200, status: "completed" },
    placement: { status: "completed", agreedClientRateCents: 4500 },
  });
  await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, startedAt: day(-2), clientRateCents: 4200, status: "client_signed" });
  await db.insert(ratings).values({ chefId: chef.id, clientId: client.id, placementId: placement.id, stars: 2, createdAt: day(-1) });
  await unsigned(client.id, 6);
  const open = await openShift(client.id, 4);

  assert.deepEqual((await work(PLANNER)).map((i) => i.key), [`open_shift:${open.id}`]);
  const owner = await work(ALL);
  assert.equal(owner.length, 4);
  assert.match(lines(owner).join("\n"), /10 januari: tarief op de uren € 42,00, afgesproken € 45,00\./);
  assert.match(lines(owner).join("\n"), new RegExp(`${client.companyName} gaf ${chef.fullName} 2 sterren\\. Dat was op 11 januari`));
  assert.doesNotMatch(lines(await work(new Set([...ALL].filter((r) => r !== "invoices.read")))).join("\n"), /€/);
});

test("what stands in the signals above is not said again", async (t) => {
  today(t);
  const client = await makeClient();
  const shift = await openShift(client.id, 1);
  for (const kind of ["critical_shift", "open_shift", "underfilled_shift"]) {
    assert.deepEqual(await work(ALL, { alreadyShown: [`${kind}:${shift.id}`] }), []);
  }
  assert.equal((await work(ALL, { alreadyShown: ["open_shift:another"] })).length, 1);
  await db.delete(shifts);

  // Runs out next week, before a shift: that is in the signal about papers. One that is over already is not.
  const { chef } = await makeJob({ shift: { startsAt: day(10), endsAt: day(10, "20:00") }, placement: { status: "confirmed" } });
  const paper = { chefId: chef.id, r2Key: "x", filename: "x.pdf", mimeType: "application/pdf", sizeBytes: 1, status: "verified" as const };
  const [doc] = await db.insert(chefDocuments).values({ ...paper, type: "certificate", expiresAt: day(6) }).returning();
  assert.equal((await work(ALL)).length, 1);
  assert.deepEqual(await work(ALL, { alreadyShown: ["doc_expiring"] }), []);
  await db.update(chefDocuments).set({ expiresAt: day(-1) }).where(eq(chefDocuments.id, doc!.id));
  assert.equal((await work(ALL, { alreadyShown: ["doc_expiring"] })).length, 1);
  await db.update(chefDocuments).set({ expiresAt: day(10) }).where(eq(chefDocuments.id, doc!.id));
  assert.deepEqual(await work(ALL), [], "on its last day it still counts");
});

/* ----- on the page ----------------------------------------------------------- */

const search = { searchParams: Promise.resolve({}) };
function switchOn(t: TestContext) {
  const settings = env as { AI_PREPARED_ENABLED?: string };
  settings.AI_PREPARED_ENABLED = "true";
  t.after(() => void delete settings.AI_PREPARED_ENABLED);
}
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
};
type Press = (previous: null, data: FormData) => Promise<string | null>;
const buttonOf = async (userId: string, button: string) =>
  actionOf(await PreparedWork({ userId, rights: ALL, page: "/admin/business", alreadyShown: [] }), { button }) as unknown as Press;

test("put away for good it stays away, and comes back when a third sheet is added; for others it never left", async (t) => {
  today(t);
  switchOn(t);
  const { id: userId } = await signIn({ role: "owner" });
  const client = await makeClient();
  await unsigned(client.id, 7);
  await unsigned(client.id, 6);
  const mine = () => work(ALL, { userId });
  const [line] = await mine();
  const press = await buttonOf(userId, "Niet meer hierover");
  assert.equal(await press(null, form({ page: "/admin/business", key: line!.key, fingerprint: line!.fingerprint, step: "dismiss" })), null);
  assert.deepEqual(await mine(), []);
  assert.equal((await work(ALL, { userId: "somebody else" })).length, 1);
  t.mock.timers.setTime(day(2).getTime());
  assert.deepEqual(await mine(), [], "waiting longer is nothing new");

  await unsigned(client.id, 4);
  assert.match((await mine())[0]!.title, /heeft 3 urenbriefjes nog niet getekend/);
  assert.deepEqual((await db.select().from(auditLog)).map((a) => [a.action, a.resourceId]), [["dashboard.signal.dismiss", line!.key]]);
});

test("a button for a reminder stands there with the assistant on, and for whoever may send one", async (t) => {
  today(t);
  const client = await makeClient({ companyName: "Hotel Noord" });
  await unsigned(client.id, 6);
  await openShift(client.id, 2);
  assert.deepEqual((await work(ALL)).map((i) => i.does), [undefined, "Herinnering klaarzetten"]);
  const mayRead = new Set([...ALL].filter((right) => right !== "reminders.write"));
  assert.deepEqual((await work(mayRead)).map((i) => i.does), [undefined, undefined]);
  assert.ok(!JSON.stringify(await work(ALL)).includes("hours.send_reminder"), "the browser does not hear which tool it is");

  const user = await signIn({ role: "owner" });
  const page = async () => show(await PreparedWork({ userId: user.id, rights: ALL, page: "/admin/business", alreadyShown: [] }));
  const list = { AI_PREPARED_ENABLED: "true" } as const;
  settings(t, list);
  const without = await page();
  assert.match(without, /Hotel Noord heeft/);
  assert.doesNotMatch(without, /klaarzetten/);
  assistantOn(t, [], list);
  assert.equal((await page()).match(/klaarzetten<\/button>/g)?.length, 1);
});

test("Later puts it away for four hours", async (t) => {
  today(t);
  switchOn(t);
  const { id: userId } = await signIn({ role: "owner" });
  const client = await makeClient();
  await unsigned(client.id, 6);
  const [line] = await work(ALL, { userId });
  await (await buttonOf(userId, "Later"))(null, form({ page: "/admin/business", key: line!.key, fingerprint: line!.fingerprint, step: "later" }));
  t.mock.timers.setTime(day(0, "15:59").getTime());
  assert.deepEqual(await work(ALL, { userId }), []);
  t.mock.timers.setTime(day(0, "16:01").getTime());
  assert.equal((await work(ALL, { userId })).length, 1);
});

test("off there is nothing on the page; on it stands on Vandaag, under the signals", async (t) => {
  today(t);
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord" });
  await unsigned(client.id, 6);
  const page = async () => words(await show(await DashboardPage(search), "/admin/business"));
  assert.doesNotMatch(await page(), /Klaar voor jou/);
  switchOn(t);
  assert.match(await page(), /Aandacht nodig .*Klaar voor jou Hotel Noord heeft 1 urenbriefje nog niet getekend\. Het wacht 6 dagen\. Bekijk Later Niet meer hierover/);
  await db.delete(shiftHours);
  assert.doesNotMatch(await page(), /Klaar voor jou/, "nothing to do is no empty box");
});

test("a planner has it on Planning, without the shifts that stand there already", async (t) => {
  today(t);
  switchOn(t);
  await signIn({ role: "planner" });
  const client = await makeClient({ companyName: "Hotel Noord" });
  await unsigned(client.id, 6);
  // Five stand under "Aandacht"; the sixth is the one that is left.
  for (let i = 3; i <= 8; i++) await openShift(client.id, i);
  const text = words(await show(await PlanningPage(search), "/admin/planning"));
  const [, box] = /Klaar voor jou (.*?) Later is over vier uur/.exec(text)!;
  assert.match(box!, /^Hotel Noord wacht nog op een chef voor wo 20 jan, 17:00\. .* Bekijk Later Niet meer hierover$/);
  assert.equal(box!.match(/wacht nog op/g)!.length, 1);
  assert.doesNotMatch(box!, /urenbriefje|€/);
});

test("whoever may not open a page gets the line without a link to it", async (t) => {
  today(t);
  switchOn(t);
  const client = await makeClient();
  await openShift(client.id, 4);
  const render = async (rights: Set<string>) =>
    show(await PreparedWork({ userId: "u", rights, page: "/admin/planning", alreadyShown: [] }));
  assert.match(await render(PLANNER), /href="\/admin\/business\/shifts\//);
  const reader = await render(new Set(["planning.read", "shifts.read"]));
  assert.match(reader, /wacht nog op een chef/);
  assert.doesNotMatch(reader, /href=/);
});

test("whoever looks along as somebody else puts nothing away for that person", async (t) => {
  today(t);
  switchOn(t);
  const admin = await makeUser({ status: "active" });
  const { id: userId } = await signIn({ role: "owner" });
  const client = await makeClient();
  await unsigned(client.id, 6);
  const press = await buttonOf(userId, "Later");
  cookieJar.set("cs_impersonate_target", userId);
  cookieJar.set("cs_impersonate_actor", admin.id);
  t.after(() => cookieJar.clear());
  login.session = { expires: "2099-01-01T00:00:00Z", user: { id: admin.id, email: admin.email, name: admin.name, kind: "internal", roles: ["super_admin"], hasPassword: true, totpEnabled: true } };
  assert.match(String(await press(null, form({ page: "/admin/business", key: `hours_unsigned:${client.id}`, step: "later" }))), /niet terwijl je met iemand meekijkt/);
  assert.deepEqual(await db.select().from(dashboardSignalState), []);
  assert.equal(amsterdamDayKey(new Date()), TODAY);
});

/** Puts the only line away for good. */
async function putAwayForGood(userId: string) {
  const [line, ...more] = await work(ALL, { userId });
  assert.deepEqual(more, []);
  const press = await buttonOf(userId, "Niet meer hierover");
  assert.equal(await press(null, form({ page: "/admin/business", key: line!.key, fingerprint: line!.fingerprint, step: "dismiss" })), null);
  assert.deepEqual(await work(ALL, { userId }), []);
}

test("a paper put away for one shift comes back for the next, and an open shift when it is moved", async (t) => {
  today(t);
  switchOn(t);
  const { id: userId } = await signIn({ role: "owner" });
  const { client, chef } = await makeJob({ shift: { startsAt: day(3), endsAt: day(3, "20:00") }, placement: { status: "confirmed" } });
  await db.insert(chefDocuments).values({
    chefId: chef.id, type: "certificate", r2Key: "x", filename: "x.pdf", mimeType: "application/pdf", sizeBytes: 1, status: "verified", expiresAt: day(-1),
  });
  await putAwayForGood(userId);
  const later = await makeShift({ clientId: client.id, status: "filled", startsAt: day(20), endsAt: day(20, "20:00") });
  await db.insert(placements).values({ shiftId: later.id, chefId: chef.id, status: "confirmed" });
  assert.deepEqual(await work(ALL, { userId }), [], "the first shift is still the same one");
  t.mock.timers.setTime(day(4).getTime());
  assert.match((await work(ALL, { userId }))[0]!.title, /werkt op 1 februari, maar dan is een document niet meer geldig/);

  today(t);
  await db.delete(chefDocuments);
  const open = await openShift(client.id, 4);
  await putAwayForGood(userId);
  await db.update(shifts).set({ startsAt: day(5, "17:00"), endsAt: day(5, "23:00") }).where(eq(shifts.id, open.id));
  assert.match((await work(ALL, { userId }))[0]!.title, /wacht nog op een chef voor zo 17 jan/);
});

test("an open shift more than two weeks away is not here yet", async (t) => {
  today(t);
  const client = await makeClient();
  const near = await openShift(client.id, 14);
  await openShift(client.id, 15);
  assert.deepEqual((await work(ALL)).map((i) => i.key), [`open_shift:${near.id}`]);
});

test("the assistant names the same hours, each with its id, client and chef", async (t) => {
  today(t);
  const client = await makeClient();
  const signed = await unsigned(client.id, 6);
  const sent = await hours(client.id, { status: "draft", createdAt: day(-10) });
  await unsigned(client.id, 2);
  const { risks } = await scanRisksForAi(new Date());
  assert.deepEqual(risks.find((r) => r.uren)!.uren!.map((h) => [h.hoursId, h.chef, h.klant, h.wachtOp, h.sinds]), [
    [sent.row.id, sent.chef.fullName, client.companyName, "chef", "2 januari"],
    [signed.row.id, signed.chef.fullName, client.companyName, "klant", "6 januari"],
  ]);
});
