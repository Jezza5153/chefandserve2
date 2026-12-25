/** A chef who worked as zzp only does not any more: the clients of the shifts to come read that the chef is lent out. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import { eq } from "drizzle-orm";

import ChefAvailabilityPage from "@/app/(chef)/chef/availability/page";
import { db } from "@/lib/db/client";
import { chefs, formFields, forms, formSections, placements, shifts } from "@/lib/db/schema";
import { saveOnboardingDraft } from "@/lib/domain/onboarding";
import { env } from "@/lib/env";
import { nl } from "@/lib/i18n/dictionaries/nl";

import { useDatabase } from "../_support/db";
import { makeClient, makePlacement, makeShift, redirectOf } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";
import { actionOf, chefLogin } from "./_chef-portal";

useDatabase();
const flags = env as Record<string, unknown>;
beforeEach(() => void (flags.WAADI_NOTICE_ENABLED = "true"));
afterEach(() => {
  mock.timers.reset();
  delete flags.WAADI_NOTICE_ENABLED;
  delete mailService.refuse;
});

type Type = "payroll" | "zzp" | "both";
const AHEAD = new Date("2099-03-02T09:00:00Z");

/** The chef picks another type under the own preferences. */
async function pick(type: Type | "") {
  const data = new FormData();
  data.set("employmentType", type);
  const save = actionOf(await ChefAvailabilityPage({ searchParams: Promise.resolve({}) }), { button: nl.availability.savePrefs });
  assert.match(await redirectOf(save(data)), /ok=prefs/);
}
async function booked(chefId: string, on: Partial<typeof shifts.$inferInsert> = {}, as: Partial<typeof placements.$inferInsert> = {}) {
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, startsAt: AHEAD, ...on });
  const placement = await makePlacement({ shiftId: shift.id, chefId, clientConfirmationSentAt: new Date(), ...as });
  mails.length = 0;
  return { client, placement };
}
const told = async (id: string) => (await db.select().from(placements).where(eq(placements.id, id)))[0]!.lendingNoticeSentAt !== null;
const confirmedByMail = async (id: string) =>
  (await db.select().from(placements).where(eq(placements.id, id)))[0]!.clientConfirmationSentAt !== null;
const mailed = () => mails.flatMap((m) => m.to).sort();

for (const type of ["payroll", "both", ""] as const) {
  test(`from zzp to ${type || "nothing filled in"}: the client gets the confirmation once more, with the sentence`, async () => {
    const { chef } = await chefLogin({ employmentType: "zzp" });
    const { client, placement } = await booked(chef.id);
    await pick(type);
    assert.deepEqual(mailed(), [client.email]);
    assert.match(mails[0]!.html, /leent deze medewerker aan u uit/);
    assert.equal(await told(placement.id), true);

    // Saving the page again is no news.
    await pick(type);
    assert.equal(mails.length, 1);
  });
}

test("a client who hears nothing new from it gets no mail", async () => {
  const { chef } = await chefLogin({ employmentType: "zzp" });
  await booked(chef.id, { startsAt: new Date("2026-01-05T09:00:00Z"), endsAt: new Date("2026-01-05T17:00:00Z") });
  await booked(chef.id, { startsAt: new Date("2099-03-03T09:00:00Z"), endsAt: new Date("2099-03-03T17:00:00Z"), status: "cancelled" });
  await booked(chef.id, { startsAt: new Date("2099-03-04T09:00:00Z"), endsAt: new Date("2099-03-04T17:00:00Z") }, { status: "accepted" });
  await booked(chef.id, { startsAt: new Date("2099-03-05T09:00:00Z"), endsAt: new Date("2099-03-05T17:00:00Z") }, { lendingNoticeSentAt: new Date() });
  await pick("payroll");
  assert.deepEqual(mailed(), []);
});

test("only a shift that starts on 1 January 2027 or later, in Dutch time", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T10:00:00Z") });
  const { chef } = await chefLogin({ employmentType: "zzp" });
  // Half an hour before and half an hour after midnight here. For the server both are 31 December.
  const [before, after] = [
    await booked(chef.id, { startsAt: new Date("2026-12-31T22:30:00Z"), endsAt: new Date("2027-01-01T05:00:00Z") }),
    await booked(chef.id, { startsAt: new Date("2026-12-31T23:30:00Z"), endsAt: new Date("2027-01-01T06:00:00Z") }),
  ];
  await pick("payroll");
  assert.deepEqual(mailed(), [after.client.email]);
  assert.deepEqual([await told(before.placement.id), await told(after.placement.id)], [false, true]);
  assert.equal(await confirmedByMail(before.placement.id), true, "that confirmation is still right");
});

test("another change of type, or the sentence that is off, brings no mail", async () => {
  const { chef } = await chefLogin({ employmentType: "payroll" });
  await booked(chef.id);
  await pick("both");
  await pick("zzp");
  assert.deepEqual(mailed(), []);

  flags.WAADI_NOTICE_ENABLED = "false";
  await pick("payroll");
  assert.deepEqual(mailed(), []);
});

test("a mail that does not leave keeps the choice of the chef, and is not written down as told", async () => {
  const { chef } = await chefLogin({ employmentType: "zzp" });
  const { placement } = await booked(chef.id);
  mailService.refuse = "daily quota";
  await pick("payroll");
  assert.equal((await db.select().from(chefs).where(eq(chefs.id, chef.id)))[0]!.employmentType, "payroll");
  assert.equal(await told(placement.id), false);
  // The page of the shift says so, with a button to send it.
  assert.equal(await confirmedByMail(placement.id), false);
});

test("one client whose mail does not leave is not in the way of the next one", async (t) => {
  t.mock.method(console, "error", () => {});
  const { chef } = await chefLogin({ employmentType: "zzp" });
  const first = await booked(chef.id);
  const second = await booked(chef.id, { startsAt: new Date("2099-03-06T09:00:00Z"), endsAt: new Date("2099-03-06T17:00:00Z") });
  t.after(
    onFetch((url, init) =>
      url.startsWith("https://api.resend.com/emails") && String(init?.body).includes(first.client.email!)
        ? Promise.resolve(Response.json({ name: "validation_error", message: "refused", statusCode: 422 }, { status: 422 }))
        : undefined,
    ),
  );
  await pick("payroll");
  assert.deepEqual(mailed(), [second.client.email]);
  assert.deepEqual([await confirmedByMail(first.placement.id), await confirmedByMail(second.placement.id)], [false, true]);
});

test("the form for a new chef changes the type too, and the client hears it the same way", async () => {
  await db.insert(forms).values({ id: "f", slug: "chef-onboarding", title: "f", status: "published" });
  await db.insert(formSections).values({ id: "s", formId: "f", title: "s" });
  await db.insert(formFields).values({
    id: "type", formId: "f", sectionId: "s", kind: "system", key: "type", type: "select", label: "Dienstverband",
    systemKey: "chef.employment_type",
    options: ["payroll", "zzp", "both"].map((value) => ({ value, label: value })),
  });
  const { user, chef } = await chefLogin({ employmentType: "zzp" });
  const { client, placement } = await booked(chef.id);
  const save = (type: Type) => saveOnboardingDraft({ userId: user.id, values: { type } });
  assert.deepEqual(await save("zzp"), { ok: true, saved: 1 });
  assert.deepEqual(mailed(), []);
  assert.equal((await save("payroll")).ok, true);
  assert.deepEqual(mailed(), [client.email]);
  assert.equal(await told(placement.id), true);
});
