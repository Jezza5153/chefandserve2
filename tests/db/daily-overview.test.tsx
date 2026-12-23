/** The daily overview: the choice somebody makes stays, and it goes out once a day, also when the two cross. */
import { cronRequest } from "./_ops-settings";

import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import SettingsPage from "@/app/(admin)/admin/business/instellingen/page";
import { GET } from "@/app/api/cron/daily-briefing/route";
import { getDailyBriefingConfig, invalidateSettingCache, setSettingValue } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import { auditLog, businessSettings, notifications, users } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";
import { formOn } from "./_browser-form";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();
beforeEach(() => invalidateSettingCache());

const KEY = "daily_briefing";
const BOTH = { app: true, email: true, whatsapp: false };
/** Written by another server: this one does not know it yet. */
const store = (value: object) =>
  db.insert(businessSettings).values({ key: KEY, value }).onConflictDoUpdate({ target: businessSettings.key, set: { value } });
const stored = async () => (await db.select().from(businessSettings).where(eq(businessSettings.key, KEY)))[0]!.value as Record<string, unknown>;

/** The page as somebody has it open, also when others save after that. */
async function open(query: Record<string, string> = {}) {
  const page = await SettingsPage({ searchParams: Promise.resolve(query) });
  const html = await show(page, "/admin/business/instellingen");
  const mine = html.split("<form").find((form) => form.includes('name="hour"'))!;
  return {
    text: words(html),
    /** Press 'Opslaan' under the overview, after these changes. A box is ticked or not. */
    save: async (changes: Record<string, boolean | string> = {}) => {
      const form = formOn(`<form${mine}`);
      for (const [field, value] of Object.entries(changes)) {
        if (value === false) form.delete(field);
        else form.set(field, value === true ? "on" : value);
      }
      const press = actionOf(page, { button: "Ochtendbriefing" }) as unknown as (was: null, form: FormData) => Promise<string>;
      return press(null, form).catch((e) => redirectOf(Promise.reject(e)));
    },
  };
}
const after = async (address: string) => (await open(Object.fromEntries(new URL(address, "https://app.test.invalid").searchParams))).text;

const at = (t: TestContext, time: string) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now: new Date(time) });
};
const run = async (): Promise<Record<string, unknown>> => {
  const answer = await GET(cronRequest("daily-briefing"));
  return { status: answer.status, ...((await answer.json()) as Record<string, unknown>) };
};
const SEVEN = "2026-12-07T06:00:00Z";

/* ----- the page --------------------------------------------------------------- */

test("two people each change another field: both count, and the second one hears what the first one changed", async () => {
  await store({ enabled: true, hour: 7, channels: BOTH, whatsappTo: "+31600000000" });
  const user = await signIn({ role: "owner" });
  const [a, b] = [await open(), await open()];
  assert.equal(await a.save({ enabled: false }), "/admin/business/instellingen?ok=daily_briefing");
  const address = await b.save({ hour: "9", ch_email: false });

  assert.deepEqual(await stored(), { enabled: false, hour: 9, channels: { ...BOTH, email: false }, whatsappTo: "+31600000000" });
  const said = await after(address);
  assert.match(said, /Instelling opgeslagen\. Dit is ook gewijzigd nadat je deze pagina opende: Ochtendbriefing \(nu uit\)\. Dat is zo gebleven\./);
  assert.match(said, /Status nu: uit\./);

  const log = await db.select().from(auditLog).orderBy(auditLog.createdAt);
  assert.deepEqual(log.map((l) => [l.userId, l.action, l.resourceId, l.before, l.after]), [
    [user.id, "business_settings.updated", KEY, { enabled: "aan" }, { enabled: "uit" }],
    [user.id, "business_settings.updated", KEY, { hour: 7, email: "aan" }, { hour: 9, email: "uit" }],
  ]);
});

test("both choose another hour: the second one is told, and nothing is saved", async () => {
  await store({ enabled: true, hour: 7, channels: BOTH });
  await signIn({ role: "owner" });
  const [a, b] = [await open(), await open()];
  await a.save({ hour: "8" });
  assert.match(await b.save({ hour: "9", ch_app: false }), /^Er is niets opgeslagen\. .*Tijdstip \(was 07:00, nu 08:00\)\. Laad de pagina opnieuw/);
  assert.deepEqual(await stored(), { enabled: true, hour: 8, channels: BOTH });
  assert.match(await (await open()).save({ hour: "25" }), /^Tijdstip: vul een heel getal in van 0 tot en met 23/);
});

test("nothing changed: nothing is written, and the page says so", async () => {
  await store({ enabled: true, hour: 7 });
  await signIn({ role: "owner" });
  const address = await (await open()).save();
  assert.match(await after(address), /Er is niets gewijzigd: zo stond het al\./);
  assert.deepEqual(await stored(), { enabled: true, hour: 7 });
  assert.equal(await db.$count(auditLog), 0);
});

test("the page says to the owner who gets it that it is them, and that a channel does nothing yet", async () => {
  await store({ enabled: true, hour: 7, channels: { app: false, email: false, whatsapp: true } });
  await signIn({ role: "owner" });
  const mine = (await open()).text;
  assert.match(mine, /Status nu: aan · 07:00\. Er staat geen kanaal aan dat werkt, dus er gaat niets uit\./);
  assert.match(mine, /De briefing gaat naar één persoon: jij\./);
  assert.match(mine, /opvragen bij de assistent/);
});

test("the page says to somebody else who gets it, and when there is nobody", async () => {
  await store({ enabled: true, hour: 7, channels: BOTH });
  const owner = await signIn({ role: "owner", grants: [] });
  await signIn({ role: "planner", grants: ["settings.write"] });
  const theirs = (await open()).text;
  assert.match(theirs, new RegExp(`Status nu: aan · 07:00\\. De briefing gaat naar één persoon: ${owner.email}\\.`));
  assert.doesNotMatch(theirs, /opvragen bij de assistent/, "not for who may not use it");

  await db.update(users).set({ status: "disabled" }).where(eq(users.id, owner.id));
  assert.match((await open()).text, /Er is geen actieve eigenaar, dus er is niemand die hem krijgt/);
});

/* ----- the page and the job at the same moment ---------------------------------- */

test("what is saved while the overview is on its way stays, and it does not go out again that day", async (t) => {
  at(t, SEVEN);
  await store({ enabled: true, hour: 7, channels: BOTH });
  const user = await signIn({ role: "owner", user: { status: "active" } });
  let slow = true;
  const stop = onFetch((url) => {
    if (!slow || !url.includes("resend.com")) return undefined;
    slow = false;
    // The mail service is slow, and in the meantime somebody chooses another hour and no more mail.
    return setSettingValue(KEY, { hour: 6, channels: { ...BOTH, email: false } }, user.id).then(() => Response.json({ id: "mail-1" }));
  });
  t.after(stop);
  assert.equal((await run()).ok, true);
  assert.deepEqual(await stored(), { enabled: true, hour: 6, channels: { ...BOTH, email: false }, lastSentDate: "2026-12-07" });
  assert.equal((await run()).skipped, "already_sent");
  assert.equal(await db.$count(notifications), 1);
});

test("a page that was open since before the overview went out does not send a second one", async (t) => {
  at(t, SEVEN);
  await store({ enabled: true, hour: 7, channels: BOTH });
  await signIn({ role: "owner", user: { status: "active" } });
  const page = await open();
  await run();
  assert.match(await page.save({ hour: "8" }), /ok=daily_briefing/);
  assert.equal((await stored()).lastSentDate, "2026-12-07");

  at(t, "2026-12-07T08:00:00Z");
  assert.equal((await run()).skipped, "already_sent");
  assert.equal(mails.length, 1);
  at(t, "2026-12-08T07:00:00Z");
  await run();
  assert.equal(mails.length, 2, "the next day it does");
});

test("two runs at the same moment send one", async (t) => {
  at(t, SEVEN);
  await store({ enabled: true, hour: 7, channels: BOTH });
  await signIn({ role: "owner", user: { status: "active" } });
  await Promise.all([run(), run()]);
  assert.deepEqual([mails.length, await db.$count(notifications)], [1, 1]);
});

test("switched off on another server a moment ago: nothing goes out", async (t) => {
  at(t, SEVEN);
  await store({ enabled: true, hour: 7, channels: BOTH });
  await signIn({ role: "owner", user: { status: "active" } });
  assert.equal((await getDailyBriefingConfig()).enabled, true, "still in the memory of this server");
  await store({ enabled: false, hour: 7, channels: BOTH });
  assert.equal((await run()).skipped, "disabled");
  assert.deepEqual([mails.length, await db.$count(notifications)], [0, 0]);
});

test("nothing arrived: the day is not used up, and what was chosen stays", async (t) => {
  at(t, SEVEN);
  const chosen = { enabled: true, hour: 7, channels: { ...BOTH, app: false } };
  await store(chosen);
  await signIn({ role: "owner", user: { status: "active" } });
  mailService.refuse = "quota";
  t.after(() => delete mailService.refuse);
  assert.equal((await run()).status, 502);
  assert.deepEqual(await stored(), chosen);
  delete mailService.refuse;
  assert.equal((await run()).ok, true);
  assert.equal(mails.length, 1);
});

/** The job runs, and somebody saves this after the job read the setting and before it takes the day. */
async function runCrossedBy(t: TestContext, value: object) {
  const update = db.update.bind(db);
  let saved: Promise<unknown> | undefined;
  const crossed = t.mock.method(db, "update", ((table: typeof businessSettings) => {
    // Asked first, so it is stored before the job has its turn.
    saved ??= store(value).execute();
    return update(table);
  }) as typeof db.update);
  const answer = await run();
  crossed.mock.restore();
  assert.ok(saved, "the job came to the point of taking the day");
  await saved;
  return answer;
}

test("the overview goes out the way it is set when it leaves, not the way it was when the text was begun", async (t) => {
  at(t, SEVEN);
  const start = { enabled: true, hour: 7, channels: BOTH };
  await signIn({ role: "owner", user: { status: "active" } });

  await store(start);
  const off = { ...start, enabled: false };
  assert.equal((await runCrossedBy(t, off)).skipped, "taken_or_switched_off");
  assert.deepEqual(await stored(), off);

  await store(start);
  const later = { ...start, hour: 9 };
  assert.equal((await runCrossedBy(t, later)).waitsUntilHour, 9);
  assert.deepEqual(await stored(), later, "the day is still free");
  assert.deepEqual([mails.length, await db.$count(notifications)], [0, 0]);
  at(t, "2026-12-07T08:00:00Z");

  const noMail = { ...later, channels: { ...BOTH, email: false } };
  assert.equal((await runCrossedBy(t, noMail)).ok, true);
  assert.deepEqual([mails.length, await db.$count(notifications)], [0, 1]);
});

test("no channel that works: the day stays free, so whoever switches one on today gets it today", async (t) => {
  at(t, SEVEN);
  const nothing = { enabled: true, hour: 7, channels: { app: false, email: false, whatsapp: true } };
  await store(nothing);
  await signIn({ role: "owner", user: { status: "active" } });
  assert.equal((await run()).status, 200);
  assert.deepEqual(await stored(), nothing);
  assert.match(await (await open()).save({ ch_email: true }), /ok=daily_briefing/);
  at(t, "2026-12-07T07:00:00Z");
  await run();
  await run();
  assert.equal(mails.length, 1);
});

test("nothing stored yet: nothing goes out, and the first save holds only what was chosen", async (t) => {
  at(t, SEVEN);
  await signIn({ role: "owner", user: { status: "active" } });
  assert.equal((await run()).skipped, "disabled");
  assert.equal(await db.$count(businessSettings), 0);
  assert.match(await (await open()).save({ enabled: true }), /ok=daily_briefing/);
  assert.equal((await stored()).enabled, true);
  assert.equal((await stored()).lastSentDate, undefined);
  assert.equal((await run()).ok, true);
  assert.deepEqual([mails.length, (await stored()).lastSentDate], [1, "2026-12-07"]);
});

test("the day and the hour are the Dutch ones: around midnight and in the nights the clock changes", async (t) => {
  await signIn({ role: "owner", user: { status: "active" } });
  /** The times it goes out, when the job runs at every one of these. */
  const sentAt = async (hour: number, times: string[]) => {
    await store({ enabled: true, hour, channels: { ...BOTH, app: false } });
    const sent = [];
    for (const time of times) {
      at(t, time);
      const had = mails.length;
      await run();
      if (mails.length > had) sent.push([time, (await stored()).lastSentDate]);
    }
    return sent;
  };
  assert.deepEqual(
    await sentAt(0, ["2026-12-06T22:30:00Z", "2026-12-06T23:05:00Z", "2026-12-07T00:05:00Z", "2026-12-07T22:59:00Z", "2026-12-07T23:05:00Z"]),
    [["2026-12-06T22:30:00Z", "2026-12-06"], ["2026-12-06T23:05:00Z", "2026-12-07"], ["2026-12-07T23:05:00Z", "2026-12-08"]],
  );
  assert.deepEqual(
    await sentAt(2, ["2026-03-29T00:05:00Z", "2026-03-29T01:05:00Z", "2026-03-29T02:05:00Z"]),
    [["2026-03-29T01:05:00Z", "2026-03-29"]],
    "the clock goes from 01:59 to 03:00",
  );
  assert.deepEqual(
    await sentAt(2, ["2026-10-24T23:05:00Z", "2026-10-25T00:05:00Z", "2026-10-25T01:05:00Z", "2026-10-25T02:05:00Z"]),
    [["2026-10-25T00:05:00Z", "2026-10-25"]],
    "two o'clock comes twice",
  );
});
