/** Mails about a privacy request use words a person knows. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { applyCorrection, correctableFields, createPrivacyRequest, decidePrivacyRequest } from "@/lib/domain/privacy";
import { privacyRequestTypeEnum } from "@/lib/db/schema";
import { CORRECTION_FIELD_LABELS, PRIVACY_TYPE_LABELS } from "@/lib/privacy-labels";

import { useDatabase } from "../_support/db";
import { makeChef, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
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
