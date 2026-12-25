/** A request or sign-up from the website: stored, the office knows, and the sender hears what happens next. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { submitContactAction } from "@/app/contact-us/actions";
import { submitClientRequestAction } from "@/app/horeca-personeel-aanvragen/actions";
import { submitApplicationAction } from "@/app/sollicitatie/actions";
import { db } from "@/lib/db/client";
import {
  chefSubmissions,
  clientSubmissions,
  emailMessages,
  errorLog,
  formFields,
  forms,
  formSections,
  notificationRoutes,
  notifications,
  rateLimits,
  roles,
  userRoles,
} from "@/lib/db/schema";
import { submitApplication } from "@/lib/domain/applications";
import { submitClientRequest } from "@/lib/domain/client-requests";
import { submitContactMessage } from "@/lib/domain/contact-messages";
import type { FieldType } from "@/lib/forms/types";
import { handleJotformWebhook } from "@/lib/intake/handler";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeUser, signIn } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";

useDatabase();

async function publish(slug: string, fields: [key: string, type: FieldType, required?: boolean][]) {
  invalidateCache();
  await db.insert(forms).values({ id: slug, slug, title: slug, status: "published" });
  await db.insert(formSections).values({ id: slug, formId: slug, title: slug });
  await db.insert(formFields).values(
    fields.map(([key, type, required = false], i) => ({
      id: `${slug}-${key}`,
      formId: slug,
      sectionId: slug,
      key,
      type,
      label: key,
      required,
      sortOrder: i,
    })),
  );
}

async function sendRequest(more: Record<string, string> = {}) {
  await publish("client-request", [
    ["full_name", "text", true],
    ["company", "text", true],
    ["email", "email", true],
    ["message", "textarea"],
  ]);
  return submitClientRequest({
    values: {
      full_name: "Anna Jansen",
      company: "Hotel Test",
      email: "Anna@test.invalid",
      message: "Twee koks voor zaterdag",
      ...more,
    },
  });
}

async function sendApplication() {
  await publish("chef-apply", [
    ["full_name", "text", true],
    ["email", "email", true],
  ]);
  return submitApplication({ values: { full_name: "Sam Kok", email: "sam@test.invalid" } });
}

async function sendMessage() {
  return submitContactMessage({ name: "Anna Jansen", email: "anna@test.invalid", message: "Bel mij" });
}

const to = (address: string) => mails.filter((m) => m.to.includes(address));
const readable = (html: string) => html.replace(/<(style|head)[^>]*>.*?<\/\1>/gs, " ").replace(/<[^>]+>/g, " ");

test("a staff request reaches the office and the sender hears what happens next", async () => {
  const res = await sendRequest();
  assert.ok(res.ok);
  assert.equal((await db.select().from(clientSubmissions)).length, 1);

  assert.match(to("owner@test.invalid")[0]!.html, /Hotel Test/);
  const [confirmation] = to("anna@test.invalid");
  assert.match(confirmation!.html, /Hallo Anna,/);
  assert.match(confirmation!.html, /binnen 4 werkuren/);
  assert.equal(confirmation!.subject, "We hebben uw aanvraag ontvangen");
  assert.doesNotMatch(readable(confirmation!.html), /\b(je|jij|jou|jouw)\b/i);
  assert.match(confirmation!.html, /\+31 6 25 18 23 59/);
  assert.equal(confirmation!.reply_to, "info@chefandserve.nl");

  const kept = await db.select().from(emailMessages);
  assert.deepEqual(kept.map((m) => m.toEmail).sort(), ["anna@test.invalid", "owner@test.invalid"]);
  assert.ok(kept.every((m) => m.entityId === res.submissionId));
  assert.equal((await db.select().from(notifications)).length, 0);
});

test("a chef who signs up hears when we call", async () => {
  assert.ok((await sendApplication()).ok);
  const [confirmation] = to("sam@test.invalid");
  assert.match(confirmation!.html, /binnen één werkdag/);
  assert.doesNotMatch(readable(confirmation!.html), /\b(u|uw)\b/i);
  assert.match(to("owner@test.invalid")[0]!.html, /Sam Kok/);
});

test("the confirmation repeats nothing a stranger typed into the form", async () => {
  await sendRequest({ full_name: "www.elders.invalid klik", message: "Koop nu", company: "Gratis geld" });
  const [confirmation] = to("anna@test.invalid");
  assert.match(confirmation!.html, /Hallo,/);
  assert.doesNotMatch(confirmation!.html, /elders|Koop nu|Gratis geld/);
});

test("the office reads which role is asked for in words", async () => {
  await sendRequest({ role_sought: "chef_de_partie", headcount: "2" });
  const { html } = to("owner@test.invalid").at(-1)!;
  assert.match(html, /Zoekt: Chef de partie · 2 pers\./);
  assert.doesNotMatch(html, /chef_de_partie/);

  await submitContactMessage({ name: "Anna Jansen", email: "anna@test.invalid", message: "Bel mij", role: "kok" });
  assert.match(to("owner@test.invalid").at(-1)!.html, /Rol: Kok</);
});

test("each form stores where the visitor came from, and a form never fails over it", async () => {
  await publish("client-request", [["full_name", "text"]]);
  await publish("chef-apply", [["full_name", "text"]]);
  const send = async (origin?: unknown) => {
    await db.delete(clientSubmissions);
    await db.delete(chefSubmissions);
    await db.delete(rateLimits); // the limit per hour is not what this is about
    const values = { full_name: "Anna Jansen", origin: "in een antwoord" };
    const message = { name: "Anna Jansen", email: "anna@test.invalid", message: "Bel mij" };
    const answers = [
      await submitClientRequestAction(values, origin),
      await submitApplicationAction(values, origin),
      await submitContactAction(message, origin),
    ];
    assert.ok(answers.every((answer) => answer.ok), JSON.stringify(origin)?.slice(0, 80));
    const rows = [...(await db.select().from(clientSubmissions)), ...(await db.select().from(chefSubmissions))];
    assert.equal(rows.length, 3);
    // Beside the answers: whoever empties the column has emptied it everywhere.
    assert.doesNotMatch(JSON.stringify(rows.map((row) => row.rawPayload)), /landing|chef-inhuren|in een antwoord/);
    return rows.map((row) => row.origin);
  };

  const known = { landing: "/chef-inhuren", referrer: "google.nl", utm_campaign: "zomer" };
  assert.deepEqual(await send({ ...known, email: "anna@test.invalid", ip: "192.0.2.7" }), [known, known, known]);
  for (const nothing of [undefined, null, "x", { landing: "/verzonnen", utm_campaign: "anna@test.invalid" }, { landing: "a".repeat(1_000_000) }]) {
    assert.deepEqual(await send(nothing), [null, null, null]);
  }
});

for (const [name, send, kind] of [
  ["request", sendRequest, "client"],
  ["sign-up", sendApplication, "chef"],
  ["message", sendMessage, "client"],
] as const) {
  test(`a ${name} is stored and an owner is told when the mail service refuses`, async () => {
    const owner = await signIn({ role: "owner" });
    const [ownerRole] = await db.select().from(roles);
    const former = await makeUser({ status: "disabled" });
    await db.insert(userRoles).values({ userId: former.id, roleId: ownerRole!.id });
    await signIn({ role: "planner", grants: [] });
    mailService.refuse = "daily limit for someone@test.invalid";

    const res = await send();
    assert.ok(res.ok);
    const stored = kind === "chef" ? await db.$count(chefSubmissions) : await db.$count(clientSubmissions);
    assert.equal(stored, 1);

    const bells = await db.select().from(notifications);
    assert.deepEqual(
      bells.map((b) => [b.userId, b.actionUrl]),
      [[owner.id, `/admin/business/inbox/${kind}/${res.submissionId}`]],
    );

    const errors = await db.select().from(errorLog);
    const office = errors.filter((e) => e.severity === "error");
    assert.equal(office.length, 1);
    assert.match(office[0]!.message, /niet verstuurd: daily limit for \(adres\)$/);
    assert.deepEqual(office[0]!.context, { kind, submissionId: res.submissionId });
    assert.doesNotMatch(JSON.stringify(errors), /test\.invalid|Jansen|Sam Kok/);
  });
}

test("only the sender's address is refused: the office has its mail, so nobody gets an alarm", async (t) => {
  const owner = await signIn({ role: "owner" });
  t.after(
    onFetch((url, init) =>
      url.startsWith("https://api.resend.com/") && String(init?.body).includes('"to":["anna@test.invalid"]')
        ? Promise.resolve(Response.json({ name: "validation_error", message: "bad address" }, { status: 422 }))
        : undefined,
    ),
  );
  assert.ok((await sendRequest()).ok);
  assert.equal(to(owner.email).length, 1);
  assert.equal((await db.select().from(notifications)).length, 0);
  const errors = await db.select().from(errorLog);
  assert.deepEqual(errors.map((e) => [e.severity, e.message]), [
    ["warning", "Bevestiging aan de afzender niet verstuurd: bad address"],
  ]);
});

test("a message that cannot wait is marked in the subject, an ordinary one is not", async () => {
  const owner = await signIn({ role: "owner" });
  const subjectOf = async (message: string) => {
    await submitContactMessage({ name: "Anna Jansen", email: "anna@test.invalid", message });
    return to(owner.email).at(-1)!.subject;
  };
  assert.match(await subjectOf("De kok is er niet, kunnen jullie bellen?"), /^SPOED: .*Anna Jansen/);
  assert.doesNotMatch(await subjectOf("Wat kost een kok per uur?"), /SPOED/);
});

test("a mail service that never answers does not keep the visitor waiting", async (t) => {
  const owner = await signIn({ role: "owner" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(
    onFetch((url) => {
      if (!url.startsWith("https://api.resend.com/")) return undefined;
      t.mock.timers.tick(10_000);
      return new Promise(() => {});
    }),
  );
  assert.ok((await sendRequest()).ok);
  assert.equal(await db.$count(clientSubmissions), 1);
  assert.deepEqual((await db.select().from(notifications)).map((b) => b.userId), [owner.id]);
  assert.equal((await db.select().from(errorLog)).length, 2);
});

test("with no address to mail, the owners still hear about it", async () => {
  const owner = await signIn({ role: "owner" });
  await db.insert(notificationRoutes).values({ event: "form:client-request", recipients: [], enabled: false });
  assert.ok((await sendRequest()).ok);
  assert.deepEqual((await db.select().from(notifications)).map((b) => b.userId), [owner.id]);
  assert.equal((await db.select().from(errorLog)).length, 0);
});

test("a lead through the old form gets the same alarm", async () => {
  const owner = await signIn({ role: "owner" });
  mailService.refuse = "daily limit";
  const answer = await handleJotformWebhook(
    new Request("https://www.test.invalid/api/intake/chef", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ submissionID: "1", formID: "2", email: "sam@test.invalid" }),
    }),
    "chef",
  );
  assert.equal(answer.status, 200);
  assert.deepEqual((await db.select().from(notifications)).map((b) => b.userId), [owner.id]);
  assert.equal((await db.select().from(errorLog)).length, 1);
});
