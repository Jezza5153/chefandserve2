/** The shift page of the office: what a planner sees and can press. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import ShiftDetailPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import { db } from "@/lib/db/client";
import { placements, shiftInterests } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { mails } from "../_support/preload";

useDatabase();

const open = (shiftId: string, search: Record<string, string> = {}) =>
  ShiftDetailPage({ params: Promise.resolve({ id: shiftId }), searchParams: Promise.resolve(search) });
const show = async (shiftId: string, search?: Record<string, string>) =>
  renderToStaticMarkup(await open(shiftId, search)).replace(/&amp;/g, "&");

type Action = (form: FormData) => Promise<void>;
/** Press a button: find the action the page hands to its parts, and send the form. */
async function press(shiftId: string, action: string, fields: Record<string, string>): Promise<string> {
  const find = (node: unknown): Action | undefined => {
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    const props = (node as { props?: Record<string, unknown> } | null)?.props;
    if (!props) return undefined;
    return (props[action] as Action | undefined) ?? find(props.children);
  };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return redirectOf(find(await open(shiftId))!(form));
}

const statusOf = async (id: string) =>
  (await db.select().from(placements).where(eq(placements.id, id)))[0]!.status;

afterEach(() => void delete (env as Record<string, unknown>).KLANT_BLACKLIST_GATE_ENABLED);

test("the confirm button checks the client's block list, and the office can go on with a reason", async () => {
  (env as Record<string, unknown>).KLANT_BLACKLIST_GATE_ENABLED = "true";
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const client = await makeClient({ blockedChefIds: [chef.id] });
  const shift = await makeShift({ clientId: client.id });
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "accepted" });
  assert.match(await show(shift.id), /door deze klant geblokkeerd/);

  const confirm = (overrideReason = "") =>
    press(shift.id, "setPlacementStatus", { placementId: p.id, newStatus: "confirmed", overrideReason });
  assert.equal(await confirm(), `/admin/business/shifts/${shift.id}?err=geblokkeerd`);
  assert.equal(await statusOf(p.id), "accepted");
  assert.equal(mails.length, 0);

  assert.equal(await confirm("Klant heeft de blokkade vandaag ingetrokken"), `/admin/business/shifts/${shift.id}?ok=confirmed`);
  assert.equal(await statusOf(p.id), "confirmed");
  assert.equal(mails.length, 2, "one for the client, one for the chef");
  assert.equal(await confirm(), `/admin/business/shifts/${shift.id}?err=placement-terminal`);
  assert.equal(mails.length, 2, "a second click sends nothing");
});

test("a chef who can be confirmed has a confirm button", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const html = await show(shift.id);
  assert.match(html, /name="newStatus" value="confirmed"/);
  assert.doesNotMatch(html, /alleen met reden/);
});

test("what stands in the way is on the page, and going on takes a reason", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const volunteer = await makeChef();
  await db.insert(shiftInterests).values({ shiftId: shift.id, chefId: volunteer.id });
  const html = await show(shift.id, { err: "geblokkeerd" });
  assert.match(html, /Bevestigen kan alleen met reden/);
  const confirm = html.match(/<form[\s\S]*?<\/form>/g)!.filter((f) => f.includes('value="confirmed"'));
  assert.equal(confirm.length, 1, "no plain confirm button next to it");
  assert.match(confirm[0]!, /<input(?=[^>]*required)[^>]*name="overrideReason"/);
  assert.match(html, /Voorstellen kan alleen met reden/);
  assert.equal(html.match(/dienst is al vol: 1 van 1 chefs bevestigd/g)!.length, 2);
  assert.match(html, /Niet doorgevoerd/);
});

test("an offer that ran out says so, with a button to send it again", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const chef = await makeChef();
  const offer = (expiresAt: Date) =>
    db.update(placements).set({ expiresAt }).where(eq(placements.shiftId, shift.id));
  const p = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "proposed" });
  await offer(new Date(Date.now() + 3600_000));
  assert.doesNotMatch(await show(shift.id), /Opnieuw voorstellen|reactietijd/);
  await offer(new Date(Date.now() - 1000));
  assert.match(await show(shift.id), /De reactietijd is voorbij[\s\S]*Opnieuw voorstellen/);

  assert.equal(await press(shift.id, "propose", { chefId: chef.id }), `/admin/business/shifts/${shift.id}?ok=proposed`);
  assert.ok(mails.some((m) => m.to.includes(chef.email!)));
  assert.equal(await statusOf(p.id), "proposed");
  assert.doesNotMatch(await show(shift.id), /Opnieuw voorstellen/);
});

test("finishing a shift too early says when it can", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id });
  const to = await press(shift.id, "completePlacementAction", { placementId: p.id });
  const html = await show(shift.id, { err: new URL(to, "https://x.test").searchParams.get("err")! });
  assert.match(html, /een uur na het einde van de dienst/);
});

test("a chef without a level who is already on the shift is not listed as left out", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "proposed" });
  assert.doesNotMatch(await show(shift.id), /niet in de matches/);
});

test("a chef without a level is named next to the matches, with a link to the profile", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef({ vakniveau: null, fullName: "Zonder Niveau" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const html = await show(shift.id);
  assert.match(html, /1 chef staat niet in de matches/);
  assert.match(html, new RegExp(`href="/admin/business/chefs/${chef.id}"[^>]*>Zonder Niveau`));
});

test("a place is filled by a chef who is confirmed or has worked, not by one who only said yes", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const p = await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "accepted" });
  const other = await makeChef({ vakniveau: "sous_chef", phone: "06-00000000" });
  const filled = async () => (await show(shift.id)).match(/Bevestigd[\s\S]*?(\d+ \/ \d+)/)?.[1];

  assert.equal(await filled(), "0 / 1");
  const html = await show(shift.id);
  assert.ok(html.includes(other.fullName), "somebody else can still be asked");
  assert.match(html, /href="https:\/\/wa\.me\/31600000000"/);
  assert.match(html, /afstand × tariefmarge × historie/);
  for (const status of ["confirmed", "completed"] as const) {
    await db.update(placements).set({ status }).where(eq(placements.id, p.id));
    assert.equal(await filled(), "1 / 1", status);
    assert.ok(!(await show(shift.id)).includes(other.fullName));
  }
});
