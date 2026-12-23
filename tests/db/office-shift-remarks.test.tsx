/** The shift page of the office: a rate far from the norm, the way to "was the chef there", a concept elsewhere, and the buttons. */
import { sending } from "./_sending";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";

import DisputePage from "@/app/(admin)/admin/business/shifts/[id]/dispute/page";
import ShiftDetailPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import RatesPage from "@/app/(admin)/admin/business/tarieven/page";
import { db } from "@/lib/db/client";
import {
  businessSettings, permissions, shiftArrivalChecks, shiftHours, shiftInterests, shifts, shiftSignals,
} from "@/lib/db/schema";
import { RATE_CARD_KEY } from "@/lib/domain/rate-card";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makePlacement, makeShift, signIn } from "../_support/factories";
import { show, words } from "./_chef-portal";

useDatabase();
afterEach(() => void (sending.now = false));

const draw = async (id: string) =>
  show(await ShiftDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }), `/admin/business/shifts/${id}`);
const HOUR = 3_600_000;

test("a rate far from the norm of the office gets a remark on the shift, and a normal one does not", async () => {
  await signIn({ role: "owner" });
  await db.insert(businessSettings).values({ key: RATE_CARD_KEY, value: { sous_chef: { klantCents: 5000, chefCents: 3000 } } });
  const { id: clientId } = await makeClient();
  const text = async (v: Partial<typeof shifts.$inferInsert>) =>
    words(await draw((await makeShift({ clientId, roleNeeded: "sous_chef", ...v })).id));
  const REMARK = /Klanttarief € 500,00 is 900% hoger dan de norm € 50,00/;

  assert.match(await text({ clientRateCents: 50_000, chefRateCents: 3000 }), REMARK);
  assert.doesNotMatch(await text({ clientRateCents: 5000, chefRateCents: 3000 }), /dan de norm/);
  assert.doesNotMatch(await text({ clientRateCents: 50_000, chefRateCents: 3000, roleNeeded: "commis" }), /dan de norm/, "no norm for this role");
  assert.doesNotMatch(await text({ clientRateCents: 50_000, status: "cancelled" }), /dan de norm/);

  const page = words(await show(await RatesPage({ searchParams: Promise.resolve({}) }), "/admin/business/tarieven"));
  assert.match(page, /Kies je een tarief dat er ver van af ligt, dan staat dat op de pagina van de dienst\. Je wordt nooit tegengehouden\./);
});

test("the way to what we know about the chef being there: after the start, with a chef, and for who may see it", async () => {
  await signIn({ role: "owner" });
  const started = { startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() + 6 * HOUR) };
  const { shift } = await makeJob({ shift: started });
  const link = (id: string) => new RegExp(`href="/admin/business/shifts/${id}/dispute"[^>]*>Was de chef er\\?<`);
  assert.match(await draw(shift.id), link(shift.id));

  const { shift: later } = await makeJob();
  assert.doesNotMatch(await draw(later.id), link(later.id));
  const { shift: nobody } = await makeJob({ shift: started, placement: { status: "rejected" } });
  assert.doesNotMatch(await draw(nobody.id), link(nobody.id));

  await db.delete(permissions).where(eq(permissions.resource, "cockpit"));
  assert.doesNotMatch(await draw(shift.id), link(shift.id), "not for who may not open that page");
});

test("that page names the chefs in order, and says in words how it stands with them", async () => {
  await signIn({ role: "owner" });
  const shift = await makeShift({ clientId: (await makeClient()).id, headcount: 2 });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ fullName: "Zoë Test" })).id, status: "no_show" });
  const first = await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ fullName: "Adem Test" })).id, status: "completed" });
  await db.insert(shiftHours).values({
    placementId: first.id,
    shiftId: shift.id,
    chefId: first.chefId,
    clientId: shift.clientId,
    chefRateCents: 3000,
    clientRateCents: 5000,
    status: "draft",
    startedAt: shift.startsAt,
    endedAt: shift.endsAt,
    breakMinutes: 0,
    workedMinutes: 480,
  });
  const text = words(await show(await DisputePage({ params: Promise.resolve({ id: shift.id }) }), `/admin/business/shifts/${shift.id}/dispute`));
  assert.match(text, /Adem Test.*Zoë Test/);
  assert.doesNotMatch(text, /no_show|completed|draft/);
});

test("only a sign that the chef was there counts as one: being on the way does not", async () => {
  await signIn({ role: "owner" });
  type Kind = (typeof shiftSignals.$inferInsert)["kind"];
  const fact = async (kinds: Kind[], check?: Partial<typeof shiftArrivalChecks.$inferInsert>) => {
    const { chef, shift, placement } = await makeJob();
    const ids = { shiftId: shift.id, chefId: chef.id };
    for (const kind of kinds) await db.insert(shiftSignals).values({ ...ids, placementId: placement.id, kind });
    if (check) await db.insert(shiftArrivalChecks).values({ ...ids, ...check });
    const page = await DisputePage({ params: Promise.resolve({ id: shift.id }) });
    return words(await show(page, `/admin/business/shifts/${shift.id}/dispute`)).match(/Aankomstsignaal ([✓—] .*?) Uren ingediend/)![1]!.trim();
  };
  const nearbyConfirmedAt = new Date();
  assert.match(await fact([]), /^— +Geen signaal ontvangen$/);
  assert.match(await fact(["onderweg"]), /^— +Chef gaf alleen door onderweg te zijn$/);
  assert.match(await fact(["onderweg", "al_op_locatie"]), /^✓ +Chef gaf zelf door er te zijn$/);
  assert.match(await fact(["kan_niet_starten"]), /^✓ +Chef gaf zelf door er te zijn$/);
  assert.match(await fact(["al_op_locatie"], { status: "no_signal" }), /^✓ +Chef gaf zelf door er te zijn$/);
  assert.match(await fact(["vertraagd"], { status: "no_signal" }), /^— +Geen aankomstsignaal ontvangen$/);
  assert.match(await fact([], { status: "nearby", nearbyConfirmedAt }), /^✓ +Binnen 1 km bevestigd$/);
  assert.match(await fact([], { status: "stopped", nearbyConfirmedAt }), /^✓ +Binnen 1 km bevestigd$/, "also after the check has stopped");
});

test("a chef who raised a hand and is on a concept elsewhere at that time: the page says so", async () => {
  await signIn({ role: "owner" });
  const { id: clientId } = await makeClient();
  const startsAt = new Date("2099-07-01T08:00:00Z");
  const shift = await makeShift({ clientId, startsAt });
  // Without a level, so not among the matches: those have their own check.
  const chef = await makeChef({ vakniveau: null, fullName: "Steekt Hand Op" });
  await db.insert(shiftInterests).values({ shiftId: shift.id, chefId: chef.id });
  assert.doesNotMatch(words(await draw(shift.id)), /concept/i);
  await makePlacement({ shiftId: (await makeShift({ clientId, startsAt })).id, chefId: chef.id, status: "draft" });
  const html = await draw(shift.id);
  assert.match(words(html), /Let op: [^.]*concept/i);
  assert.match(html, />Voorstel</, "it stops nothing");
});

test("every button that offers, confirms or finishes is off while its form is on its way", async () => {
  await signIn({ role: "owner" });
  const { id: clientId } = await makeClient();
  const shift = await makeShift({ clientId, headcount: 3, startsAt: new Date("2099-07-01T08:00:00Z") });
  // Without a level, so only among the chefs who raised a hand and not among the matches.
  await db.insert(shiftInterests).values({ shiftId: shift.id, chefId: (await makeChef({ vakniveau: null })).id });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ vakniveau: "sous_chef" })).id, status: "draft" });
  await makePlacement({ shiftId: shift.id, chefId: (await makeChef({ vakniveau: "sous_chef" })).id, status: "confirmed" });
  const buttons = async () =>
    [...(await draw(shift.id)).matchAll(/<button([^>]*)>([^<]*)</g)].filter(([, attributes]) => attributes!.includes('type="submit"'));
  const before = await buttons();
  const names = before.map(([, , text]) => text);
  const once = ["Voorstel", "Stel voor", "Markeer als afgerond", "Dienst annuleren"];
  for (const name of once) assert.equal(names.filter((other) => other === name).length, 1, name);
  assert.ok(before.every(([, attributes]) => !/ disabled=""/.test(attributes!)));

  sending.now = true;
  const during = await buttons();
  assert.equal(during.length, before.length);
  names.forEach((name, i) => {
    if (!once.includes(name!)) return;
    const [, attributes, text] = during[i]!;
    assert.deepEqual([/ disabled=""/.test(attributes!), text], [true, "Even geduld…"], name);
  });
});
