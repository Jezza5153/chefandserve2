/** Where a mail ends up: with the person in production, in one test mailbox everywhere else. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test, type TestContext } from "node:test";

import { createElement } from "react";

import { HoursSignedChefEmail } from "@/emails/HoursSignedChefEmail";
import { POST as deliveryReport } from "@/app/api/webhooks/resend/route";
import { emailStatusForAi } from "@/lib/ai/read-model/oversight";
import { db } from "@/lib/db/client";
import { emailMessages, errorLog } from "@/lib/db/schema";
import { sendEmail } from "@/lib/email";
import { getIntegrationHealth, invalidateHealthCache, recordEmailMessage } from "@/lib/integrations";
import { mailIsLive, withOffice } from "@/lib/mailer";
import { site } from "@/lib/site";

import { useDatabase } from "../_support/db";
import { makeUser } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";

useDatabase();

const names = ["APP_ENV", "VERCEL_ENV", "NODE_ENV", "MAIL_REDIRECT_TO", "NEXT_PUBLIC_MAARTEN_PHONE"] as const;
const before = names.map((name) => [name, process.env[name]] as const);
function settings(values: Partial<Record<(typeof names)[number], string>>) {
  Object.assign(process.env, values);
}
afterEach(() => {
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else Object.assign(process.env, { [name]: value });
  }
});

const PERSON = "chef@kitchen.example";
const mail = { to: PERSON, subject: "Je planning", react: createElement("p", null, "Tekst") };
const kept = () => db.select().from(emailMessages);

/** What every caller does after a mail left. */
async function sendAndRecord(args: Parameters<typeof sendEmail>[0] = mail) {
  const sent = await sendEmail(args);
  if (sent.ok) {
    await recordEmailMessage({ providerMessageId: sent.id, toEmail: [args.to].flat()[0]!, template: "Planning" });
  }
  return sent;
}

/** The mail service tells what became of a mail: the first of this test, or another. */
async function report(type: string, to: string[], id = "mail-1") {
  process.env.RESEND_WEBHOOK_SECRET = "whsec_dGVzdA==";
  const body = JSON.stringify({ type, data: { email_id: id, to } });
  const signature = createHmac("sha256", Buffer.from("dGVzdA==", "base64")).update(`1.2.${body}`).digest("base64");
  const headers = { "svix-id": "1", "svix-timestamp": "2", "svix-signature": `v1,${signature}` };
  const answer = await deliveryReport(new Request("https://app.test.invalid", { method: "POST", body, headers }));
  assert.equal(answer.status, 200);
}

for (const [where, live, values] of [
  ["production on Vercel", true, { VERCEL_ENV: "production", NODE_ENV: "production" }],
  ["production on Railway, with the setting", true, { APP_ENV: "production" }],
  ["production, pasted with a capital and a line end", true, { APP_ENV: "Production\n" }],
  ["a preview on Vercel", false, { VERCEL_ENV: "preview", NODE_ENV: "production" }],
  ["a second Vercel project for staging", false, { APP_ENV: "staging", VERCEL_ENV: "production" }],
  ["a laptop with settings pulled from production", false, { VERCEL_ENV: "production", NODE_ENV: "development" }],
  ["a script with settings pulled from production", false, { VERCEL_ENV: "production" }],
  ["Railway without the setting", false, { RAILWAY_ENVIRONMENT_NAME: "production", NODE_ENV: "production" }],
  ["a setting with a typing error", false, { APP_ENV: "Productie", VERCEL_ENV: "production", NODE_ENV: "production" }],
  ["nothing known", false, {}],
] as const) {
  test(`${where}: ${live ? "mail goes to people" : "mail does not go to people"}`, () => {
    assert.equal(mailIsLive(values), live);
  });
}

test("in production the mail goes to the person, as it is", async () => {
  settings({ APP_ENV: "production", MAIL_REDIRECT_TO: "tester@office.example" });
  assert.ok((await sendAndRecord({ ...mail, cc: "owner@office.example" })).ok);
  assert.deepEqual(mails[0]!.to, [PERSON]);
  assert.deepEqual(mails[0]!.cc, ["owner@office.example"]);
  assert.equal(mails[0]!.subject, "Je planning");
  assert.deepEqual((await kept()).map((m) => [m.toEmail, m.status]), [[PERSON, "sent"], ["owner@office.example", "sent"]]);
});

test("elsewhere everything goes to the test mailbox and names who it was for", async () => {
  settings({ APP_ENV: "staging", MAIL_REDIRECT_TO: "tester@office.example" });
  assert.ok((await sendAndRecord({ ...mail, to: [PERSON, "sam@kitchen.example"], cc: "owner@office.example" })).ok);
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0]!.to, ["tester@office.example"]);
  assert.equal(mails[0]!.cc, undefined);
  assert.equal(
    mails[0]!.subject,
    "[TEST voor chef@kitchen.example, sam@kitchen.example, owner@office.example] Je planning",
  );
});

test("a redirected mail is never counted as sent or delivered to the person", async () => {
  settings({ APP_ENV: "staging", MAIL_REDIRECT_TO: "tester@office.example" });
  await sendAndRecord();
  await report("email.delivered", ["tester@office.example"]);

  const rows = await kept();
  assert.deepEqual(rows.map((m) => [m.toEmail, m.status]), [[PERSON, "suppressed"]]);
  assert.match(rows[0]!.error!, /testmailbox/);
  assert.equal((await getIntegrationHealth()).emailDeliveredLast7d, 0);
});

test("without a test mailbox nothing leaves, and the caller hears that", async (t) => {
  const log = t.mock.method(console, "warn", () => {});
  settings({ VERCEL_ENV: "preview" });
  const sent = await sendAndRecord();
  assert.equal(mails.length, 0);
  assert.ok(!sent.ok);
  assert.match(sent.error, /niet de echte omgeving/);
  assert.match(String(log.mock.calls[0]!.arguments[0]), /MAIL_REDIRECT_TO is empty: Je planning/);
  assert.deepEqual((await kept()).map((m) => [m.toEmail, m.status]), [[PERSON, "suppressed"]]);
});

test("one real address among test addresses is enough to hold the mail back", async (t) => {
  t.mock.method(console, "warn", () => {});
  assert.ok(!(await sendEmail({ ...mail, to: "a@test.invalid", cc: PERSON })).ok);
  assert.equal(mails.length, 0);
});

/** The mail service does not take a mail that names wrong@test.invalid. */
const refuseWrong = (t: TestContext) =>
  t.after(
    onFetch((url, init) =>
      url.startsWith("https://api.resend.com/") && String(init?.body).includes("wrong@test.invalid")
        ? Promise.resolve(Response.json({ name: "validation_error", message: "bad address" }, { status: 422 }))
        : undefined,
    ),
  );

test("an address the mail service refuses does not stop the mail to the others", async (t) => {
  refuseWrong(t);
  const to = ["wrong@test.invalid", "a@test.invalid", "b@test.invalid"];
  assert.ok((await sendEmail({ ...mail, to })).ok);
  assert.deepEqual(mails.map((m) => m.to), [["a@test.invalid"], ["b@test.invalid"]]);
  const [error] = await db.select().from(errorLog);
  assert.match(error!.message, /geweigerd voor 1 van de ontvangers/);
  assert.deepEqual((await kept()).map((m) => [m.toEmail, m.status, m.error]), [
    ["a@test.invalid", "sent", null],
    ["b@test.invalid", "sent", null],
    ["wrong@test.invalid", "failed", "bad address"],
  ]);

  assert.deepEqual(await sendEmail({ ...mail, to: to[0]! }), { ok: false, error: "bad address" });
});

test("a full mail service is asked once, not once per person", async (t) => {
  let asked = 0;
  t.after(
    onFetch((url) => {
      if (url.startsWith("https://api.resend.com/")) asked++;
      return undefined;
    }),
  );
  mailService.refuse = "daily limit";
  assert.deepEqual(await sendEmail({ ...mail, to: ["a@test.invalid", "b@test.invalid"] }), {
    ok: false,
    error: "daily limit",
  });
  assert.equal(asked, 1);
});

for (const [what, name, status] of [
  ["too many mails in one second", "rate_limit_exceeded", 429],
  ["the same mail is being sent at this moment", "concurrent_idempotent_requests", 409],
] as const) {
  test(`${what}: the same mail is offered once more`, async (t) => {
    const keys: (string | null)[] = [];
    t.after(
      onFetch((url, init) => {
        if (!url.startsWith("https://api.resend.com/")) return undefined;
        keys.push(new Headers(init?.headers).get("Idempotency-Key"));
        return keys.length === 1 ? Promise.resolve(Response.json({ name, message: "not now" }, { status })) : undefined;
      }),
    );
    assert.ok((await sendEmail({ ...mail, to: "a@test.invalid", idempotencyKey: "once" })).ok);
    assert.equal(mails.length, 1);
    assert.equal(keys.length, 2);
    assert.ok(keys[0]);
    assert.equal(keys[1], keys[0], "for the mail service it is one mail");
  });
}

test("a mail service that does not answer is given up, and nobody is mailed a second time", async (t) => {
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new Error("too slow")));
  let asked = 0;
  t.after(
    onFetch((url, init) => {
      if (!url.startsWith("https://api.resend.com/")) return undefined;
      asked++;
      return new Promise((_, reject) => init?.signal?.aborted && reject(init.signal.reason));
    }),
  );
  assert.deepEqual(await sendEmail({ ...mail, to: ["a@test.invalid", "b@test.invalid"] }), {
    ok: false,
    error: "de maildienst gaf geen antwoord (too slow)",
  });
  assert.equal(asked, 1);
});

test("a test mailbox that gets nothing either: not sent, and the record says so", async () => {
  settings({ APP_ENV: "staging", MAIL_REDIRECT_TO: "tester@office.example" });
  mailService.refuse = "daily limit";
  assert.ok(!(await sendAndRecord()).ok);
  const rows = await kept();
  assert.deepEqual(rows.map((m) => [m.toEmail, m.status]), [[PERSON, "suppressed"]]);
  assert.match(rows[0]!.error!, /testmailbox kreeg deze mail niet: daily limit/);
});

/* ----- on record ------------------------------------------------------------ */

const TEAM = ["a@test.invalid", "b@test.invalid", "c@test.invalid"];
const about = { template: "Planning", eventKey: "client_portal_request", entityType: "shifts", entityId: "s1" };
const state = async () => Object.fromEntries((await kept()).map((m) => [m.toEmail, m.status]));

for (const [who, named] of [["everybody", TEAM], ["one of them", TEAM.slice(0, 1)]] as const) {
  test(`one mail to three people, recorded for ${who}: three rows that say what it was about`, async () => {
    const sent = await sendEmail({ ...mail, to: TEAM });
    assert.ok(sent.ok);
    for (const toEmail of named) {
      assert.equal((await recordEmailMessage({ providerMessageId: sent.id, toEmail, ...about })).ok, true);
    }
    const rows = await kept();
    assert.deepEqual(rows.map((m) => m.toEmail).sort(), TEAM);
    for (const row of rows) {
      assert.deepEqual([row.template, row.eventKey, row.entityId, row.status], ["Planning", "client_portal_request", "s1", "sent"]);
    }
  });
}

test("a delivery report counts for the people it names, not for the others", async () => {
  const sent = await sendEmail({ ...mail, to: TEAM });
  for (const toEmail of TEAM) await recordEmailMessage({ providerMessageId: sent.ok ? sent.id : "", toEmail, ...about });
  await report("email.delivered", TEAM);
  await report("email.bounced", ["B@test.invalid"]);
  assert.deepEqual(await state(), { "a@test.invalid": "delivered", "b@test.invalid": "bounced", "c@test.invalid": "delivered" });
});

test("when everybody gets a mail of their own, a report is about the person of that mail", async (t) => {
  refuseWrong(t);
  const sent = await sendEmail({ ...mail, to: ["a@test.invalid", "wrong@test.invalid"], cc: "b@test.invalid" });
  assert.ok(sent.ok);
  await recordEmailMessage({ providerMessageId: sent.id, toEmail: "a@test.invalid", ...about });
  assert.deepEqual((await kept()).map((m) => m.template), ["Planning", "Planning", "Planning"]);

  await report("email.delivered", ["a@test.invalid"], "mail-1");
  await report("email.bounced", ["b@test.invalid"], "mail-2");
  assert.deepEqual(await state(), { "a@test.invalid": "delivered", "b@test.invalid": "bounced", "wrong@test.invalid": "failed" });
});

test("an account belongs to its own address, not to the others who got the same mail", async () => {
  const user = await makeUser({ email: TEAM[1]! });
  const sent = await sendEmail({ ...mail, to: TEAM });
  await recordEmailMessage({ providerMessageId: sent.ok ? sent.id : "", toEmail: TEAM[1]!, userId: user.id, ...about });
  assert.deepEqual((await kept()).filter((m) => m.userId).map((m) => m.toEmail), [TEAM[1]]);
});

test("a mail whose sender records nothing is on record too", async () => {
  await sendEmail({ ...mail, to: "a@test.invalid" });
  assert.deepEqual(await state(), { "a@test.invalid": "sent" });
});

for (const [why, refuse] of [
  ["the day limit is reached", () => void (mailService.refuse = "daily limit")],
  ["every address is wrong", refuseWrong],
] as const) {
  test(`${why}: everybody the mail was for is on record once, with the reason and what it was about`, async (t) => {
    t.mock.method(console, "error", () => {});
    refuse(t);
    const to = ["also-wrong@test.invalid", "wrong@test.invalid"];
    const sent = await sendEmail({ ...mail, to, cc: to[1], about });
    assert.ok(!sent.ok);
    const rows = await kept();
    assert.deepEqual(rows.map((m) => [m.toEmail, m.status, m.error, m.providerMessageId]).sort(), [
      [to[0], "failed", sent.error, null],
      [to[1], "failed", sent.error, null],
    ]);
    for (const row of rows) assert.deepEqual([row.template, row.entityType, row.entityId], ["Planning", "shifts", "s1"]);
    assert.deepEqual((await emailStatusForAi({ limit: 10 })).rows.map((m) => [m.soort, m.status, m.probleem]), [
      ["Planning", "mislukt", sent.error],
      ["Planning", "mislukt", sent.error],
    ]);
  });
}

test("a refused mail whose sender said nothing about it is on record too, and does not count as arrived", async (t) => {
  t.mock.method(console, "error", () => {});
  mailService.refuse = "daily limit";
  await sendEmail({ ...mail, to: "a@test.invalid" });
  mailService.refuse = undefined;
  await sendAndRecord({ ...mail, to: "a@test.invalid" });
  assert.deepEqual((await kept()).map((m) => [m.template, m.status]).sort(), [["Overig", "failed"], ["Planning", "sent"]]);

  await report("email.delivered", ["a@test.invalid"]);
  invalidateHealthCache();
  const { emailDeliveredLast7d, emailTotalLast7d } = await getIntegrationHealth();
  assert.deepEqual([emailDeliveredLast7d, emailTotalLast7d], [1, 2]);
});

test("a record that cannot be written changes nothing for the sender", async (t) => {
  t.mock.method(console, "error", () => {});
  t.after(
    onFetch((_url, init) =>
      String(init?.body).includes("email_messages") ? Promise.resolve(Response.json({ message: "no" }, { status: 400 })) : undefined,
    ),
  );
  assert.deepEqual(await sendEmail({ ...mail, to: "a@test.invalid" }), { ok: true, id: "mail-1" });
  mailService.refuse = "daily limit";
  assert.deepEqual(await sendEmail({ ...mail, to: "a@test.invalid" }), { ok: false, error: "daily limit" });
});

/* ----- how to reach the office -------------------------------------------- */

const lastLines = () =>
  mails.at(-1)!.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(-90);

const template = HoursSignedChefEmail({
  recipientName: "Chef Test",
  clientName: "Hotel Test",
  shiftDate: new Date("2026-10-12T08:00:00Z"),
  workedHoursLabel: "8 uur",
  expectedAmountEur: 224,
});

for (const [kind, react] of [["a template", template], ["a short notice", mail.react]] as const) {
  test(`${kind} ends with the number and the address of the office, and answers go there`, async () => {
    await sendEmail({ to: "a@test.invalid", subject: "x", react });
    assert.ok(lastLines().endsWith(`Bel kantoor: ${site.phoneDisplay} , of mail ${site.email} .`), lastLines());
    assert.ok(mails[0]!.html.includes(`href="tel:${site.phone}"`));
    assert.equal(mails[0]!.html.match(/Bel kantoor/g)!.length, 1);
    assert.equal(mails[0]!.reply_to, site.email);
  });
}

test("the number from the settings is the one in the mail", async () => {
  settings({ NEXT_PUBLIC_MAARTEN_PHONE: "020 555 01 23" });
  await sendEmail({ ...mail, to: "a@test.invalid" });
  assert.match(lastLines(), /Bel kantoor: 0205550123 ,/);
});

test("no number known: only the address, never a made-up number", () => {
  const html = withOffice("<body><p>Tekst</p></body>", { email: "office@test.invalid", phone: null });
  assert.match(html, /<p>Tekst<\/p><p.*Mail kantoor: .*mailto:office@test\.invalid.*<\/p><\/body>$/);
  assert.doesNotMatch(html, /tel:|Bel/);
});

test("a sender who wants the answer himself gets it", async () => {
  await sendEmail({ ...mail, to: "a@test.invalid", replyTo: "owner@test.invalid" });
  assert.equal(mails[0]!.reply_to, "owner@test.invalid");
});

/* ----- nobody goes around it ------------------------------------------------ */

test("the workers send with the same code: workers/_mailer.ts is a copy of src/lib/mailer.ts", () => {
  const [app, workers] = ["src/lib/mailer.ts", "workers/_mailer.ts"].map((file) => readFileSync(file, "utf8"));
  assert.equal(workers, app, "cp src/lib/mailer.ts workers/_mailer.ts");
});

test("only the mailer talks to the mail service", () => {
  const direct = ["src", "workers", "scripts"]
    .flatMap((root) =>
      readdirSync(join(process.cwd(), root), { recursive: true, encoding: "utf8" }).map((file) => join(root, file)),
    )
    .filter((file) => /\.(ts|tsx|mts|js|mjs)$/.test(file) && !file.includes("node_modules"))
    .filter((file) =>
      /(?:from|import|require)\s*\(?\s*["'](?:resend|nodemailer|next-auth\/providers\/(?!credentials))|api\.resend\.com\/emails(?!\/receiving)/.test(
        readFileSync(join(process.cwd(), file), "utf8"),
      ),
    );
  assert.deepEqual(direct.sort(), ["src/lib/mailer.ts", "workers/_mailer.ts"]);
});
