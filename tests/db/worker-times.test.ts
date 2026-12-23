/** The jobs of the worker service count in Dutch calendar days, wherever and whenever they run. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  businessSettings,
  chefDocuments,
  chefSubmissions,
  clientMetricsDaily,
  clients,
  notifications,
  reminderRules,
  roles,
  shifts,
  shiftTemplates,
  userRoles,
} from "@/lib/db/schema";
import { createShift } from "@/lib/domain/shifts";
import { addDaysToKey, amsterdamDayKey, formatDutchDay, formatDutchTime, parseDutchDateTime, weekdayOfKey } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeShift, makeUser } from "../_support/factories";
import { mails, onFetch, stubModule } from "../_support/preload";
import { makeWorkedJob, textOf } from "./_hours";

useDatabase();
stubModule("dotenv", { config: () => ({}) });

const load = createRequire(join(process.cwd(), "workers/_"));
/** Run a worker the way Railway does. */
async function run(t: TestContext, name: string): Promise<void> {
  const exit = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  delete load.cache[load.resolve(`./${name}`)];
  load(`./${name}`);
  assert.equal(await exit, 0);
  // The real exit does not come back. This one does, so let the worker reach its end.
  await new Promise((resolve) => setImmediate(resolve));
}

/** The jobs ask the database what day it is, so the days here are counted from now. */
const day = (n: number) => addDaysToKey(amsterdamDayKey(new Date()), n);
const at = (n: number, time: string) => parseDutchDateTime(day(n), time)!;

/** Let the database run in a zone where it is another day than in the Netherlands. */
async function elsewhere(t: TestContext) {
  const morning = Number(formatDutchTime(new Date()).slice(0, 2)) < 12;
  await db.execute(sql.raw(`SET TIME ZONE '${morning ? "Etc/GMT+12" : "Pacific/Kiritimati"}'`));
  t.after(() => db.execute(sql`SET TIME ZONE 'UTC'`));
}

async function owner() {
  const [role] = await db.insert(roles).values({ key: "owner", label: "owner" }).returning();
  const user = await makeUser({ status: "active" });
  await db.insert(userRoles).values({ userId: user.id, roleId: role!.id });
}

function chefMessagesOn(t: TestContext) {
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  t.after(() => delete process.env.DOCUMENT_CHEF_MESSAGES_ENABLED);
}

async function document(name: string, expiresAt: Date) {
  const user = await makeUser({ kind: "chef" });
  const chef = await makeChef({ userId: user.id });
  const [row] = await db
    .insert(chefDocuments)
    .values({ chefId: chef.id, type: "certificate", filename: name, r2Key: name, status: "verified", expiresAt })
    .returning();
  return {
    status: async () => (await db.select().from(chefDocuments).where(eq(chefDocuments.id, row!.id)))[0]!.status,
    told: async () =>
      (await db.select().from(notifications).where(eq(notifications.userId, user.id))).map((n) => n.title),
  };
}

test("a document is valid through its last Dutch day", async (t) => {
  chefMessagesOn(t);
  const today = await document("vandaag.pdf", at(0, "00:00"));
  const yesterday = await document("gisteren.pdf", at(-1, "23:59"));
  await run(t, "document-expiry");
  assert.deepEqual([await today.status(), await today.told()], ["verified", ["Je certificaat verloopt vandaag"]]);
  assert.deepEqual([await yesterday.status(), await yesterday.told()], ["expired", ["Je certificaat is verlopen"]]);
});

test("the warning about a document counts calendar days, thirty at most", async (t) => {
  chefMessagesOn(t);
  const tomorrow = await document("morgen.pdf", at(1, "23:59"));
  const last = await document("dertig.pdf", at(30, "23:59"));
  const later = await document("later.pdf", at(31, "00:00"));
  await run(t, "document-expiry");
  assert.deepEqual(await tomorrow.told(), ["Je certificaat verloopt binnen 1 dag"]);
  assert.deepEqual(await last.told(), ["Je certificaat verloopt binnen 30 dagen"]);
  assert.deepEqual(await later.told(), []);
});

test("a reminder about a certificate names its Dutch day", async (t) => {
  process.env.REMINDERS_ENABLED = "true";
  t.after(() => delete process.env.REMINDERS_ENABLED);
  const certificate = await document("haccp.pdf", at(5, "00:00"));
  await db.insert(reminderRules).values({
    name: "Certificaten",
    triggerType: "certificate_expiry",
    leadDays: 5,
    channel: "in_app",
    notifySubjectChef: true,
  });
  await run(t, "reminders");
  assert.equal((await certificate.told()).length, 1);
  const [told] = await db.select().from(notifications);
  assert.ok(told!.body!.endsWith(`verloopt op ${formatDutchDay(day(5), { dateStyle: "long" })}.`), told!.body!);
});

test("a repeating shift for today is made today, on the Dutch day", async (t) => {
  await elsewhere(t);
  const client = await makeClient();
  await db.insert(shiftTemplates).values({
    clientId: client.id,
    roleNeeded: "sous_chef",
    dayOfWeek: weekdayOfKey(day(0)),
    startsAtTime: "17:00",
    endsAtTime: "01:00",
    generateHorizonDays: 0,
  });
  await run(t, "generate-recurring-shifts");
  const made = await db.select().from(shifts);
  assert.deepEqual(made.map((s) => [s.sourceTemplateDate, s.startsAt, s.endsAt]), [
    [day(0), at(0, "17:00"), at(1, "01:00")],
  ]);
});

test("a repeating shift in the night the clock changes ends at the time the form would save", async (t) => {
  const lasts = async (nightHours: number, startsAtTime: string, endsAtTime: string) => {
    const client = await makeClient();
    const next = Array.from({ length: 400 }, (_, i) => i + 1).find(
      (n) => at(n + 1, "00:00").getTime() - at(n, "00:00").getTime() === nightHours * 3_600_000,
    )!;
    const [template] = await db
      .insert(shiftTemplates)
      .values({
        clientId: client.id,
        roleNeeded: "sous_chef",
        dayOfWeek: weekdayOfKey(day(next - 1)),
        startsAtTime,
        endsAtTime,
        generateHorizonDays: next - 1,
      })
      .returning();
    await run(t, "generate-recurring-shifts");
    const made = await db.select().from(shifts).where(eq(shifts.sourceTemplateId, template!.id));
    const shift = made.find((s) => s.sourceTemplateDate === day(next - 1))!;
    assert.deepEqual(shift.endsAt, at(next, endsAtTime));
    return (shift.endsAt.getTime() - shift.startsAt.getTime()) / 3_600_000;
  };
  // The clock goes back: 02:00 comes twice and the shift ends at the first one.
  assert.equal(await lasts(25, "17:00", "02:00"), 9);
  assert.equal(await lasts(25, "23:00", "07:00"), 9);
  // The clock goes forward.
  assert.equal(await lasts(23, "17:00", "03:00"), 9);
  assert.equal(await lasts(23, "23:00", "07:00"), 7);
});

test("a repeating shift gets what the same shift by hand gets", async (t) => {
  await db.insert(businessSettings).values({
    key: "rate_card",
    value: { sous_chef: { klantCents: 4550, chefCents: 3010 }, commis: { klantCents: 3500, chefCents: 0 } },
  });
  const planner = await makeUser();
  const at17 = { startsAt: at(1, "17:00"), endsAt: at(1, "23:00") };
  const what = ({ location, city, dressCode, clientRateCents, chefRateCents, onsiteContactName }: typeof shifts.$inferSelect) => ({
    location, city, dressCode, clientRateCents, chefRateCents, onsiteContactName,
  });
  const both = async (
    client: Parameters<typeof makeClient>[0],
    rates: Partial<typeof shiftTemplates.$inferInsert> = {},
    roleNeeded: "sous_chef" | "commis" = "sous_chef",
  ) => {
    const { id: clientId } = await makeClient({ contactName: "Receptie", ...client });
    const template = { dayOfWeek: weekdayOfKey(day(1)), startsAtTime: "17:00", endsAtTime: "23:00", generateHorizonDays: 1 };
    await db.insert(shiftTemplates).values({ clientId, roleNeeded, ...template, ...rates });
    await run(t, "generate-recurring-shifts");
    const hand = await createShift({ clientId, roleNeeded, ...at17, ...rates, createdBy: planner.id });
    assert.ok(hand.ok);
    const made = await db.select().from(shifts).where(eq(shifts.clientId, clientId));
    assert.equal(made.length, 2);
    const repeating = made.find((s) => s.sourceTemplateId)!;
    assert.deepEqual(what(repeating), what(made.find((s) => !s.sourceTemplateId)!));
    return repeating;
  };
  const usual = await both({ address: "Kade 1\nIngang B", city: "Utrecht", dressCodeDefault: "Witte buis" });
  assert.deepEqual(
    [usual.location, usual.city, usual.dressCode, usual.clientRateCents, usual.chefRateCents],
    ["Kade 1, Ingang B", "Utrecht", "Witte buis", 4550, 3010],
  );
  const own = await both({ address: "Kade 1", shiftAddress: "Achterom 2" }, { clientRateCents: 5000 });
  assert.deepEqual([own.location, own.clientRateCents, own.chefRateCents], ["Achterom 2", 5000, 3010]);
  // A role with half a price on the card has no standard price.
  assert.equal((await both({}, {}, "commis")).clientRateCents, null);
});

test("a repeating shift is made once, however often the job runs, and what the office changed stays", async (t) => {
  const client = await makeClient({ address: "Kade 1", city: "Utrecht" });
  const [template] = await db
    .insert(shiftTemplates)
    .values({
      clientId: client.id,
      roleNeeded: "sous_chef",
      dayOfWeek: weekdayOfKey(day(1)),
      startsAtTime: "17:00",
      endsAtTime: "01:00",
      generateHorizonDays: 200,
    })
    .returning();
  await run(t, "generate-recurring-shifts");
  const made = await db.select().from(shifts);
  assert.equal(new Set(made.map((s) => s.sourceTemplateDate)).size, made.length);
  assert.ok(made.length >= 28);
  await db.update(shifts).set({ location: "Plein 3" }).where(eq(shifts.id, made[0]!.id));
  await db.update(clients).set({ address: "Nieuwe Kade 8" });
  // As if the job ran again the next day.
  await db.update(shiftTemplates).set({ lastGeneratedAt: null }).where(eq(shiftTemplates.id, template!.id));
  await run(t, "generate-recurring-shifts");
  const now = await db.select().from(shifts);
  assert.equal(now.length, made.length);
  assert.equal(now.find((s) => s.id === made[0]!.id)!.location, "Plein 3");
  assert.equal(now.filter((s) => s.location === "Kade 1").length, made.length - 1);
});

test("a removed client gets no new shifts, and the others do", async (t) => {
  const [gone, here] = [await makeClient({ deletedAt: new Date() }), await makeClient()];
  for (const client of [gone, here]) {
    await db.insert(shiftTemplates).values({
      clientId: client.id,
      roleNeeded: "sous_chef",
      dayOfWeek: weekdayOfKey(day(1)),
      startsAtTime: "17:00",
      endsAtTime: "23:00",
      generateHorizonDays: 1,
    });
  }
  await run(t, "generate-recurring-shifts");
  assert.deepEqual((await db.select().from(shifts)).map((s) => s.clientId), [here.id]);
});

test("the weekly mail is about seven whole days, and compares them with the seven before", async (t) => {
  await elsewhere(t);
  await owner();
  const client = await makeClient();
  const spend = (n: number, euros: number) => ({ clientId: client.id, snapshotDate: day(-n), spendCents: euros * 100 });
  await db
    .insert(clientMetricsDaily)
    .values([spend(0, 5000), spend(1, 100), spend(7, 200), spend(8, 100), spend(14, 100), spend(15, 7000)]);
  const signedUp = [at(-8, "23:59"), at(-7, "00:00"), at(-1, "23:59"), at(0, "00:00")];
  await db
    .insert(chefSubmissions)
    .values(signedUp.map((createdAt, i) => ({ externalId: `s${i}`, fullName: "Chef", rawPayload: {}, createdAt })));
  await makeShift({ clientId: client.id, startsAt: at(6, "23:59"), roleNeeded: "sous_chef" });
  await makeShift({ clientId: client.id, startsAt: at(7, "00:00"), roleNeeded: "chef_de_partie" });

  await run(t, "weekly-digest");
  const mail = textOf(mails[0]!.html);
  assert.match(mail, /2 nieuwe chef-aanmeldingen/);
  assert.match(mail, /afgelopen 7 dagen\) Omzet: € ?300,00 \(▲ 50% t\.o\.v\. de 7 dagen ervoor\)/);
  assert.match(mail, /Grootste klant: Hotel \d+ \( ?€ ?300,00\)/);
  assert.match(mail, /sous_chef @/);
  assert.doesNotMatch(mail, /chef_de_partie/);
});

test("the mail about hours nobody signed counts days on the calendar", async (t) => {
  await owner();
  await db.insert(businessSettings).values({ key: "hours_reminders", value: { enabled: true } });
  await makeWorkedJob({ status: "submitted", submittedAt: at(-12, "23:58") });
  await run(t, "hours-reminders");
  assert.match(mails[0]!.subject, / 12 dagen niet getekend/);
});

test("the search data of a shift just after midnight has the Dutch date", async (t) => {
  // On the servers these come from drizzle/manual_pgvector_prep.sql.
  for (const table of ["chefs", "clients", "shifts"]) {
    await db.execute(sql.raw(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS embedded_text_hash text`));
  }
  process.env.OPENAI_API_KEY = "test-openai-key";
  t.after(() => delete process.env.OPENAI_API_KEY);
  const asked: string[] = [];
  t.after(
    onFetch((url, init) => {
      if (!url.includes("api.openai.com")) return undefined;
      asked.push(String(init?.body));
      return Promise.resolve(Response.json({}));
    }),
  );
  await makeShift({ clientId: (await makeClient()).id, startsAt: at(3, "00:30") });
  await run(t, "embedding-refresh");
  const [, month, date] = day(3).split("-").map(Number);
  assert.match(asked.join("\n"), new RegExp(`Wanneer: ${date}-${month}-`));
});
