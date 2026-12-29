/** The forms and buttons of the office: a mistake is named and saves nothing, and every button says what it did. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import AgendaPage from "@/app/(admin)/admin/business/agenda/page";
import {
  AGENDA_ANSWERS,
  PLANNING_ANSWERS,
  REMINDER_ANSWERS,
  SHIFT_ANSWERS,
  TEAM_ANSWERS,
  TEMPLATE_ANSWERS,
} from "@/app/(admin)/admin/business/answers";
import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import GroupMessagePage from "@/app/(admin)/admin/business/chefs/bericht/page";
import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import RemindersPage from "@/app/(admin)/admin/business/reminders/page";
import ShiftPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import TeamPage from "@/app/(admin)/admin/business/team/page";
import TemplatePage from "@/app/(admin)/admin/business/templates/[id]/page";
import AdminError from "@/app/(admin)/admin/error";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import UserPage from "@/app/(admin)/admin/system/users/[id]/page";
import NewUserPage from "@/app/(admin)/admin/system/users/new/page";
import UsersPage from "@/app/(admin)/admin/system/users/page";
import { db } from "@/lib/db/client";
import {
  chefDocuments,
  chefs,
  clients,
  contactLogs,
  permissions,
  reminderRules,
  rolePermissions,
  roles,
  shifts,
  shiftTemplateExceptions,
  shiftTemplates,
  users,
} from "@/lib/db/schema";
import { answerUrl, PORTAL_ANSWERS, type Answer } from "@/lib/portal-answers";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, mails, mailService, revalidated } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();
beforeEach(() => void (process.env.BULK_MESSAGE_ENABLED = "true"));
afterEach(() => {
  delete process.env.BULK_MESSAGE_ENABLED;
  cookieJar.clear();
});

type Query = Record<string, string>;
const at = (id: string, query: Query = {}) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
const search = (query: Query = {}) => ({ searchParams: Promise.resolve(query) });

const filled = (fields: Record<string, string | string[]>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const one of [value].flat()) form.append(name, one);
  return form;
};

/** Send a form: the sentence it answers with, or where it goes after saving. */
const send = (page: unknown, form: { button: string } | { prop: string }, fields: Record<string, string | string[]>) => {
  const action = actionOf(page, form) as unknown as (was: null, form: FormData) => Promise<string>;
  return action(null, filled(fields)).catch((e) => redirectOf(Promise.reject(e)));
};
/** Press a button that is not part of such a form: where it goes. */
const press = (page: unknown, button: { button: string } | { prop: string }, fields: Record<string, string> = {}) =>
  redirectOf(actionOf(page, button)(filled(fields)));

/** The hidden fields that say which group stands on the page. */
const groupOn = async (page: React.ReactNode) =>
  Object.fromEntries(
    [...(await show(page)).matchAll(/name="(verwachtAantal|groep)" value="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]),
  ) as { verwachtAantal: string; groep: string };

const codeOf = (address: string) => address.match(/[?&](?:ok|err|done)=([^&]+)/)?.[1];

/* ----- a mistake in a form ------------------------------------------------- */

test("client details with mistakes are not saved, and every mistake is named", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ paymentTermsDays: 30, billingEmail: "facturen@test.invalid" });
  const save = async (fields: Record<string, string>) =>
    send(await ClientPage(at(client.id)), { prop: "updateBasics" }, { companyName: "Hotel Nieuw", ...fields });
  const saved = async () => (await db.select().from(clients).where(eq(clients.id, client.id)))[0]!;

  const answer = await save({ companyName: " ", email: "geen adres", billingEmail: "ook@niet", paymentTermsDays: "twee weken" });
  for (const field of ["Bedrijfsnaam", "E-mail", "Factuur-e-mail", "Betalingstermijn (dagen)"]) assert.ok(answer.includes(`${field}: `), field);
  assert.match(await save({ paymentTermsDays: "121" }), /^Betalingstermijn \(dagen\): vul een heel getal in van 0 tot en met 120\.$/);
  assert.deepEqual(await saved(), client);

  assert.equal(codeOf(await save({ email: "Info@Test.invalid", paymentTermsDays: "0" })), "saved");
  const now = await saved();
  assert.deepEqual([now.companyName, now.email, now.paymentTermsDays], ["Hotel Nieuw", "info@test.invalid", 0]);
});

test("a chef with a mistake in the form stays as he was", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ yearsExperience: 12, travelRadiusKm: 40 });
  const save = async (fields: Record<string, string>) => send(await ChefPage(at(chef.id)), { prop: "updateBasics" }, fields);

  const answer = await save({ fullName: "", email: "x", yearsExperience: "veel", travelRadiusKm: "-3" });
  for (const field of ["Volledige naam", "E-mail", "Jaren ervaring", "Max reisafstand"]) assert.ok(answer.includes(`${field}: `), field);
  assert.deepEqual((await db.select().from(chefs).where(eq(chefs.id, chef.id)))[0], chef);
});

test("two colleagues edit one chef: what the first one saved stays when the second saves another field", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({
    phone: "0600000001", notes: "Regel een\nRegel twee", segments: ["hotel", "casual"], hourlyRateMinCents: 3000, hourlyRateMaxCents: 4000,
  });
  // Every field as it stands on the screen. A browser sends its own line ends.
  const onScreen = {
    fullName: chef.fullName, status: chef.status, email: chef.email!, phone: "0600000001", notes: "Regel een\r\nRegel twee",
    segments: ["casual", "hotel"], hourlyRateMinEur: "30,00", hourlyRateMaxEur: "40,00",
  };
  const [first, second] = [await ChefPage(at(chef.id)), await ChefPage(at(chef.id))];
  const save = async (page: unknown, fields: Record<string, string | string[]>) =>
    codeOf(await send(page, { prop: "updateBasics" }, { ...onScreen, ...fields }));

  const changes = { status: "paused", notes: "Belt liever niet", segments: ["event"], hourlyRateMinEur: "35", hourlyRateMaxEur: "45,50" };
  assert.equal(await save(first, changes), "saved");
  assert.equal(await save(second, { phone: "0600000002" }), "saved");
  const now = async () => (await db.select().from(chefs).where(eq(chefs.id, chef.id)))[0]!;
  const after = await now();
  assert.deepEqual(
    [after.phone, after.status, after.notes, after.segments, after.hourlyRateMinCents, after.hourlyRateMaxCents],
    ["0600000002", "paused", "Belt liever niet", ["event"], 3500, 4550],
  );

  // The two rates belong together: the first one's "van" of 35 would stand above this "tot".
  assert.equal(await save(second, { hourlyRateMaxEur: "32" }), "saved");
  assert.deepEqual([(await now()).hourlyRateMinCents, (await now()).hourlyRateMaxCents], [3000, 3200]);
  assert.equal(await save(await ChefPage(at(chef.id)), { hourlyRateMinEur: "", hourlyRateMaxEur: "", segments: [] }), "saved");
  assert.deepEqual([(await now()).hourlyRateMinCents, (await now()).segments], [null, null], "a field can be made empty");

  await db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, chef.id));
  assert.equal(await save(second, { phone: "0600000003" }), undefined);
  assert.notEqual((await now()).phone, "0600000003", "nothing is written on somebody who was removed meanwhile");
});

test("two colleagues edit one client: the invoice address and the term of the first one stay", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient({ billingEmail: "oud@test.invalid", paymentTermsDays: 30 });
  const onScreen = { companyName: client.companyName, status: client.status, email: client.email ?? "", billingEmail: "oud@test.invalid", paymentTermsDays: "30" };
  const [first, second] = [await ClientPage(at(client.id)), await ClientPage(at(client.id))];
  await send(first, { prop: "updateBasics" }, { ...onScreen, billingEmail: "nieuw@test.invalid", paymentTermsDays: "14" });
  assert.equal(codeOf(await send(second, { prop: "updateBasics" }, { ...onScreen, city: "Utrecht" })), "saved");
  const [now] = await db.select().from(clients).where(eq(clients.id, client.id));
  assert.deepEqual([now!.billingEmail, now!.paymentTermsDays, now!.city], ["nieuw@test.invalid", 14, "Utrecht"]);
});

test("a whole page pasted as a name or a subject is refused, a long note is saved", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ city: "Amsterdam" });
  const long = "tekst ".repeat(2000).trim();
  const save = async (fields: Record<string, string>) => send(await ChefPage(at(chef.id)), { prop: "updateBasics" }, { fullName: chef.fullName, city: "Amsterdam", ...fields });
  assert.equal(await save({ fullName: long }), "Volledige naam: dit is te lang. Het mag hooguit 200 tekens zijn.");
  assert.equal(codeOf(await save({ notes: long })), "saved");
  assert.equal((await db.select().from(chefs))[0]!.notes, long);

  await makeChef({ city: "Utrecht" });
  const page = await GroupMessagePage(search({ city: "Utrecht" }));
  const answer = await send(page, { button: "Versturen naar" }, { city: "Utrecht", ...(await groupOn(page)), onderwerp: long, bericht: long });
  assert.match(answer, /^Onderwerp: dit is te lang/);
  assert.equal(mails.length, 0);
});

test("a group message with a mistake goes to nobody, and a good one goes out once", async () => {
  await signIn({ role: "owner" });
  await makeChef({ city: "Amsterdam" });
  const page = () => GroupMessagePage(search({ city: "Amsterdam" }));
  let seen = await groupOn(await page());
  const save = async (fields: Record<string, string>) =>
    send(await page(), { button: "Versturen naar" }, { city: "Amsterdam", ...seen, onderwerp: "Spoed", ...fields });

  assert.match(await save({ onderwerp: "", bericht: "Wie kan vanavond werken?" }), /^Onderwerp: /);
  assert.match(await save({ bericht: "Kom" }), /^Bericht: /);
  await makeChef({ city: "Amsterdam" });
  assert.match(await save({ bericht: "Wie kan vanavond werken?" }), /^Er is niets verstuurd: de groep is veranderd/);
  assert.equal(mails.length, 0);

  seen = await groupOn(await page());
  assert.match(await save({ bericht: "Wie kan vanavond werken?" }), /verzonden=1&aantal=2/);
  assert.equal(mails.length, 2);
});

test("a group message to nobody: nothing goes out, and the page is not redrawn without the text", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ city: "Amsterdam" });
  const page = await GroupMessagePage(search({ city: "Amsterdam" }));
  const form = { city: "Amsterdam", ...(await groupOn(page)), onderwerp: "Spoed", bericht: "Wie kan vanavond werken?" };
  await db.update(chefs).set({ city: "Utrecht" }).where(eq(chefs.id, chef.id));
  assert.match(await send(page, { button: "Versturen naar" }, form), /^Er is niets verstuurd: deze selectie levert nu niemand op/);
  assert.deepEqual(revalidated, [], "without a group the page has no form, so the text would be gone");
  assert.equal(mails.length, 0);

  for (let i = 0; i < 2; i++) await makeChef({ city: "Amsterdam" });
  assert.match(await send(page, { button: "Versturen naar" }, form), /de groep is veranderd sinds je hem bekeek \(1 → 2\)/);
  assert.deepEqual(revalidated, ["/admin/business/chefs/bericht"], "now the names on the page are the new ones");

  await db.insert(chefs).values(Array.from({ length: 199 }, (_, i) => ({ fullName: `Chef ${i}`, email: `groep${i}@test.invalid`, city: "Amsterdam" })));
  assert.match(await send(page, { button: "Versturen naar" }, { ...form, verwachtAantal: "201" }), /^Er is niets verstuurd: dit raakt nu meer dan 200 chefs/);
  assert.equal(revalidated.length, 1);
  assert.equal(mails.length, 0);
});

test("a reminder rule with a mistake is not saved, and the answer names what is wrong", async () => {
  await signIn({ role: "owner" });
  const good = { name: "Verjaardag", triggerType: "chef_birthday", leadDays: "7", channel: "email", recipients: "kantoor@test.invalid", enabled: "on" };
  const create = async (fields: Record<string, string>) => send(await RemindersPage(search()), { button: "Aanmaken" }, { ...good, ...fields });
  const rules = () => db.select().from(reminderRules);

  assert.match(await create({ name: "", leadDays: "400" }), /^Naam: .* Dagen vooraf: vul een heel getal in van 0 tot en met 365\.$/);
  assert.match(await create({ recipients: "kantoor@test.invalid, fout" }), /^Ontvangers: dit klopt niet: fout\./);
  assert.match(await create({ recipients: "" }), /^Ontvangers: kies minstens één ontvanger/);
  assert.equal((await rules()).length, 0);

  assert.equal(codeOf(await create({})), "created");
  const [rule] = await rules();
  const update = async (fields: Record<string, string>) => send(await RemindersPage(search()), { button: "Opslaan" }, { ...good, ...fields });
  assert.match(await update({ leadDays: "een week" }), /^Dagen vooraf: /);
  assert.deepEqual((await rules())[0], rule);
  assert.equal(codeOf(await update({ leadDays: "14" })), "updated");
  assert.equal((await rules())[0]!.leadDays, 14);
});

test("the switch of a reminder rule does what the button says, and a rule that is gone is told", async () => {
  await signIn({ role: "owner" });
  await db.insert(reminderRules).values({ name: "Verjaardag", triggerType: "chef_birthday", recipients: ["kantoor@test.invalid"] });
  const page = await RemindersPage(search());
  assert.equal(codeOf(await press(page, { button: "Uitzetten" })), "switched-off");
  assert.equal(codeOf(await press(page, { button: "Uitzetten" })), "switched-off");
  assert.equal((await db.select().from(reminderRules))[0]!.enabled, false);
  assert.equal(codeOf(await press(page, { button: "Verwijderen" })), "deleted");
  for (const button of ["Uitzetten", "Verwijderen"]) assert.equal(codeOf(await press(page, { button })), "gone", button);
});

/* ----- a new colleague ----------------------------------------------------- */

test("a new colleague: a mistake is named, and an address that has a login already is refused", async () => {
  await signIn({ role: "owner" });
  await db.insert(roles).values({ key: "planner", label: "Planner" });
  const add = async (fields: Record<string, string>) =>
    send(await TeamPage(search()), { button: "Uitnodigen" }, { name: "Nieuwe Collega", email: "nieuw@test.invalid", roleKey: "planner", ...fields });
  const known = await makeUser({ name: "Vaste Collega" });
  const chef = await makeChef({ userId: (await makeUser({ kind: "chef" })).id });
  const before = (await db.select().from(users)).length;

  assert.match(await add({ name: "", email: "nieuw", roleKey: "" }), /^Volledige naam: .* E-mailadres: .* Rol: /);
  assert.equal(await add({ email: known.email }), "E-mailadres: dit is al de login van Vaste Collega (medewerker).");
  const [login] = await db.select().from(users).where(eq(users.id, chef.userId!));
  assert.equal(await add({ email: login!.email }), `E-mailadres: dit is al de login van ${chef.fullName} (chef).`);
  assert.equal((await db.select().from(users)).length, before);
  assert.equal(mails.length, 0);

  assert.equal(codeOf(await add({})), "created");
  assert.equal(mails.length, 1);
});

test("a new colleague whose welcome mail is refused is not shown as invited", async () => {
  await signIn({ role: "owner" });
  await db.insert(roles).values({ key: "planner", label: "Planner" });
  mailService.refuse = "daily limit";
  const to = await send(await TeamPage(search()), { button: "Uitnodigen" }, { name: "Nieuwe Collega", email: "nieuw@test.invalid", roleKey: "planner" });
  assert.equal(codeOf(to), "created_no_email");
  assert.match(words(await show(await TeamPage(search({ ok: codeOf(to)! })), "/admin")), /De welkomstmail is niet verstuurd/);
});

test("a role above your own rights is refused in words", async () => {
  await signIn({ role: "teamleider", grants: ["team.read", "team.manage"] });
  const [role] = await db.insert(roles).values({ key: "owner", label: "Eigenaar" }).returning();
  const [right] = await db.insert(permissions).values({ resource: "shifts", action: "write" }).returning();
  await db.insert(rolePermissions).values({ roleId: role!.id, permissionId: right!.id });
  const answer = await send(await TeamPage(search()), { button: "Uitnodigen" }, { name: "Nieuw", email: "nieuw@test.invalid", roleKey: "owner" });
  assert.match(answer, /^Rol: deze rol kan meer dan jij zelf mag/);
});

test("the administrator's invitation names a mistake, and says when the mail did not go out", async () => {
  await signIn({ role: "super_admin" });
  await db.insert(roles).values({ key: "owner", label: "Eigenaar" });
  const invite = async (fields: Record<string, string>) =>
    send(await NewUserPage(search()), { button: "Verstuur uitnodiging" }, { name: "Nieuw", email: "nieuw@test.invalid", role: "owner", ...fields });

  assert.match(await invite({ email: "nieuw@", role: "chef" }), /^E-mailadres: .* Rol: maak een keuze uit de lijst\.$/);
  assert.equal(mails.length, 0);
  mailService.refuse = "daily limit";
  assert.equal(codeOf(await invite({})), "created_no_email");
  assert.equal(await invite({}), "E-mailadres: dit is al de login van Nieuw (medewerker).");
});

/* ----- what a button did --------------------------------------------------- */

test("every answer an office page can give is a sentence on that page, and a code never is", async () => {
  const me = await signIn({ role: "super_admin" });
  const { client, chef, shift } = await makeJob();
  const [template] = await db
    .insert(shiftTemplates)
    .values({ clientId: client.id, roleNeeded: "sous_chef", dayOfWeek: 5, startsAtTime: "17:00", endsAtTime: "23:00" })
    .returning();
  const pages: [string, Record<string, Answer>, (query: Query) => Promise<React.ReactNode>][] = [
    ["chef", PORTAL_ANSWERS, (query) => ChefPage(at(chef.id, query))],
    ["client", PORTAL_ANSWERS, (query) => ClientPage(at(client.id, query))],
    ["shift", SHIFT_ANSWERS, (query) => ShiftPage(at(shift.id, query))],
    ["template", TEMPLATE_ANSWERS, (query) => TemplatePage(at(template!.id, query))],
    ["planning", PLANNING_ANSWERS, (query) => PlanningPage(search(query))],
    ["reminders", REMINDER_ANSWERS, (query) => RemindersPage(search(query))],
    ["team", TEAM_ANSWERS, (query) => TeamPage(search(query))],
    ["new user", TEAM_ANSWERS, (query) => NewUserPage(search(query))],
    ["agenda", AGENDA_ANSWERS, (query) => AgendaPage(search({ done: query.ok ?? query.err ?? "" }))],
    ["user", PORTAL_ANSWERS, (query) => UserPage(at(me.id, query))],
    ["users", PORTAL_ANSWERS, (query) => UsersPage(search(query))],
  ];
  for (const [name, answers, page] of pages) {
    for (const [code, answer] of Object.entries(answers)) {
      const query = Object.fromEntries(new URL(answerUrl("https://x.test/", answers, code)).searchParams);
      const html = await note(page(query));
      assert.ok(words(html).includes(answer.text), `${name}: ${code}`);
      assert.match(html, answer.tone === "done" ? /role="status"/ : /role="alert"/, `${name}: ${code}`);
    }
    assert.equal(await note(page({ err: "iets-onbekends" })), "", name);
  }
});

/** Only the answer on a page: the first part that was given one. */
async function note(page: Promise<React.ReactNode>): Promise<string> {
  const find = (node: unknown): React.ReactNode | undefined => {
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    const props = (node as { props?: Record<string, unknown> } | null)?.props;
    if (!props) return undefined;
    return "answer" in props ? (node as React.ReactNode) : find(props.children);
  };
  const found = find(await page);
  assert.ok(found, "the page has a place for its answer");
  return renderToStaticMarkup(found).replace(/&#x27;/g, "'");
}

test("a welcome mail that is refused reads as not sent, on the page of the chef and of the client", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const client = await makeClient();
  mailService.refuse = "daily limit";
  for (const page of [(query?: Query) => ChefPage(at(chef.id, query)), (query?: Query) => ClientPage(at(client.id, query))]) {
    const code = codeOf(await press(await page(), { prop: "doInviteAndActivate" }))!;
    assert.equal(code, "activated_no_email");
    const html = await note(page({ ok: code }));
    assert.match(html, /role="alert"/);
    assert.match(html, /De welkomstmail is niet verstuurd/);
  }
});

test("a page from before the access was withdrawn does not give it back, the button for that does", async () => {
  await signIn({ role: "owner" });
  const statusOf = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!.status;
  for (const kind of ["chef", "client"] as const) {
    const login = await makeUser({ kind, status: "invited" });
    const free = await makeUser({ kind, status: "invited" });
    const own = { userId: login.id };
    const { id } = kind === "chef" ? await makeChef(own) : await makeClient(own);
    const { id: without } = kind === "chef" ? await makeChef({ email: free.email }) : await makeClient({ email: free.email });
    const page = (who: string, query?: Query) => (kind === "chef" ? ChefPage(at(who, query)) : ClientPage(at(who, query)));
    const [old, oldWithout] = [await page(id), await page(without)];
    await db.update(users).set({ status: "disabled" }).where(eq(users.kind, kind));

    assert.equal(codeOf(await press(old, { prop: "doActivatePortal" })), "access_withdrawn", kind);
    assert.equal(codeOf(await press(oldWithout, { prop: "doInviteAndActivate" })), "access_withdrawn", kind);
    assert.deepEqual([await statusOf(login.id), await statusOf(free.id)], ["disabled", "disabled"]);
    assert.equal(mails.length, 0);
    assert.match(await note(page(id, { err: "access_withdrawn" })), /die is ingetrokken/);

    assert.equal(codeOf(await press(await page(id), { prop: "giveBack" })), "activated_sent", kind);
    assert.equal(await statusOf(login.id), "active");
    mails.length = 0;
  }
});

test("an address that is somebody else's login: the page says whose", async () => {
  await signIn({ role: "owner" });
  const login = await makeUser({ kind: "client", email: "samen@test.invalid" });
  const client = await makeClient({ userId: login.id });
  const chef = await makeChef({ email: "samen@test.invalid" });
  const code = codeOf(await press(await ChefPage(at(chef.id)), { prop: "doInviteToPortal" }))!;
  assert.equal(code, "login_taken");
  assert.ok((await note(ChefPage(at(chef.id, { err: code })))).includes(`${client.companyName} (klant)`));
});

test("who may not see clients does not read which client an address belongs to", async () => {
  await signIn({ role: "chefbeheer", grants: ["chefs.write"] });
  const login = await makeUser({ kind: "client", email: "samen@test.invalid" });
  const client = await makeClient({ userId: login.id });
  const chef = await makeChef({ email: "samen@test.invalid" });
  const html = await note(ChefPage(at(chef.id, { err: "login_taken" })));
  assert.ok(!html.includes(client.companyName));
  assert.match(html, /een klant/);
});

test("an invitation with a login that works already does not say that logging in is impossible", async () => {
  await signIn({ role: "owner" });
  await makeUser({ kind: "chef", email: "los@test.invalid", status: "active" });
  const chef = await makeChef({ email: "los@test.invalid" });
  assert.equal(codeOf(await press(await ChefPage(at(chef.id)), { prop: "doInviteToPortal" })), "already_active");
});

test("the buttons of the shift page say what they did", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const chef = await makeChef({ vakniveau: "sous_chef" });
  const shift = await makeShift({ clientId: client.id });
  const page = () => ShiftPage(at(shift.id));
  const log = { chefId: chef.id, outcome: "spoken", channel: "phone" };
  assert.equal(codeOf(await press(await page(), { prop: "logContact" }, log)), "contact-logged");
  assert.equal((await db.select().from(contactLogs)).length, 1);
  const other = await makeClient();
  const blocked = async () => (await db.select().from(clients).where(eq(clients.id, client.id)))[0]!.blockedChefIds;
  for (const [expected, list] of [["chef-blocked", [chef.id]], ["chef-not-blocked", []]] as const) {
    const now = await page();
    for (const click of ["first", "second"]) {
      assert.equal(codeOf(await press(now, { prop: "toggleClientChef" }, { chefId: chef.id, clientId: other.id, kind: "blocked" })), expected, click);
      assert.deepEqual(await blocked(), list, `${expected}, ${click} click`);
    }
  }
  assert.deepEqual((await db.select().from(clients).where(eq(clients.id, other.id)))[0], other, "only the client of this shift");
  await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  const before = await page();
  assert.equal(codeOf(await press(before, { prop: "updateShiftNotes" }, { shiftId: shift.id, notes: "Ingang achterom" })), "notes-saved");
  assert.equal(codeOf(await press(before, { prop: "cancelShift" }, { shiftId: shift.id })), "cancelled");
  assert.equal(codeOf(await press(before, { prop: "cancelShift" }, { shiftId: shift.id })), "already-cancelled");
});

test("taking one chef off the list of a client leaves the one a colleague just blocked", async () => {
  await signIn({ role: "owner" });
  const [old, recent] = [await makeChef(), await makeChef()];
  const client = await makeClient({ blockedChefIds: [old.id] });
  const page = await ClientPage(at(client.id));
  await db.update(clients).set({ blockedChefIds: [old.id, recent.id] }).where(eq(clients.id, client.id));
  assert.equal(codeOf(await press(page, { prop: "removeClientChef" }, { chefId: old.id, kind: "blocked" })), "chef_unblocked");
  assert.deepEqual((await db.select().from(clients).where(eq(clients.id, client.id)))[0]!.blockedChefIds, [recent.id]);
});

test("deleting a document twice: the second time says that it was gone", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const [paper] = await db.insert(chefDocuments).values({ chefId: chef.id, filename: "diploma.pdf", r2Key: `chefs/${chef.id}/diploma.pdf` }).returning();
  const page = await ChefPage(at(chef.id));
  for (const expected of ["document_deleted", "document_gone"]) {
    assert.equal(codeOf(await press(page, { prop: "deleteDocument" }, { documentId: paper!.id })), expected);
  }
});

test("a right that was taken away while the form was open: nothing is saved", async () => {
  await signIn({ role: "owner" });
  const [chef, client] = [await makeChef(), await makeClient()];
  const forms = [
    [await ChefPage(at(chef.id)), { prop: "updateBasics" }, { fullName: "Andere Naam" }],
    [await ClientPage(at(client.id)), { prop: "updateBasics" }, { companyName: "Andere Naam" }],
    [await ChefPage(at(chef.id)), { prop: "doInviteAndActivate" }, {}],
    [await ClientPage(at(client.id)), { prop: "removeClientChef" }, { chefId: chef.id, kind: "blocked" }],
  ] as const;
  (login.session as { user: { roles: string[] } }).user.roles = [];
  for (const [page, form, fields] of forms) assert.doesNotMatch(await send(page, form, fields), /business/);
  assert.deepEqual((await db.select().from(chefs))[0], chef);
  assert.deepEqual((await db.select().from(clients))[0], client);
  assert.equal(mails.length, 0);
});

test("while looking along as somebody else, the destructive buttons say why they do nothing", async () => {
  const me = await signIn({ role: "super_admin" });
  await db.insert(roles).values({ key: "planner", label: "Planner" });
  const { chef, client, shift } = await makeJob();
  const [shiftPage, chefPage, clientPage] = [await ShiftPage(at(shift.id)), await ChefPage(at(chef.id)), await ClientPage(at(client.id))];
  const [teamPage, newUserPage] = [await TeamPage(search()), await NewUserPage(search())];
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  assert.equal(codeOf(await press(shiftPage, { prop: "cancelShift" }, { shiftId: shift.id })), "viewing-as");
  for (const page of [chefPage, clientPage]) {
    for (const prop of ["doDisablePortal", "doInviteToPortal", "doInviteAndActivate"]) {
      assert.equal(codeOf(await press(page, { prop })), "viewing_as", prop);
    }
  }
  const colleague = { name: "Nieuwe Collega", email: "nieuw@test.invalid" };
  assert.equal(await send(teamPage, { button: "Uitnodigen" }, { ...colleague, roleKey: "planner" }), PORTAL_ANSWERS.viewing_as.text);
  assert.equal(await send(newUserPage, { button: "Verstuur uitnodiging" }, { ...colleague, role: "owner" }), PORTAL_ANSWERS.viewing_as.text);
  assert.equal(mails.length, 0);
  assert.notEqual((await db.select().from(shifts))[0]!.status, "cancelled");
});

test("the days off and the switch of a template say what they did", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const pattern = { clientId: client.id, roleNeeded: "sous_chef" as const, dayOfWeek: 5, startsAtTime: "17:00", endsAtTime: "23:00" };
  const [template] = await db.insert(shiftTemplates).values(pattern).returning();
  const page = async () => TemplatePage(at(template!.id));
  const add = async (date: string) => codeOf(await press(await page(), { prop: "addAction" }, { date }));
  for (const noDay of ["", "2027-02-31"]) assert.equal(await add(noDay), "exception-no-date");
  assert.equal(await add("2027-07-09"), "exception-added");
  assert.equal(await add("2027-07-09"), "exception-exists");
  const [day] = await db.select().from(shiftTemplateExceptions);
  const remove = async () => codeOf(await press(await page(), { prop: "removeAction" }, { exceptionId: day!.id }));
  assert.equal(await remove(), "exception-removed");
  assert.equal(await remove(), "exception-gone");

  const running = await page();
  for (const click of ["first", "second"]) {
    assert.equal(codeOf(await press(running, { button: "Pauzeer" })), "paused", click);
    assert.equal((await db.select().from(shiftTemplates))[0]!.active, false, click);
  }
  await db.insert(shiftTemplates).values(pattern);
  assert.equal(codeOf(await press(await page(), { button: "Activeer" })), "twin-active");
});

/* ----- when a page fails --------------------------------------------------- */

test("the error page of the office shows a code and never what the error says", async () => {
  const error = Object.assign(new Error("select * from chefs where bsn"), { digest: "4711" });
  const html = words(await show(<AdminError error={error} reset={() => {}} />, "/admin/business"));
  assert.match(html, /Er ging iets mis aan onze kant/);
  assert.match(html, /Probeer opnieuw/);
  assert.match(html, /Meldcode: 4711/);
  assert.doesNotMatch(html, /select|bsn/);
});
