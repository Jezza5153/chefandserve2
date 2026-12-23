/** A pasted message or a mail that came in fills the form for a new shift. A person checks and saves it. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import MessagesPage from "@/app/(admin)/admin/business/berichten/page";
import { Filled } from "@/app/(admin)/admin/business/shifts/_components/PasteMessage";
import { readIntoForm, type ReadAnswer } from "@/app/(admin)/admin/business/shifts/_read-actions";
import NewShiftPage from "@/app/(admin)/admin/business/shifts/new/page";
import { db } from "@/lib/db/client";
import { inboundMessages, inboxes, shifts } from "@/lib/db/schema";
import { addDaysToKey, amsterdamDayKey, dutchInputValue, formatDutchDay } from "@/lib/dutch-time";

import { modelAnswer, type GivenShift } from "../../scripts/lib/ai-reader-cases";
import { fails, newConversation, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { login } from "../_support/preload";
import { assistantOn } from "./_assistant";
import { formOn } from "./_browser-form";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

/** Days count from today, as for somebody who pastes now. */
const day = (from: number) => addDaysToKey(amsterdamDayKey(new Date()), from);
const inWords = (key: string) => formatDutchDay(key, { day: "numeric", month: "long", year: "numeric" });
const TOMORROW: GivenShift = {
  date: [day(1), "morgen"],
  start: ["17:00", "17:00 tot 01:00"],
  end: ["01:00", "17:00 tot 01:00"],
  role: ["sous_chef", "2 sous-chefs"],
  headcount: [2, "2 sous-chefs"],
};
const TEXT = "Dag, voor Hotel Noord zoeken we morgen 2 sous-chefs van 17:00 tot 01:00. Groet, een@noord.test";

function readerOnWith(t: TestContext, ...answers: ReturnType<typeof modelAnswer>[]) {
  process.env.AI_READER_ENABLED = "true";
  t.after(() => delete process.env.AI_READER_ENABLED);
  return assistantOn(t, answers.flatMap((answer) => [newConversation, says(JSON.stringify(answer))]));
}

type Good = Extract<ReadAnswer, { ok: true }>;
const formData = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
async function read(fields: Record<string, string>): Promise<Good> {
  const answer = await readIntoForm(formData(fields));
  assert.ok(answer.ok, answer.ok ? "" : answer.problem);
  return answer;
}
async function whyNot(fields: Record<string, string>): Promise<string> {
  const answer = await readIntoForm(formData(fields));
  assert.ok(!answer.ok, "this should not have been read");
  return answer.problem;
}
const html = (page: React.ReactNode) => show(page, "/admin/business/shifts/new");
/** The field with this label, as a person reads it, and whether it is yellow. */
const fieldOn = (page: string, label: string) => {
  const piece = page.match(/<label.*?<\/label>/gs)!.find((one) => words(one).trim().startsWith(label))!;
  return { text: words(piece.replace(/<option.*?<\/option>/gs, "")).replaceAll("&#x27;", "'").trim(), yellow: /^<label class="[^"]*bg-amber/.test(piece) };
};
/** Press save on this form, with this typed over what stood there: a sentence, or where it goes. */
async function save(form: unknown, typed: Record<string, string> = {}): Promise<string> {
  const data = formOn(await html(form as React.ReactNode));
  for (const [name, value] of Object.entries(typed)) data.set(name, value);
  const action = actionOf(form, { prop: "action" }) as unknown as (was: null, form: FormData) => Promise<string>;
  return action(null, data).catch((e) => redirectOf(Promise.reject(e)));
}
const saved = () => db.select().from(shifts);

test("a pasted message fills the form, marks what was worked out and saves nothing; saving makes one shift", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord", email: "een@noord.test", address: "Kade 1", city: "Utrecht", dressCodeDefault: "Zwart" });
  await makeClient({ companyName: "Bistro Zuid" });
  readerOnWith(t, modelAnswer("dienst", [TOMORROW], "Hotel Noord"));
  assert.match(words(await html(await NewShiftPage({ searchParams: Promise.resolve({}) }))), /Plak een bericht .*Er wordt niets opgeslagen of verstuurd/);

  const { said, forms } = await read({ message: TEXT });
  assert.match(said, /^Ingevuld\. Kijk alles na/);
  assert.equal(forms.length, 1);
  assert.deepEqual(await saved(), []);
  const page = await html(forms[0]!.form);
  const typed = formOn(page);
  assert.deepEqual(
    ["clientId", "startsAt", "endsAt", "roleNeeded", "headcount", "location", "city", "dressCode"].map((name) => typed.get(name)),
    [client.id, `${day(1)}T17:00`, `${day(2)}T01:00`, "sous_chef", "2", "Kade 1", "Utrecht", "Zwart"],
  );
  assert.deepEqual(fieldOn(page, "Starttijd"), { text: "Starttijd Afgeleid uit 'morgen'. Klopt dit?", yellow: true });
  assert.ok(fieldOn(page, "Eindtijd").yellow);
  assert.ok(!fieldOn(page, "Rol nodig").yellow, "that is written there");
  assert.match(fieldOn(page, "Klant").text, /Herkend: zelfde e-mailadres, de naam lijkt erop\. Klopt dit\?/);

  assert.match(await save(forms[0]!.form, { headcount: "3" }), /^\/admin\/business\/shifts\/[0-9a-f-]{36}\?ok=created/);
  const [shift, ...more] = await saved();
  assert.equal(more.length, 0);
  assert.deepEqual([shift!.clientId, dutchInputValue(shift!.startsAt), shift!.headcount], [client.id, `${day(1)}T17:00`, 3]);
});

test("what is missing or unclear stays empty and says so, with the half that is known", async (t) => {
  await signIn({ role: "owner" });
  const text = "Hotel Oost: morgen een kok, tijd volgt";
  readerOnWith(t, modelAnswer("dienst", [{ date: [day(1), "morgen"], role: ["sous_chef", "een kok"], headcount: [1, "een kok"] }], "Hotel Oost"));
  const page = await html((await read({ message: text })).forms[0]!.form);
  const typed = formOn(page);
  assert.deepEqual([typed.get("startsAt"), typed.get("endsAt"), typed.get("roleNeeded"), typed.get("clientId")], ["", "", "", ""]);
  assert.match(fieldOn(page, "Starttijd").text, new RegExp(`In het bericht staat \\w+ ${inWords(day(1))}\\. Vul dit zelf in\\.`));
  assert.match(fieldOn(page, "Rol nodig").text, /In het bericht staat 'een kok'\. Vul dit zelf in\./);
  assert.match(fieldOn(page, "Klant").text, /In het bericht staat 'Hotel Oost'\. Die naam staat niet bij je klanten\./);
  assert.ok(!fieldOn(page, "Stad").text.includes("bericht"), "the town comes from the client");
  // Without a time there is nothing to save yet.
  assert.match(await save((await readAgain(t, text)).forms[0]!.form, { clientId: (await makeClient()).id }), /^Starttijd/);
  assert.deepEqual(await saved(), []);
});
/** The same message once more, with nothing in it but the day. */
async function readAgain(t: TestContext, message: string) {
  readerOnWith(t, modelAnswer("dienst", [{ date: [day(1), "morgen"] }]));
  return read({ message });
}

test("with two clients that it can be, the person chooses", async (t) => {
  await signIn({ role: "owner" });
  await makeClient({ companyName: "Hotel Noord Centrum" });
  await makeClient({ companyName: "Hotel Noord Haven" });
  readerOnWith(t, modelAnswer("dienst", [TOMORROW], "Hotel Noord"));
  const page = await html((await read({ message: TEXT })).forms[0]!.form);
  assert.equal(formOn(page).get("clientId"), "");
  assert.match(fieldOn(page, "Klant").text, /Hotel Noord Centrum \(.*Hotel Noord Haven \(.*Kies de klant\./);
});

test("when the client was guessed wrong, the address of the message stays and what is usual at the first one goes", async (t) => {
  await signIn({ role: "owner" });
  await makeClient({ companyName: "Hotel Noord", address: "Kade 1", city: "Utrecht", dressCodeDefault: "Zwart", contactName: "Receptie Noord" });
  const right = await makeClient({ companyName: "Bistro Zuid", address: "Plein 2", city: "Zwolle" });
  const withPlace = { ...TOMORROW, city: "Gouda", address: "Markt 5" };
  readerOnWith(t, modelAnswer("dienst", [TOMORROW], "Hotel Noord"), modelAnswer("dienst", [withPlace], "Hotel Noord"));
  await save((await read({ message: TEXT })).forms[0]!.form, { clientId: right.id });
  await save((await read({ message: `${TEXT} Adres: Markt 5, Gouda` })).forms[0]!.form, { clientId: right.id });
  const rows = await saved();
  assert.deepEqual(rows.map((r) => [r.location, r.city, r.dressCode, r.onsiteContactName]).sort(), [["Markt 5", "Gouda", null, null], ["Plein 2", "Zwolle", null, null]]);
});

test("a message with more shifts gives a form for each", async (t) => {
  await signIn({ role: "owner" });
  await makeClient({ companyName: "Hotel Noord" });
  const second = { ...TOMORROW, date: [day(2), "overmorgen"] as [string, string] };
  readerOnWith(t, modelAnswer("dienst", [TOMORROW, second], "Hotel Noord"));
  const answer = await read({ message: `${TEXT} En overmorgen ook.` });
  assert.match(answer.said, /^Dit bericht noemt 2 diensten\. Je slaat ze één voor één op/);
  assert.deepEqual(await Promise.all(answer.forms.map(async ({ form }) => formOn(await html(form)).get("startsAt"))), [`${day(1)}T17:00`, `${day(2)}T17:00`]);
  const page = await html(<Filled answer={answer} />);
  assert.equal(page.match(/aria-pressed="(true|false)"/g)!.join(), 'aria-pressed="true",aria-pressed="false"');
  assert.equal(page.match(/<div hidden="">/g)!.length, 1);
});

test("no shift in it, a change, or a supplier that is out: the person hears it and nothing is filled in", async (t) => {
  await signIn({ role: "owner" });
  readerOnWith(t, modelAnswer("vraag", []), modelAnswer("wijziging", [TOMORROW]));
  assert.match(await whyNot({ message: "Wat kost een kok?" }), /^In dit bericht staat geen dienst/);
  assert.match((await read({ message: TEXT })).said, /dit lijkt een wijziging van een dienst die er al is/);
  assistantOn(t, [newConversation, fails.badKey]);
  assert.match(await whyNot({ message: TEXT }), /Vul de velden zelf in\.$/);
});

test("switched off there is no field to paste in, and the action says the same", async () => {
  await signIn({ role: "owner" });
  assert.ok(!(await html(await NewShiftPage({ searchParams: Promise.resolve({}) }))).includes("Plak een bericht"));
  assert.equal(await whyNot({ message: TEXT }), "Automatisch invullen staat uit. Vul de velden zelf in.");
});

/* ----- from a mail that came in ------------------------------------------------ */

const arrived = async (v: Partial<typeof inboundMessages.$inferInsert> = {}) =>
  (await db.insert(inboundMessages).values({ provider: "resend", fromEmail: "een@noord.test", toEmail: "planning@test.invalid", subject: "Koks nodig", bodyPreview: TEXT, category: "question", ...v }).returning())[0]!;
const fromMail = (id: string) => NewShiftPage({ searchParams: Promise.resolve({ bericht: id }) });
const handled = async (id: string) => (await db.select().from(inboundMessages).where(eq(inboundMessages.id, id)))[0]!.handledAt !== null;

test("a mail stands next to the form; it is read after a click, counted from the day it came, and ticked off with the save", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord", email: "een@noord.test" });
  const mail = await arrived({ matchedClientId: client.id, createdAt: new Date(Date.now() - 86_400_000) });
  assert.match(await show(await MessagesPage({ searchParams: Promise.resolve({}) }), "/admin/business/berichten"), new RegExp(`shifts/new\\?bericht=${mail.id}"[^>]*>Maak dienst van dit bericht`));

  const claude = readerOnWith(t, modelAnswer("dienst", [{ ...TOMORROW, date: [day(0), "morgen"] }], "Hotel Noord"));
  const page = await html(await fromMail(mail.id));
  assert.match(words(page), /Het bericht Koks nodig, van een@noord\.test op .* zoeken we morgen 2 sous-chefs/);
  assert.equal(formOn(page).get("clientId"), client.id);
  assert.equal(claude.requests.length, 0, "opening the page reads nothing");

  const { forms } = await read({ mail: mail.id });
  const filled = await html(forms[0]!.form);
  assert.equal(formOn(filled).get("startsAt"), `${day(0)}T17:00`);
  assert.match(fieldOn(filled, "Klant").text, /komt van het e-mailadres van deze klant/);
  assert.equal(await handled(mail.id), false);
  assert.match(await save(forms[0]!.form, { startsAt: `${day(1)}T17:00`, endsAt: `${day(1)}T23:00` }), /ok=created/);
  assert.equal(await handled(mail.id), true);
  assert.equal((await saved()).length, 1);
});

test("also without the reader: the mail next to an empty form, and the tick can be left out", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const mail = await arrived();
  const page = await fromMail(mail.id);
  assert.match(words(await html(page)), /Automatisch invullen staat uit\. Vul de velden zelf in\./);
  const typed = { clientId: client.id, startsAt: `${day(1)}T10:00`, endsAt: `${day(1)}T18:00`, roleNeeded: "commis", mailHandled: "" };
  assert.match(await save(page, typed), /ok=created/);
  assert.equal(await handled(mail.id), false);
});

test("a mail in a mailbox that is closed to this person does not exist for them, on the page and for the reader", async (t) => {
  readerOnWith(t);
  await signIn({ role: "planner" });
  await db.insert(inboxes).values({ address: "eigenaar@test.invalid", label: "Eigenaar" });
  const mail = await arrived({ toEmail: "eigenaar@test.invalid" });
  const page = words(await html(await fromMail(mail.id)));
  assert.match(page, /bestaat niet, of het staat in een mailbox waar je geen toegang toe hebt/);
  assert.ok(!page.includes("sous-chefs"));
  assert.match(await whyNot({ mail: mail.id }), /geen toegang toe hebt/);
  assert.match(await whyNot({ mail: "geen-id" }), /geen toegang toe hebt/);
  Object.assign((login.session as { user: object }).user, { id: (await makeUser()).id, roles: [] });
  assert.ok(await redirectOf(readIntoForm(formData({ message: TEXT }))));
});
