/** Who at the office hears about something: everybody who should, once, and never nobody unseen. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeEach, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  agendaEvents,
  chefDocuments,
  chefs,
  errorLog,
  integrationOutbox,
  notificationRoutes,
  notifications,
  roles,
  userRoles,
  users,
} from "@/lib/db/schema";
import { recordArrivalEvent } from "@/lib/domain/arrival";
import { createChefInvoice, submitChefInvoice } from "@/lib/domain/chef-invoices";
import { createExpenseClaim, createVacationRequest } from "@/lib/domain/chef-requests";
import { submitClockOutReview } from "@/lib/domain/clock-out-review";
import { createLowRatingFollowUp } from "@/lib/domain/rating-follow-up";
import { askAboutOpenShift, claimEmergencyShift, expressInterest } from "@/lib/domain/shift-interests";
import { recordShiftSignal } from "@/lib/domain/shift-signals";
import { env } from "@/lib/env";
import { invalidateCache, officeUserIds, recipientsFor, recipientsForForm } from "@/lib/notifications";

import { useDatabase } from "../_support/db";
import { makeJob, makeShift, makeUser } from "../_support/factories";
import { stubModule } from "../_support/preload";

useDatabase();
stubModule("dotenv", { config: () => ({}) });
const { officeRecipients } = createRequire(join(process.cwd(), "workers/_"))("./_lib") as {
  officeRecipients: (event: string) => Promise<string[]>;
};
beforeEach(() => invalidateCache());

let day = 0;
/** Accounts in the order they were made, a day apart. */
async function withRole(key: string, ...people: Partial<typeof users.$inferInsert>[]) {
  const [role] = await db.insert(roles).values({ key, label: key }).returning();
  const made = [];
  for (const v of people) {
    const user = await makeUser({ status: "active", createdAt: new Date(Date.UTC(2026, 0, ++day)), ...v });
    await db.insert(userRoles).values({ userId: user.id, roleId: role!.id });
    made.push(user);
  }
  return made;
}
const route = (event: string, recipients: string[], enabled = true) =>
  db.insert(notificationRoutes).values({ event, recipients, enabled });
const problems = () => db.select().from(errorLog);
const quiet = (t: TestContext) => t.mock.method(console, "error", () => {});

/* ----- who ------------------------------------------------------------------- */

test("nobody set: every active owner, not the one who left, not a planner", async () => {
  const [a, b] = await withRole("owner", {}, {}, { status: "disabled" }, { status: "invited" });
  await withRole("planner", {});
  assert.deepEqual(await recipientsFor("client_portal_request"), [a!.email, b!.email]);
  assert.deepEqual(await officeUserIds("shift_alert"), [a!.id, b!.id]);
  assert.equal((await problems()).length, 0);
});

test("the people somebody chose get it, each once, and only usable addresses", async () => {
  await withRole("owner", {});
  const planner = await makeUser({ status: "active", email: "planner@test.invalid" });
  await route("client_portal_request", ["Planner@test.invalid", " planner@test.invalid ", "", "geen adres", "extern@test.invalid"]);
  assert.deepEqual(await recipientsFor("client_portal_request"), ["planner@test.invalid", "extern@test.invalid"]);
  assert.deepEqual(await officeUserIds("client_portal_request"), [planner.id]);
});

test("chosen addresses without an account: the mail goes there, the bell to the owners", async () => {
  const [owner] = await withRole("owner", {});
  await route("client_portal_request", ["extern@test.invalid"]);
  assert.deepEqual(await recipientsFor("client_portal_request"), ["extern@test.invalid"]);
  assert.deepEqual(await officeUserIds("client_portal_request"), [owner!.id]);
});

test("a chosen person whose account was closed gets nothing any more", async () => {
  const [owner] = await withRole("owner", {});
  await makeUser({ status: "disabled", email: "weg@test.invalid" });
  await route("client_portal_request", ["weg@test.invalid", "extern@test.invalid"]);
  await route("hours_signed", ["weg@test.invalid"]);
  await route("form:contact", ["weg@test.invalid"]);
  assert.deepEqual(await recipientsFor("client_portal_request"), ["extern@test.invalid"]);
  assert.deepEqual(await recipientsFor("hours_signed"), [owner!.email]);
  assert.deepEqual(await recipientsForForm("contact", "client_submission_received"), [owner!.email]);
});

test("only unusable addresses saved: the owners get it", async () => {
  const [owner] = await withRole("owner", {});
  await route("client_portal_request", ["geen adres"]);
  await route("form:contact", ["", "ook niet"]);
  assert.deepEqual(await recipientsFor("client_portal_request"), [owner!.email]);
  assert.deepEqual(await recipientsForForm("contact", "client_submission_received"), [owner!.email]);
});

test("switched off means nobody, and that is no problem to report", async () => {
  await withRole("owner", {});
  await route("client_portal_request", ["extern@test.invalid"], false);
  assert.deepEqual(await recipientsFor("client_portal_request"), []);
  assert.deepEqual(await officeUserIds("client_portal_request"), []);
  assert.equal((await problems()).length, 0);
});

test("technical alerts go to the super admins, a privacy request to them and the owners", async () => {
  const [owner] = await withRole("owner", {});
  assert.deepEqual(await recipientsFor("error_critical"), [owner!.email], "without a super admin the owner gets it");
  const [admin] = await withRole("super_admin", {});
  assert.deepEqual(await recipientsFor("error_critical"), [admin!.email]);
  assert.deepEqual(await recipientsFor("privacy_request"), [owner!.email, admin!.email]);
});

test("someone with both roles gets it once", async () => {
  const [both] = await withRole("owner", {});
  const [role] = await db.insert(roles).values({ key: "super_admin", label: "x" }).returning();
  await db.insert(userRoles).values({ userId: both!.id, roleId: role!.id });
  assert.deepEqual(await recipientsFor("privacy_request"), [both!.email]);
});

test("an owner who changes the login address keeps getting everything", async () => {
  const [owner] = await withRole("owner", {});
  await recipientsFor("client_portal_request");
  await db.update(users).set({ email: "nieuw@test.invalid" }).where(eq(users.id, owner!.id));
  assert.deepEqual(await recipientsFor("client_portal_request"), ["nieuw@test.invalid"]);
});

test("no accounts at all: the address from the settings; not that either: a logged error", async (t) => {
  assert.deepEqual(await recipientsFor("client_portal_request"), ["owner@test.invalid"]);
  assert.equal((await problems()).length, 0);

  quiet(t);
  const set = process.env.MAARTEN_EMAIL;
  delete process.env.MAARTEN_EMAIL;
  t.after(() => (process.env.MAARTEN_EMAIL = set));
  assert.deepEqual(await recipientsFor("client_portal_request"), []);
  assert.deepEqual(await officeUserIds("shift_alert"), []);
  const logged = await problems();
  assert.deepEqual(logged.map((p) => p.severity), ["error", "error"]);
  assert.match(logged[0]!.message, /Niemand op kantoor.*Klant dient verzoek in/);
});

/* ----- the workers ------------------------------------------------------------ */

const inactive = [{ status: "disabled" }, { status: "invited" }] as const;
const situations: Record<string, () => Promise<unknown>> = {
  "two owners and a super admin": async () => {
    await withRole("owner", { createdAt: new Date("2026-02-01T00:00:00Z") }, { createdAt: new Date("2026-01-01T00:00:00Z") }, ...inactive);
    await withRole("super_admin", {}, ...inactive);
  },
  "only an owner": () => withRole("owner", {}),
  "nobody at all": async () => undefined,
  "chosen people, some of them gone or wrong": async () => {
    await withRole("owner", {});
    await makeUser({ status: "disabled", email: "weg@test.invalid" });
    for (const event of ["weekly_digest", "error_critical"]) {
      await route(event, ["Planner@test.invalid", " planner@test.invalid ", "weg@test.invalid", "geen adres", "extern@test.invalid"]);
    }
  },
  "nobody usable chosen": async () => {
    await withRole("owner", {});
    await route("weekly_digest", ["", "geen adres"]);
    await route("error_critical", []);
  },
  "switched off": async () => {
    await withRole("owner", {});
    for (const event of ["weekly_digest", "error_critical"]) await route(event, ["extern@test.invalid"], false);
  },
};

for (const [what, happens] of Object.entries(situations)) {
  test(`${what}: a mail from a worker goes to the same people as a mail from the app`, async () => {
    await happens();
    for (const event of ["weekly_digest", "error_critical", "hours_admin_force_approve_needed"] as const) {
      assert.deepEqual(await officeRecipients(event), await recipientsFor(event), event);
    }
  });
}

test("a worker with nobody to mail writes that down too", async (t) => {
  const { MAARTEN_EMAIL } = process.env;
  delete process.env.MAARTEN_EMAIL;
  t.after(() => Object.assign(process.env, { MAARTEN_EMAIL }));
  assert.deepEqual(await officeRecipients("weekly_digest"), []);
  assert.match((await problems())[0]!.message, /Niemand op kantoor/);
});

/* ----- every place that tells the office something ----------------------------- */

type Job = Awaited<ReturnType<typeof makeJob>> & { userId: string };
const DAY = "2027-01-04";
/** Open to emergency shifts, with the level and the papers for one. */
const READY = {
  availableForEmergency: true, vakniveau: "sous_chef", applyingAs: "chef", employmentType: "payroll",
  firstName: "Test", surname: "Chef", dateOfBirth: "1990-01-01", street: "Straat", houseNumber: "1", postcode: "1000AA",
  bsnEncrypted: "x", ibanEncrypted: "x", bankAccountHolderName: "Test",
  idType: "passport", idNumberEncrypted: "x", idExpiresAt: "2099-01-01",
} satisfies Partial<typeof chefs.$inferInsert>;
const news: Record<string, (job: Job) => Promise<unknown>> = {
  "a chef asks for time off": ({ chef, userId }) =>
    createVacationRequest({ chefId: chef.id, requestedBy: userId, kind: "time_off", startDate: DAY }),
  "a chef claims a cost": ({ chef, userId }) =>
    createExpenseClaim({ chefId: chef.id, requestedBy: userId, category: "parkeren", amountCents: 500 }),
  "a chef sends an invoice": ({ chef, userId }) =>
    createChefInvoice({ chefId: chef.id, actorUserId: userId, amountCents: 50_000, submit: true }),
  "a chef sends a saved invoice": async ({ chef, userId }) => {
    const saved = await createChefInvoice({ chefId: chef.id, actorUserId: userId, amountCents: 50_000, submit: false });
    return submitChefInvoice({ id: saved.id!, chefId: chef.id, actorUserId: userId });
  },
  "a chef cannot start": ({ chef, placement }) =>
    recordShiftSignal({ chefId: chef.id, placementId: placement.id, kind: "kan_niet_starten" }),
  "a chef is almost there": ({ chef, shift }) =>
    recordArrivalEvent({ chefId: chef.id, shiftId: shift.id, event: "nearby" }),
  "a chef had no break": ({ chef, placement }) =>
    submitClockOutReview({
      chefId: chef.id,
      placementId: placement.id,
      answers: {
        workedPlannedRole: true,
        workedExtraHours: false,
        gotBreak: false,
        asDescribed: true,
        issueNote: null,
        wouldReturn: null,
      },
    }),
  "a chef wants an open shift": ({ chef, shift }) => expressInterest({ chefId: chef.id, shiftId: shift.id }),
  "a chef has a question about an open shift": ({ chef, shift }) =>
    askAboutOpenShift({ chefId: chef.id, shiftId: shift.id, question: "Is er parkeerplek?" }),
  "a chef takes an emergency shift": async ({ chef, client }) => {
    const shift = await makeShift({ clientId: client.id, isEmergency: true, startsAt: new Date(Date.now() + 72 * 3600_000) });
    await db.update(chefs).set(READY).where(eq(chefs.id, chef.id));
    for (const type of ["id_copy_front", "id_copy_back"] as const) {
      await db.insert(chefDocuments).values({ chefId: chef.id, type, filename: "id.pdf", r2Key: type });
    }
    const claimed = await claimEmergencyShift({ chefId: chef.id, shiftId: shift.id });
    assert.ok(claimed.ok, JSON.stringify(claimed));
  },
  "a client gives a low rating": ({ client, chef, shift, userId }) =>
    createLowRatingFollowUp({
      clientId: client.id,
      companyName: client.companyName,
      chefId: chef.id,
      chefName: chef.fullName,
      shiftId: shift.id,
      stars: 1,
      createdBy: userId,
    }),
};

/** Two owners, everything switched on, and then this happens. */
async function when(t: TestContext, what: string) {
  const { SHIFT_SIGNALS_ENABLED, ARRIVAL_TRUST_ENABLED, EMERGENCY_CLAIM_ENABLED } = env;
  Object.assign(env, { SHIFT_SIGNALS_ENABLED: "true", ARRIVAL_TRUST_ENABLED: "true", EMERGENCY_CLAIM_ENABLED: "true" });
  process.env.RATING_FOLLOWUP_ENABLED = "true";
  t.after(() => {
    Object.assign(env, { SHIFT_SIGNALS_ENABLED, ARRIVAL_TRUST_ENABLED, EMERGENCY_CLAIM_ENABLED });
    delete process.env.RATING_FOLLOWUP_ENABLED;
  });
  const owners = await withRole("owner", {}, {});
  await news[what]!({ ...(await makeJob()), userId: (await makeUser({ kind: "chef" })).id });
  return owners.map((o) => o.id);
}

for (const what of Object.keys(news)) {
  test(`${what}: every owner sees it`, async (t) => {
    const owners = await when(t, what);
    const told = (await db.select().from(notifications)).map((n) => n.userId);
    assert.deepEqual(told.sort(), owners.sort());
  });
}

test("a chef who cannot start also reaches the phone of every owner", async (t) => {
  const owners = await when(t, "a chef cannot start");
  const phones = (await db.select().from(integrationOutbox)).map((o) => (o.payloadJson as { userId: string }).userId);
  assert.deepEqual(phones.sort(), owners.sort());
});

test("with the bell for low ratings switched off the call still has to be made", async (t) => {
  await route("client_signal", [], false);
  const [first] = await when(t, "a client gives a low rating");
  assert.deepEqual((await db.select().from(agendaEvents)).map((e) => [e.type, e.assignedTo]), [["follow_up", first]]);
  assert.equal((await db.select().from(notifications)).length, 0);
});

test("a low rating is one call to make, not one per owner", async (t) => {
  const [first] = await when(t, "a client gives a low rating");
  assert.deepEqual((await db.select().from(agendaEvents)).map((e) => e.assignedTo), [first]);
});
