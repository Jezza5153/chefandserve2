/** A chef is confirmed: what is written down about the agreement, and what the client and the chef read. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, notifications, placements, shifts } from "@/lib/db/schema";
import { resendClientConfirmation, sendClientConfirmation } from "@/lib/domain/placement-confirmation";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { claimEmergencyShift } from "@/lib/domain/shift-interests";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";

useDatabase();
const flags = env as Record<string, unknown>;
const TERMS_ON = "CLIENT_TERMS_ENABLED";
const NOTICE_ON = "WAADI_NOTICE_ENABLED";
const allOff = () => {
  for (const name of [TERMS_ON, NOTICE_ON, "EMERGENCY_CLAIM_ENABLED"]) delete flags[name];
  delete process.env.MAIL_REDIRECT_TO;
};
beforeEach(allOff);
afterEach(allOff);

const words = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>|<!--.*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[\s\u00a0]+/g, " ");
const mailTo = (address: string | null) => {
  const [mail, ...more] = mails.filter((m) => m.to.includes(address!));
  assert.equal(more.length, 0);
  return mail && { subject: mail.subject, html: mail.html, text: words(mail.html) };
};
const placementOf = async (id: string) => (await db.select().from(placements).where(eq(placements.id, id)))[0]!;
const agreedOn = async (id: string) => {
  const p = await placementOf(id);
  return {
    rate: p.agreedClientRateCents,
    terms: p.termsVersion,
    confirmationSent: p.clientConfirmationSentAt !== null,
    noticeSent: p.lendingNoticeSentAt !== null,
  };
};

/** A chef who said yes. The notes and the rate of the chef are there to be kept from the client. */
async function setup(
  v: { shift?: Partial<typeof shifts.$inferInsert>; chef?: Parameters<typeof makeChef>[0] } = {},
) {
  const office = await makeUser();
  const [clientUser, chefUser] = [await makeUser({ kind: "client" }), await makeUser({ kind: "chef" })];
  const client = await makeClient({ userId: clientUser.id, companyName: "Hotel Zee", contactName: "Eva Test" });
  const chef = await makeChef({ userId: chefUser.id, vakniveau: "chef_de_partie", employmentType: "payroll", ...v.chef });
  const shift = await makeShift({
    clientId: client.id,
    clientRateCents: 4500,
    chefRateCents: 2777,
    notes: "Betaalt altijd laat",
    ...v.shift,
  });
  const placement = await makePlacement({
    shiftId: shift.id,
    chefId: chef.id,
    status: "accepted",
    notes: "Liever niet sturen",
  });
  const move = (newStatus: "confirmed" | "cancelled", expectedStatus?: "accepted") =>
    transitionPlacement({ placementId: placement.id, newStatus, actorUserId: office.id, expectedStatus });
  const confirm = async () => assert.ok((await move("confirmed", "accepted")).ok);
  const bells = async (userId: string) => {
    const [bell, ...more] = await db.select().from(notifications).where(eq(notifications.userId, userId));
    assert.equal(more.length, 0);
    return bell;
  };
  return { office, client, clientUser, chef, chefUser, shift, placement, move, confirm, bells };
}

test("the client and the chef read the role in words, in the mail and at the bell", async () => {
  const s = await setup();
  await s.confirm();
  const [toClient, toChef] = [mailTo(s.client.email)!, mailTo(s.chef.email)!];
  assert.equal(toClient.subject, "Chef bevestigd voor Hotel Zee — Sous-chef");
  assert.match(toClient.text, /Chef de partie/);
  assert.equal(toChef.subject, "Shift bevestigd: Sous-chef bij Hotel Zee");
  assert.match(toChef.text, /Sous-chef/);
  assert.equal((await s.bells(s.clientUser.id))!.title, "Chef bevestigd voor Sous-chef");
  assert.equal((await s.bells(s.chefUser.id))!.title, "Shift bevestigd bij Hotel Zee");
  assert.doesNotMatch(mails.map((m) => m.subject + m.html).join(), /sous_chef|chef_de_partie/);
});

test("with every switch off the client reads nothing about rate, terms or lending", async () => {
  const s = await setup({ shift: { startsAt: new Date("2027-03-01T09:00:00Z") } });
  await s.confirm();
  assert.doesNotMatch(mailTo(s.client.email)!.text, /Tarief|€|voorwaarden|Annuleren|Waadi/);
  assert.deepEqual(await agreedOn(s.placement.id), {
    rate: 4500,
    terms: null,
    confirmationSent: true,
    noticeSent: false,
  });
});

test("the client gets the rate, the version of the terms and the rule for cancelling", async () => {
  flags[TERMS_ON] = "true";
  const s = await setup();
  await s.confirm();
  const { text, html } = mailTo(s.client.email)!;
  assert.match(text, /Tarief € 45,00 per uur, exclusief btw/);
  assert.match(text, /algemene voorwaarden van toepassing \(versie 1\.0\)/);
  assert.match(html, /href="https:\/\/app\.test\.invalid\/algemene-voorwaarden"/);
  assert.match(text, /Annuleren: .*48 uur/);
  assert.doesNotMatch(text, /toeslag/i);
  assert.deepEqual(await agreedOn(s.placement.id), {
    rate: 4500,
    terms: "1.0",
    confirmationSent: true,
    noticeSent: false,
  });
  const [record] = (await db.select().from(auditLog)).filter((a) => a.action === "placements.confirmed");
  const { agreedClientRateCents, termsVersion } = record!.after as Record<string, unknown>;
  assert.deepEqual([agreedClientRateCents, termsVersion], [4500, "1.0"]);
});

test("the client never reads the rate of the chef or a note of the office, the chef not what the client pays", async () => {
  flags[TERMS_ON] = flags[NOTICE_ON] = "true";
  const s = await setup({ shift: { startsAt: new Date("2027-03-01T09:00:00Z") } });
  await s.confirm();
  assert.doesNotMatch(mailTo(s.client.email)!.html, /27[.,]77|2777|altijd laat|Liever niet/);
  assert.doesNotMatch(mailTo(s.chef.email)!.html, /45[.,]00|4500|voorwaarden|Waadi|altijd laat|Liever niet/);
});

test("without a rate the client reads that it follows, never zero", async () => {
  flags[TERMS_ON] = "true";
  for (const clientRateCents of [null, 0]) {
    const s = await setup({ shift: { clientRateCents } });
    await s.confirm();
    assert.match(mailTo(s.client.email)!.text, /Tarief Het tarief bevestigen wij apart\./);
    assert.doesNotMatch(mailTo(s.client.email)!.text, /€/);
    assert.equal((await agreedOn(s.placement.id)).rate, null);
  }
});

test("another rate on the shift later does not change what was agreed", async () => {
  flags[TERMS_ON] = "true";
  const s = await setup();
  await s.confirm();
  await db.update(shifts).set({ clientRateCents: 6000 }).where(eq(shifts.id, s.shift.id));
  assert.deepEqual(await sendClientConfirmation(s.placement.id), { mailed: true });
  assert.match(words(mails.at(-1)!.html), /€ 45,00 per uur/);
  assert.equal((await agreedOn(s.placement.id)).rate, 4500);
});

test("the sentence about lending is in the mail for shifts from 2027, and the time it was sent is kept", async () => {
  flags[NOTICE_ON] = "true";
  const cases = [
    { startsAt: "2026-12-31T22:30:00Z", employmentType: "payroll", told: false },
    { startsAt: "2026-12-31T23:15:00Z", employmentType: "payroll", told: true },
    { startsAt: "2027-02-01T09:00:00Z", employmentType: "zzp", told: false },
  ] as const;
  for (const { startsAt, employmentType, told } of cases) {
    const s = await setup({ shift: { startsAt: new Date(startsAt) }, chef: { employmentType } });
    await s.confirm();
    assert.equal(/Waadi/.test(mailTo(s.client.email)!.text), told, `${startsAt} ${employmentType}`);
    assert.equal((await agreedOn(s.placement.id)).noticeSent, told, `${startsAt} ${employmentType}`);
  }
});

test("a mail that was refused or went to the test mailbox does not count as sent", async () => {
  flags[TERMS_ON] = flags[NOTICE_ON] = "true";
  const startsAt = new Date("2027-03-01T09:00:00Z");
  const refused = await setup({ shift: { startsAt } });
  mailService.refuse = "limit";
  await refused.confirm();
  delete mailService.refuse;

  process.env.MAIL_REDIRECT_TO = "test@test.invalid";
  const diverted = await setup({ shift: { startsAt } });
  await diverted.confirm();
  assert.match(mails[0]!.html, /Waadi/);
  assert.deepEqual(mails[0]!.to, ["test@test.invalid"]);

  for (const s of [refused, diverted]) {
    assert.deepEqual(await agreedOn(s.placement.id), {
      rate: 4500,
      terms: "1.0",
      confirmationSent: false,
      noticeSent: false,
    });
    assert.ok(await s.bells(s.clientUser.id));
  }
});

test("the chef hears it too when the confirmation to the client breaks off", async () => {
  const s = await setup();
  // Reading who of the client gets the mail does not work.
  const stop = onFetch((_url, init) => {
    if (String(init?.body).includes("client_contacts")) throw new Error("connection lost");
    return undefined;
  });
  await s.confirm().finally(stop);
  assert.equal((await placementOf(s.placement.id)).status, "confirmed");
  assert.equal(mailTo(s.client.email), undefined);
  assert.ok(mailTo(s.chef.email));
  assert.ok(await s.bells(s.chefUser.id));
});

test("cancelled while the mail to the client was on its way: the chef does not read that it is confirmed", async () => {
  const s = await setup();
  const stop = onFetch((url) => {
    if (!url.startsWith("https://api.resend.com/")) return undefined;
    stop();
    return db
      .update(placements)
      .set({ status: "cancelled" })
      .then(() => Response.json({ id: "slow-mail" }));
  });
  await s.confirm();
  assert.equal(mailTo(s.chef.email), undefined);
  assert.equal(await s.bells(s.chefUser.id), undefined);
  assert.equal((await agreedOn(s.placement.id)).confirmationSent, false);
});

test("sent again under newer terms, the mail names the version that was agreed, without a link to the new text", async () => {
  flags[TERMS_ON] = "true";
  const s = await setup();
  await s.confirm();
  await db.update(placements).set({ termsVersion: "0.9" });
  await sendClientConfirmation(s.placement.id);
  assert.match(words(mails.at(-1)!.html), /van toepassing \(versie 0\.9\)/);
  assert.doesNotMatch(mails.at(-1)!.html, /algemene-voorwaarden/);
});

/* ----- the office sends it again ------------------------------------------------------ */

const resent = async () =>
  (await db.select().from(auditLog)).filter((a) => a.action === "placements.client_confirmation_resent");

test("an older booking gets its rate and version when the confirmation goes out again", async () => {
  flags[TERMS_ON] = "true";
  const s = await setup();
  await db.update(placements).set({ status: "confirmed" }).where(eq(placements.id, s.placement.id));
  assert.deepEqual(await resendClientConfirmation(s.placement.id, s.office.id), { ok: true, mailed: true });
  assert.match(mailTo(s.client.email)!.text, /Tarief € 45,00 per uur.*versie 1\.0/);
  assert.equal(mailTo(s.chef.email), undefined, "the chef has nothing to do with it");
  assert.deepEqual(await agreedOn(s.placement.id), { rate: 4500, terms: "1.0", confirmationSent: true, noticeSent: false });
  const [record] = await resent();
  assert.deepEqual([record!.userId, record!.resourceId], [s.office.id, s.placement.id]);
  assert.deepEqual(record!.after, { agreedClientRateCents: 4500, termsVersion: "1.0" });
});

test("sending again never replaces what was agreed", async () => {
  flags[TERMS_ON] = "true";
  const s = await setup();
  await s.confirm();
  await db.update(placements).set({ termsVersion: "0.9" }).where(eq(placements.id, s.placement.id));
  await db.update(shifts).set({ clientRateCents: 6000 }).where(eq(shifts.id, s.shift.id));
  await resendClientConfirmation(s.placement.id, s.office.id);
  assert.match(words(mails.at(-1)!.html), /€ 45,00 per uur.*versie 0\.9/);
  assert.deepEqual(await agreedOn(s.placement.id), { rate: 4500, terms: "0.9", confirmationSent: true, noticeSent: false });
});

test("nothing goes out again for a shift that started or was cancelled, or a chef who is not confirmed", async () => {
  const cases: [Partial<typeof shifts.$inferInsert>, "confirmed" | "accepted" | "cancelled" | "completed"][] = [
    [{ startsAt: new Date(Date.now() - 60_000) }, "confirmed"],
    [{ status: "cancelled" }, "confirmed"],
    [{}, "accepted"],
    [{}, "cancelled"],
    [{}, "completed"],
  ];
  for (const [shift, status] of cases) {
    const s = await setup({ shift });
    await db.update(placements).set({ status }).where(eq(placements.id, s.placement.id));
    assert.deepEqual(await resendClientConfirmation(s.placement.id, s.office.id), { ok: false }, JSON.stringify([shift, status]));
    assert.equal((await agreedOn(s.placement.id)).rate, null);
  }
  assert.equal(mails.length, 0);
  assert.deepEqual(await resent(), []);
});

test("sending again says when no mail reached the client", async () => {
  const s = await setup();
  await s.confirm();
  mailService.refuse = "limit";
  assert.deepEqual(await resendClientConfirmation(s.placement.id, s.office.id), { ok: true, mailed: false });
  delete mailService.refuse;
  assert.equal((await agreedOn(s.placement.id)).confirmationSent, true, "the first mail did arrive");
});

test("a chef who is booked again starts with a clean agreement", async () => {
  flags[TERMS_ON] = flags[NOTICE_ON] = "true";
  const s = await setup({ shift: { startsAt: new Date("2027-03-01T09:00:00Z") } });
  await s.confirm();
  assert.ok((await s.move("cancelled")).ok);

  flags[TERMS_ON] = undefined;
  await db.update(placements).set({ status: "accepted" }).where(eq(placements.id, s.placement.id));
  await db.update(shifts).set({ clientRateCents: null }).where(eq(shifts.id, s.shift.id));
  mailService.refuse = "limit";
  await s.confirm();
  delete mailService.refuse;
  assert.deepEqual(await agreedOn(s.placement.id), {
    rate: null,
    terms: null,
    confirmationSent: false,
    noticeSent: false,
  });
});

test("two people confirm at once: one agreement, one mail to each", async () => {
  const s = await setup();
  const results = await Promise.all([s.move("confirmed", "accepted"), s.move("confirmed", "accepted")]);
  assert.equal(results.filter((r) => r.ok && r.changed).length, 1);
  assert.ok(mailTo(s.client.email));
  assert.ok(mailTo(s.chef.email));
});

test("an urgent shift that a chef takes has the rate and the version too", async () => {
  flags[TERMS_ON] = flags.EMERGENCY_CLAIM_ENABLED = "true";
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, isEmergency: true, clientRateCents: 5200 });
  const chef = await makeChef({
    vakniveau: "sous_chef",
    availableForEmergency: true,
    firstName: "Test",
    surname: "Chef",
    dateOfBirth: "1990-01-01",
    street: "Straat",
    houseNumber: "1",
    postcode: "1000AA",
    bsnEncrypted: "x",
    ibanEncrypted: "x",
    bankAccountHolderName: "Test",
    idType: "passport",
    idNumberEncrypted: "x",
    idExpiresAt: "2099-01-01",
    applyingAs: "chef",
    employmentType: "payroll",
  } as never);
  for (const type of ["id_copy_front", "id_copy_back"] as const) {
    await db.insert(chefDocuments).values({ chefId: chef.id, type, filename: "id.pdf", r2Key: `${chef.id}/${type}` } as never);
  }
  // Was booked on this shift before, under another rate.
  const old = await makePlacement({
    shiftId: shift.id,
    chefId: chef.id,
    status: "cancelled",
    agreedClientRateCents: 4000,
    termsVersion: "0.9",
    clientConfirmationSentAt: new Date(),
    lendingNoticeSentAt: new Date(),
  });
  const claimed = await claimEmergencyShift({ chefId: chef.id, shiftId: shift.id });
  assert.deepEqual(claimed, { ok: true, placementId: old.id });
  assert.deepEqual(await agreedOn(old.id), { rate: 5200, terms: "1.0", confirmationSent: true, noticeSent: false });
  const [record] = await db.select().from(auditLog).where(eq(auditLog.action, "placements.emergency_claimed"));
  const { agreedClientRateCents, termsVersion, chefId } = record!.after as Record<string, unknown>;
  assert.deepEqual([agreedClientRateCents, termsVersion, chefId], [5200, "1.0", chef.id]);
});
