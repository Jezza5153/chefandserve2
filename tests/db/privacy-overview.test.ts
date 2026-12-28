/** What a person reads in the overview of their own data. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { clientSubmissions, consentLog, privacyRequests } from "@/lib/db/schema";
import { eraseUserData } from "@/lib/domain/privacy-erasure";
import { buildExportFiles, collectUserData } from "@/lib/domain/privacy-export";
import { resolveSubject } from "@/lib/domain/privacy-subject";

import { useDatabase } from "../_support/db";
import { makeClient, makeUser, signIn } from "../_support/factories";

useDatabase();

async function requestOf(requesterEmail: string, requesterPhone?: string) {
  const [row] = await db
    .insert(privacyRequests)
    .values({
      type: "deletion", status: "in_progress", identityStatus: "verified", originalChannel: "email",
      dueDate: new Date("2099-01-31"), requesterEmail, requesterPhone,
    })
    .returning();
  return row!;
}
const overviewOf = async (email: string) => {
  const data = await collectUserData(await resolveSubject(await requestOf(email)));
  return { data, files: await buildExportFiles(data) };
};

test("an agreement that was given and one that was taken back each say what they are, and when", async () => {
  const user = await makeUser({ kind: "client", email: "sam@person.test.invalid" });
  await makeClient({ userId: user.id, email: user.email });
  const from = { userId: user.id, ip: "192.0.2.7", userAgent: "Test" };
  const [given, back] = [new Date("2026-10-01T08:00:00Z"), new Date("2026-11-01T08:00:00Z")];
  await db.insert(consentLog).values([
    { ...from, documentKey: "gegevensgebruik_klant_v1:ingetrokken", acceptedAt: back },
    { ...from, documentKey: "gegevensgebruik_klant_v1", acceptedAt: given },
  ]);
  const { data, files } = await overviewOf(user.email);
  const row = { documentKey: "gegevensgebruik_klant_v1", ip: "192.0.2.7", userAgent: "Test" };
  assert.deepEqual(data.sections.consent, [
    { ...row, answer: "Akkoord gegeven", at: given },
    { ...row, answer: "Akkoord ingetrokken", at: back },
  ]);
  assert.match(files["personal-data.json"]!, /Akkoord ingetrokken/);
  assert.doesNotMatch(files["personal-data.json"]!, /:ingetrokken/);
});

test("a request can name somebody on location: the asker reads that this is left out, and that person can be forgotten", async () => {
  const admin = await signIn({ role: "super_admin" });
  const hotel = await makeClient({ email: "hotel@person.test.invalid" });
  const [asked] = await db
    .insert(clientSubmissions)
    .values({
      source: "portal", externalId: "1", clientId: hotel.id, companyName: hotel.companyName, email: hotel.email,
      rawPayload: { startTime: "17:00", onsiteContactName: "Robin Voorbeeldman", onsiteContactPhone: "06 55 44 33 22" },
    })
    .returning();

  const { files } = await overviewOf(hotel.email!);
  assert.match(files["README.html"]!, /naam en het nummer van een contactpersoon op locatie/);
  assert.doesNotMatch(Object.values(files).join("\n"), /Robin|55 44 33 22/);

  await makeClient({ contactName: "Robin Voorbeeldman", email: "robin@person.test.invalid", phone: "0655443322" });
  const request = await requestOf("robin@person.test.invalid", "0655443322");
  assert.ok((await eraseUserData({ requestId: request.id, actorId: admin.id, reason: "test", deleteObjectFn: async () => {} })).ok);
  const [left] = (await db.select().from(clientSubmissions)).filter((r) => r.id === asked!.id);
  const raw = left!.rawPayload as Record<string, string>;
  assert.equal(raw.startTime, "17:00");
  assert.doesNotMatch(JSON.stringify(raw), /Robin|55 44 33 22/);
});
