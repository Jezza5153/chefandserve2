/** The assistant counts in Dutch calendar days: what expires, what waits, and what "vandaag" is. */
import "./_ops-settings";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { RAG_SOURCES } from "@/lib/ai/rag/sources";
import { checkAiBudget, getAiUsageSummary, recordAiUsage } from "@/lib/ai/read-model/ai-usage";
import { buildDailyBriefing } from "@/lib/ai/read-model/briefing";
import { chefMyDocuments } from "@/lib/ai/read-model/chef-self";
import { signoffBacklog } from "@/lib/ai/read-model/kpi";
import { chefDocumentsForAi, expiringDocumentsForAi, listPrivacyRequestsForAi } from "@/lib/ai/read-model/oversight";
import { scanRisksForAi } from "@/lib/ai/read-model/risks";
import { findSilentChefs } from "@/lib/ai/read-model/watchdog";
import { db } from "@/lib/db/client";
import { chefDocuments, contactLogs, invoices, privacyRequests } from "@/lib/db/schema";
import { addDaysToKey, amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makeJob, makePlacement, makeShift } from "../_support/factories";
import { actor, ask } from "./_tools";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;

/** Stand still at a Dutch time, without stopping the timers of the database. */
const at = (t: TestContext, day: string, time: string) =>
  t.mock.timers.enable({ apis: ["Date"], now: dutch(day, time) });

/** For what the database counts itself: its clock cannot be stopped. */
const daysAgo = (n: number, time: string) => dutch(addDaysToKey(amsterdamDayKey(new Date()), -n), time);

test("a document counts through its last day, and the days left are days on the calendar", async (t) => {
  at(t, "2027-06-15", "12:00");
  const chef = await makeChef();
  for (const [name, expiresAt] of [
    ["gisteren", dutch("2027-06-14", "23:30")],
    ["vandaag", dutch("2027-06-15", "00:00")],
    ["morgen", dutch("2027-06-16", "23:30")],
    ["dertig", dutch("2027-07-15", "23:30")],
    ["later", dutch("2027-07-16", "00:30")],
  ] as const) {
    await db.insert(chefDocuments).values({ chefId: chef.id, type: "certificate", filename: name, r2Key: name, status: "verified", expiresAt });
  }

  const soon = await expiringDocumentsForAi({ days: 30, limit: 10 });
  assert.deepEqual(soon.map((d) => d.verlopen), [true, false, false, false]);
  for (const [i, text] of [/^verlopen \(.*14 jun/, /\(vandaag\)$/, /\(over 1 dag\)$/, /\(over 30 dagen\)$/].entries()) {
    assert.match(soon[i]!.verloopt, text);
  }

  const own = (await chefDocumentsForAi(chef.id))!;
  const expiry = Object.fromEntries(own.documents.map((d) => [d.filename, d.expiry!.split(" ").slice(0, 2).join(" ")]));
  assert.equal(expiry.gisteren, "verlopen");
  for (const name of ["vandaag", "morgen", "dertig"]) assert.equal(expiry[name], "verloopt binnenkort", name);
  assert.equal(own.expiringOrExpired, 4);
});

test("a chef hears 'binnenkort' through the sixtieth day", async (t) => {
  at(t, "2027-06-15", "12:00");
  const chef = await makeChef();
  for (const [name, expiresAt] of [["wel", dutch("2027-08-14", "23:30")], ["niet", dutch("2027-08-15", "00:30")]] as const) {
    await db.insert(chefDocuments).values({ chefId: chef.id, filename: name, r2Key: name, expiresAt });
  }
  const documents = await chefMyDocuments(chef.id);
  assert.deepEqual(Object.fromEntries(documents.map((d) => [d.filename, d.expiringSoon])), { wel: true, niet: false });
});

test("a privacy request is late after its last day, not during it", async (t) => {
  at(t, "2027-06-15", "12:00");
  for (const dueDate of [dutch("2027-06-15", "09:00"), dutch("2027-06-14", "23:59")]) {
    await db.insert(privacyRequests).values({ type: "access", requesterName: "Aanvrager", dueDate });
  }
  const due = (await listPrivacyRequestsForAi({ limit: 10 })).map((r) => r.due!).sort();
  assert.deepEqual(due.map((d) => d.includes("verlopen")), [true, false]);
});

test("the daily budget starts again at Dutch midnight", async () => {
  const used = { model: "gpt-5.4", promptTokens: 1_000_000, completionTokens: 0 };
  await recordAiUsage({ ...used, now: dutch("2026-12-22", "23:30") });
  assert.ok((await checkAiBudget(dutch("2026-12-22", "23:45"))).spent > 0);
  assert.equal((await checkAiBudget(dutch("2026-12-23", "00:15"))).spent, 0);
  await recordAiUsage({ ...used, now: dutch("2026-12-23", "00:30") });
  assert.ok((await checkAiBudget(dutch("2026-12-23", "09:00"))).spent > 0);
  assert.equal((await getAiUsageSummary({ now: dutch("2026-12-23", "09:00"), windowDays: 1 })).turns, 1);
});

test("days waited are days on the calendar", async (t) => {
  for (const time of ["00:01", "23:58"]) {
    const { client, chef, shift, placement } = await makeJob();
    await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status: "submitted", submittedAt: daysAgo(3, time) });
  }
  assert.deepEqual((await signoffBacklog()).clients.map((c) => c.oldestWaitingDays), [3, 3]);

  const quiet = await makeChef({ createdAt: daysAgo(90, "12:00") });
  await db.insert(contactLogs).values({ targetType: "chef", targetId: quiet.id, channel: "phone", createdAt: daysAgo(35, "23:58") });
  const { text } = await buildDailyBriefing(new Date());
  assert.match(text, /al 35 dagen niet gesproken/);

  at(t, "2027-06-15", "09:00");
  await db.insert(contactLogs).values({ targetType: "chef", targetId: quiet.id, channel: "phone", createdAt: dutch("2027-05-10", "20:00") });
  assert.equal((await findSilentChefs(new Date())).find((c) => c.chefId === quiet.id)!.lastSeenDays, 36);
});

test("an invoice is open since the day it was sent", async (t) => {
  at(t, "2027-06-15", "09:00");
  const client = await makeClient();
  const day = new Date("2027-06-01");
  await db.insert(invoices).values({
    clientId: client.id, number: "2027-0001", status: "sent", billToName: "Hotel",
    periodStart: day, periodEnd: day, issueDate: day, dueDate: day, sentAt: dutch("2027-06-12", "17:00"),
    totalCents: 12_100,
  });
  const { data } = await ask<{ invoices: { daysOpen: number }[] }>("invoicing.open", {}, await actor());
  assert.deepEqual(data.invoices.map((i) => i.daysOpen), [3]);
});

test("the risks of the coming seven days are those of seven whole days", async () => {
  const now = dutch("2099-06-15", "12:00");
  const client = await makeClient();
  await makeShift({ clientId: client.id, startsAt: dutch("2099-06-21", "23:00") });
  await makeShift({ clientId: client.id, startsAt: dutch("2099-06-22", "09:00") });
  const chef = await makeChef();
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "certificate", filename: "x", r2Key: "x", expiresAt: dutch("2099-07-15", "23:30") });
  const planned = await makeShift({ clientId: client.id, status: "filled", startsAt: dutch("2099-07-01", "17:00") });
  await makePlacement({ shiftId: planned.id, chefId: chef.id });

  const { risks } = await scanRisksForAi(now);
  const about = (soort: string) => risks.find((r) => r.soort === soort)?.melding ?? "";
  assert.match(about("onderbezetting"), /^1 dienst/);
  assert.match(about("verlopend document bij ingeroosterde chef"), /^1 ingeroosterde/);
});

test("what the search knows about a shift just after midnight has the Dutch date", () => {
  const source = RAG_SOURCES.find((s) => s.id === "shifts.notes")!;
  assert.match(source.buildText({ role_needed: "sous_chef", starts_at: "2027-07-12T22:30:00Z", notes: "Let op" }), / op 13-7-2027, /);
});
