/** The request form of the client portal: what it asks, what it keeps and what the office reads. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { and, asc, eq, sql } from "drizzle-orm";

import ClientRequestPage from "@/app/(client)/client/request/page";
import { db } from "@/lib/db/client";
import { clientSubmissions, notifications, privacyErasureTombstones } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { requestDetailRows } from "@/lib/domain/portal-request-details";
import { isErasedResubmission, tombstoneHash } from "@/lib/domain/privacy-subject";
import { cancelClientSubmission } from "@/lib/domain/shift-change-requests";
import { env } from "@/lib/env";
import { invalidateCache } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeClient, redirectOf, signIn } from "../_support/factories";
import { mails, mailService, transaction } from "../_support/preload";
import { show, words } from "./_chef-portal";
import { actionOn, form, textOf } from "./_hours";

useDatabase();
const settings = env as Record<string, unknown>;
afterEach(() => {
  delete settings.CLIENT_PORTAL_NEW_ENABLED;
  delete settings.CLIENT_INVOICE_DETAILS_ENABLED;
  invalidateCache();
});

type ClientRow = Parameters<typeof makeClient>[0];
async function login(more: ClientRow = {}) {
  const user = await signIn({ user: { kind: "client" } });
  return { user, client: await makeClient({ userId: user.id, ...more }) };
}
async function office() {
  return signIn({ role: "owner" });
}

const open = (query: Record<string, string> = {}) => ClientRequestPage({ searchParams: Promise.resolve(query) });
const html = async (query: Record<string, string> = {}) => show(await open(query), "/client/request");
/** The value of a field, or of the option that is chosen in a list. Undefined: this field is not there. */
const fieldOf = (page: string, name: string) => {
  const list = page.match(new RegExp(`<select[^>]*name="${name}".*?</select>`, "s"))?.[0];
  if (list) return list.match(/<option[^>]*value="([^"]*)" selected/)?.[1] ?? "";
  const field = page.match(new RegExp(`<(?:input|textarea)[^>]*name="${name}"[^>]*>`))?.[0];
  return field && (field.match(/value="([^"]*)"/)?.[1] ?? "");
};

const ROLE = { roleNeeded: "sous_chef", startDate: "2027-03-01", headcount: "2", notes: "Graag met ervaring" };
const TIMES = { startTime: "17:00", endTime: "23:00" };

/** Open the page and give back its button. The id of the form goes along, as in the browser. */
async function openForm() {
  const page = await open();
  const formId = fieldOf(await show(page, "/client/request"), "formId")!;
  assert.match(formId, /^[0-9a-f-]{36}$/);
  const send = actionOn(page, "submitPortalRequest");
  return { formId, press: (fields: Record<string, string>) => send(null, form({ formId, ...fields })) };
}
/** Send a form that is all right. */
async function ask(fields: Record<string, string> = {}) {
  const { press } = await openForm();
  return redirectOf(press({ ...ROLE, ...fields }));
}
const requests = (clientId: string) =>
  db.select().from(clientSubmissions).where(eq(clientSubmissions.clientId, clientId)).orderBy(asc(clientSubmissions.dateNeeded));
const bells = (userId: string) =>
  db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, "client_portal_request")));

test("the same form sent twice is one request, one mail and one message", async () => {
  const owner = await office();
  const { client } = await login();
  const { press } = await openForm();
  // A double tap, and once more after a lost connection.
  const pages = await Promise.all([redirectOf(press(ROLE)), redirectOf(press(ROLE))]);
  pages.push(await redirectOf(press(ROLE)));
  assert.deepEqual(new Set(pages), new Set(["/client/request?ok=1"]));
  assert.equal((await requests(client.id)).length, 1);
  assert.equal(mails.length, 1);
  assert.equal((await bells(owner.id)).length, 1);
});

test("the same request from a second tab, or filled in again after going back, is not sent twice", async () => {
  const owner = await office();
  const { client } = await login();
  // The page gives every form an id of its own.
  const [first, second] = [await openForm(), await openForm()];
  assert.notEqual(first.formId, second.formId);
  await redirectOf(first.press(ROLE));
  assert.match((await second.press(ROLE)) as string, /al verstuurd.*Mijn aanvragen.*Verander dan het aantal personen/);
  assert.deepEqual([(await requests(client.id)).length, mails.length, (await bells(owner.id)).length], [1, 1, 1]);
  // Something else is another request, and so is the same one later on or from another client.
  assert.equal(await redirectOf(second.press({ ...ROLE, headcount: "3" })), "/client/request?ok=1");
  await db.update(clientSubmissions).set({ createdAt: new Date(Date.now() - 7 * 86_400_000) });
  assert.equal(await ask(), "/client/request?ok=1");
  assert.equal((await requests(client.id)).length, 3);
  await login({ companyName: client.companyName });
  assert.equal(await ask(), "/client/request?ok=1");
});

test("the same request from two tabs in the same instant is sent once", async () => {
  const owner = await office();
  const { client } = await login();
  const [first, second] = [await openForm(), await openForm()];
  // The first tab is done just before the second one gets its turn to look and to store.
  const run = transaction.run;
  transaction.run = async (fn) => {
    transaction.run = run;
    assert.equal(await redirectOf(first.press(ROLE)), "/client/request?ok=1");
    return run(async (tx) => {
      const answer = await fn(tx);
      const { rows } = await (tx as TxConn).execute(sql`select count(*)::int as n from pg_locks where locktype = 'advisory'`);
      assert.deepEqual(rows, [{ n: 1 }], "looking and storing are one turn");
      return answer;
    });
  };
  try {
    assert.match((await second.press(ROLE)) as string, /al verstuurd.*Mijn aanvragen/);
  } finally {
    transaction.run = run;
  }
  assert.deepEqual([(await requests(client.id)).length, mails.length, (await bells(owner.id)).length], [1, 1, 1]);
});

test("a form that was changed in between is a request of its own", async () => {
  const { client } = await login();
  const { press } = await openForm();
  await redirectOf(press(ROLE));
  await redirectOf(press({ ...ROLE, startDate: "2027-03-08" }));
  assert.deepEqual((await requests(client.id)).map((r) => r.dateNeeded), ["2027-03-01", "2027-03-08"]);
});

test("a request that repeats has every day once, also when it is sent twice", async () => {
  await office();
  const { client } = await login();
  const { press } = await openForm();
  const weekly = { ...ROLE, repeat: "on", repeatFreq: "weekly", repeatUntil: "2027-03-20" };
  for (let i = 0; i < 2; i++) assert.equal(await redirectOf(press(weekly)), "/client/request?ok=3");
  assert.deepEqual((await requests(client.id)).map((r) => r.dateNeeded), ["2027-03-01", "2027-03-08", "2027-03-15"]);
  assert.equal(mails.length, 1);
});

test("the id of a form counts only for the client who sent it", async () => {
  const first = await login();
  const { formId, press } = await openForm();
  await redirectOf(press(ROLE));
  const second = await login();
  await ask({ formId });
  for (const { client } of [first, second]) assert.equal((await requests(client.id)).length, 1);
});

test("a request that was withdrawn can be sent again", async () => {
  await office();
  const { user, client } = await login();
  const { press } = await openForm();
  await redirectOf(press(ROLE));
  const [row] = await requests(client.id);
  assert.ok((await cancelClientSubmission({ submissionId: row!.id, client, requestedBy: user.id, reason: "" })).ok);
  mails.length = 0;
  // Again with a double tap.
  await Promise.all([redirectOf(press(ROLE)), redirectOf(press(ROLE))]);
  assert.deepEqual((await requests(client.id)).map((r) => r.status).sort(), ["cancelled_by_client", "triaged"]);
  assert.equal(mails.length, 1);

  // And from a new form, once nothing is open any more.
  const again = (await requests(client.id)).find((r) => r.status === "triaged")!;
  await cancelClientSubmission({ submissionId: again.id, client, requestedBy: user.id, reason: "" });
  assert.equal(await ask(), "/client/request?ok=1");
});

test("of a series the other days stay as they are when one was withdrawn", async () => {
  const { user, client } = await login();
  const { press } = await openForm();
  const weekly = { ...ROLE, repeat: "on", repeatFreq: "weekly", repeatUntil: "2027-03-20" };
  await redirectOf(press(weekly));
  const [first] = await requests(client.id);
  await cancelClientSubmission({ submissionId: first!.id, client, requestedBy: user.id, reason: "" });
  await redirectOf(press(weekly));
  assert.match((await (await openForm()).press(weekly)) as string, /al verstuurd/);
  assert.equal((await requests(client.id)).length, 3);
  // The day that was withdrawn can be asked for on its own.
  assert.equal(await ask(), "/client/request?ok=1");
});

test("a mistake is a sentence with the name of the field, and nothing is sent", async () => {
  await office();
  const { client } = await login();
  const { press } = await openForm();
  const wrong: [Record<string, string>, RegExp][] = [
    [{ roleNeeded: "" }, /^Welke rol: maak een keuze/],
    [{ startDate: "" }, /^Startdatum: kies een datum/],
    [{ startDate: "2027-02-31" }, /^Startdatum: kies een datum/],
    [{ startDate: "2026-01-01" }, /^Startdatum: deze dag is al voorbij/],
    [{ endDate: "2027-04-31" }, /^Einddatum: kies een datum/],
    [{ endDate: "2027-02-01" }, /^Einddatum: deze dag ligt vóór de startdatum/],
    [{ headcount: "0" }, /^Aantal personen: vul een heel getal in/],
    [{ repeat: "on" }, /^Herhaal tot: kies een datum/],
    [{ repeat: "on", repeatUntil: "2027-02-01" }, /^Herhaal tot: deze dag ligt vóór de startdatum/],
    [{ repeat: "on", repeatUntil: "2027-04-01", endDate: "2027-03-03" }, /^Einddatum: laat dit veld leeg/],
  ];
  // The form empties itself only after a redirect, so an answer keeps what was typed.
  for (const [fields, sentence] of wrong) assert.match((await press({ ...ROLE, ...fields })) as string, sentence);
  assert.equal((await requests(client.id)).length, 0);
  assert.equal(mails.length, 0);
});

test("with both switches off the form asks what it asked before", async () => {
  const { client } = await login({ shiftAddress: "Kade 1" });
  const page = await html();
  for (const name of ["roleNeeded", "segment", "startDate", "endDate", "headcount", "repeat", "repeatFreq", "repeatUntil", "rateHint", "notes"]) {
    assert.notEqual(fieldOf(page, name), undefined, name);
  }
  for (const name of ["startTime", "endTime", "breakMinutes", "address", "onsiteContactName", "clientReference"]) {
    assert.equal(fieldOf(page, name), undefined, name);
  }
  await ask({ ...TIMES, address: "Elders 2", clientReference: "PO-1" });
  assert.doesNotMatch(await html(), /vorige keer/);
  const [row] = await requests(client.id);
  assert.equal(row!.clientReference, null);
  assert.deepEqual(requestDetailRows(row!.rawPayload), []);
  assert.notEqual(row!.location, "Elders 2");
});

test("times, break, address and the person to report to reach the office", async () => {
  settings.CLIENT_PORTAL_NEW_ENABLED = "true";
  const owner = await office();
  const { client } = await login({ shiftAddress: "Kade 1", city: "Utrecht" });
  assert.equal(fieldOf(await html(), "address"), "Kade 1, Utrecht");
  await ask({
    startTime: "22:00", endTime: "06:00", breakMinutes: "30", address: "Achterom 2, Utrecht",
    onsiteContactName: "Chef van dienst", onsiteContactPhone: "030 000 00 00",
  });
  const [row] = await requests(client.id);
  assert.equal(row!.location, "Achterom 2, Utrecht");
  assert.deepEqual(requestDetailRows(row!.rawPayload), [
    { label: "Tijden", value: "22:00 – 06:00 (loopt door tot de volgende dag)" },
    { label: "Pauze", value: "30 minuten" },
    { label: "Melden bij", value: "Chef van dienst, 030 000 00 00" },
  ]);
  assert.match(
    textOf(mails[0]!.html),
    /Tijden: 22:00 – 06:00 \(loopt door tot de volgende dag\) Pauze: 30 minuten Melden bij: Chef van dienst, 030 000 00 00 .*Locatie: Achterom 2, Utrecht/,
  );
  assert.match((await bells(owner.id))[0]!.body!, /1 maart 2027, tijden: 22:00 – 06:00/);
});

test("a time that is not known yet is unknown for the office, never a time", async () => {
  settings.CLIENT_PORTAL_NEW_ENABLED = "true";
  await office();
  const { client } = await login();
  const { press } = await openForm();
  assert.match((await press(ROLE)) as string, /^Begintijd: vul een tijd in, of vink 'Weet ik nog niet' aan\. Eindtijd: /);

  await redirectOf(press({ ...ROLE, startTimeUnknown: "on", endTimeUnknown: "on" }));
  // Ticked after a time was typed: the tick counts.
  await ask({ startDate: "2027-03-02", startTime: "17:00", endTime: "23:00", endTimeUnknown: "on" });
  const [none, half] = await requests(client.id);
  const payload = (row: typeof none) => row!.rawPayload as Record<string, unknown>;
  assert.deepEqual([payload(none).startTime, payload(none).endTime], [null, null]);
  assert.deepEqual([payload(half).startTime, payload(half).endTime], ["17:00", null]);
  assert.match(textOf(mails[0]!.html), /Tijden: nog niet bekend/);
  assert.match(textOf(mails[1]!.html), /Tijden: vanaf 17:00, eindtijd nog niet bekend/);
});

test("an hour that the clock skips is named", async () => {
  settings.CLIENT_PORTAL_NEW_ENABLED = "true";
  await login();
  const { press } = await openForm();
  // The night of 28 March 2027. The shift starts the evening before.
  assert.match((await press({ ...ROLE, startDate: "2027-03-27", startTime: "20:00", endTime: "02:30" })) as string, /02:30 bestaat niet op 28 maart/);
  assert.equal(await ask({ startDate: "2027-03-28", startTime: "20:00", endTime: "02:30" }), "/client/request?ok=1");
});

test("'zelfde als vorige keer' fills in the last request of this client", async () => {
  settings.CLIENT_PORTAL_NEW_ENABLED = "true";
  await login();
  assert.doesNotMatch(await html(), /vorige keer/);
  await ask({ ...TIMES, address: "Van een ander 9" });

  await login({ shiftAddress: "Kade 1" });
  assert.doesNotMatch(await html(), /vorige keer/);
  await ask({ startTime: "22:00", endTime: "06:00", breakMinutes: "45", address: "Achterom 2", roleNeeded: "patissier", headcount: "3" });

  const plain = await html();
  assert.match(plain, /href="\/client\/request\?zelfde=1"[^>]*>Zelfde als vorige keer/);
  assert.equal(fieldOf(plain, "startTime"), "");
  assert.doesNotMatch(words(plain), /loopt door/);
  const again = await html({ zelfde: "1" });
  assert.deepEqual(
    ["roleNeeded", "startTime", "endTime", "breakMinutes", "address", "headcount", "startDate"].map((name) => fieldOf(again, name)),
    ["patissier", "22:00", "06:00", "45", "Achterom 2", "3", ""],
  );
  assert.match(words(again), /22:00 – 06:00 loopt door tot de volgende dag\./);
});

test("a request from before the address was asked fills in the usual address, not the town alone", async () => {
  const { client } = await login({ shiftAddress: "Kade 1", city: "Utrecht" });
  await ask();
  assert.equal((await requests(client.id))[0]!.location, "Utrecht");
  settings.CLIENT_PORTAL_NEW_ENABLED = "true";
  const again = await html({ zelfde: "1" });
  assert.deepEqual([fieldOf(again, "roleNeeded"), fieldOf(again, "address")], ["sous_chef", "Kade 1, Utrecht"]);
});

test("a login without a client cannot ask for anything", async () => {
  await login();
  const { press } = await openForm();
  await signIn({ user: { kind: "client" } });
  assert.equal(await redirectOf(open()), "/client");
  assert.equal(await redirectOf(press(ROLE)), "/client");
  assert.equal((await db.select().from(clientSubmissions)).length, 0);
});

test("the order number of the client goes along, on one line and not longer than an invoice can hold", async () => {
  settings.CLIENT_INVOICE_DETAILS_ENABLED = "true";
  await office();
  const { client } = await login();
  assert.equal(fieldOf(await html(), "clientReference"), "");
  const { press } = await openForm();
  assert.match((await press({ ...ROLE, clientReference: "9".repeat(61) })) as string, /^Ordernummer: dit is te lang\. Het mag hooguit 60 tekens/);
  await redirectOf(press({ ...ROLE, clientReference: " PO \n 2027 " }));
  assert.equal((await requests(client.id))[0]!.clientReference, "PO 2027");
  assert.match(textOf(mails[0]!.html), /Ordernummer klant: PO 2027/);
});

test("no page says within what time the office answers", async () => {
  const { client } = await login({ email: "hotel@test.invalid" });
  for (const on of [undefined, "true"]) {
    settings.CLIENT_PORTAL_NEW_ENABLED = on;
    for (const query of [{}, { ok: "1" }, { ok: "3" }] as Record<string, string>[]) {
      const text = words(await html(query));
      assert.doesNotMatch(text, /binnen \d|\d+ ?(werk)?(uur|uren|dag)/, text);
      assert.match(text, /neemt contact/);
    }
  }
  const thanks = await html({ ok: "1" });
  assert.match(thanks, /role="status"/);
  assert.match(thanks, /href="\/client\/requests"[^>]*>Mijn aanvragen/);
  assert.equal((await requests(client.id)).length, 0);
});

test("a request from somebody whose data was erased is kept apart: only whoever handles privacy hears it, without a name", async () => {
  await office();
  await db.insert(privacyErasureTombstones).values({ hashedEmail: tombstoneHash("weg@test.invalid") });
  const { client } = await login({ email: "weg@test.invalid", companyName: "Hotel Zonder Naam", contactName: "Kim Receptie" });
  await ask();
  const [first] = await requests(client.id);
  assert.ok(isErasedResubmission(first!.rejectedReason));
  assert.deepEqual(mails.map((m) => /^AVG:/.test(m.subject)), [true]);
  assert.equal(await db.$count(notifications), 0);

  // The mail does not leave: then it stands in the app, and not as a request like any other.
  mailService.refuse = "limit reached";
  await ask({ ...ROLE, startDate: "2027-04-01" });
  mailService.refuse = undefined;
  const told = await db.select().from(notifications);
  assert.deepEqual(told.map((n) => n.type), ["privacy_request"]);
  assert.equal((await requests(client.id)).length, 2);
  assert.doesNotMatch(JSON.stringify([mails, told]), /Zonder Naam|Kim Receptie|weg@test/);
});
