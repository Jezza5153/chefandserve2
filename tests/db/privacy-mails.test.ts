/** Mails about a privacy request use words a person knows. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { applyCorrection, correctableFields, createPrivacyRequest, decidePrivacyRequest } from "@/lib/domain/privacy";
import { db } from "@/lib/db/client";
import { notificationRoutes, notifications, privacyRequestTypeEnum } from "@/lib/db/schema";
import { invalidateCache } from "@/lib/notifications";
import { CORRECTION_FIELD_LABELS, PRIVACY_TYPE_LABELS } from "@/lib/privacy-labels";

import { useDatabase } from "../_support/db";
import { makeChef, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { textOf } from "./_hours";

useDatabase();

test("office and requester read in Dutch what the request is about", async () => {
  const { id: actorId } = await signIn({ role: "owner" });
  const made = await createPrivacyRequest({ type: "access", requesterEmail: "vraag@test.invalid", originalChannel: "email" });
  assert.ok(made.ok);
  await decidePrivacyRequest({ requestId: made.id, actorId, outcome: "partially_fulfilled" });

  const [office, requester] = mails.slice(-2);
  assert.match(office!.subject!, /^Privacyverzoek \(inzage\) — /);
  assert.equal(requester!.subject, "Privacyverzoek (inzage) — uitkomst");
  assert.match(textOf(requester!.html), /Uw privacyverzoek \( ?inzage ?\) heeft de volgende uitkomst: deels afgehandeld/);
  for (const mail of [office!, requester!]) assert.doesNotMatch(`${mail.subject} ${textOf(mail.html)}`, /access|partially/);
});

test("a request rings in the app when no mail left, and names nobody", async (t) => {
  invalidateCache();
  const { id: owner } = await signIn({ role: "owner" });
  const ask = () => createPrivacyRequest({ type: "access", requesterName: "Sam Kok", requesterEmail: "vraag@test.invalid", originalChannel: "email" });
  await ask();
  assert.equal((await db.select().from(notifications)).length, 0, "the mail left, so no bell");

  const bells = async () => (await db.select().from(notifications)).filter((n) => n.userId === owner);
  mailService.refuse = "daily quota";
  t.after(() => void delete mailService.refuse);
  const refused = await ask();
  assert.ok(refused.ok);
  const [bell] = await bells();
  assert.equal(bell!.actionUrl, `/admin/system/privacy-requests/${refused.id}`);
  assert.match(`${bell!.title} ${bell!.body}`, /Nieuw privacyverzoek \(inzage\) Antwoord uiterlijk .* Hierover ging geen mail/);
  assert.doesNotMatch(`${bell!.title} ${bell!.body}`, /Sam|vraag@/);

  delete mailService.refuse;
  t.after(() => invalidateCache());
  await db.insert(notificationRoutes).values({ event: "privacy_request", recipients: [], enabled: false });
  invalidateCache();
  await ask();
  assert.equal((await bells()).length, 2, "switched off for everybody: the owner still hears it");
});

test("after a correction the requester reads which detail was changed", async () => {
  const { id: actorId } = await signIn({ role: "owner" });
  const chef = await makeChef({ city: "Utrecht" });
  const made = await createPrivacyRequest({ type: "correction", requesterEmail: "vraag@test.invalid", originalChannel: "email" });
  assert.ok(made.ok);
  const done = await applyCorrection({ requestId: made.id, actorId, table: "chefs", entityId: chef.id, field: "city", newValue: "Zeist" });
  assert.ok(done.ok);
  assert.match(textOf(mails.at(-1)!.html), /We hebben uw woonplaats aangepast\./);
});

test("every kind of request and every field that can be corrected has a Dutch word", () => {
  assert.deepEqual(Object.keys(PRIVACY_TYPE_LABELS).sort(), [...privacyRequestTypeEnum.enumValues].sort());
  const fields = [...correctableFields("chefs"), ...correctableFields("clients")];
  assert.deepEqual(fields.filter((f) => !CORRECTION_FIELD_LABELS[f]), []);
});
