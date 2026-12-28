/**
 * What still has to be billed: the list the office bills from and the weekly mail count the same rows,
 * also after credit invoices. What was taken back for good stays away, and the hours page says so.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { and, eq } from "drizzle-orm";

import type { CorrectionAnswer } from "@/app/(admin)/admin/business/hours/[id]/HoursOpsForms";
import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import { db } from "@/lib/db/client";
import { clients, invoiceLines, shiftHourSurcharges, shiftHours } from "@/lib/db/schema";
import { voidHours } from "@/lib/domain/hours-admin";
import { correctApprovedHours, currentHours } from "@/lib/domain/hours-corrections";
import { createCreditInvoice } from "@/lib/domain/invoice-credit";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { generateInvoiceForPeriod, getUnbilledByClient } from "@/lib/domain/invoicing";
import { dutchInputValue } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";

import { useDatabase } from "../_support/db";
import { signIn } from "../_support/factories";
import { fillCompany } from "./_company";
import { actionOn, form, makeWorkedJob, read } from "./_hours";
import { weeklyMail } from "./_weekly-mail";

useDatabase();

let office: { id: string };
beforeEach(async () => {
  office = await signIn({ role: "owner" });
  await fillCompany();
});

const EVENING = 3_600;
type Work = Awaited<ReturnType<typeof makeWorkedJob>>;

/** A finished job of 360 euro on 12 October. `surcharges`: what each adds for the client, all with one name. */
async function work(surcharges: number[] = [], hours: Partial<typeof shiftHours.$inferInsert> = {}): Promise<Work> {
  const job = await makeWorkedJob(hours);
  await db
    .update(clients)
    .set({ address: "Kade 2", city: "Teststad", billingEmail: "facturen@test.invalid" })
    .where(eq(clients.id, job.client.id));
  for (const [i, clientAmountCents] of surcharges.entries()) {
    await db.insert(shiftHourSurcharges).values({
      shiftHoursId: job.hours.id, ruleCode: `evening-${i}`, label: "Avondtoeslag", minutes: 120, chefPctBps: 4000, clientPctBps: 4000,
      baseClientRateCents: 4500, baseChefRateCents: 2800, chefAmountCents: 2_240, clientAmountCents,
    });
  }
  return job;
}

const billed = ({ client }: Work) =>
  generateInvoiceForPeriod({
    clientId: client.id, periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31"), actorUserId: office.id,
  });
async function billAndIssue(job: Work) {
  const made = await billed(job);
  assert.ok(made.ok && "invoiceId" in made, JSON.stringify(made));
  assert.ok((await issueInvoice({ invoiceId: made.invoiceId, actorUserId: office.id })).ok);
  return made.invoiceId;
}
const linesOf = (invoiceId: string) => db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));

async function credit(invoiceId: string, args: { billAgain: boolean; lineIds?: string[]; onlyDraft?: boolean }) {
  const { onlyDraft, ...rest } = args;
  const made = await createCreditInvoice({ invoiceId, reason: "Afgesproken", actorUserId: office.id, ...rest });
  assert.ok(made.ok, JSON.stringify(made));
  if (!onlyDraft) assert.ok((await issueInvoice({ invoiceId: made.invoiceId, actorUserId: office.id })).ok);
}
/** One surcharge of this amount and name is taken back for good, and after that all the rest comes free again. */
async function surchargeForGoodThenFree(invoiceId: string, cents = EVENING, name = "Avondtoeslag") {
  const surcharge = (await linesOf(invoiceId)).find((line) => line.amountCents === cents && line.description.startsWith(name))!;
  await credit(invoiceId, { billAgain: false, lineIds: [surcharge.id] });
  await credit(invoiceId, { billAgain: true });
}

/** Half an hour less: 22,50 euro less for the client. */
async function halfHourLess({ hours }: Work) {
  const now = (await currentHours(hours.id))!;
  const saved = await correctApprovedHours({
    ...now, hoursId: hours.id, endedAt: new Date(now.endedAt.getTime() - 1_800_000),
    reason: "Eerder klaar", basedOn: now.lastCorrectionId, actorUserId: office.id,
  });
  assert.ok(saved.ok, JSON.stringify(saved));
}

const listed = async () => (await getUnbilledByClient()).reduce((sum, client) => sum + client.totalCents, 0);
const inMail = async () => {
  const [, amount] = /Te factureren: €(-?[\d.]+,\d\d) /.exec(await weeklyMail())!;
  return Number(amount!.replace(/[.,]/g, ""));
};

test("the weekly mail and the list have the same amount after billing, crediting and correcting", async () => {
  // Taken back for good, and corrected after that: the client owes nothing for it, so nothing changes.
  const forGood = await work([EVENING]);
  await credit(await billAndIssue(forGood), { billAgain: false });
  await halfHourLess(forGood);
  assert.deepEqual([await listed(), await inMail()], [0, 0]);

  // Billed, and corrected after that.
  const onInvoice = await work();
  await billAndIssue(onInvoice);
  await halfHourLess(onInvoice);
  // The credit invoice is only a draft: until it is issued it takes nothing back.
  const draftOnly = await work();
  await credit(await billAndIssue(draftOnly), { billAgain: false, onlyDraft: true });
  await halfHourLess(draftOnly);
  assert.deepEqual([await listed(), await inMail()], [-4_500, -4_500]);

  // Free again after a credit invoice, with the correction.
  const free = await work();
  await credit(await billAndIssue(free), { billAgain: true });
  await halfHourLess(free);
  // One of two surcharges was taken back for good before the hours came free.
  await surchargeForGoodThenFree(await billAndIssue(await work([EVENING, EVENING, 900])));
  // Never billed. 2:10 at 33,75 comes to half a cent, and so does 1:30 at 45,01: both go up.
  await work([1_000], { workedMinutes: 130, clientRateCents: 3_375 });
  await work([1], { workedMinutes: 90, clientRateCents: 4_501 });
  // The chef has the money already, the client still has no invoice.
  await work([], { status: "exported" });
  await work([], { status: "client_signed" });

  const cents = -4_500 + (36_000 - 2_250) + (36_000 + EVENING + 900) + (7_313 + 1_000) + (6_752 + 1) + 36_000;
  assert.deepEqual([await listed(), await inMail()], [cents, cents]);
});

test("a surcharge that was credited for good does not come back when its hours are billed again", async () => {
  const job = await work([EVENING, EVENING, 900]);
  const first = await billAndIssue(job);
  await surchargeForGoodThenFree(first);
  const second = await billAndIssue(job);
  assert.notEqual(second, first);
  const amounts = async (id: string) => (await linesOf(id)).map((line) => [line.kind, line.amountCents]).sort();
  assert.deepEqual(await amounts(second), [["hours", 36_000], ["surcharge", 3_600], ["surcharge", 900]]);
  assert.deepEqual([await listed(), await inMail()], [0, 0]);

  // And once more, another one: neither the first nor this one.
  await surchargeForGoodThenFree(second, 900);
  assert.deepEqual(await amounts(await billAndIssue(job)), [["hours", 36_000], ["surcharge", 3_600]]);

  // Two names that begin alike, with the same amount: the one that stays away is the one that was taken back.
  const alike = await work([EVENING, EVENING]);
  await db
    .update(shiftHourSurcharges)
    .set({ label: "Avondtoeslag laat" })
    .where(and(eq(shiftHourSurcharges.shiftHoursId, alike.hours.id), eq(shiftHourSurcharges.ruleCode, "evening-1")));
  await surchargeForGoodThenFree(await billAndIssue(alike), EVENING, "Avondtoeslag laat");
  const names = (await linesOf(await billAndIssue(alike))).filter((line) => line.kind === "surcharge").map((line) => line.description);
  assert.equal(names.length, 1);
  assert.match(names[0]!, /^Avondtoeslag 40% /);

  // Everything free at once, the surcharges too: then they do come back.
  const other = await work([EVENING]);
  await credit(await billAndIssue(other), { billAgain: true });
  assert.deepEqual(await amounts(await billAndIssue(other)), [["hours", 36_000], ["surcharge", 3_600]]);
});

test("the office reads that a correction of hours that were credited for good comes on no invoice", async () => {
  const job = await work();
  const detail = () => HoursDetailPage({ params: Promise.resolve({ id: job.hours.id }), searchParams: Promise.resolve({}) });
  const preview = async () => {
    const { startedAt } = job.hours;
    const answer = (await actionOn(await detail(), "correctHours")(
      null,
      form({
        hoursId: job.hours.id, basedOn: "", startedAt: dutchInputValue(startedAt), endedAt: "2026-10-12T17:30",
        breakMinutes: "0", chefRateEur: "28,00", clientRateEur: "45,00", reason: "Eerder klaar", step: "preview",
      }),
    )) as CorrectionAnswer;
    assert.equal(answer!.error, null);
    return answer!.preview!.notes.join(" ");
  };
  const difference = `Verschil voor de klant: ${formatEuro(-2_250)}.`;
  assert.ok((await preview()).includes(`${difference} Dat komt op de eerstvolgende factuur.`));

  const invoiceId = await billAndIssue(job);
  assert.ok((await preview()).includes(`${difference} Dat komt op de eerstvolgende factuur.`));
  assert.match(read(await detail()), /en die staat vast\. Klopt er iets niet: corrigeer de uren of maak een creditfactuur/);
  await credit(invoiceId, { billAgain: false });
  assert.ok((await preview()).includes(`${difference} Dat komt niet op een factuur: deze uren zijn definitief gecrediteerd`));

  await halfHourLess(job);
  const page = read(await detail());
  assert.match(page, /Verschil voor de klant .*22,50 ?: komt niet op een factuur, want deze uren zijn definitief gecrediteerd\./);
  assert.match(page, /Deze uren zijn definitief gecrediteerd: de klant betaalt ze niet\. Voor de chef kun je ze nog corrigeren\./);
  assert.deepEqual(await voidHours({ hoursId: job.hours.id, actorUserId: office.id, reason: "No-show" }), { ok: false, reason: "on-invoice" });
  const again = await billed(job);
  assert.equal(again.ok && again.status, "exists");
});
