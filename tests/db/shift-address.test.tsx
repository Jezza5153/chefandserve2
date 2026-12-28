/** What a new shift takes over from its client, and what the office can change for that shift only. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import NewShiftPage from "@/app/(admin)/admin/business/shifts/new/page";
import { db } from "@/lib/db/client";
import { clientContacts, clients, shifts } from "@/lib/db/schema";
import { clientDefaults, contactOnShift } from "@/lib/domain/shift-defaults";
import { createShift } from "@/lib/domain/shifts";

import { useDatabase } from "../_support/db";
import { makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { formOn } from "./_browser-form";
import { actionOf, show } from "./_chef-portal";
import { actor, ask } from "./_tools";

useDatabase();

const TIMES = { startsAt: "2027-03-01T10:00", endsAt: "2027-03-01T18:00", roleNeeded: "sous_chef" };
const hotel = (v: Partial<typeof clients.$inferInsert> = {}) =>
  makeClient({ address: "Kade 1", city: "Utrecht", contactName: "Receptie", phone: "030 0000001", dressCodeDefault: "Witte buis", ...v });

const open = (clientId?: string) => NewShiftPage({ searchParams: Promise.resolve({ clientId }) });
/** Save the form of a new shift with this typed over what stood there, and give the shift. */
async function save(typed: Record<string, string>, page: Awaited<ReturnType<typeof open>>) {
  const form = formOn(await show(page));
  for (const [name, value] of Object.entries({ ...TIMES, ...typed })) form.set(name, value);
  const url = await redirectOf((actionOf(page, { prop: "action" }) as unknown as (was: null, form: FormData) => Promise<unknown>)(null, form));
  return shiftAt(url.match(/shifts\/([^?]+)/)![1]!);
}
/** Press save with something wrong typed, and give the sentence. */
async function refused(typed: Record<string, string>, page: Awaited<ReturnType<typeof open>>) {
  const form = formOn(await show(page));
  for (const [name, value] of Object.entries({ ...TIMES, ...typed })) form.set(name, value);
  return (actionOf(page, { prop: "action" }) as unknown as (was: null, form: FormData) => Promise<string>)(null, form);
}
const shiftAt = async (id: string) => (await db.select().from(shifts).where(eq(shifts.id, id)))[0]!;

test("a shift without an address gets the one where the chefs of this client report", async () => {
  const createdBy = (await makeUser()).id;
  const make = async (v: Partial<Parameters<typeof createShift>[0]>, client: Partial<typeof clients.$inferInsert> = {}) => {
    const made = await createShift({
      clientId: (await hotel(client)).id,
      startsAt: new Date("2027-03-01T09:00:00Z"),
      endsAt: new Date("2027-03-01T17:00:00Z"),
      roleNeeded: "sous_chef",
      createdBy,
      ...v,
    });
    assert.ok(made.ok);
    const { location, city, dressCode } = await shiftAt(made.shiftId);
    return { is: [location, city], dressCode, noAddress: made.noAddress };
  };
  assert.deepEqual(await make({}), { is: ["Kade 1", "Utrecht"], dressCode: "Witte buis", noAddress: null });
  assert.deepEqual((await make({}, { shiftAddress: "Achterom 2\nIngang B" })).is, ["Achterom 2, Ingang B", "Utrecht"]);
  assert.deepEqual((await make({ location: "Plein 3", dressCode: "Zwart" })).is, ["Plein 3", null]);
  // The chef reads what the client usually asks anyway, so the shift says the same.
  assert.equal((await make({ dressCode: " " })).dressCode, "Witte buis");

  // In another town the street of the client would send the chef to the wrong door.
  const elsewhere = await make({ city: "Haarlem" });
  assert.deepEqual(elsewhere.is, [null, "Haarlem"]);
  assert.match(elsewhere.noAddress!, /nog geen adres: deze dienst is in Haarlem, en het adres van de klant noemt die plaats niet/);
  assert.match((await make({}, { address: null })).noAddress!, /nog geen adres/);
});

test("the form shows address, contact and clothes of the client, and a change counts for this shift only", async () => {
  await signIn({ role: "owner" });
  const client = await hotel();
  await db.insert(clientContacts).values({ clientId: client.id, role: "onsite", name: "Chef Keuken", phone: "06 00000002", email: "keuken@test.invalid" });
  const page = await open(client.id);
  const form = formOn(await show(page));
  const shown = ["location", "city", "onsiteContactName", "onsiteContactPhone", "dressCode"].map((name) => form.get(name));
  assert.deepEqual(shown, ["Kade 1", "Utrecht", "Chef Keuken", "06 00000002", "Witte buis"]);

  const usual = await save({}, page);
  assert.deepEqual([usual.location, usual.city, usual.dressCode], ["Kade 1", "Utrecht", "Witte buis"]);
  // The person of the client is not copied: when the client gets another one, that one counts.
  assert.deepEqual([usual.onsiteContactName, usual.onsiteContactPhone], [null, null]);

  const other = await save(
    { location: "Achterom 2", onsiteContactName: "Invaller", onsiteContactPhone: "", dressCode: "", clientReference: "PO 12" },
    page,
  );
  assert.deepEqual(
    [other.location, other.onsiteContactName, other.onsiteContactPhone, other.dressCode, other.clientReference],
    ["Achterom 2", "Invaller", null, "Witte buis", "PO 12"],
  );
  const [now] = await db.select().from(clients);
  assert.deepEqual([now!.address, now!.dressCodeDefault], ["Kade 1", "Witte buis"]);
});

test("what the client wrote on more lines comes back the way it was, and nobody typed it", async () => {
  await signIn({ role: "owner" });
  const lines = { shiftAddress: "Achterom 2\nIngang B", dressCodeDefault: "Zwarte broek\nWitte buis" };
  const client = await hotel({ ...lines, contactName: "Chef  Keuken", phone: " 030  0000001\n" });
  const second = await hotel({ address: "Markt 9", city: "Leiden", contactName: "Bar", dressCodeDefault: null });
  const page = await open(client.id);
  const same = await save({}, page);
  assert.deepEqual(
    [same.location, same.dressCode?.split(/\r?\n/), same.onsiteContactName, same.onsiteContactPhone],
    ["Achterom 2, Ingang B", ["Zwarte broek", "Witte buis"], null, null],
  );
  const ofSecond = await save({ clientId: second.id }, page);
  assert.deepEqual([ofSecond.location, ofSecond.dressCode, ofSecond.onsiteContactName], ["Markt 9", null, null]);
});

test("a number that already stood there is never too long, one that is typed is", async () => {
  await signIn({ role: "owner" });
  const page = await open((await hotel({ phone: `030 0000001 (${"keuken ".repeat(8)})` })).id);
  assert.equal((await save({}, page)).onsiteContactPhone, null);
  assert.match(await refused({ onsiteContactPhone: "0".repeat(41) }, page), /Telefoon op de werkplek.*hooguit 40 tekens/);
  assert.match(await refused({ clientReference: "P".repeat(61) }, page), /Ordernummer.*60 tekens/);
  assert.equal(await db.$count(shifts), 1);
});

test("with a removed contact the chef asks for the contact of the client itself", async () => {
  await signIn({ role: "owner" });
  const client = await hotel();
  await db.insert(clientContacts).values({ clientId: client.id, role: "onsite", name: "Chef Keuken", phone: "06 00000002", email: "keuken@test.invalid" });
  const shift = await save({}, await open(client.id));
  // Without a number of its own: the one of the client.
  await db.update(clientContacts).set({ phone: null });
  assert.deepEqual((await clientDefaults(client.id))!.contact, { name: "Chef Keuken", phone: "030 0000001" });
  await db.delete(clientContacts);
  const { contact } = (await clientDefaults(client.id))!;
  assert.deepEqual(contactOnShift(shift, contact), { name: "Receptie", phone: "030 0000001" });
  const form = formOn(await show(await open(client.id)));
  assert.equal(form.get("onsiteContactName"), "Receptie");
});

test("a client that moves does not take the shifts along that are already made", async () => {
  await signIn({ role: "owner" });
  const client = await hotel();
  const page = await open(client.id);
  const before = await save({}, page);
  await db.update(clients).set({ address: "Nieuwe Kade 8", city: "Zeist" });
  assert.deepEqual(await shiftAt(before.id), before);
  // The page that was open says what the planner read there.
  const read = await save({}, page);
  assert.deepEqual([read.location, read.city], ["Kade 1", "Utrecht"]);
  const fresh = await save({}, await open(client.id));
  assert.deepEqual([fresh.location, fresh.city], ["Nieuwe Kade 8", "Zeist"]);
});

test("the street of the client does not go along to another town or another client", async () => {
  await signIn({ role: "owner" });
  const client = await hotel();
  const second = await hotel({ address: "Markt 9", city: "Leiden", contactName: "Bar", dressCodeDefault: null });
  const page = await open(client.id);
  const elsewhere = await save({ city: "Haarlem" }, page);
  assert.deepEqual([elsewhere.location, elsewhere.city], [null, "Haarlem"]);

  // Only the town was missing: then the street that stood there is still right.
  const noTown = await save({ city: "Utrecht" }, await open((await hotel({ city: null })).id));
  assert.deepEqual([noTown.location, noTown.city], ["Kade 1", "Utrecht"]);

  const ofSecond = await save({ clientId: second.id }, page);
  assert.deepEqual([ofSecond.clientId, ofSecond.location, ofSecond.city], [second.id, "Markt 9", "Leiden"]);
  assert.deepEqual([ofSecond.dressCode, ofSecond.onsiteContactName], [null, null]);
});

test("a removed client is not on the form and gets no new shift", async () => {
  const ctx = await actor();
  const client = await hotel({ deletedAt: new Date() });
  assert.ok(!(await show(await open(client.id))).includes(client.id));
  const input = { clientId: client.id, roleNeeded: "sous_chef", startsAt: "2027-03-01T10:00", endsAt: "2027-03-01T18:00" };
  assert.match((await ask("shifts.create", input, ctx)).summary, /bestaat niet \(meer\)/);
  assert.equal(await db.$count(shifts), 0);
});

test("a shift by the assistant has the same, and says where it is", async () => {
  const ctx = await actor();
  const client = await hotel();
  const make = async (more: object) => {
    const input = { clientId: client.id, roleNeeded: "sous_chef", startsAt: "2027-03-01T10:00", endsAt: "2027-03-01T18:00", ...more };
    const { data, summary } = await ask<{ shiftId: string }>("shifts.create", input, ctx);
    return { summary, shift: await shiftAt(data.shiftId) };
  };
  const usual = await make({ clientReference: " PO\n12 " });
  assert.match(usual.summary, /Adres: Kade 1, Utrecht\./);
  assert.deepEqual([usual.shift.dressCode, usual.shift.onsiteContactName, usual.shift.clientReference], ["Witte buis", null, "PO 12"]);
  const other = await make({ city: "Haarlem", onsiteContactName: "Invaller" });
  assert.match(other.summary, /nog geen adres: deze dienst is in Haarlem/);
  assert.equal(other.shift.onsiteContactName, "Invaller");
});
