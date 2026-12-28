/** The nightly job about documents that run out: what a chef hears, once, and only when those messages are on. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, chefs, notifications, reminderRules, roles, userRoles } from "@/lib/db/schema";
import { addDaysToKey, amsterdamDayKey, formatDutchDay, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser } from "../_support/factories";
import { mails, onFetch, stubModule } from "../_support/preload";

useDatabase();
stubModule("dotenv", { config: () => ({}) });
const MAIL = { RESEND_API_KEY: "test", RESEND_FROM_EMAIL: "Test <test@test.invalid>", APP_ENV: "production" };
afterEach(() => {
  for (const name of ["DOCUMENT_CHEF_MESSAGES_ENABLED", "REMINDERS_ENABLED"]) delete process.env[name];
});

const load = createRequire(join(process.cwd(), "workers/_"));
async function run(t: TestContext, job: "document-expiry" | "reminders" = "document-expiry") {
  const exit = new Promise<number>((resolve) => {
    t.mock.method(process, "exit", ((code: number) => resolve(code)) as never);
  });
  delete load.cache[load.resolve(`./${job}`)];
  load(`./${job}`);
  assert.equal(await exit, 0);
  await new Promise((resolve) => setImmediate(resolve));
}

const day = (n: number) => addDaysToKey(amsterdamDayKey(new Date()), n);
const inWords = (n: number) => formatDutchDay(day(n), { dateStyle: "long" });

async function chefWith(idExpiresAt: string | null, ...docs: [type: typeof chefDocuments.$inferInsert.type, last: number][]) {
  const user = await makeUser({ kind: "chef" });
  const chef = await makeChef({ userId: user.id, idExpiresAt });
  const rows = await db
    .insert(chefDocuments)
    .values(docs.map(([type, last]) => ({
      chefId: chef.id, type, filename: "J Jansen 123456782.pdf", r2Key: crypto.randomUUID(),
      status: "verified" as const, expiresAt: parseDutchDateTime(day(last), "12:00"),
    })))
    .returning();
  return {
    states: async () => (await db.select().from(chefDocuments).where(eq(chefDocuments.chefId, chef.id))).map((d) => d.status).sort(),
    told: async () =>
      (await db.select().from(notifications).where(eq(notifications.userId, user.id)).orderBy(notifications.createdAt))
        .map((n) => [n.title, n.body, n.actionUrl]),
    ids: rows.map((r) => r.id),
  };
}
const line = (last: number) => `Geldig tot en met ${inWords(last)}. Zet een nieuw exemplaar bij Mijn documenten.`;

test("with the messages off a document still runs out, and nobody hears about it", async (t) => {
  const chef = await chefWith(day(-1), ["id_document", -1], ["certificate", 0], ["certificate", 20]);
  await run(t);
  assert.deepEqual(await chef.states(), ["expired", "verified", "verified"]);
  assert.deepEqual(await chef.told(), []);
  assert.equal(mails.length, 0);
});

test("a chef hears the kind and the date, with the way to the own documents, and never the file name", async (t) => {
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const id = await chefWith(day(-1), ["id_document", -1]);
  const today = await chefWith(null, ["certificate", 0]);
  const soon = await chefWith(null, ["bank_card", 1], ["other", 30], ["certificate", 31]);
  await run(t);
  assert.deepEqual(await id.told(), [["Je ID-bewijs is verlopen", line(-1), "/chef/documenten"]]);
  assert.deepEqual(await today.states(), ["verified"], "the last day still counts");
  assert.deepEqual(await today.told(), [["Je certificaat verloopt vandaag", line(0), "/chef/documenten"]]);
  assert.deepEqual(await soon.told(), [
    ["De kopie van je bankpas verloopt binnen 1 dag", line(1), "/chef/documenten"],
    ["Een document van jou verloopt binnen 30 dagen", line(30), "/chef/documenten"],
  ]);
  const written = JSON.stringify([await db.select().from(notifications), await db.select().from(auditLog)]);
  assert.doesNotMatch(written, /Jansen|123456782|\.pdf/);

  await run(t);
  assert.equal((await soon.told()).length, 2, "once in thirty days");
  assert.equal((await id.told()).length, 1);
});

test("front and back of one ID are one message, also a day later", async (t) => {
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const soon = await chefWith(day(10), ["id_copy_front", 10], ["id_copy_back", 10]);
  const over = await chefWith(day(-1), ["id_copy_front", -1], ["id_copy_back", -1]);
  await run(t);
  await run(t);
  assert.deepEqual((await soon.told()).map(([title]) => title), ["Je ID-bewijs verloopt binnen 10 dagen"]);
  assert.deepEqual((await over.told()).map(([title]) => title), ["Je ID-bewijs is verlopen"]);
  assert.deepEqual(await over.states(), ["expired", "expired"]);
});

test("nothing is said about an ID that a newer one replaced", async (t) => {
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const chef = await chefWith(day(900), ["id_document", -1], ["id_document", 5], ["id_document", 900]);
  await run(t);
  assert.deepEqual(await chef.states(), ["expired", "verified", "verified"]);
  assert.deepEqual(await chef.told(), []);
});

/* ----- together with the reminder rules of the office ----------------------------- */

type Rule = Partial<typeof reminderRules.$inferInsert>;
const rule = (triggerType: "id_document_expiry" | "certificate_expiry", leadDays: number, v: Rule = {}) =>
  db.insert(reminderRules).values({ name: "Regel van kantoor", triggerType, leadDays, channel: "in_app", notifySubjectChef: true, ...v });
/** A night: first the documents, half an hour later the rules. */
async function night(t: TestContext) {
  await run(t);
  await run(t, "reminders");
}
function bothOn() {
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = process.env.REMINDERS_ENABLED = "true";
}
const titles = async (chef: Awaited<ReturnType<typeof chefWith>>) => (await chef.told()).map(([title]) => title);

test("a chef hears about one paper once: from the rule when that is on, now or on a later day", async (t) => {
  bothOn();
  await rule("id_document_expiry", 10);
  await rule("certificate_expiry", 5);
  const today = await chefWith(day(10), ["id_copy_front", 10], ["id_copy_back", 10]);
  const later = await chefWith(day(25), ["id_document", 25]);
  const certificate = await chefWith(null, ["certificate", 5], ["bank_card", 5]);
  await night(t);
  await night(t);
  assert.deepEqual(await today.told(), [
    ["Je ID-bewijs verloopt binnenkort", `Zet een nieuw exemplaar bij Mijn documenten. Je ID-bewijs verloopt op ${inWords(10)}.`, "/chef/documenten"],
  ]);
  assert.deepEqual(await later.told(), [], "the rule tells it in fifteen days");
  assert.deepEqual((await titles(certificate)).sort(), ["De kopie van je bankpas verloopt binnen 5 dagen", "Je certificaat verloopt binnenkort"]);
});

test("what a rule told, is not told again when the paper is over", async (t) => {
  bothOn();
  await rule("certificate_expiry", 0);
  const chef = await chefWith(null, ["certificate", 0]);
  await night(t);
  assert.deepEqual(await titles(chef), ["Je certificaat verloopt binnenkort"]);
  await db.update(chefDocuments).set({ expiresAt: parseDutchDateTime(day(-1), "12:00") });
  const { reminderSends } = await import("@/lib/db/schema");
  await db.update(reminderSends).set({ occurrenceKey: `${chef.ids[0]}:${day(-1)}`, targetDate: day(-1) });
  await night(t);
  assert.deepEqual([await chef.states(), await titles(chef)], [["expired"], ["Je certificaat verloopt binnenkort"]]);
});

test("a rule that went to the office alone did not tell the chef, also when it says 'chef too' from now on", async (t) => {
  bothOn();
  const [role] = await db.insert(roles).values({ key: "owner", label: "Eigenaar" }).returning();
  const boss = await makeUser({ status: "active" });
  await db.insert(userRoles).values({ userId: boss.id, roleId: role!.id });
  await rule("id_document_expiry", 10, { recipientRoles: ["owner"], notifySubjectChef: false });
  const chef = await chefWith(day(10), ["id_document", 10]);
  await run(t, "reminders");
  assert.equal((await db.select().from(notifications).where(eq(notifications.userId, boss.id))).length, 1);
  assert.deepEqual(await titles(chef), []);

  await db.update(reminderRules).set({ notifySubjectChef: true });
  await night(t);
  await night(t);
  assert.deepEqual(await titles(chef), ["Je ID-bewijs verloopt binnen 10 dagen"]);
});

test("without a rule that reaches this chef in time, the chef still hears it from the documents", async (t) => {
  bothOn();
  await rule("id_document_expiry", 10, { enabled: false });
  await rule("id_document_expiry", 10, { notifySubjectChef: false });
  await rule("certificate_expiry", 20);
  const chef = await chefWith(day(10), ["id_document", 10], ["certificate", 5]);
  await night(t);
  assert.deepEqual((await titles(chef)).sort(), ["Je ID-bewijs verloopt binnen 10 dagen", "Je certificaat verloopt binnen 5 dagen"]);

  delete process.env.REMINDERS_ENABLED;
  await db.delete(reminderRules);
  await rule("id_document_expiry", 10);
  const off = await chefWith(day(10), ["id_document", 10]);
  await run(t);
  assert.deepEqual(await titles(off), ["Je ID-bewijs verloopt binnen 10 dagen"], "the rules are switched off as a whole");
});

test("a chef who was told before the rules went on, is not told again; the office is", async (t) => {
  Object.assign(process.env, MAIL);
  t.after(() => Object.keys(MAIL).forEach((name) => delete process.env[name]));
  process.env.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const [role] = await db.insert(roles).values({ key: "owner", label: "Eigenaar" }).returning();
  const boss = await makeUser({ status: "active" });
  await db.insert(userRoles).values({ userId: boss.id, roleId: role!.id });
  const chef = await chefWith(day(10), ["id_copy_front", 10], ["certificate", 10]);
  await run(t);
  const before = await titles(chef);
  assert.equal(before.length, 2);

  process.env.REMINDERS_ENABLED = "true";
  for (const trigger of ["id_document_expiry", "certificate_expiry"] as const) await rule(trigger, 10, { channel: "both", recipientRoles: ["owner"] });
  await night(t);
  assert.deepEqual(await titles(chef), before);
  const office = await db.select().from(notifications).where(eq(notifications.userId, boss.id));
  assert.equal(office.length, 2);
  assert.ok(office.every((n) => n.actionUrl!.startsWith("/admin/business/chefs/")));
  assert.deepEqual([...new Set(mails.flatMap((mail) => mail.to))], [boss.email]);
});

test("the mail of a rule sends the chef to the own documents, and the office to the chef", async (t) => {
  Object.assign(process.env, MAIL);
  t.after(() => Object.keys(MAIL).forEach((name) => delete process.env[name]));
  bothOn();
  await rule("certificate_expiry", 3, { channel: "email", recipients: ["kantoor@test.invalid"] });
  await chefWith(null, ["certificate", 3]);
  await night(t);
  const [toOffice, toChef] = [true, false].map((office) => mails.filter((mail) => mail.to.includes("kantoor@test.invalid") === office));
  assert.equal(toOffice!.length + toChef!.length, 2);
  assert.match(toChef![0]!.subject, /^Je certificaat verloopt binnenkort/);
  assert.match(toChef![0]!.html, /\/chef\/documenten/);
  assert.doesNotMatch(toChef![0]!.html, /Regel van kantoor|\/admin/);
  assert.match(toOffice![0]!.html, /Regel van kantoor/);
});

test("a mail of a rule that reached the office but not the chef, did not tell the chef", async (t) => {
  Object.assign(process.env, MAIL);
  t.after(() => Object.keys(MAIL).forEach((name) => delete process.env[name]));
  bothOn();
  await rule("certificate_expiry", 3, { channel: "email", recipients: ["kantoor@test.invalid"] });
  const chef = await chefWith(null, ["certificate", 3]);
  const [{ email }] = (await db.select({ email: chefs.email }).from(chefs)) as [{ email: string }];
  t.after(
    onFetch((url, init) =>
      url.startsWith("https://api.resend.com/emails") && String(init?.body).includes(email)
        ? Promise.resolve(Response.json({ name: "validation_error", message: "refused", statusCode: 422 }, { status: 422 }))
        : undefined,
    ),
  );
  await run(t, "reminders");
  assert.deepEqual(mails.map((mail) => mail.to).flat(), ["kantoor@test.invalid"]);
  assert.deepEqual(await titles(chef), []);
  await night(t);
  assert.deepEqual(await titles(chef), ["Je certificaat verloopt binnen 3 dagen"]);
});
