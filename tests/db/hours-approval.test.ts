/** One way to approve hours, whichever button is pressed; and hours that are billed or paid stay. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";
import { createElement } from "react";

import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import { ApprovalResult } from "@/app/(admin)/admin/business/hours/ApproveHoursForm";
import HoursQueuePage from "@/app/(admin)/admin/business/hours/page";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefs,
  invoiceLines,
  invoices,
  notifications,
  payrollBatches,
  payrollBatchLines,
  shiftHours,
  shiftHourSurcharges,
  surchargeRules,
} from "@/lib/db/schema";
import { approveHoursBulk, approveHoursRow, type BulkApproval } from "@/lib/domain/hours";
import { voidHours } from "@/lib/domain/hours-admin";
import { addDaysToKey, amsterdamDayKey, dutchInputValue } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { login, mails, mailService, revalidated, transaction } from "../_support/preload";
import { actionOn, form, makeWorkedJob, read, show, textOf } from "./_hours";

useDatabase();

const detail = (id: string, query: { error?: string; ok?: string } = {}) =>
  HoursDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
const queue = (query: { filter?: string; ok?: string } = {}) =>
  HoursQueuePage({ searchParams: Promise.resolve(query) });

const statusOf = async (id: string) =>
  (await db.select({ s: shiftHours.status }).from(shiftHours).where(eq(shiftHours.id, id)))[0]!.s;

/** Press a button on the detail page and see the page it leads to. */
async function pressOnDetail(id: string, action: string, fields: Record<string, string> = {}) {
  const press = actionOn(await detail(id), action);
  const typed = form({ hoursId: id, ...fields });
  // An action behind a form that can answer gets that answer first.
  const to = new URL(await redirectOf(press.length > 1 ? press(null, typed) : press(typed)), "https://app.test.invalid");
  const query = Object.fromEntries(to.searchParams);
  return { to: to.pathname, text: read(to.pathname.endsWith(id) ? await detail(id, query) : await queue(query)) };
}

/** Send in the queue's form: ticked rows as `hoursId`, one row's own button as `only`. */
async function pressInQueue(fields: { hoursId?: string[]; only?: string }) {
  const approve = actionOn(await queue(), "bulkApprove");
  return (await approve(null, form(fields))) as BulkApproval;
}

const signed = (over: Parameters<typeof makeWorkedJob>[0] = {}) =>
  makeWorkedJob({ status: "client_signed", clientSignedAt: new Date(), ...over });

/* ---------- the detail page ---------- */

for (const missing of [{ chefRateCents: 0 }, { clientRateCents: 0 }]) {
  test(`the detail page refuses hours without ${Object.keys(missing)[0]}, and says what to do`, async () => {
    await signIn({ role: "owner" });
    const job = await signed(missing);
    const after = await pressOnDetail(job.hours.id, "approve");
    assert.match(after.text, /Er ontbreekt een tarief.*Uren corrigeren/);
    assert.equal(await statusOf(job.hours.id), "client_signed");
    assert.equal(mails.length, 0);
  });
}

test("approving by hand, without the client's signature, refuses a missing rate too", async () => {
  await signIn({ role: "owner" });
  const job = await makeWorkedJob({ status: "submitted", clientRateCents: 0 });
  const finalize = async (hoursId: string, reason: string) => actionOn(await detail(hoursId), "finalizeHours")(null, form({ hoursId, reason }));
  assert.match(String(await finalize(job.hours.id, "Manager belde")), /Er ontbreekt een tarief/);
  assert.equal(await statusOf(job.hours.id), "submitted");

  // And it needs a reason, which stays with the hours.
  const good = await makeWorkedJob({ status: "submitted" });
  assert.match(String(await finalize(good.hours.id, " ja ")), /minstens 5 tekens/);
  assert.equal(await statusOf(good.hours.id), "submitted");
  assert.match(await redirectOf(finalize(good.hours.id, "Manager belde")), /ok=approved/);
  assert.equal((await rowOf(good.hours.id)).unsignedReason, "Manager belde");
  assert.match(read(await detail(good.hours.id)), /Goedgekeurd zonder handtekening van de klant\. Reden: Manager belde/);
  const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "shift_hours.admin_approved"));
  assert.equal((log!.after as { unsignedReason: string }).unsignedReason, "Manager belde");
});

test("a client who signed in the meantime needs no reason, so none is kept", async () => {
  const owner = await signIn({ role: "owner" });
  const job = await signed();
  assert.deepEqual(await approveHoursRow({ hoursId: job.hours.id, approverUserId: owner.id, unsignedReason: "Manager belde" }), { ok: true });
  assert.equal((await rowOf(job.hours.id)).unsignedReason, null);
});

test("a rate that is cleared at the last moment still stops the approval", async (t) => {
  await signIn({ role: "owner" });
  const job = await signed();
  const { run } = transaction;
  t.after(() => void (transaction.run = run));
  transaction.run = async (fn) => {
    await db.update(shiftHours).set({ clientRateCents: 0 }).where(eq(shiftHours.id, job.hours.id));
    return run(fn);
  };
  assert.equal((await pressInQueue({ only: job.hours.id })).approved, 0);
  assert.equal(await statusOf(job.hours.id), "client_signed");
  assert.equal(mails.length, 0);
});

/** What an approval leaves behind, to compare the ways to get there. */
async function outcome(job: Awaited<ReturnType<typeof makeWorkedJob>>, clientUserId: string) {
  const surcharges = await db
    .select()
    .from(shiftHourSurcharges)
    .where(eq(shiftHourSurcharges.shiftHoursId, job.hours.id));
  const bells = await db.select().from(notifications).where(eq(notifications.userId, clientUserId));
  const audits = await db.select().from(auditLog).where(eq(auditLog.resourceId, job.hours.id));
  const own = (s: string) => s.replaceAll(job.chef.fullName, "CHEF").replaceAll(job.client.companyName, "HOTEL");
  return {
    status: await statusOf(job.hours.id),
    surcharges: surcharges.map((s) => [s.ruleCode, s.minutes, s.clientAmountCents, s.chefAmountCents]),
    bells: bells.map((b) => own(b.title)),
    audits: audits.map((a) => a.action),
    mails: mails.map((m) => [
      m.to.includes(job.chef.email!) ? "chef" : "client",
      own(m.subject),
      own(textOf(m.html)),
    ]),
  };
}

test("the detail page, the row button and bulk approval all do the same", async () => {
  await signIn({ role: "owner" });
  const office = login.session;
  const outcomes = [];
  for (const way of ["detail", "row", "bulk"]) {
    mails.length = 0;
    await db.delete(shiftHourSurcharges);
    await db.delete(surchargeRules);
    await db.insert(surchargeRules).values({
      code: "maandag",
      label: "Maandag",
      kind: "weekday",
      weekdays: [1],
      clientPctBps: 5000,
      chefPctBps: 2500,
      enabled: true,
    });
    const job = await signed();
    const clientUser = await job.asClient();
    login.session = office;
    if (way === "detail") {
      assert.match((await pressOnDetail(job.hours.id, "approve")).text, /Uren goedgekeurd/);
    } else {
      const result = await pressInQueue(way === "row" ? { only: job.hours.id } : { hoursId: [job.hours.id] });
      assert.deepEqual(result, { approved: 1, skipped: [] });
    }
    outcomes.push(await outcome(job, clientUser.id));
  }
  const [first, ...others] = outcomes;
  assert.equal(first!.status, "admin_approved");
  assert.deepEqual(first!.surcharges, [["maandag", 480, 18000, 5600]]);
  assert.deepEqual(first!.bells, ["Geef feedback over CHEF"]);
  assert.deepEqual(
    first!.mails.map(([to, subject]) => [to, subject]),
    [
      ["chef", "Uren goedgekeurd — wordt uitbetaald"],
      ["client", "Uren afgerond voor maandag 12 oktober"],
      ["client", "Geef feedback over CHEF"],
    ],
  );
  assert.match(first!.mails[0]![2]!, /maandag 12 oktober.*€224,00/);
  assert.match(first!.mails[1]![2]!, /maandag 12 oktober.*Bedrag excl\. btw €360,00/);
  assert.doesNotMatch(first!.mails[1]![2]!, /224,00/);
  for (const other of others) assert.deepEqual(other, first);
});

test("the approval tells each chef how they get paid", async () => {
  const office = await signIn({ role: "owner" });
  const heard = async (employmentType: "zzp" | "both" | "payroll" | null) => {
    const job = await signed();
    const chefUser = await job.asChef();
    await db.update(chefs).set({ employmentType }).where(eq(chefs.id, job.chef.id));
    mails.length = 0;
    await approveHoursBulk({ hoursIds: [job.hours.id], approverUserId: office.id });
    const mail = mails.find((m) => m.to[0] === job.chef.email)!;
    const [bell] = await db.select().from(notifications).where(eq(notifications.userId, chefUser.id));
    assert.ok(textOf(mail.html).includes(bell!.body!), "bell and mail say the same");
    return [mail.subject, bell!.body, bell!.actionUrl] as const;
  };
  const [subject, next, link] = await heard("zzp");
  assert.match(`${subject} ${next}`, /stuur je factuur.*Stuur ons je factuur/);
  assert.doesNotMatch(`${subject} ${next}`, /loonrun|uitbetaald/);
  assert.equal(link, "/chef/facturen");
  assert.match((await heard("both"))[1]!, /zzp'er\? Stuur dan je factuur.*loonrun/);
  for (const type of ["payroll", null] as const) assert.match((await heard(type))[1]!, /loonrun/);
});

test("hours sent back from the detail page: both sides hear the reason and the day", async () => {
  await signIn({ role: "owner" });
  const job = await signed();
  const after = await pressOnDetail(job.hours.id, "reject", { adminNotes: "Pauze ontbreekt" });
  assert.match(after.text, /Uren teruggezet/);
  assert.equal(await statusOf(job.hours.id), "admin_rejected");
  assert.deepEqual(mails.map((m) => m.to[0]).sort(), [job.chef.email, job.client.email].sort());
  for (const mail of mails) assert.match(textOf(mail.html), /maandag 12 oktober.*Pauze ontbreekt/);

  const short = await signed();
  assert.match((await pressOnDetail(short.hours.id, "reject", { adminNotes: "nee" })).text, /minimaal 5 tekens/);
});

/** Save the fields of the detail page, with `more` changed. */
async function edit(job: Awaited<ReturnType<typeof signed>>, more: Record<string, string>) {
  const { hours } = job;
  return pressOnDetail(hours.id, "editHours", {
    startedAt: dutchInputValue(hours.startedAt), endedAt: dutchInputValue(hours.endedAt), breakMinutes: String(hours.breakMinutes), reason: "Afgesproken", ...more,
  });
}
const rowOf = async (id: string) => (await db.select().from(shiftHours).where(eq(shiftHours.id, id)))[0]!;

test("the client signs again when the office changes signed hours", async () => {
  const owner = await signIn({ role: "owner" });
  const job = await signed({ clientSignedBy: owner.id });
  const after = await edit(job, { endedAt: "2026-10-12T17:30" });
  assert.match(after.text, /De klant moet opnieuw tekenen en krijgt daar bericht van/);
  const row = await rowOf(job.hours.id);
  assert.deepEqual([row.status, row.clientSignedAt, row.clientSignedBy, row.workedMinutes], ["submitted", null, null, 450]);
  assert.deepEqual(mails.map((m) => [m.to[0], m.subject.split(" — ")[0]]), [[job.client.email, "Uren te ondertekenen"]]);
  // The signature that was there is kept where it can be looked up.
  const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "shift_hours.admin_edited"));
  const before = audit!.before as { status: string; clientSignedBy: string; workedMinutes: number };
  assert.deepEqual([before.status, before.clientSignedBy, before.workedMinutes], ["client_signed", owner.id, 480]);
});

test("the signature stays when the client agreed, and the log says who and when", async () => {
  await signIn({ role: "owner" });
  const job = await signed();
  const page = await detail(job.hours.id);
  const half = await actionOn(page, "editHours")(
    null,
    form({ hoursId: job.hours.id, startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T17:30", reason: "Afgesproken", signed: "agreed", agreedBy: "", agreedOn: "" }),
  );
  assert.match(String(half), /Wie is akkoord: vul dit veld in\. Op welke dag: vul dit veld in\./);
  for (const agreedOn of [addDaysToKey(amsterdamDayKey(new Date()), 1), "2026-02-30"]) {
    const answer = await actionOn(page, "editHours")(
      null,
      form({ hoursId: job.hours.id, startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T17:30", reason: "Afgesproken", signed: "agreed", agreedBy: "Bedrijfsleider", agreedOn }),
    );
    assert.match(String(answer), /Op welke dag: kies vandaag of een dag die geweest is\./, agreedOn);
  }
  await edit(job, { endedAt: "2026-10-12T17:30", signed: "agreed", agreedBy: "Bedrijfsleider", agreedOn: "2026-10-13" });
  const row = await rowOf(job.hours.id);
  assert.deepEqual([row.status, row.workedMinutes], ["client_signed", 450]);
  assert.ok(row.clientSignedAt);
  assert.equal(mails.length, 0);
  const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "shift_hours.admin_edited"));
  assert.deepEqual((audit!.after as { clientAgreed: object }).clientAgreed, { who: "Bedrijfsleider", when: "2026-10-13" });
});

test("a rate that was missing, or another rate for the chef, needs no new signature", async () => {
  await signIn({ role: "owner" });
  const noRate = await signed({ clientRateCents: 0 });
  assert.match((await edit(noRate, { clientRateEur: "45,00" })).text, /Uren bijgewerkt/);
  const chefRate = await signed();
  await edit(chefRate, { chefRateEur: "29,00", clientRateEur: "45,00" });
  assert.deepEqual([await statusOf(noRate.hours.id), await statusOf(chefRate.hours.id)], ["client_signed", "client_signed"]);
  const clientRate = await signed();
  await edit(clientRate, { clientRateEur: "46,00" });
  assert.equal(await statusOf(clientRate.hours.id), "submitted");
});

test("the office reads the surcharge before and after the approval, and that a failed approval did nothing", async () => {
  await signIn({ role: "owner" });
  await db.insert(surchargeRules).values({
    code: "eve", label: "Avondtoeslag", kind: "time_window", startMinuteOfDay: 17 * 60, endMinuteOfDay: 23 * 60,
    clientPctBps: 5000, chefPctBps: 5000, enabled: true,
  });
  const job = await signed();
  assert.match(read(await detail(job.hours.id)), /Chef kost € 224,00 .*Bij het goedkeuren komt er met de regels van nu toeslag bij: voor de chef € 14,00, voor de klant € 22,50 \(Avondtoeslag, 60 min\)/);

  await db.execute(sql`alter table shift_hour_surcharges add constraint no_store check (minutes < 0)`);
  try {
    assert.match((await pressOnDetail(job.hours.id, "approve")).text, /Goedkeuren is niet gelukt.*Er is niets goedgekeurd/);
  } finally {
    await db.execute(sql`alter table shift_hour_surcharges drop constraint no_store`);
  }
  assert.equal(await statusOf(job.hours.id), "client_signed");

  await pressOnDetail(job.hours.id, "approve");
  assert.match(read(await detail(job.hours.id)), /Chef kost € 238,00 Klant omzet € 382,50 .*Hierin zit toeslag: voor de chef € 14,00, voor de klant € 22,50 \(Avondtoeslag, 60 min\)/);
  assert.match(read(await queue({ filter: "afgerond" })), /8 uur € 238,00 € 144,50/);
});

/* ---------- the queue ---------- */

test("bulk approval does the good rows and names the others with the reason", async () => {
  await signIn({ role: "owner" });
  const good = [await signed(), await signed()];
  const gone = await signed();
  const noRate = await signed({ clientRateCents: 0 });
  const long = await signed({ endedAt: new Date("2026-10-12T17:00:00Z"), workedMinutes: 540 });
  // The same number of hours as planned, but an hour later, and a break of an hour and a quarter.
  const late = await signed({ startedAt: new Date("2026-10-12T09:00:00Z"), endedAt: new Date("2026-10-12T17:00:00Z") });
  const pause = await signed({ breakMinutes: 75, workedMinutes: 405 });
  // Half an hour at both ends and an hour of break is close enough.
  good.push(
    await signed({
      startedAt: new Date("2026-10-12T08:30:00Z"), endedAt: new Date("2026-10-12T15:30:00Z"), breakMinutes: 60, workedMinutes: 360,
    }),
  );
  const chefNote = await signed({ chefNotes: "Was later klaar" });
  const clientNote = await signed({ clientNotes: "Klopt dit?" });
  const page = await queue();
  assert.match(read(page), /einde 60 min later dan gepland/);
  assert.match(read(page), /begin 60 min later dan gepland, einde 60 min later dan gepland/);
  assert.match(read(page), /pauze van 75 min/);
  // Somebody else is faster with one of them.
  await db.update(shiftHours).set({ status: "admin_rejected" }).where(eq(shiftHours.id, gone.hours.id));

  const jobs = [...good, gone, noRate, long, late, pause, chefNote, clientNote];
  const result = (await actionOn(page, "bulkApprove")(
    null,
    form({ hoursId: jobs.map((j) => j.hours.id) }),
  )) as BulkApproval;

  assert.equal(result.approved, 3);
  for (const job of good) assert.equal(await statusOf(job.hours.id), "admin_approved");
  for (const job of [noRate, long, late, pause, chefNote, clientNote]) {
    assert.equal(await statusOf(job.hours.id), "client_signed");
  }
  assert.equal(await statusOf(gone.hours.id), "admin_rejected");
  assert.ok(revalidated.includes("/admin/business/hours"));

  const text = read(createElement(ApprovalResult, { result }));
  assert.match(text, /3 uurbriefjes goedgekeurd/);
  assert.match(text, /7 uurbriefjes overgeslagen/);
  const says = (job: typeof gone, why: string) =>
    assert.ok(
      text.includes(`${job.chef.fullName} · ${job.client.companyName} · maandag 12 oktober: ${why}`),
      `${why} in: ${text}`,
    );
  says(gone, "De status is intussen veranderd");
  says(noRate, "Er ontbreekt een tarief");
  const deviates = "Het begin of het einde ligt meer dan 30 minuten naast de planning, of de pauze is langer dan een uur";
  for (const job of [long, late, pause]) says(job, deviates);
  says(chefNote, "De chef heeft er een opmerking bij gezet");
  says(clientNote, "De klant heeft er een opmerking bij gezet");
});

test("two people approving the same row: one approval, one set of mails", async () => {
  await signIn({ role: "owner" });
  const job = await signed();
  const approve = actionOn(await queue(), "bulkApprove");
  const results = (await Promise.all(
    [1, 2].map(() => approve(null, form({ hoursId: job.hours.id }))),
  )) as BulkApproval[];
  assert.deepEqual(results.map((r) => r.approved).sort(), [0, 1]);
  assert.match(results.find((r) => !r.approved)!.skipped[0]!.why, /intussen veranderd/);
  assert.equal(mails.length, 3);
  const audits = await db.select().from(auditLog).where(eq(auditLog.resourceId, job.hours.id));
  assert.equal(audits.length, 1);
});

test("a row that breaks is reported, and the rest is still tried", async () => {
  const jobs = [await signed(), await signed()];
  const result = await approveHoursBulk({ hoursIds: jobs.map((j) => j.hours.id), approverUserId: "nobody" });
  assert.equal(result.approved, 0);
  assert.deepEqual(result.skipped.map((s) => s.hoursId).sort(), jobs.map((j) => j.hours.id).sort());
  for (const s of result.skipped) assert.match(s.why, /Er ging iets mis/);
});

test("pressing approve with nothing ticked says so", async () => {
  await signIn({ role: "owner" });
  await signed();
  const result = await pressInQueue({});
  assert.match(read(createElement(ApprovalResult, { result })), /niets goedgekeurd.*Vink eerst/);
});

test("a row's own button leaves the ticked rows alone", async () => {
  await signIn({ role: "owner" });
  const [pressed, ticked] = [await signed(), await signed()];
  await pressInQueue({ only: pressed.hours.id, hoursId: [ticked.hours.id] });
  assert.equal(await statusOf(pressed.hours.id), "admin_approved");
  assert.equal(await statusOf(ticked.hours.id), "client_signed");
});

test("approval goes through when the mail service refuses", async () => {
  await signIn({ role: "owner" });
  const job = await signed();
  mailService.refuse = "limit";
  assert.equal((await pressInQueue({ hoursId: [job.hours.id] })).approved, 1);
  assert.equal(await statusOf(job.hours.id), "admin_approved");
});

test("the queue has one form, buttons that work and a link on every row", async () => {
  await signIn({ role: "owner" });
  const [good, noRate] = [await signed(), await signed({ chefRateCents: 0 })];
  const html = show(await queue());
  assert.equal(html.match(/<form/g)?.length, 1, "a form inside a form does not work in a browser");
  assert.match(html, new RegExp(`<input(?=[^>]*name="hoursId")(?=[^>]*value="${good.hours.id}")`));
  assert.match(html, new RegExp(`<button(?=[^>]*name="only")(?=[^>]*value="${good.hours.id}")`));
  assert.doesNotMatch(html, /<button[^>]*disabled=""/);
  for (const job of [good, noRate]) assert.ok(html.includes(`href="/admin/business/hours/${job.hours.id}"`));
  assert.ok(!html.includes(`value="${noRate.hours.id}"`), "no quick approval without a rate");
  assert.match(textOf(html), /Tarief ontbreekt/);
});

/* ---------- who may do it ---------- */

test("someone who may only look sees the hours but no way to approve them", async () => {
  await signIn({ role: "viewer", grants: ["hours.read"] });
  const job = await signed();
  const html = show(await queue());
  assert.ok(html.includes(job.chef.fullName));
  assert.doesNotMatch(html, /<button|type="checkbox"|name="only"/);
  assert.ok(!html.includes(`/admin/business/hours/${job.hours.id}`));
});

test("someone who may only look cannot approve, one by one or in bulk", async () => {
  await signIn({ role: "super_admin", grants: [] });
  const job = await signed();
  const approve = actionOn(await queue(), "bulkApprove");
  await signIn({ role: "viewer", grants: ["hours.read"] });
  for (const field of ["hoursId", "only"]) {
    await redirectOf(approve(null, form({ [field]: job.hours.id })));
    assert.equal(await statusOf(job.hours.id), "client_signed");
  }
  assert.equal(mails.length, 0);
});

/* ---------- voiding ---------- */

async function billed(hoursId: string, clientId: string, status: "draft" | "issued" | "sent" | "paid" | "void") {
  const day = new Date("2026-10-31T00:00:00Z");
  const now = status === "issued" ? { status: "draft" as const, issuedAt: day } : { status };
  const [invoice] = await db
    .insert(invoices)
    .values({ number: "2026-0042", clientId, ...now, billToName: "Hotel", periodStart: day, periodEnd: day, issueDate: day, dueDate: day })
    .returning();
  await db
    .insert(invoiceLines)
    .values({ invoiceId: invoice!.id, shiftHoursId: hoursId, description: "Uren", amountCents: 36000 });
}

async function inPayroll(hoursId: string, status: "draft" | "exported" | "void") {
  const day = new Date("2026-10-31T00:00:00Z");
  const [batch] = await db.insert(payrollBatches).values({ periodStart: day, periodEnd: day, status }).returning();
  await db
    .insert(payrollBatchLines)
    .values({ batchId: batch!.id, shiftHoursId: hoursId, amountCents: 22400, clientAmountCents: 36000 });
}

/** The void button is gone, and an old screen that still has it is refused as well. */
async function refusesToVoid(job: Awaited<ReturnType<typeof makeWorkedJob>>, block: () => Promise<void>, why: RegExp) {
  const oldScreen = actionOn(await detail(job.hours.id), "voidHours");
  await block();
  const page = await detail(job.hours.id);
  assert.match(read(page), why);
  assert.throws(() => actionOn(page, "voidHours"));

  const answer = String(await oldScreen(null, form({ hoursId: job.hours.id, reason: "No-show" })));
  assert.match(answer, /^De uren zijn niet vervallen\. /);
  assert.match(answer, why);
  assert.equal(await statusOf(job.hours.id), "admin_approved");
}

test("hours on a draft invoice stay until the draft is cancelled", async () => {
  await signIn({ role: "owner" });
  const job = await makeWorkedJob();
  await refusesToVoid(job, () => billed(job.hours.id, job.client.id, "draft"), /op een conceptfactuur\. Annuleer eerst dat concept/);
  const [invoice] = await db.select().from(invoices);
  assert.ok(show(await detail(job.hours.id)).includes(`href="/admin/business/invoices/${invoice!.id}"`));
});

for (const status of ["issued", "sent", "paid"] as const) {
  test(`hours on an invoice that is ${status} stay, with the way out`, async () => {
    await signIn({ role: "owner" });
    const job = await makeWorkedJob();
    await refusesToVoid(
      job,
      () => billed(job.hours.id, job.client.id, status),
      /op factuur 2026-0042 en die staat vast\. .*corrigeer de uren of maak een creditfactuur/,
    );
  });
}

test("hours in a payroll batch stay, with the way out while the batch can be cancelled", async () => {
  await signIn({ role: "owner" });
  const [draft, exported] = [await makeWorkedJob(), await makeWorkedJob()];
  await refusesToVoid(draft, () => inPayroll(draft.hours.id, "draft"), /Annuleer eerst die batch bij Payroll/);
  await refusesToVoid(exported, () => inPayroll(exported.hours.id, "exported"), /al is geëxporteerd.*niet meer laten vervallen/);
});

test("approved hours that are nowhere, or only on something cancelled, can be voided, once", async () => {
  const owner = await signIn({ role: "owner" });
  const [free, cancelled] = [await makeWorkedJob(), await makeWorkedJob()];
  await billed(cancelled.hours.id, cancelled.client.id, "void");
  await inPayroll(cancelled.hours.id, "void");
  // Another client's invoice does not hold these hours.
  const other = await makeWorkedJob();
  await db.update(invoices).set({ number: "2026-0041" });
  await billed(other.hours.id, other.client.id, "sent");

  for (const job of [free, cancelled]) {
    const press = async (reason: string) => actionOn(await detail(job.hours.id), "voidHours")(null, form({ hoursId: job.hours.id, reason }));
    assert.equal(await press("ja"), "Geef een reden van minimaal 3 tekens waarom de uren vervallen.");
    assert.equal(await statusOf(job.hours.id), "admin_approved");
    assert.equal(await redirectOf(press("No-show")), "/admin/business/hours?ok=voided");
    assert.equal(await statusOf(job.hours.id), "void");
  }
  assert.match(read(await queue({ ok: "voided" })), /Uren vervallen/);
  const again = await voidHours({ hoursId: free.hours.id, actorUserId: owner.id, reason: "Nog een keer" });
  assert.deepEqual(again, { ok: false, reason: "stale-or-exported" });
});

/* ---------- correcting ---------- */

test("a rate is typed with a comma, and a mistake is named and saves nothing", async () => {
  await signIn({ role: "owner" });
  const job = await makeWorkedJob({ status: "submitted", chefRateCents: 2800, clientRateCents: 4500 });
  const save = async (fields: Record<string, string>) =>
    actionOn(await detail(job.hours.id), "editHours")(
      null,
      form({
        hoursId: job.hours.id, startedAt: "2026-10-12T10:00", endedAt: "2026-10-12T18:00",
        breakMinutes: "30", chefRateEur: "28,00", clientRateEur: "45,00", reason: "Tarief", ...fields,
      }),
    );
  const now = async () => {
    const [row] = await db.select().from(shiftHours).where(eq(shiftHours.id, job.hours.id));
    return [row!.chefRateCents, row!.clientRateCents, row!.workedMinutes];
  };

  const before = await now();
  assert.match(String(await save({ reason: "", chefRateEur: "29,00" })), /Reden: vul dit veld in/);
  assert.match(String(await save({ reason: "ja", chefRateEur: "29,00" })), /reden van minimaal 3 tekens/);
  const answer = String(await save({ breakMinutes: "half uur", chefRateEur: "28.5.0", clientRateEur: "0" }));
  for (const field of ["Pauze (minuten): ", "Cheftarief per uur: ", "Klanttarief per uur: "]) assert.ok(answer.includes(field), answer);
  assert.deepEqual(await now(), before);

  assert.match(await redirectOf(save({ chefRateEur: "28,75", clientRateEur: "42.50" })), /\?ok=edited$/);
  assert.deepEqual(await now(), [2875, 4250, 450]);
  // Left empty: the rate stays.
  assert.match(await redirectOf(save({ chefRateEur: "", clientRateEur: "1.042,50", breakMinutes: "" })), /\?ok=edited$/);
  assert.deepEqual(await now(), [2875, 104_250, 480]);
});
