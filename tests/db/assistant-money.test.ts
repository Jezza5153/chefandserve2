/** Invoices through the assistant: made and sent on one card, with the amounts of the invoice itself. */
import "./_invoice-store";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { whenTicked } from "@/lib/ai/runtime/card-words";
import { db } from "@/lib/db/client";
import { clients, invoices, shiftHours } from "@/lib/db/schema";
import { addInvoiceLine } from "@/lib/domain/invoice-lines";
import { previewInvoices } from "@/lib/domain/invoice-preview";
import { generateInvoiceForPeriod } from "@/lib/domain/invoicing";
import { getDutchPeriod } from "@/lib/dutch-time";

import { calls, says, type Step } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeHours, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { assistantOn, decide, send, undo } from "./_assistant";
import { fillCompany } from "./_company";
import { makeWorkedJob } from "./_hours";
import { makeSentInvoice } from "./_sent-invoice";

useDatabase();

const office = (t: TestContext, script: Step[]) => assistantOn(t, script, { AI_ACTS: "money" });
type Reply = Awaited<ReturnType<typeof send>>;
const said = ({ messages }: Reply) => JSON.stringify(messages);
const plain = (text: string) => text.replaceAll("\u00a0", " ");
const buttonOf = ({ messages }: Reply) => messages!.findLast((m) => m.undo)!.undo!.id;

/** One question, and the card or the refusal that comes of it. */
async function askFor(t: TestContext, name: string, input: object) {
  const claude = office(t, [calls(name.replace(".", "__"), input), says("Klaar.")]);
  const reply = await send({ text: "Doe dit met de facturen" });
  return { action: reply.actions?.[0], refused: () => JSON.stringify(claude.requests[1]!.body.messages.at(-1)) };
}

const OCTOBER = { from: "2026-10-01", to: "2026-10-31" };
const period = getDutchPeriod(OCTOBER.from, OCTOBER.to);
/** Approved hours on 12 October 2026, for which the client pays 360 euro without btw. */
async function billable(address: { address: string | null; city: string | null } = { address: "Kade 1", city: "Teststad" }) {
  const job = await makeWorkedJob({ status: "admin_approved" });
  await db.update(clients).set(address).where(eq(clients.id, job.client.id));
  return job;
}
const invoicesOf = (clientId: string) => db.select().from(invoices).where(eq(invoices.clientId, clientId));
const generate = async (clientId: string) =>
  generateInvoiceForPeriod({ clientId, periodStart: new Date(OCTOBER.from), periodEnd: new Date(OCTOBER.to), actorUserId: (await makeUser()).id });

/** One more day of work for the same client. */
async function oneMore({ client, chef }: Awaited<ReturnType<typeof billable>>, more: Partial<typeof shiftHours.$inferInsert> = {}) {
  const startsAt = new Date("2026-10-20T08:00:00Z");
  const shift = await makeShift({ clientId: client.id, startsAt, status: "completed" });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
  return makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, startedAt: startsAt, ...more });
}

test("the preview is what the invoice becomes, also on a concept that is open", async () => {
  await fillCompany();
  const [fresh, open, billed, none] = [await billable(), await billable(), await billable({ address: null, city: null }), await billable()];
  const draft = await generate(open.client.id);
  assert.ok(draft.ok && draft.status === "created");
  // An amount of which the VAT is rounded, so that added up apart it would be a cent off.
  await addInvoiceLine({ invoiceId: draft.invoiceId, kind: "fee", description: "Reiskosten", amountCents: 331, userId: (await makeUser()).id });
  await oneMore(open, { workedMinutes: 451, clientRateCents: 4_517 });
  await generate(billed.client.id);
  await db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.id, none.hours.id));

  const ids = [fresh, open, billed, none].map((job) => job.client.id);
  const [one, two, three, four] = await previewInvoices({ clientIds: ids, period });
  assert.deepEqual([one!.outcome, one!.hoursCount, one!.subtotalCents, one!.totalCents, one!.missing], ["created", 1, 36_000, 43_560, []]);
  assert.deepEqual([two!.outcome, three!.outcome, three!.totalCents, four!.outcome], ["extended", "exists", 0, "empty"]);
  assert.deepEqual((await previewInvoices({ clientIds: null, period })).map((p) => p.clientId), [fresh.client.id, open.client.id]);
  assert.equal((await invoicesOf(fresh.client.id)).length, 0, "looking makes nothing");

  const [before] = await invoicesOf(open.client.id);
  const [made, added] = [await generate(fresh.client.id), await generate(open.client.id)];
  assert.ok(made.ok && made.status === "created" && added.ok && added.status === "extended");
  assert.equal(made.totalCents, one!.totalCents);
  assert.equal(added.totalCents - before!.totalCents, two!.totalCents);
});

test("the invoices of a month: one card, the amounts of the database, and all concepts go back at once", async (t) => {
  await signIn({ role: "owner" });
  await fillCompany();
  const [good, noAddress, later] = [await billable(), await billable({ address: null, city: null }), await billable()];
  const { action } = await askFor(t, "invoices.prepare", OCTOBER);
  const { card } = action!;
  assert.deepEqual([card.title, card.risk, card.recipients], ["Conceptfacturen maken", "financial", []]);
  assert.match(card.warning!, /Niemand krijgt hiervan bericht/);
  assert.equal(card.lines[0]!.value, "1 oktober 2026 tot en met 31 oktober 2026");
  const lines = card.items!.map((item) => plain(item.label));
  assert.ok(lines.includes(`${good.client.companyName}: 1 urenregel, € 435,60 incl. btw`), lines.join("\n"));
  assert.ok(lines.includes(`${noAddress.client.companyName}: 1 urenregel, € 435,60 incl. btw, mist nog om te versturen: Adres en stad`));
  assert.match(plain(whenTicked(action!, []).sure!.question), /Aantal: 3 van 3 · Samen: € 1\.306,80/);

  const at = card.items!.findIndex((item) => item.label.startsWith(later.client.companyName));
  const done = await decide(action!.id, "approve", undefined, [at]);
  assert.match(said(done), /2 van 3 gedaan/);
  assert.equal((await invoicesOf(later.client.id)).length, 0);
  const made = [...(await invoicesOf(good.client.id)), ...(await invoicesOf(noAddress.client.id))];
  assert.deepEqual(made.map((i) => [i.status, i.totalCents, i.issuedAt]), [["draft", 43_560, null], ["draft", 43_560, null]]);
  assert.equal(mails.length, 0);

  // Somebody works on one of them: that one stays.
  await addInvoiceLine({ invoiceId: made[1]!.id, kind: "fee", description: "Reiskosten", amountCents: 1_000, userId: (await makeUser()).id });
  await undo(buttonOf(done));
  assert.deepEqual([(await invoicesOf(good.client.id))[0]!.status, (await invoicesOf(noAddress.client.id))[0]!.status], ["void", "draft"]);
  assert.equal((await previewInvoices({ clientIds: [good.client.id], period }))[0]!.outcome, "created", "its hours wait for an invoice again");
});

test("a period without work, or one that is none, gets no card", async (t) => {
  await signIn({ role: "owner" });
  await billable();
  const refused = async (input: object) => (await askFor(t, "invoices.prepare", input)).refused();
  assert.match(await refused({ from: "2026-09-01", to: "2026-09-30" }), /niets te factureren/);
  assert.match(await refused({ from: "2026-10-31", to: "2026-10-01" }), /eerste dag ligt na de laatste/);
  assert.match(await refused({ from: "2026-02-30", to: "2026-10-01" }), /geen bestaande datum/);
});

/** Concepts for so many clients. */
async function concepts(n: number) {
  await fillCompany();
  const jobs = await Promise.all(Array.from({ length: n }, () => billable()));
  const ids: string[] = [];
  for (const job of jobs) {
    const made = await generate(job.client.id);
    assert.ok(made.ok && made.status === "created");
    ids.push(made.invoiceId);
  }
  return { jobs, ids };
}
const rowOf = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;

test("concepts go to the client in one go; one that nobody can receive stays, and says why", async (t) => {
  await signIn({ role: "owner" });
  const { jobs, ids } = await concepts(3);
  await db.update(clients).set({ email: null, billingEmail: null }).where(eq(clients.id, jobs[1]!.client.id));
  const gone = await makeSentInvoice();
  const { action } = await askFor(t, "invoices.send", { invoiceIds: [...ids, gone.id] });
  const { card } = action!;
  assert.equal(plain(card.items![0]!.label), `Concept voor ${jobs[0]!.client.companyName}, € 435,60 incl. btw`);
  assert.deepEqual(card.items!.map((i) => i.leftOut), [undefined, "de klant heeft geen e-mailadres voor facturen", undefined, "ging al weg op 31 oktober 2026. Nog een keer versturen gaat één voor één"]);
  assert.match(card.warning!, /krijgt nu zijn nummer/);
  assert.deepEqual(card.recipients.length, 2);

  const done = await decide(action!.id, "approve");
  assert.match(said(done), /2 van 4 gedaan/);
  assert.deepEqual(mails.map((m) => m.to).flat().sort(), [jobs[0]!.client.email, jobs[2]!.client.email].sort());
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await rowOf(id)).status)), ["sent", "draft", "sent"]);
});

test("a mail that does not get through stops the rest, and says that the invoice is final", async (t) => {
  await signIn({ role: "owner" });
  const { ids } = await concepts(2);
  const { action } = await askFor(t, "invoices.send", { invoiceIds: ids });
  mailService.refuse = "quota";
  t.after(() => (mailService.refuse = undefined));
  const done = await decide(action!.id, "approve");
  const first = await rowOf(ids[0]!);
  assert.match(said(done), new RegExp(`Niet zeker: .*factuur ${first.number} staat nu vast, maar de mail kwam niet aan.*Niet geprobeerd: Concept`));
  assert.ok(first.issuedAt);
  assert.equal((await rowOf(ids[1]!)).issuedAt, null, "the next one did not get a number for nothing");
});

test("an invoice that somebody changes while the card is open is not sent", async (t) => {
  await signIn({ role: "owner" });
  const { ids } = await concepts(1);
  const { action } = await askFor(t, "invoices.send", { invoiceIds: ids });
  await addInvoiceLine({ invoiceId: ids[0]!, kind: "fee", description: "Reiskosten", amountCents: 1_000, userId: (await makeUser()).id });
  assert.match(said(await decide(action!.id, "approve")), /intussen veranderd/);
  assert.equal(mails.length, 0);
});

test("one invoice the client already has can go once more, and the card says so", async (t) => {
  await signIn({ role: "owner" });
  const { id } = await makeSentInvoice();
  const { action } = await askFor(t, "invoices.send", { invoiceIds: [id] });
  assert.match(action!.card.warning!, /kreeg deze factuur al op 31 oktober 2026/);
  await decide(action!.id, "approve");
  assert.equal(mails.length, 1);
});
