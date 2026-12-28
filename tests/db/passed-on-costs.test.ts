/** What a client pays for a cost of a chef: said before it is saved, and open to change until it is invoiced. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";
import { createElement } from "react";

import { PassOnAmount } from "@/app/(admin)/admin/business/chef-requests/PassOnAmount";
import RequestsPage from "@/app/(admin)/admin/business/chef-requests/page";
import { generateInvoiceAction } from "@/app/(admin)/admin/business/invoices/actions";
import { db } from "@/lib/db/client";
import { auditLog, chefExpenseClaims, invoiceLines, invoices, userPermissions } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { changePassedOnAmount } from "@/lib/domain/chef-requests";
import { amsterdamDayKey } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeJob, redirectOf, signIn } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actionOn, form, read, show } from "./_hours";
import { whileWaitingFor } from "./_while-waiting";

useDatabase();

const DAY = 24 * 3_600_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
let office: { id: string };
beforeEach(async () => {
  office = await signIn({ role: "owner" });
});

/** A receipt of € 12,50 for parking at a shift, approved yesterday unless it says otherwise. */
async function receipt(v: Partial<typeof chefExpenseClaims.$inferInsert> = {}, shiftDaysAgo = 7) {
  const job = await makeJob({ shift: { startsAt: daysAgo(shiftDaysAgo) }, placement: { status: "completed" } });
  const [claim] = await db
    .insert(chefExpenseClaims)
    .values({
      chefId: job.chef.id, category: "parkeren", amountCents: 1_250, shiftId: job.shift.id, clientId: job.client.id,
      status: "approved", decidedAt: daysAgo(1), ...v,
    })
    .returning();
  return { ...job, claim: claim! };
}
const claimOf = async (id: string) => (await db.select().from(chefExpenseClaims).where(eq(chefExpenseClaims.id, id)))[0]!;
const page = (query: Record<string, string> = {}) => RequestsPage({ searchParams: Promise.resolve(query) });

/** Press a button on the page: where it leads, or the sentence that comes back. */
async function press(name: string, fields: Record<string, string>, shown?: unknown): Promise<string> {
  const action = actionOn(shown ?? (await page()), name);
  let answer: unknown;
  const to = await redirectOf(
    (async () => {
      answer = await action(null, form(fields));
    })(),
  ).catch(() => null);
  return to ?? String(answer);
}
const change = (id: string, sellAmountEur: string, shown?: unknown) => press("changeAmount", { id, sellAmountEur }, shown);
const SAVED = "/admin/business/chef-requests?ok=amount-changed";

/** The cost on a draft invoice, for € 15. */
async function onDraft() {
  const made = await receipt({ sellAmountCents: 1_500 });
  const day = amsterdamDayKey(made.shift.startsAt);
  const to = await redirectOf(generateInvoiceAction(form({ clientId: made.client.id, periodStart: day, periodEnd: day })));
  const [invoice] = await db.select().from(invoices);
  assert.ok(invoice, to);
  return { ...made, invoiceId: invoice.id };
}
const totalOf = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!.subtotalCents;

test("an amount above the cost is said beside the field, before anything is saved", () => {
  const field = (cents: number | null) => read(createElement(PassOnAmount, { costCents: 1_250, cents }));
  assert.match(field(1_500), /dat is € 2,50 meer dan de € 12,50 die de chef declareert/);
  for (const cents of [1_250, 900, null]) assert.equal(field(cents), "");
});

test("what a client pays can change after the approval, and can go away or come after all", async () => {
  const { claim, chef, client } = await receipt({ sellAmountCents: 1_500 });
  assert.match(read(await page()), new RegExp(`${chef.fullName} · parkeerkosten · € 12,50 ${client.companyName} betaalt € 15,00 excl\\. btw`));
  assert.equal(await change(claim.id, "12,50"), SAVED);
  assert.match(read(await page({ ok: "amount-changed" })), /Bedrag voor de klant opgeslagen.* betaalt € 12,50 excl\. btw/);
  assert.equal(await change(claim.id, ""), SAVED);
  assert.equal((await claimOf(claim.id)).sellAmountCents, null);
  assert.match(read(await page()), new RegExp(`${client.companyName} betaalt niets`));
  assert.equal(await change(claim.id, "20"), SAVED);

  const after = await claimOf(claim.id);
  assert.deepEqual([after.sellAmountCents, after.amountCents, after.status], [2_000, 1_250, "approved"]);
  const log = await db.select().from(auditLog).where(eq(auditLog.action, "chef_expense_claim.sell_amount_changed")).orderBy(auditLog.createdAt);
  assert.deepEqual(log.map((l) => [l.userId, l.before, l.after]), [
    [office.id, { sellAmountCents: 1_500 }, { sellAmountCents: 1_250 }],
    [office.id, { sellAmountCents: 1_250 }, { sellAmountCents: null }],
    [office.id, { sellAmountCents: null }, { sellAmountCents: 2_000 }],
  ]);
});

test("what is no amount is refused with a sentence", async () => {
  const { claim } = await receipt({ sellAmountCents: 1_500 });
  assert.match(await change(claim.id, "vijftien"), /Bedrag voor de klant: .*geen bedrag/);
  assert.match(await change(claim.id, "-1"), /onder nul/);
  assert.match(await change(claim.id, "0"), /bedrag boven nul/);
  assert.equal((await claimOf(claim.id)).sellAmountCents, 1_500);
});

test("on a draft invoice the line and the total change along, and an issued invoice stays as it is", async () => {
  const { claim, invoiceId } = await onDraft();
  const before = await totalOf(invoiceId);
  const lineId = (await claimOf(claim.id)).invoiceLineId;
  assert.ok(lineId);
  assert.ok(show(await page()).includes(`href="/admin/business/invoices/${invoiceId}"`));
  const open = await page();

  assert.equal(await change(claim.id, "10"), SAVED);
  assert.equal(await totalOf(invoiceId), before - 500);
  assert.equal((await db.select().from(invoiceLines).where(eq(invoiceLines.id, lineId)))[0]!.amountCents, 1_000);

  await db.update(invoices).set({ issuedAt: new Date() }).where(eq(invoices.id, invoiceId));
  assert.match(await change(claim.id, "9", open), /staan al op een factuur die vaststaat/);
  assert.equal((await claimOf(claim.id)).sellAmountCents, 1_000);
  assert.equal(await totalOf(invoiceId), before - 500);
  assert.doesNotMatch(read(await page()), /wat de klant betaalt/);

  await db.update(invoices).set({ issuedAt: null }).where(eq(invoices.id, invoiceId));
  assert.equal(await change(claim.id, "", open), SAVED);
  assert.deepEqual(await db.select().from(invoiceLines).where(eq(invoiceLines.id, lineId)), []);
  assert.equal(await totalOf(invoiceId), before - 1_500);
  assert.deepEqual([(await claimOf(claim.id)).invoiceLineId, (await claimOf(claim.id)).sellAmountCents], [null, null]);
});

test("a cost that lands on an invoice while somebody changes the amount keeps the amount on that invoice", async () => {
  const { invoiceId } = await onDraft();
  const late = await receipt({ sellAmountCents: 1_500 });
  const landed = async (tx: TxConn) => {
    const [line] = await tx
      .insert(invoiceLines)
      .values({ invoiceId, kind: "expense", description: "Parkeren", amountCents: 1_500 })
      .returning();
    await tx.update(chefExpenseClaims).set({ invoiceLineId: line!.id }).where(eq(chefExpenseClaims.id, late.claim.id));
  };
  const open = await page();
  assert.match(
    await whileWaitingFor("chef_expense_claims", landed, () => change(late.claim.id, "10", open)),
    /deze declaratie is intussen veranderd/,
  );
  assert.equal((await claimOf(late.claim.id)).sellAmountCents, 1_500);
});

test("only an approved cost of a client has an amount to change", async () => {
  const waiting = await receipt({ status: "pending", decidedAt: null });
  const nobody = await receipt({ clientId: null });
  const old = await receipt({ decidedAt: daysAgo(90) });
  const oldPassedOn = await receipt({ decidedAt: daysAgo(90), sellAmountCents: 1_500 });
  const reasonOf = async (claimId: string) => {
    const res = await changePassedOnAmount({ claimId, sellAmountCents: 100, actorUserId: office.id });
    return res.ok ? "saved" : res.reason;
  };
  const text = read(await page()).split("wat de klant betaalt")[1]!;
  assert.ok(text.includes(oldPassedOn.chef.fullName));
  for (const { chef } of [waiting, nobody, old]) assert.ok(!text.includes(chef.fullName), chef.fullName);
  assert.deepEqual([await reasonOf(waiting.claim.id), await reasonOf(nobody.claim.id)], ["not-approved", "no-client"]);
  assert.equal(await reasonOf(crypto.randomUUID()), "not-approved");
});

test("changing the amount is for who decides about money, and not while viewing as somebody else", async () => {
  const { claim } = await receipt({ sellAmountCents: 1_500 });
  const open = await page();
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", office.id);
  await assert.rejects(actionOn(open, "changeAmount")(null, form({ id: claim.id, sellAmountEur: "1" })), /IMPERSONATION_DESTRUCTIVE_BLOCKED/);
  cookieJar.clear();
  await db.insert(userPermissions).values({ userId: office.id, resource: "payroll", action: "write", effect: "revoke" });
  assert.equal(await change(claim.id, "1", open), "/admin/business");
  const shown = await page();
  assert.match(read(shown), /betaalt € 15,00/);
  assert.doesNotMatch(show(shown), /name="sellAmountEur"/);
  assert.equal((await claimOf(claim.id)).sellAmountCents, 1_500);
});

test("a cost keeps the shift the chef chose, however long ago that was", async () => {
  const waits = { status: "pending", decidedAt: null, clientId: null } as const;
  const { claim, shift, client } = await receipt(waits, 75);
  assert.match(show(await page()), new RegExp(`<option value="${shift.id}" selected="">[^<]*${client.companyName}`));
  assert.equal(await press("decideExpense", { id: claim.id, decision: "approved", shiftId: shift.id }), "/admin/business/chef-requests?ok=approved");
  const after = await claimOf(claim.id);
  assert.deepEqual([after.shiftId, after.clientId], [shift.id, client.id]);

  // A shift the chef never stood on is no choice.
  const elsewhere = await receipt({ ...waits, amountCents: 900 }, 80);
  await receipt({ ...waits, shiftId: elsewhere.shift.id }, 75);
  assert.equal(show(await page()).split(`value="${elsewhere.shift.id}"`).length - 1, 1, "only for the chef who stood there");
});
