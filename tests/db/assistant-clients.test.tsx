/** A client changed, invited or matched with a request through the assistant, by the rules of the pages. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import ClientPage from "@/app/(admin)/admin/business/clients/[id]/page";
import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, clientSubmissions, notifications, shifts, users } from "@/lib/db/schema";
import { aankomstAangepast } from "@/lib/domain/klant-briefing";

import { calls, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { assistantOn, decide, send, undo } from "./_assistant";
import { actionOf } from "./_chef-portal";
import { form } from "./_hours";

useDatabase();

type Reply = Awaited<ReturnType<typeof send>>;
const plain = (text: string) => text.replaceAll("\u00a0", " ");
const said = ({ messages }: Reply) => plain(JSON.stringify(messages));
const buttonOf = ({ messages }: Reply) => messages!.findLast((m) => m.undo)!.undo!.id;
const clientNow = async (id: string) => (await db.select().from(clients).where(eq(clients.id, id)))[0]!;

async function askFor(t: TestContext, name: string, input: object, areas = "clients") {
  const claude = assistantOn(t, [calls(name.replace(".", "__"), input), says("Klaar.")], { AI_ACTS: areas });
  const reply = await send({ text: "Doe dit voor de klant" });
  const action = reply.actions?.[0];
  return {
    reply,
    id: action?.id ?? "",
    card: action?.card,
    lines: Object.fromEntries((action?.card.lines ?? []).map((line) => [line.label, plain(String(line.value))])),
    heard: () => plain(JSON.stringify(claude.requests[1]!.body.messages.at(-1))),
  };
}
type Change = { field: string; value: string; how?: string };
const change = (t: TestContext, clientId: string, ...set: Change[]) => askFor(t, "clients.update", { clientId, set });

test("a phone number and the type are saved at once and go back; an address with a mistake is refused as on the page", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ phone: "020 1", clientType: "hotel", clientTags: ["ontbijt"] });
  const { reply } = await change(t, client.id, { field: "phone", value: "020 2" }, { field: "clientType", value: "Eventlocatie" }, { field: "clientTags", value: "Vroege start", how: "add" });
  assert.deepEqual(reply.actions, []);
  assert.partialDeepStrictEqual(await clientNow(client.id), { phone: "020 2", clientType: "event_venue", clientTags: ["ontbijt", "early_start"] });
  await undo(buttonOf(reply));
  assert.partialDeepStrictEqual(await clientNow(client.id), { phone: "020 1", clientType: "hotel", clientTags: ["ontbijt"] });

  assert.match((await change(t, client.id, { field: "email", value: "info at hotel" })).heard(), /E-mail: dit is geen e-mailadres\. Schrijf het zo/);
  assert.match((await change(t, client.id, { field: "clientType", value: "kasteel" })).heard(), /Klanttype: .*Kies uit: Hotel, Restaurant/);
});

test("what chefs read waits for a yes with the whole text, and does not hide that the client changed theirs", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ arrivalInstructions: "Voordeur" });
  await db.insert(auditLog).values({ action: "client.profile_updated", resource: "clients", resourceId: client.id, before: { shiftArrivalNotes: null }, after: { shiftArrivalNotes: "Poort 3" } });
  const asked = await change(t, client.id, { field: "arrivalInstructions", value: "Meld je bij de receptie van het personeel." });
  assert.equal(asked.card!.risk, "outbound");
  assert.equal(asked.lines["Aankomst & melden"], "Voordeur wordt Meld je bij de receptie van het personeel.");
  assert.match(asked.card!.warning!, /Dit lezen de chefs/);
  await decide(asked.id, "approve");
  assert.equal((await clientNow(client.id)).arrivalInstructions, "Meld je bij de receptie van het personeel.");
  assert.ok(await aankomstAangepast(client.id), "the office did not look at the text of the client");
});

test("what stands on an invoice asks twice, and says where the mail really goes", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ paymentTermsDays: 14 });
  const asked = await change(t, client.id, { field: "paymentTermsDays", value: "30" }, { field: "btw", value: "NL001" });
  assert.equal(asked.card!.risk, "financial");
  assert.equal(asked.lines["Betalingstermijn (dagen)"], "14 dagen wordt 30 dagen");
  assert.match(asked.card!.warning!, /al verstuurd is verandert niet mee/);
  await decide(asked.id, "approve");
  assert.partialDeepStrictEqual(await clientNow(client.id), { paymentTermsDays: 30, btw: "NL001" });

  await makeShift({ clientId: client.id });
  const paused = await change(t, client.id, { field: "status", value: "Gepauzeerd" });
  assert.match(paused.card!.warning!, /staat nog 1 dienst gepland/);
  await decide(paused.id, "cancel");
});

test("the page saves the briefing, the type and the judgement, each with who did it", async () => {
  const { id: me } = await signIn({ role: "owner" });
  const client = await makeClient({ parkingInfo: "Garage", intel: { caresAbout: "Rust" } });
  const press = async (prop: string, fields: Record<string, string>) => {
    const page = await ClientPage({ params: Promise.resolve({ id: client.id }), searchParams: Promise.resolve({}) });
    return redirectOf(actionOf(page, { prop })(form(fields)));
  };
  assert.match(await press("opslaan", { arrivalInstructions: " Achterom ", parkingInfo: "", dressCodeDefault: "", bringAlong: "" }), /briefing_saved/);
  // Nothing changed, and still a line: the office looked at it again.
  await press("opslaan", { arrivalInstructions: "Achterom", parkingInfo: "", dressCodeDefault: "", bringAlong: "" });
  assert.match(await press("updateClientType", { clientType: "caterer" }), /type_saved/);
  assert.match(await press("saveAction", { caresAbout: "", hiddenRisk: "Laat betaald" }), /ok=saved/);
  assert.partialDeepStrictEqual(await clientNow(client.id), { arrivalInstructions: "Achterom", parkingInfo: null, clientType: "caterer", clientTags: null, intel: { hiddenRisk: "Laat betaald" } });
  const log = await db.select().from(auditLog).where(eq(auditLog.resourceId, client.id));
  assert.deepEqual(log.map((line) => line.action).sort(), ["clients.briefing_updated", "clients.briefing_updated", "clients.intel_updated", "clients.update_type"]);
  assert.ok(log.every((line) => line.userId === me));
});

test("an invitation gives a login and one mail, and a mail that did not go is told", async (t) => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ email: "kees@test.invalid" });
  const input = { kind: "chef", id: chef.id };
  const asked = await askFor(t, "portal.invite", input);
  assert.equal(asked.lines["Logt in met"], "kees@test.invalid");
  assert.equal(mails.length, 0);
  await decide(asked.id, "approve");
  assert.equal(mails.length, 1);
  const [login] = await db.select({ status: users.status }).from(users).innerJoin(chefs, eq(chefs.userId, users.id)).where(eq(chefs.id, chef.id));
  assert.equal(login!.status, "active");
  assert.match((await askFor(t, "portal.invite", input)).heard(), /kan al inloggen, met kees@test\.invalid/);

  const client = await makeClient({ email: "hotel@test.invalid" });
  mailService.refuse = "quota";
  const failed = await askFor(t, "portal.invite", { kind: "client", id: client.id });
  assert.match(said(await decide(failed.id, "approve")), /de mail naar hotel@test\.invalid is niet verstuurd/);
});

test("a blocked account, no address or an address of somebody else is no invitation", async (t) => {
  await signIn({ role: "owner" });
  const [blocked, nowhere, taken] = [await makeChef({ email: "weg@test.invalid" }), await makeChef({ email: null }), await makeChef({ email: "hotel@test.invalid" })];
  const user = await makeUser({ kind: "chef", email: "weg@test.invalid", status: "disabled" });
  const refused = async (id: string) => (await askFor(t, "portal.invite", { kind: "chef", id })).heard();
  assert.match(await refused(blocked.id), /is geblokkeerd/, "a login that was blocked does not come back with an invitation");
  await db.update(chefs).set({ userId: user.id }).where(eq(chefs.id, blocked.id));
  assert.match(await refused(blocked.id), /is geblokkeerd/);
  assert.match(await refused(nowhere.id), /heeft geen e-mailadres/);
  await makeUser({ kind: "client", email: "hotel@test.invalid" });
  assert.match(await refused(taken.id), /is al de login van/);
});

/** A request for staff, as it stands in the inbox. */
const request = async (fields: Partial<typeof clientSubmissions.$inferInsert>) =>
  (
    await db
      .insert(clientSubmissions)
      .values({ externalId: crypto.randomUUID(), source: "native_request", rawPayload: {}, companyName: "Hotel Noord", status: "new", ...fields })
      .returning()
  )[0]!;
const clientsNow = () => db.$count(clients);

test("a request of a client we have is linked and gives no second client", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord", email: "noord@test.invalid", phone: "020 1" });
  const sub = await request({ email: "noord@test.invalid", phone: "020 9" });
  const before = await clientsNow();
  const input = { kind: "client", submissionId: sub.id };
  assert.match((await askFor(t, "intake.convert", input)).heard(), /Gevonden: Hotel Noord/);
  assert.match((await askFor(t, "intake.convert", { ...input, linkTo: client.id }, "")).heard(), /staat nog uit/);
  const stranger = await makeClient({ companyName: "Bistro Zuid" });
  assert.match((await askFor(t, "intake.convert", { ...input, linkTo: stranger.id })).heard(), /lijkt niet op de aanmelding/);

  const asked = await askFor(t, "intake.convert", { ...input, linkTo: client.id });
  assert.match(asked.lines["Hoort bij"]!, /Hotel Noord .*die klant hebben we al/);
  assert.equal(asked.lines["Telefoon in de aanmelding"], "020 9 (profiel: 020 1)");
  await decide(asked.id, "approve");
  const [now] = await db.select().from(clientSubmissions).where(eq(clientSubmissions.id, sub.id));
  assert.deepEqual([now!.status, now!.convertedToClientId, await clientsNow()], ["converted", client.id, before + 1]);
  assert.equal((await clientNow(client.id)).phone, "020 1");
});

test("a request from the portal gives one shift, is settled with it, and the client hears", async (t) => {
  await signIn({ role: "owner" });
  const client = await makeClient({ companyName: "Hotel Noord", address: "Kade 1", city: "Utrecht" });
  const user = await makeUser({ kind: "client" });
  await db.update(clients).set({ userId: user.id }).where(eq(clients.id, client.id));
  const sub = await request({ source: "client_portal", clientId: client.id, dateNeeded: "2099-06-01", roleRequested: "sous_chef", headcount: 2, notes: "Graag iemand met ervaring" });
  const input = { clientId: client.id, startsAt: "2099-06-01T10:00", endsAt: "2099-06-01T18:00", roleNeeded: "sous_chef", headcount: 2, requestId: sub.id };
  assert.match((await askFor(t, "shifts.add", { ...input, dates: ["2099-06-01", "2099-06-02"] }, "planning")).heard(), /Van één aanvraag komt één dienst/);
  const asked = await askFor(t, "shifts.add", input, "planning");
  assert.match(asked.lines["De klant vroeg"]!, /Graag iemand met ervaring/);
  assert.match(asked.lines["Niet gezegd door de klant"]!, /de begintijd, de eindtijd/);
  assert.deepEqual([asked.card!.recipients, asked.card!.undo.can], [["Hotel Noord (melding in het portaal)"], false]);
  await decide(asked.id, "approve");
  const made = await db.select().from(shifts).where(eq(shifts.clientId, client.id));
  const [now] = await db.select().from(clientSubmissions).where(eq(clientSubmissions.id, sub.id));
  assert.deepEqual([made.length, now!.convertedToShiftId], [1, made[0]!.id]);
  assert.equal((await db.select().from(notifications).where(eq(notifications.userId, user.id))).length, 1);
  assert.match((await askFor(t, "shifts.add", input, "planning")).heard(), /al een dienst gemaakt/);
});
