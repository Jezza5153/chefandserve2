/** Logins for chefs, clients and colleagues: one login opens one record, and a mail that did not go out is told. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, roles, users } from "@/lib/db/schema";
import { softDeleteChefDocument } from "@/lib/domain/chef-documents";
import { startImpersonation } from "@/lib/domain/impersonation";
import {
  activatePortalUser,
  inviteChefToPortal,
  inviteClientToPortal,
  inviteInternalStaff,
  loginHolder,
} from "@/lib/domain/portal-invites";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser } from "../_support/factories";
import { mails, mailService } from "../_support/preload";

useDatabase();

const loginOfChef = async (id: string) => (await db.select().from(chefs).where(eq(chefs.id, id)))[0]!.userId;
const loginOfClient = async (id: string) => (await db.select().from(clients).where(eq(clients.id, id)))[0]!.userId;
const missingMailsInLog = async (userId: string) =>
  db.$count(auditLog, and(eq(auditLog.action, "portal.invite_email_failed"), eq(auditLog.resourceId, userId)));
const invitesInLog = async () => (await db.select().from(auditLog).where(eq(auditLog.action, "portal.invite"))).length;

test("inviting a chef makes one login, however often the button is pressed", async () => {
  const actor = await makeUser();
  const chef = await makeChef({ email: " Kok@Test.invalid " });
  const [first, second] = await Promise.all([inviteChefToPortal(chef.id, actor.id), inviteChefToPortal(chef.id, actor.id)]);
  assert.ok(first.ok && second.ok);
  assert.deepEqual([first.alreadyExisted, second.alreadyExisted].sort(), [false, true]);
  assert.equal(first.userId, second.userId);
  assert.equal(await loginOfChef(chef.id), first.userId);
  const [login] = await db.select().from(users).where(eq(users.id, first.userId));
  assert.deepEqual([login!.email, login!.kind, login!.status], ["kok@test.invalid", "chef", "invited"]);
  assert.equal(await invitesInLog(), 1);
});

test("a login that belongs to another chef or client is refused, and nothing is linked", async () => {
  const actor = await makeUser();
  const first = await makeChef({ email: "samen@test.invalid", fullName: "Eerste Kok" });
  assert.ok((await inviteChefToPortal(first.id, actor.id)).ok);

  const secondChef = await makeChef({ email: "Samen@test.invalid" });
  const client = await makeClient({ email: "samen@test.invalid" });
  for (const refused of [await inviteChefToPortal(secondChef.id, actor.id), await inviteClientToPortal(client.id, actor.id)]) {
    assert.deepEqual(refused, {
      ok: false,
      code: "login_taken",
      error: "Dit e-mailadres hoort al bij de login van een chef.",
    });
  }
  assert.equal(await loginOfChef(secondChef.id), null);
  assert.equal(await loginOfClient(client.id), null);
  assert.equal(await invitesInLog(), 1);
});

test("a colleague's address is never turned into a portal login", async () => {
  const actor = await makeUser({ name: "Vaste Collega", email: "kantoor@test.invalid" });
  const chef = await makeChef({ email: "kantoor@test.invalid" });
  const refused = await inviteChefToPortal(chef.id, actor.id);
  assert.equal(refused.ok || refused.error, "Dit e-mailadres hoort al bij de login van Vaste Collega (medewerker).");
  const [login] = await db.select().from(users).where(eq(users.id, actor.id));
  assert.equal(login!.kind, "internal");
});

test("a login of the same kind that opens nothing yet is used for this record", async () => {
  const actor = await makeUser();
  const loose = await makeUser({ kind: "client", email: "hotel@test.invalid", status: "active" });
  const client = await makeClient({ email: "hotel@test.invalid" });
  const invited = await inviteClientToPortal(client.id, actor.id);
  assert.ok(invited.ok);
  assert.equal(invited.userId, loose.id);
  assert.equal(invited.alreadyActive, true, "this login works already, so there is nothing to activate");
  assert.equal(await loginOfClient(client.id), loose.id);
});

test("whose login an address is: the name only for who may know that chef or client", async () => {
  const login = await makeUser({ kind: "client", email: "hotel@test.invalid" });
  const client = await makeClient({ userId: login.id });
  assert.equal(await loginHolder(" Hotel@test.invalid", new Set(["clients.read"])), `${client.companyName} (klant)`);
  assert.equal(await loginHolder("hotel@test.invalid", new Set(["chefs.read", "team.manage"])), "een klant");
  assert.equal(await loginHolder("niemand@test.invalid", new Set()), null);
});

test("a chef or client that was removed gets no login and no mail", async () => {
  const actor = await makeUser();
  const chef = await makeChef({ deletedAt: new Date() });
  assert.deepEqual(await inviteChefToPortal(chef.id, actor.id), { ok: false, code: "gone", error: "Deze chef bestaat niet (meer)." });
  assert.equal(await loginOfChef(chef.id), null);
  assert.equal((await db.select().from(users)).length, 1);
});

test("without an e-mail address, or without the record, the answer says so", async () => {
  const actor = await makeUser();
  const chef = await makeChef({ email: null });
  const noAddress = await inviteChefToPortal(chef.id, actor.id);
  assert.ok(!noAddress.ok && noAddress.code === "no_email");
  const gone = await inviteClientToPortal("00000000-0000-4000-8000-000000000000", actor.id);
  assert.deepEqual(gone, { ok: false, code: "gone", error: "Deze klant bestaat niet (meer)." });
});

test("a login that waits needs no address on the profile, and is found for a chef and a client", async () => {
  const actor = await makeUser();
  for (const kind of ["chef", "client"] as const) {
    const login = await makeUser({ kind, status: "invited" });
    const values = { email: null, userId: login.id };
    const invited = kind === "chef"
      ? await inviteChefToPortal((await makeChef(values)).id, actor.id)
      : await inviteClientToPortal((await makeClient(values)).id, actor.id);
    assert.deepEqual(invited, { ok: true, userId: login.id, alreadyExisted: true });
  }
});

test("access that was withdrawn is given back on purpose, never with an invitation", async () => {
  const actor = await makeUser();
  const login = await makeUser({ kind: "chef", status: "disabled" });
  const statusNow = async () => (await db.select().from(users).where(eq(users.id, login.id)))[0]!.status;
  const invited = await activatePortalUser(login.id, actor.id, { onlyInvited: true });
  assert.deepEqual(invited, { ok: false, withdrawn: true, error: "De toegang van dit account is ingetrokken." });
  assert.equal(await statusNow(), "disabled");
  assert.equal(mails.length, 0);
  const back = await activatePortalUser(login.id, actor.id);
  assert.ok(back.ok && back.emailSent);
  assert.equal(await statusNow(), "active");
});

test("two clicks on activate send one welcome mail", async () => {
  const actor = await makeUser();
  const login = await makeUser({ kind: "chef", status: "invited" });
  const results = await Promise.all([activatePortalUser(login.id, actor.id), activatePortalUser(login.id, actor.id)]);
  assert.deepEqual(results.map((r) => r.ok && r.emailSent).sort(), [false, true]);
  assert.equal(results.filter((r) => r.ok && r.alreadyActive).length, 1);
  assert.equal(mails.length, 1);
});

test("a refused welcome mail is in the answer and in the log, and the login still works", async () => {
  const actor = await makeUser();
  const login = await makeUser({ kind: "client", status: "invited" });
  mailService.refuse = "daily limit";
  const result = await activatePortalUser(login.id, actor.id);
  assert.ok(result.ok && !result.emailSent && !result.alreadyActive);
  const [now] = await db.select().from(users).where(eq(users.id, login.id));
  assert.equal(now!.status, "active");
  assert.equal(await missingMailsInLog(login.id), 1);
});

test("a new colleague: the answer and the log say whether the welcome mail went out", async () => {
  const actor = await makeUser();
  await db.insert(roles).values({ key: "planner", label: "Planner" });
  const invite = (email: string) => inviteInternalStaff({ email, name: "Nieuwe Collega", role: "planner", actingUserId: actor.id });

  const sent = await invite("een@test.invalid");
  assert.ok(sent.ok && sent.emailSent);
  assert.equal(await missingMailsInLog(sent.userId), 0);
  mailService.refuse = "daily limit";
  const refused = await invite("twee@test.invalid");
  assert.ok(refused.ok && refused.emailSent === false);
  assert.equal(await missingMailsInLog(refused.userId), 1);
});

test("two people who add the same colleague at once make one login, and the second hears why", async () => {
  const actor = await makeUser();
  await db.insert(roles).values({ key: "planner", label: "Planner" });
  const invite = () => inviteInternalStaff({ email: "nieuw@test.invalid", name: "Nieuwe Collega", role: "planner", actingUserId: actor.id });
  const [first, second] = await Promise.all([invite(), invite()]);
  assert.deepEqual([first.ok, second.ok].sort(), [false, true]);
  const refused = first.ok ? second : first;
  assert.equal(refused.ok || refused.error, "Dit e-mailadres hoort al bij de login van Nieuwe Collega (medewerker).");
  assert.equal(mails.length, 1);
});

test("refusals that reach the screen are Dutch", async () => {
  const actor = await makeUser();
  assert.deepEqual(await softDeleteChefDocument("00000000-0000-4000-8000-000000000000", actor.id), {
    ok: false,
    error: "Dit document bestaat niet (meer).",
  });
  assert.deepEqual(await startImpersonation(actor.id, actor.id), { ok: false, error: "Je kunt niet als jezelf meekijken." });
  assert.deepEqual(await startImpersonation("00000000-0000-4000-8000-000000000000", actor.id), {
    ok: false,
    error: "Deze gebruiker bestaat niet (meer).",
  });
});
