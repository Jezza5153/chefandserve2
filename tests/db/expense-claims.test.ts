/** A cost a chef paid: decided once, paid back once, and a client only sees it when somebody passes it on. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import RequestsPage from "@/app/(admin)/admin/business/chef-requests/page";
import {
  cancelBatchAction,
  createBatchAction,
  markExportedAction,
  settleClaimAction,
} from "@/app/(admin)/admin/business/payroll/actions";
import { GET as downloadCsv } from "@/app/(admin)/admin/business/payroll/[id]/export.csv/route";
import PayrollPage from "@/app/(admin)/admin/business/payroll/page";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefExpenseClaims,
  chefInvoiceItems,
  chefInvoices,
  chefs,
  notifications,
  payrollBatches,
  payrollBatchLines,
} from "@/lib/db/schema";
import { decideExpenseClaim, decideVacationRequest, createVacationRequest } from "@/lib/domain/chef-requests";
import { getDoorTeBelastenDeclaraties, listOpenClaims } from "@/lib/domain/expense-claims";
import { createPayrollBatch, parsePayrollPeriod } from "@/lib/domain/payroll";

import { useDatabase } from "../_support/db";
import { makeJob, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { actionOn, form, read, show } from "./_hours";

useDatabase();

const DAY = 24 * 3_600_000;
let office: { id: string };
beforeEach(async () => {
  office = await signIn({ role: "owner" });
});

/** A chef with a portal who worked last week, and a receipt of € 12,50 that waits for a decision. */
async function receipt(employmentType: "payroll" | "zzp" | "both" = "payroll") {
  const job = await makeJob({
    shift: { startsAt: new Date(Date.now() - 7 * DAY) },
    placement: { status: "completed" },
  });
  const user = await makeUser({ kind: "chef" });
  await db.update(chefs).set({ employmentType, userId: user.id }).where(eq(chefs.id, job.chef.id));
  const [claim] = await db
    .insert(chefExpenseClaims)
    .values({ chefId: job.chef.id, category: "parkeren", amountCents: 1250, description: "Garage" })
    .returning();
  return { ...job, claim: claim!, userId: user.id };
}
const claimOf = async (id: string) => (await db.select().from(chefExpenseClaims).where(eq(chefExpenseClaims.id, id)))[0]!;

const requests = (query: Record<string, string> = {}) => RequestsPage({ searchParams: Promise.resolve(query) });
/** Press a button on the request page: where it leads, or the sentence that comes back. */
async function decide(fields: Record<string, string>, page: unknown = null): Promise<string> {
  try {
    return String(await actionOn(page ?? (await requests()), "decideExpense")(null, form(fields)));
  } catch (e) {
    return redirectOf(Promise.reject(e));
  }
}
const approveClaim = (id: string, shiftId?: string, sellAmountCents: number | null = null) =>
  decideExpenseClaim({ id, decidedBy: office.id, decision: "approved", shiftId, sellAmountCents });

const period = { periodStart: "2026-10-01", periodEnd: "2026-10-31" };
const payroll = async (query: Record<string, string> = {}) =>
  PayrollPage({ searchParams: Promise.resolve({ van: period.periodStart, tot: period.periodEnd, ...query }) });
const make = (claimId: string[] = []) => redirectOf(createBatchAction(form({ ...period, claimId })));
const batches = () => db.select().from(payrollBatches).orderBy(payrollBatches.createdAt);
const linesFor = (claimId: string) =>
  db.select().from(payrollBatchLines).where(eq(payrollBatchLines.expenseClaimId, claimId));
const settle = (claimId: string, more: Record<string, string> = {}) =>
  redirectOf(settleClaimAction(form({ claimId, ...more })));

test("a receipt that is passed on goes to the client of the shift, and once to the chef", async () => {
  const { claim, shift, client, chef, userId } = await receipt();
  const page = show(await requests());
  assert.match(page, new RegExp(`<option value="${shift.id}">[^<]*${client.companyName}`));
  assert.match(page, /name="passOn"/);
  assert.doesNotMatch(page, /name="passOn"[^>]*checked/);
  assert.match(page, /name="sellAmountEur"[^>]*value="12,50"|value="12,50"[^>]*name="sellAmountEur"/);

  const to = await decide({ id: claim.id, decision: "approved", shiftId: shift.id, passOn: "on", sellAmountEur: "15,00" });
  assert.match(to, /ok=approved/);
  assert.match(read(await requests({ ok: "approved" })), /Declaratie goedgekeurd.*Uitbetalen doe je bij Payroll/);
  const [passedOn] = await getDoorTeBelastenDeclaraties(client.id);
  assert.deepEqual([passedOn!.id, passedOn!.sellAmountCents, passedOn!.kostprijsCents], [claim.id, 1500, 1250]);

  const bells = await db.select().from(notifications).where(eq(notifications.userId, userId));
  assert.deepEqual(bells.map((b) => b.title), ["Onkostendeclaratie goedgekeurd"]);
  const audits = await db.select().from(auditLog).where(eq(auditLog.resourceId, claim.id));
  assert.deepEqual(audits.map((a) => [a.action, a.userId]), [["chef_expense_claim.approved", office.id]]);

  // On the payroll page, but nobody ticked it yet.
  const text = read(await payroll());
  assert.match(text, new RegExp(`Goedgekeurde declaraties .*${chef.fullName} · .* · parkeerkosten · € 12,50 · Garage · ${client.companyName} betaalt € 15,00 excl\\. btw`));
  assert.match(show(await payroll()), new RegExp(`<input type="checkbox" name="claimId" value="${claim.id}"/>`));
  assert.match(await make(), /error=no-rows/);
  assert.match(await make([claim.id]), /ok=created/);
  assert.match(await make([claim.id]), /error=no-rows/);
  assert.deepEqual((await linesFor(claim.id)).map((l) => [l.amountCents, l.clientAmountCents]), [[1250, 1500]]);
  const [batch] = await batches();
  assert.deepEqual([batch!.rowCount, batch!.totalChefCostCents, batch!.totalClientRevenueCents], [1, 1250, 1500]);

  const file = await downloadCsv(new Request("https://app.test.invalid"), { params: Promise.resolve({ id: batch!.id }) });
  const [, line] = (await file.text()).trim().split("\r\n");
  assert.match(line!, new RegExp(`${chef.fullName};;${client.companyName};.*;1250;;1500;declaratie;parkeren — Garage;;;$`));
});

test("without a tick at passing on, the client never sees the cost", async () => {
  const { claim, shift, client } = await receipt();
  // The amount stands in the hidden field, and does not count.
  await decide({ id: claim.id, decision: "approved", shiftId: shift.id, sellAmountEur: "12,50" });
  const after = await claimOf(claim.id);
  assert.deepEqual([after.status, after.clientId, after.shiftId, after.sellAmountCents], ["approved", client.id, shift.id, null]);
  assert.deepEqual(await getDoorTeBelastenDeclaraties(client.id), []);
  await make([claim.id]);
  assert.deepEqual((await linesFor(claim.id)).map((l) => [l.amountCents, l.clientAmountCents]), [[1250, 0]]);
});

test("only a shift the chef stood on counts, and passing on needs one and an amount", async () => {
  const { claim, shift, chef, client } = await receipt();
  const elsewhere = await makeJob({ placement: { status: "completed" } });
  const refused = async (fields: Record<string, string>, why: RegExp) => {
    assert.match(await decide({ id: claim.id, decision: "approved", ...fields }), why);
    assert.equal((await claimOf(claim.id)).status, "pending");
  };
  await refused({ shiftId: elsewhere.shift.id }, /deze chef stond niet op die dienst/);
  // Offered, and never on it.
  const offered = await makeShift({ clientId: client.id });
  await makePlacement({ shiftId: offered.id, chefId: chef.id, status: "proposed" });
  await refused({ shiftId: offered.id }, /deze chef stond niet op die dienst/);
  await refused({ passOn: "on", sellAmountEur: "15,00" }, /kies eerst de dienst/);
  await refused({ shiftId: shift.id, passOn: "on", sellAmountEur: "" }, /vul in wat de klant betaalt/);
  await refused({ shiftId: shift.id, passOn: "on", sellAmountEur: "vijftien" }, /Bedrag voor de klant: .*geen bedrag/);
  // The chef filled in a shift of somebody else.
  await db.update(chefExpenseClaims).set({ shiftId: elsewhere.shift.id }).where(eq(chefExpenseClaims.id, claim.id));
  assert.deepEqual(await decideExpenseClaim({ id: claim.id, decidedBy: office.id, decision: "approved" }), {
    ok: false,
    reason: "not-own-shift",
  });
  assert.deepEqual(await db.select().from(notifications), []);
});

test("the office picks from the chef's own shifts of the last sixty days", async () => {
  const { shift, chef, client } = await receipt();
  const other = async (days: number, status: "completed" | "cancelled", shiftStatus: "completed" | "cancelled" = "completed") => {
    const s = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() - days * DAY), status: shiftStatus });
    await makePlacement({ shiftId: s.id, chefId: chef.id, status });
    return s.id;
  };
  const gone = [await other(70, "completed"), await other(-2, "completed"), await other(5, "cancelled"), await other(5, "completed", "cancelled"), (await makeJob({ placement: { status: "completed" } })).shift.id];
  const page = show(await requests());
  assert.ok(page.includes(`<option value="${shift.id}">`));
  for (const id of gone) assert.ok(!page.includes(id), "not a shift this chef worked lately");
});

test("a refusal gives the chef the reason, and one decision is all there is", async () => {
  const { claim, userId, chef } = await receipt();
  assert.match(read(await requests()), /Reden \(de chef leest dit\)/);
  const answers = await Promise.all(
    (["rejected", "approved"] as const).map((decision) =>
      decideExpenseClaim({ id: claim.id, decidedBy: office.id, decision, decisionNote: "Er zit geen bon bij." }),
    ),
  );
  assert.deepEqual(answers.map((a) => a.ok).sort(), [false, true]);
  assert.equal((await db.select().from(notifications).where(eq(notifications.userId, userId))).length, 1);

  const [second] = await db.insert(chefExpenseClaims).values({ chefId: chef.id, category: "ov", amountCents: 900 }).returning();
  const page = await requests();
  assert.match(await decide({ id: second!.id, decision: "rejected", reason: "Er zit geen bon bij." }, page), /ok=rejected/);
  const after = await claimOf(second!.id);
  assert.deepEqual([after.status, after.decisionNote, after.clientId], ["rejected", "Er zit geen bon bij.", null]);
  const bells = await db.select().from(notifications).where(eq(notifications.userId, userId));
  assert.match(bells.find((b) => b.title === "Onkostendeclaratie afgewezen")!.body!, /Reden: Er zit geen bon bij\./);
  assert.match(await decide({ id: second!.id, decision: "approved" }, page), /al beslist/);
});

test("the reason for refused time off reaches the chef too", async () => {
  const { chef, userId } = await receipt();
  const made = await createVacationRequest({ chefId: chef.id, requestedBy: userId, kind: "time_off", startDate: "2099-07-05" });
  await decideVacationRequest({
    id: made.id!, decidedBy: office.id, decision: "rejected", decisionNote: "Dan is het festival.", mayDecidePayout: true,
  });
  const bells = await db.select().from(notifications).where(eq(notifications.userId, userId));
  assert.match(bells.at(-1)!.body!, /Reden: Dan is het festival\./);
});

test("two batches at the same moment pay a claim once, and cancelling a draft frees it", async () => {
  const { claim } = await receipt();
  await approveClaim(claim.id);
  const both = () =>
    createPayrollBatch({
      period: parsePayrollPeriod(period.periodStart, period.periodEnd)!,
      chosenHoursIds: [],
      chosenClaimIds: [claim.id],
      actorUserId: office.id,
    });
  assert.deepEqual((await Promise.all([both(), both()])).map((r) => r.ok).sort(), [false, true]);
  assert.equal((await linesFor(claim.id)).length, 1);
  assert.deepEqual(await listOpenClaims(), []);

  const [batch] = await batches();
  await redirectOf(cancelBatchAction(form({ batchId: batch!.id })));
  assert.deepEqual((await listOpenClaims()).map((c) => c.claimId), [claim.id]);
  assert.match(await make([claim.id]), /ok=created/);
});

test("a claim that was paid by hand goes into no batch, until somebody puts it back", async () => {
  const { claim, chef } = await receipt();
  await approveClaim(claim.id);
  const to = await settle(claim.id);
  assert.match(to, /ok=claim-settled/);
  const after = await claimOf(claim.id);
  assert.ok(after.settledOutsideAt);
  assert.equal(after.settledOutsideBy, office.id);
  assert.match(await make([claim.id]), /error=no-rows/);
  assert.match(await settle(claim.id), /error=claim-not-open/);

  const page = await payroll({ ok: "claim-settled", claim: claim.id });
  assert.match(read(page), new RegExp(`Declaratie van ${chef.fullName}, € 12,50: al betaald buiten het systeem.*Zet terug`));
  assert.match(await settle(claim.id, { undo: "1" }), /ok=claim-back/);
  assert.match(await make([claim.id]), /ok=created/);
  // In a batch it is paid there.
  assert.match(await settle(claim.id), /error=claim-not-open/);
  const actions = await db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.resourceId, claim.id));
  assert.deepEqual(actions.map((a) => a.action).sort(), [
    "chef_expense_claim.approved",
    "chef_expense_claim.settled_outside",
    "chef_expense_claim.settled_outside_undone",
  ]);
});

test("the receipt of a zzp chef is named, and never in the payroll file", async () => {
  const { claim, chef } = await receipt("zzp");
  await approveClaim(claim.id);
  assert.match(read(await payroll()), new RegExp(`${chef.fullName} · .* · zzp-chef: gaat via zijn eigen factuur`));
  assert.doesNotMatch(show(await payroll()), /type="checkbox" name="claimId"/);
  assert.match(await make([claim.id]), /error=no-rows/);
  assert.deepEqual(await linesFor(claim.id), []);
});

test("a claim that is on an invoice of the chef does not go through payroll as well", async () => {
  const { claim, chef } = await receipt("both");
  await approveClaim(claim.id);
  const [invoice] = await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 1250 }).returning();
  await db.insert(chefInvoiceItems).values({ chefInvoiceId: invoice!.id, expenseClaimId: claim.id, amountCents: 1250 });
  assert.deepEqual(await listOpenClaims(), []);
  assert.match(await make([claim.id]), /error=no-rows/);
  assert.match(await settle(claim.id), /error=claim-not-open/);
});

test("a batch with a claim that is no longer approved cannot be closed", async () => {
  const { claim } = await receipt();
  await approveClaim(claim.id);
  await make([claim.id]);
  const [batch] = await batches();
  await db.update(chefExpenseClaims).set({ status: "cancelled" }).where(eq(chefExpenseClaims.id, claim.id));
  assert.match(await redirectOf(markExportedAction(form({ batchId: batch!.id }))), /error=hours-changed/);
  assert.equal((await batches())[0]!.status, "draft");
  assert.match(read(await payroll({ error: "hours-changed" })), /een declaratie die intussen/);
});
