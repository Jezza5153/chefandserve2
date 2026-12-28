/** /admin/system/notifications: it says who really gets a message, and saving does what it says. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import RoutesPage from "@/app/(admin)/admin/system/notifications/page";
import { db } from "@/lib/db/client";
import { auditLog, notificationRoutes, roles, userRoles, users } from "@/lib/db/schema";
import { ALL_EVENTS, invalidateCache, recipientsFor } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { formOn } from "./_browser-form";
import { show, textOf } from "./_hours";

useDatabase();
beforeEach(() => invalidateCache());

const EVENT = "client_portal_request";
const PAGE = "/admin/system/notifications";
const open = (query: Record<string, string> = {}) => RoutesPage({ searchParams: Promise.resolve(query) });
const formOf = (html: string, event: string) => html.split("<form").find((f) => f.includes(`value="${event}"`))!;

/** What the page shows for one event: the form as a person sees it, and what is filled in. */
async function part(event: string) {
  const found = formOf(show(await open()), event);
  const input = found.match(/<input[^>]*name="recipients"[^>]*>/)![0];
  return {
    text: textOf(`<form${found}`),
    filledIn: input.match(/ value="([^"]*)"/)?.[1] ?? "",
    whenEmpty: input.match(/placeholder="([^"]*)"/)![1],
  };
}

type Press = (previous: null, form: FormData) => Promise<string>;
/** The action behind the row of an event. */
function rowOf(node: unknown, event: string): Press | undefined {
  if (Array.isArray(node)) return node.map((child) => rowOf(child, event)).find(Boolean);
  const { key, props } = (node ?? {}) as { key?: string; props?: { action?: Press; children?: unknown } };
  if (!props) return undefined;
  return props.action && key?.startsWith(`${event} `) ? props.action : rowOf(props.children, event);
}
type Fields = { recipients?: string; enabled?: boolean };
/** The page as somebody has it open, also when a colleague saves after that. Answers with the address, or with what is wrong. */
async function opened() {
  const page = await open();
  const html = show(page);
  return (fields: Fields, event = EVENT) => {
    const form = formOn(`<form${formOf(html, event)}`);
    if (fields.recipients !== undefined) form.set("recipients", fields.recipients);
    if (fields.enabled !== undefined) form.delete("enabled");
    if (fields.enabled) form.set("enabled", "on");
    return rowOf(page, event)!(null, form).catch((e) => redirectOf(Promise.reject(e)));
  };
}
const save = async (fields: Fields, event?: string) => (await opened())(fields, event);
const answer = async (address: string) =>
  textOf(show(await open(Object.fromEntries(new URL(address, "https://app.test.invalid").searchParams))));
const stored = async (event = EVENT) => {
  const [row] = await db.select().from(notificationRoutes).where(eq(notificationRoutes.event, event));
  return row && { recipients: row.recipients, enabled: row.enabled };
};

async function makeOwner() {
  const owner = await makeUser({ status: "active" });
  const [role] = await db.insert(roles).values({ key: "owner", label: "Eigenaar" }).returning();
  await db.insert(userRoles).values({ userId: owner.id, roleId: role!.id });
  return owner;
}

test("nothing set: the field is empty and the page names the owners who get it", async () => {
  await signIn({ role: "super_admin" });
  const owner = await makeOwner();
  const { text, filledIn, whenEmpty } = await part(EVENT);
  assert.equal(filledIn, "");
  assert.equal(whenEmpty, "leeg = alle actieve eigenaren");
  assert.match(text, new RegExp(`Krijgt het nu: ${owner.email}\\.`));
  assert.equal((await part("error_critical")).whenEmpty, "leeg = alle actieve super admins");
});

test("saving an empty field keeps following the owners, also with a new address", async () => {
  await signIn({ role: "super_admin" });
  const owner = await makeOwner();
  await save({ enabled: false });
  await save({ enabled: true });
  assert.deepEqual(await stored(), { recipients: [], enabled: true });
  await db.update(users).set({ email: "nieuw@test.invalid" }).where(eq(users.id, owner.id));
  assert.deepEqual(await recipientsFor(EVENT), ["nieuw@test.invalid"]);
});

test("somebody chosen: that is filled in; switched off: nobody gets it, and both choices are kept", async () => {
  await signIn({ role: "super_admin" });
  await makeOwner();
  await save({ recipients: "planner@test.invalid" });
  let shown = await part(EVENT);
  assert.equal(shown.filledIn, "planner@test.invalid");
  assert.match(shown.text, /Krijgt het nu: planner@test\.invalid\./);

  await save({ enabled: false });
  shown = await part(EVENT);
  assert.equal(shown.filledIn, "planner@test.invalid");
  assert.match(shown.text, /Staat uit\./);
  assert.doesNotMatch(shown.text, /Krijgt het nu/);
  assert.equal(await db.$count(notificationRoutes), 1);

  await save({ recipients: "ander@test.invalid" });
  assert.deepEqual(await stored(), { recipients: ["ander@test.invalid"], enabled: false }, "another address does not switch it on");
});

test("the page explains a form in words, not in names from the code", async () => {
  await signIn({ role: "super_admin" });
  const { text } = await part("form:contact");
  assert.match(text, /Volgt: Nieuwe aanvraag of bericht via de website/);
  for (const event of ALL_EVENTS) assert.doesNotMatch(text, new RegExp(event));
});

/* ----- two people on the same page ------------------------------------------------------- */

test("one changes who gets it and the other switches it off: both count, and the second one hears it", async () => {
  const admin = await signIn({ role: "super_admin" });
  await save({ recipients: "oud@test.invalid" });
  const [a, b] = [await opened(), await opened()];
  assert.equal(await a({ recipients: "nieuw@test.invalid" }), `${PAGE}?saved=${EVENT}`);
  const to = await b({ enabled: false });
  assert.deepEqual(await stored(), { recipients: ["nieuw@test.invalid"], enabled: false });
  assert.match(
    await answer(to),
    /Opgeslagen voor &quot;Klant dient verzoek in via portaal&quot;\. Dit is ook gewijzigd nadat je deze pagina opende: Ontvangers \(nu nieuw@test\.invalid\)\. Dat is zo gebleven\./,
  );
  const log = await db.select().from(auditLog).orderBy(auditLog.createdAt);
  assert.deepEqual(log.slice(1).map((l) => [l.userId, l.action, l.resourceId, l.before, l.after]), [
    [admin.id, "notification.route_updated", EVENT, { recipients: ["oud@test.invalid"] }, { recipients: ["nieuw@test.invalid"] }],
    [admin.id, "notification.route_updated", EVENT, { enabled: true }, { enabled: false }],
  ]);
});

test("both change who gets it: the second one is told, and nothing is saved", async () => {
  await signIn({ role: "super_admin" });
  for (const event of [EVENT, "form:contact"]) {
    const [a, b, c] = [await opened(), await opened(), await opened()];
    await a({ recipients: "een@test.invalid" }, event);
    assert.match(
      await b({ recipients: "twee@test.invalid", enabled: false }, event),
      /^Er is niets opgeslagen\. .*Ontvangers \(was leeg, nu een@test\.invalid\)\. Laad de pagina opnieuw/,
    );
    assert.deepEqual(await stored(event), { recipients: ["een@test.invalid"], enabled: true });
    // The same list as the first one: that is no problem.
    assert.match(await c({ recipients: "Een@test.invalid" }, event), /\?saved=/);
  }
});

test("saved at the same moment: both count, also when nothing was set before", async () => {
  await signIn({ role: "super_admin" });
  const [a, b] = [await opened(), await opened()];
  await Promise.all([a({ recipients: "een@test.invalid" }), b({ enabled: false })]);
  assert.deepEqual(await stored(), { recipients: ["een@test.invalid"], enabled: false });
});

test("nothing changed: nothing is written, and the page says so", async () => {
  await signIn({ role: "super_admin" });
  const to = await save({});
  assert.equal(to, `${PAGE}?same=${EVENT}`);
  assert.match(await answer(to), /Er is niets gewijzigd voor &quot;Klant dient verzoek in via portaal&quot;: zo stond het al\./);
  assert.equal(await db.$count(notificationRoutes), 0);
  assert.equal(await db.$count(auditLog), 0);
});

test("a mistake in an address is named, and what stood there stays", async () => {
  await signIn({ role: "super_admin" });
  await save({ recipients: "goed@test.invalid" });
  assert.match(
    await save({ recipients: "goed@test.invalid, planner@" }),
    /^Er is niets opgeslagen\. Dit is geen e-mailadres: planner@\. Gebruik een komma of spatie tussen adressen\.$/,
  );
  assert.deepEqual(await stored(), { recipients: ["goed@test.invalid"], enabled: true });
});

/* ----- switched off ------------------------------------------------------------------------ */

test("the page says who still hears it when a row is off, and only there", async () => {
  await signIn({ role: "super_admin" });
  await makeOwner();
  const planners = /Zegt een chef ja of nee op een dienst, of zegt hij af\? Dan horen de mensen die mogen plannen het, ook als dit uit staat\./;
  const mailbox = /Mogen er mensen bij de mailbox waar de mail aankomt\? Dan horen zij het, ook als dit uit staat\./;
  for (const [event, also] of [["shift_alert", planners], ["inbound_message", mailbox]] as const) {
    assert.match((await part(event)).text, also);
    await save({ enabled: false }, event);
    const { text } = await part(event);
    assert.match(text, also);
    assert.match(text, /Staat uit\./);
    assert.doesNotMatch(text, /krijgt niemand|niemand die/);
  }
  for (const [event, still] of [
    ["chef_submission_received", /Staat uit\. .*Zegt een chef een dienst af, dan horen de mensen die mogen plannen dat in de app\./],
    ["error_critical", /Staat uit\. Alleen als de database niet meer antwoordt, kan er nog een mail gaan naar het vaste adres van de beheerder\./],
    ["weekly_digest", /Nu krijgt niemand dit\./],
  ] as const) {
    assert.doesNotMatch((await part(event)).text, still);
    await save({ enabled: false }, event);
    assert.match((await part(event)).text, still);
  }
  assert.doesNotMatch(textOf(show(await open())), /Uit = niemand/);
});
