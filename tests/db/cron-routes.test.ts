/** Routes the worker calls: they only say "ok" when the work was done. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { GET as preplan } from "@/app/api/cron/ai-preplan/route";
import { GET as watchdog } from "@/app/api/cron/ai-watchdog/route";
import { GET as clockoutDigest } from "@/app/api/cron/clockout-digest/route";
import { GET as dailyBriefing } from "@/app/api/cron/daily-briefing/route";
import { GET as nightlyChecks } from "@/app/api/cron/nightly-checks/route";
import { GET as offerExpiry } from "@/app/api/cron/offer-expiry/route";
import { GET as onboardingNudge } from "@/app/api/cron/onboarding-nudge/route";
import { GET as ragIngest } from "@/app/api/cron/rag-ingest/route";
import { GET as shiftReminders } from "@/app/api/cron/shift-reminders/route";
import { invalidateSettingCache } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import {
  auditLog,
  businessSettings,
  chefDocuments,
  notificationRoutes,
  notifications,
  placements,
  roles,
  shifts,
  userRoles,
} from "@/lib/db/schema";
import { env } from "@/lib/env";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makeShift, makeUser } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";

useDatabase();
beforeEach(() => invalidateCache());

/** Two owners. The first is the one whose account is the oldest, not the one added first. */
async function makeOwners() {
  const [role] = await db.insert(roles).values({ key: "owner", label: "Eigenaar" }).returning();
  const made = [];
  for (const createdAt of [new Date("2026-02-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z")]) {
    const user = await makeUser({ status: "active", createdAt });
    await db.insert(userRoles).values({ userId: user.id, roleId: role!.id });
    made.unshift(user);
  }
  return made;
}
const told = async () => (await db.select().from(notifications)).map((n) => n.userId).sort();

async function briefingAt(t: TestContext, time: string, channels = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(time) });
  const owners = await makeOwners();
  await db.insert(businessSettings).values({ key: "daily_briefing", value: { enabled: true, hour: 7, channels } });
  invalidateSettingCache();
  return owners;
}
const nextHour = (t: TestContext) => {
  t.mock.timers.tick(3600_000);
  invalidateSettingCache();
};

test("the briefing goes out from the owner's hour on (Dutch time), once a day", async (t) => {
  const [owner] = await briefingAt(t, "2026-12-07T05:00:00Z");
  assert.equal((await (await dailyBriefing(cronRequest())).json()).waitsUntilHour, 7);
  assert.equal(mails.length, 0);
  for (let i = 0; i < 3; i++) {
    nextHour(t);
    assert.equal((await dailyBriefing(cronRequest())).status, 200);
  }
  assert.deepEqual(mails.map((m) => m.to), [[owner!.email]], "one person's day: the first owner");
  assert.deepEqual(await told(), [owner!.id]);
});

test("a briefing whose mail was refused is not a success", async (t) => {
  await briefingAt(t, "2026-12-07T06:00:00Z");
  mailService.refuse = "quota";
  const res = await dailyBriefing(cronRequest());
  assert.equal(res.status, 502);
  assert.equal((await res.json()).ok, false);
  mailService.refuse = undefined;
  nextHour(t);
  await dailyBriefing(cronRequest());
  assert.equal((await db.select().from(notifications)).length, 1, "the owner already has it under the bell");
});

test("a briefing that reached nobody is tried again an hour later", async (t) => {
  await briefingAt(t, "2026-12-07T06:00:00Z", { app: false });
  mailService.refuse = "quota";
  assert.equal((await dailyBriefing(cronRequest())).status, 502);
  mailService.refuse = undefined;
  for (let i = 0; i < 2; i++) {
    nextHour(t);
    assert.equal((await dailyBriefing(cronRequest())).status, 200);
  }
  assert.equal(mails.length, 1);
});

function openAiRefuses(t: TestContext) {
  const settings = env as { OPENAI_API_KEY?: string };
  settings.OPENAI_API_KEY = "test-openai-key";
  const stop = onFetch((url) =>
    url.includes("api.openai.com")
      ? Promise.resolve(Response.json({ error: { code: "insufficient_quota" } }, { status: 429 }))
      : undefined,
  );
  t.after(() => {
    stop();
    delete settings.OPENAI_API_KEY;
  });
}

test("indexing without credit is a failure, not 'nothing found'", async (t) => {
  openAiRefuses(t);
  assert.equal((await ragIngest(cronRequest())).status, 502);
});

test("indexing without a key says it did nothing", async () => {
  assert.match((await (await ragIngest(cronRequest())).json()).skipped, /OPENAI_API_KEY/);
});

/* ----- who hears it --------------------------------------------------------- */

const DAY = 24 * 3600_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

/** Per job: its switches, the event on the routes page, and something it has to tell. */
const news = {
  "an offer lapsed": {
    run: offerExpiry,
    switches: ["OFFER_EXPIRY_SWEEP_ENABLED", "OFFER_EXPIRY_SWEEP_SEND"],
    event: "shift_alert",
    happens: () => makeJob({ shift: { startsAt: inDays(30) }, placement: { status: "proposed", expiresAt: inDays(-1) } }),
  },
  "a shift stays open": {
    run: watchdog,
    switches: ["AI_WATCHDOG_ENABLED"],
    event: "shift_alert",
    happens: async () => makeShift({ clientId: (await makeClient()).id, startsAt: inDays(3), createdAt: inDays(-2) }),
  },
  "a chef worked much longer than planned": {
    run: clockoutDigest,
    switches: ["CLOCKOUT_DIGEST_ENABLED"],
    event: "client_signal",
    happens: async () => {
      const { client, chef, shift, placement } = await makeJob();
      await makeHours({
        clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id,
        status: "submitted", submittedAt: new Date(), workedMinutes: 700,
      });
    },
  },
  "a chef misses details": {
    run: onboardingNudge,
    switches: ["ONBOARDING_NUDGE_ENABLED"],
    event: "client_signal",
    happens: () => makeChef(),
  },
};
type News = keyof typeof news;

/** A chef who sent in everything, except the copy of an ID. */
const ALL_BUT_ID = {
  firstName: "Chef", surname: "Een", dateOfBirth: "1990-01-01", bsnEncrypted: "x", ibanEncrypted: "x",
  bankAccountHolderName: "Chef Een", idType: "passport", idNumberEncrypted: "x", idExpiresAt: "2090-01-01",
  street: "Straat", houseNumber: "1", postcode: "1011 AB", applyingAs: "chef", employmentType: "payroll",
} satisfies Parameters<typeof makeChef>[0];

test("a chef is asked for what is missing, not for an ID that waits for the office", async (t) => {
  process.env.ONBOARDING_NUDGE_ENABLED = "true";
  const settings = env as Record<string, unknown>;
  settings.DOCUMENT_REVIEW_REQUIRED = "true";
  t.after(() => {
    delete process.env.ONBOARDING_NUDGE_ENABLED;
    settings.DOCUMENT_REVIEW_REQUIRED = undefined;
  });
  const chefWith = async (v: Parameters<typeof makeChef>[0], sent: ("id_copy_front" | "id_copy_back")[]) => {
    const user = await makeUser({ kind: "chef", status: "active" });
    const chef = await makeChef({ ...ALL_BUT_ID, userId: user.id, ...v });
    for (const type of sent) await db.insert(chefDocuments).values({ chefId: chef.id, type, status: "uploaded", filename: "a.pdf", r2Key: crypto.randomUUID() });
    return async () => (await db.select().from(notifications).where(eq(notifications.userId, user.id))).map((n) => n.body);
  };
  const waits = await chefWith({}, ["id_copy_front", "id_copy_back"]);
  const waitsWithoutCity = await chefWith({ street: null }, ["id_copy_front", "id_copy_back"]);
  const sentNothing = await chefWith({}, []);
  assert.equal((await onboardingNudge(cronRequest())).status, 200);
  assert.deepEqual(await waits(), []);
  const [body, ...more] = await waitsWithoutCity();
  assert.equal(more.length, 0);
  assert.match(body!, /^Je mist nog: /);
  assert.doesNotMatch(body!, /ID-kopie/);
  assert.match((await sentNothing())[0]!, /^Je mist nog: .*ID-kopie/);
});

/** It happens, with two owners, and the job runs twice. */
async function runTwice(t: TestContext, what: News, route?: { recipients: string[]; enabled: boolean }) {
  const { run, switches, event, happens } = news[what];
  for (const name of switches) process.env[name] = "true";
  t.after(() => switches.forEach((name) => delete process.env[name]));
  const owners = await makeOwners();
  if (route) await db.insert(notificationRoutes).values({ event, ...route });
  await happens();
  for (let i = 0; i < 2; i++) assert.equal((await run(cronRequest())).status, 200);
  return owners.map((o) => o.id).sort();
}

for (const what of Object.keys(news) as News[]) {
  test(`${what}: every owner hears it once`, async (t) => {
    const owners = await runTwice(t, what);
    assert.deepEqual(await told(), owners);
  });

  test(`${what}: a planner on the route hears it instead of the owners`, async (t) => {
    const planner = await makeUser({ status: "active", email: "planner@test.invalid" });
    await runTwice(t, what, { recipients: [planner.email], enabled: true });
    assert.deepEqual(await told(), [planner.id]);
  });

  test(`${what}: switched off is nobody`, async (t) => {
    await runTwice(t, what, { recipients: [], enabled: false });
    assert.deepEqual(await told(), []);
  });
}

test("the roster is prepared in the name of the first owner; without an owner it says so", async (t) => {
  process.env.AI_PREPLAN_ENABLED = "true";
  t.after(() => delete process.env.AI_PREPLAN_ENABLED);
  await makeShift({ clientId: (await makeClient()).id });
  assert.equal((await (await preplan(cronRequest())).json()).skipped, "owner not found");
  const [owner] = await makeOwners();
  assert.equal((await preplan(cronRequest())).status, 200);
  assert.deepEqual(await told(), [owner!.id]);
});

/* ----- a shift that changed ------------------------------------------------- */

function switchesOn(t: TestContext, ...names: string[]) {
  for (const name of names) process.env[name] = "true";
  t.after(() => names.forEach((name) => delete process.env[name]));
}

test("a shift that moves gets its reminder again for the new time, and only then", async (t) => {
  switchesOn(t, "SHIFT_REMINDERS_ENABLED", "SHIFT_REMINDERS_SEND");
  const user = await makeUser({ kind: "chef", status: "active" });
  const chef = await makeChef({ userId: user.id });
  const inHours = (hours: number) => new Date(Date.now() + hours * 3600_000);
  const { shift, placement } = await makeJob({ shift: { startsAt: inHours(22) }, placement: { chefId: chef.id } });
  const titles = async () => {
    assert.equal((await shiftReminders(cronRequest())).status, 200);
    return (await db.select().from(notifications)).map((n) => n.type);
  };
  assert.deepEqual(await titles(), ["shift_reminder_24h"]);
  assert.deepEqual(await titles(), ["shift_reminder_24h"]);
  await db.update(shifts).set({ startsAt: inHours(23) }).where(eq(shifts.id, shift.id));
  assert.deepEqual(await titles(), ["shift_reminder_24h", "shift_reminder_24h"]);
  assert.equal((await titles()).length, 2);

  // Written before the time was kept with it: that reminder was sent, whatever the time is.
  await db.delete(auditLog);
  await db.insert(auditLog).values({
    action: "placement.shift_reminder",
    resource: "placements",
    resourceId: placement.id,
    after: { tier: "24h" },
  });
  assert.equal((await titles()).length, 2);
});

test("an offer that lapsed, was made anew and lapsed again is news again", async (t) => {
  switchesOn(t, "OFFER_EXPIRY_SWEEP_ENABLED", "OFFER_EXPIRY_SWEEP_SEND");
  await makeOwners();
  const { placement } = await makeJob({
    shift: { startsAt: inDays(30) },
    placement: { status: "proposed", proposedAt: inDays(-2), expiresAt: inDays(-1) },
  });
  const bells = async () => {
    assert.equal((await offerExpiry(cronRequest())).status, 200);
    return (await db.select().from(notifications)).length;
  };
  const first = await bells();
  assert.ok(first > 0);
  assert.equal(await bells(), first);
  await db.update(notifications).set({ createdAt: inDays(-1) });
  assert.equal(await bells(), first, "the same offer, within a week");
  await db.update(placements).set({ proposedAt: inDays(-0.5) }).where(eq(placements.id, placement.id));
  assert.equal(await bells(), first * 2);
});

test("a difference in money goes to whom admin chose, but never to somebody who may not see invoices", async (t) => {
  const settings = env as { NIGHTLY_CHECKS_ENABLED?: string };
  settings.NIGHTLY_CHECKS_ENABLED = "true";
  t.after(() => void delete settings.NIGHTLY_CHECKS_ENABLED);
  const { client, chef, shift, placement } = await makeJob({ placement: { status: "completed", agreedClientRateCents: 4500 } });
  await makeHours({ clientId: client.id, chefId: chef.id, shiftId: shift.id, placementId: placement.id, clientRateCents: 4200 });
  const [role] = await db.insert(roles).values({ key: "super_admin", label: "Beheerder" }).returning();
  const [admin, planner] = [await makeUser({ status: "active" }), await makeUser({ status: "active" })];
  await db.insert(userRoles).values({ userId: admin.id, roleId: role!.id });

  await db.insert(notificationRoutes).values({ event: "client_signal", recipients: [planner.email], enabled: true });
  assert.match((await (await nightlyChecks(cronRequest())).json()).skipped, /^Niemand die facturen mag zien/);
  assert.deepEqual(await told(), []);

  await db.update(notificationRoutes).set({ recipients: [planner.email, admin.email] });
  invalidateCache();
  assert.equal((await (await nightlyChecks(cronRequest())).json()).told, 1);
  assert.deepEqual(await told(), [admin.id]);
});
