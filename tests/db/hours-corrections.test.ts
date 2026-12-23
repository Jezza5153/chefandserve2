/** Correcting approved hours: the approved row stays, and only the difference is still to be settled. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { asc, eq } from "drizzle-orm";

import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import type { CorrectionAnswer } from "@/app/(admin)/admin/business/hours/[id]/HoursOpsForms";
import HoursQueuePage from "@/app/(admin)/admin/business/hours/page";
import {
  cancelBatchAction,
  createBatchAction,
  markExportedAction,
} from "@/app/(admin)/admin/business/payroll/actions";
import { GET as downloadCsv } from "@/app/(admin)/admin/business/payroll/[id]/export.csv/route";
import PayrollPage from "@/app/(admin)/admin/business/payroll/page";
import { hoursDetailForAi } from "@/lib/ai/read-model/hours";
import { db } from "@/lib/db/client";
import {
  auditLog,
  chefInvoiceItems,
  chefInvoices,
  chefs,
  clients,
  emailMessages,
  notifications,
  payrollBatches,
  payrollBatchLines,
  shiftHourCorrections,
  shiftHours,
  shiftHourSurcharges,
  surchargeRules,
} from "@/lib/db/schema";
import { approveHoursRow } from "@/lib/domain/hours";
import { voidHours } from "@/lib/domain/hours-admin";
import { correctApprovedHours, currentHours, type HoursChange } from "@/lib/domain/hours-corrections";
import { getPayrollPreview } from "@/lib/domain/payroll";
import { dutchInputValue, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeHours, makeJob, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { actionOn, form, read, show, textOf } from "./_hours";

useDatabase();

let office: { id: string; name: string | null };
beforeEach(async () => {
  office = await signIn({ role: "owner" });
});

const at = (day: string, time: string) => parseDutchDateTime(day, time)!;
type Row = typeof shiftHours.$inferSelect;

/** Approved hours in October: 10:00 to 18:00 for € 28 and € 45, so € 224 for the chef and € 360 for the client. */
async function approved(employmentType: "payroll" | "zzp" | "both" = "payroll", day = "2026-10-12", v: Partial<Row> = {}, chefId?: string) {
  const startsAt = at(day, "10:00");
  const job = await makeJob({ shift: { startsAt }, placement: { status: "completed" } });
  await db.update(chefs).set({ employmentType }).where(eq(chefs.id, chefId ?? job.chef.id));
  const hours = await makeHours({
    placementId: job.placement.id, shiftId: job.shift.id, chefId: chefId ?? job.chef.id, clientId: job.client.id, startedAt: startsAt, ...v,
  });
  return { ...job, hours };
}
const rowOf = async (id: string) => (await db.select().from(shiftHours).where(eq(shiftHours.id, id)))[0]!;
const correctionsOf = (id: string) =>
  db
    .select()
    .from(shiftHourCorrections)
    .where(eq(shiftHourCorrections.originalShiftHoursId, id))
    .orderBy(asc(shiftHourCorrections.createdAt));

/** Correct from how the hours stand now, as somebody does who just opened the page. */
async function correct(hoursId: string, change: Partial<HoursChange>) {
  const now = (await currentHours(hoursId))!;
  return correctApprovedHours({
    hoursId,
    startedAt: now.startedAt,
    endedAt: now.endedAt,
    breakMinutes: now.breakMinutes,
    chefRateCents: now.chefRateCents,
    clientRateCents: now.clientRateCents,
    ...change,
    reason: "Eerder klaar",
    basedOn: now.lastCorrectionId,
    actorUserId: office.id,
  });
}
const until = (time: string, day = "2026-10-12") => ({ endedAt: at(day, time) });

const period = { periodStart: "2026-10-01", periodEnd: "2026-10-31" };
const payrollPage = (query: Record<string, string> = {}) =>
  PayrollPage({ searchParams: Promise.resolve({ van: period.periodStart, tot: period.periodEnd, ...query }) });
const make = (fields: Record<string, string | string[]> = {}) => redirectOf(createBatchAction(form({ ...period, ...fields })));
const batches = () => db.select().from(payrollBatches).orderBy(payrollBatches.createdAt);
const amountsIn = async (batchId: string) =>
  (await db.select().from(payrollBatchLines).where(eq(payrollBatchLines.batchId, batchId)))
    .map((l) => [l.correctionId ? "correction" : "hours", l.amountCents, l.clientAmountCents])
    .sort((a, b) => Number(b[1]) - Number(a[1]));
async function csvOf(batchId: string) {
  const answer = await downloadCsv(new Request("https://app.test.invalid"), { params: Promise.resolve({ id: batchId }) });
  const [header, ...rows] = (await answer.text()).replace("\uFEFF", "").trim().split("\r\n").map((line) => line.split(";"));
  return rows.map((cells) => Object.fromEntries(header!.map((name, i) => [name, cells[i]!])));
}

const detail = (id: string, query: Record<string, string> = {}) =>
  HoursDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
/** What the form on the page sends for these hours, before somebody changes a field. */
const typed = (h: Row, more: Record<string, string> = {}) =>
  form({
    hoursId: h.id, basedOn: "", startedAt: dutchInputValue(h.startedAt), endedAt: dutchInputValue(h.endedAt),
    breakMinutes: String(h.breakMinutes), chefRateEur: "28,00", clientRateEur: "45,00", reason: "Eerder klaar", step: "preview", ...more,
  });

test("the approved row stays as it is; the correction holds the new hours, the difference, who and why", async () => {
  const { hours } = await approved();
  const before = await rowOf(hours.id);
  const done = await correct(hours.id, until("17:30"));
  assert.ok(done.ok);
  assert.deepEqual(await rowOf(hours.id), before);

  const [row, ...more] = await correctionsOf(hours.id);
  assert.equal(more.length, 0);
  assert.deepEqual(
    [row!.correctionType, row!.deltaWorkedMinutes, row!.deltaChefAmountCents, row!.deltaClientAmountCents, row!.newWorkedMinutes],
    ["time_change", -30, -1400, -2250, 450],
  );
  assert.deepEqual([row!.createdBy, row!.reason, row!.status], [office.id, "Eerder klaar", "approved"]);
  const now = (await currentHours(hours.id))!;
  assert.deepEqual([now.chefCents, now.clientCents, now.lastCorrectionId], [21_000, 33_750, row!.id]);

  const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "shift_hours.corrected"));
  assert.equal(audit!.userId, office.id);
  assert.equal((audit!.before as { workedMinutes: number }).workedMinutes, 480);
  assert.equal((audit!.after as { workedMinutes: number }).workedMinutes, 450);
});

test("the surcharge of a night shift is worked out again: only the difference is settled", async () => {
  await db.insert(surchargeRules).values({
    code: "night", label: "Nachttoeslag", kind: "time_window", startMinuteOfDay: 0, endMinuteOfDay: 360,
    clientPctBps: 5000, chefPctBps: 5000, enabled: true,
  });
  const times = { startsAt: at("2026-07-28", "18:00"), endsAt: at("2026-07-29", "02:00") };
  const job = await makeJob({ shift: times, placement: { status: "completed" } });
  const hours = await makeHours({
    placementId: job.placement.id, shiftId: job.shift.id, chefId: job.chef.id, clientId: job.client.id, status: "client_signed",
    startedAt: times.startsAt, endedAt: times.endsAt, breakMinutes: 30, workedMinutes: 450,
  });
  assert.ok((await approveHoursRow({ hoursId: hours.id, approverUserId: office.id })).ok);
  mails.length = 0;

  const done = await correct(hours.id, until("01:00", "2026-07-29"));
  assert.ok(done.ok);
  assert.deepEqual(
    [done.preview.after.clientCents, done.preview.clientDeltaCents, done.preview.after.chefCents, done.preview.chefDeltaCents],
    [31_350, -6_638, 19_507, -4_130],
  );
  assert.equal(done.preview.rulesChanged, false);
  // What was stored with the approval stays as well.
  const [stored] = await db.select().from(shiftHourSurcharges);
  assert.deepEqual([stored!.minutes, stored!.chefAmountCents], [113, 2637]);

  // Somebody changes the rule: the next correction says so.
  await db.update(surchargeRules).set({ chefPctBps: 10_000 });
  const again = await correct(hours.id, until("01:30", "2026-07-29"));
  assert.ok(again.ok);
  assert.equal(again.preview.rulesChanged, true);
  // Another rate: the surcharge is half of that rate, over 84 minutes of the night.
  const rate = await correct(hours.id, { clientRateCents: 6000 });
  assert.ok(rate.ok);
  assert.deepEqual([rate.preview.before.clientSurchargeCents, rate.preview.after.clientSurchargeCents], [3150, 4200]);
  assert.equal(rate.preview.chefDeltaCents, 0);

  const page = read(await detail(hours.id));
  assert.match(page, /Correcties na goedkeuring .*18:00 – 01:00, 30 min pauze.*18:00 – 01:30/);
  assert.match(page, /Hierin zit toeslag: voor de chef .* Bij de correctie is de toeslag opnieuw uitgerekend/);
});

test("the office sees what a correction does before it is recorded, and nobody else hears of it", async () => {
  const { hours, chef } = await approved();
  const page = await detail(hours.id);
  assert.match(read(page), /Goedgekeurde uren corrigeren/);
  const press = (more: Record<string, string>, on: unknown = page) => actionOn(on, "correctHours")(null, typed(hours, more));

  const seen = (await press({ endedAt: "2026-10-12T17:30" })) as CorrectionAnswer;
  assert.equal(seen!.error, null);
  assert.deepEqual([seen!.preview!.chefDeltaCents, seen!.preview!.clientDeltaCents], [-1400, -2250]);
  assert.deepEqual(seen!.preview!.rows[0], { label: "Tijd", was: "10:00 – 18:00", becomes: "10:00 – 17:30" });
  assert.match(seen!.preview!.notes.join(" "), /Verschil voor de chef: .*14,00.* Verschil voor de klant: .*22,50/);
  assert.deepEqual(await correctionsOf(hours.id), []);

  const shown = { seenChef: "-1400", seenClient: "-2250", step: "save" };
  // Another end time than the one on the screen: look again first.
  const other = (await press({ ...shown, endedAt: "2026-10-12T17:00" })) as CorrectionAnswer;
  assert.match(other!.error!, /Kijk nog een keer/);
  assert.equal(other!.preview!.chefDeltaCents, -2800);
  assert.match(((await press({ ...shown, endedAt: "2026-10-12T17:30", reason: " " })) as CorrectionAnswer)!.error!, /Schrijf een reden/);
  assert.deepEqual(await correctionsOf(hours.id), []);

  const to = await redirectOf(press({ ...shown, endedAt: "2026-10-12T17:30" }));
  assert.match(to, /ok=corrected/);
  const after = await detail(hours.id, { ok: "corrected" });
  const text = read(after);
  assert.match(text, /Correctie vastgelegd\. Chef en klant krijgen hier geen bericht van\. Vertel het zelf\./);
  assert.match(text, new RegExp(`Correcties na goedkeuring .*${office.name} · Eerder klaar .*Verschil voor de chef .*nog niet in een payroll-batch`));
  assert.match(text, /Ingevuld 10:00 – 18:00 .*Chef kost € 210,00 Klant omzet € 337,50/);
  assert.deepEqual([mails.length, (await db.select().from(notifications)).length], [0, 0]);
  await assert.rejects(redirectOf(press({ endedAt: "2026-10-12T17:00" })), /Expected a redirect/);
  assert.match(((await press({ endedAt: "2026-10-12T17:00" })) as CorrectionAnswer)!.error!, /Iemand anders heeft deze uren intussen gecorrigeerd/);

  const list = read(await HoursQueuePage({ searchParams: Promise.resolve({ filter: "afgerond" }) }));
  assert.match(list, new RegExp(`${chef.fullName} .*7 uur 30 min gecorrigeerd € 210,00 € 127,50`));
  const told = (await hoursDetailForAi(hours.id))!;
  assert.deepEqual([told.omzet, told.loonkosten], ["€337,50", "€210,00"]);
  assert.match(told.gecorrigeerd!, /gecorrigeerd/);
});

test("a second correction starts from the first, and two at once give one", async () => {
  const { hours } = await approved();
  await correct(hours.id, until("17:30"));
  const answers = await Promise.all([correct(hours.id, until("17:00")), correct(hours.id, until("16:00"))]);
  assert.deepEqual(answers.map((a) => a.ok).sort(), [false, true]);
  assert.equal((answers.find((a) => !a.ok) as { reason: string }).reason, "changed-meanwhile");

  const rows = await correctionsOf(hours.id);
  assert.equal(rows.length, 2);
  const now = (await currentHours(hours.id))!;
  assert.equal(22_400 + rows[0]!.deltaChefAmountCents! + rows[1]!.deltaChefAmountCents!, now.chefCents);
  assert.equal(36_000 + rows[0]!.deltaClientAmountCents! + rows[1]!.deltaClientAmountCents!, now.clientCents);
});

test("a correction has to change something that can be", async () => {
  const { hours } = await approved();
  const reason = async (change: Partial<HoursChange>) => ((await correct(hours.id, change)) as { reason?: string }).reason;
  assert.equal(await reason({}), "nothing-changed");
  assert.equal(await reason(until("09:00")), "end-before-start");
  assert.equal(await reason({ breakMinutes: 480 }), "nothing-left");
  assert.equal(await reason({ chefRateCents: 0 }), "no-rate");
  for (const status of ["draft", "submitted", "client_signed", "void"] as const) {
    const open = await approved("payroll", "2026-10-13", { status });
    assert.equal(((await correct(open.hours.id, { breakMinutes: 15 })) as { reason?: string }).reason, "not-approved");
    assert.doesNotMatch(read(await detail(open.hours.id)), /Goedgekeurde uren corrigeren/);
  }
  assert.deepEqual(await db.select().from(shiftHourCorrections), []);

  // Nobody worked, and later it turns out somebody did.
  assert.ok((await correct(hours.id, { notWorked: true })).ok);
  assert.deepEqual([(await currentHours(hours.id))!.chefCents, (await currentHours(hours.id))!.clientCents], [0, 0]);
  assert.match(read(await detail(hours.id)), /Er is niet gewerkt\./);
  assert.ok((await correct(hours.id, {})).ok);
  assert.equal((await currentHours(hours.id))!.chefCents, 22_400);
  assert.deepEqual((await correctionsOf(hours.id)).map((c) => c.correctionType), ["void", "time_change"]);
});

test("hours that are not paid yet go along with their correction, in lines of their own", async () => {
  const { hours, chef } = await approved();
  await correct(hours.id, until("17:30"));
  assert.match(read(await payrollPage()), new RegExp(`Gaat mee: 1 dienst, € 210,00 .*${chef.fullName} .* € 210,00 · na goedkeuring gecorrigeerd`));
  assert.match(await make(), /ok=created/);
  const [batch] = await batches();
  assert.deepEqual(await amountsIn(batch!.id), [["hours", 22_400, 36_000], ["correction", -1400, -2250]]);
  assert.deepEqual([batch!.rowCount, batch!.totalChefCostCents, batch!.totalClientRevenueCents], [2, 21_000, 33_750]);

  const rows = await csvOf(batch!.id);
  assert.deepEqual(rows.map((r) => [r.regel_soort, r.chef_amount_cents, r.client_amount_cents]).sort(), [
    ["correctie", "-1400", "-2250"],
    ["uren", "22400", "36000"],
  ]);
  const line = rows.find((r) => r.regel_soort === "correctie")!;
  assert.deepEqual(
    [line.chef_name, line.shift_hours_id, line.shift_date, line.omschrijving, line.worked_minutes, line.chef_toeslag_cents],
    [chef.fullName, hours.id, "2026-10-12", "gewerkt: 8:00 uur wordt 7:30 uur", "", ""],
  );
  // The reason is for the office alone.
  assert.doesNotMatch(JSON.stringify(rows), /Eerder klaar/);
  assert.deepEqual((await getPayrollPreview()).corrections, []);
});

test("a batch that exists never changes: less for the chef waits for a tick, more goes along by itself", async () => {
  const { hours, chef } = await approved();
  await make();
  const [first] = await batches();
  await redirectOf(markExportedAction(form({ batchId: first!.id })));
  const extra = await approved("payroll", "2026-10-20", {}, chef.id);
  await correct(hours.id, until("17:30"));
  assert.deepEqual(await amountsIn(first!.id), [["hours", 22_400, 36_000]]);

  const page = await payrollPage();
  assert.match(read(page), new RegExp(`Te veel betaald .*${chef.fullName} · dienst van 12 okt 2026 · .* · € -14,00 · Eerder klaar`));
  assert.match(show(page), new RegExp(`<input type="checkbox" name="correctionHoursId" value="${hours.id}"/>`));
  assert.match(await make(), /ok=created/);
  const draft = (await batches()).at(-1)!;
  assert.deepEqual(await amountsIn(draft.id), [["hours", 22_400, 36_000]]);
  await redirectOf(cancelBatchAction(form({ batchId: draft.id })));

  assert.match(await make({ correctionHoursId: hours.id }), /ok=created/);
  const ticked = (await batches()).at(-1)!;
  assert.deepEqual(await amountsIn(ticked.id), [["hours", 22_400, 36_000], ["correction", -1400, -2250]]);
  assert.match(await make({ correctionHoursId: hours.id }), /error=no-rows/);
  // Cancelling the draft frees it, and once more the period does not matter for a correction.
  await redirectOf(cancelBatchAction(form({ batchId: ticked.id })));
  assert.deepEqual((await getPayrollPreview()).corrections.map((c) => c.chefCents), [-1400]);

  // It was half an hour longer after all: together that is more, so it goes along by itself.
  await correct(hours.id, until("18:30"));
  await redirectOf(createBatchAction(form({ periodStart: "2026-11-01", periodEnd: "2026-11-30" })));
  const next = (await batches()).at(-1)!;
  assert.deepEqual(await amountsIn(next.id), [["correction", 2800, 4500], ["correction", -1400, -2250]]);
  assert.equal(next.totalChefCostCents, 1400);
  await redirectOf(markExportedAction(form({ batchId: next.id })));
  assert.equal((await rowOf(extra.hours.id)).status, "admin_approved");
  assert.deepEqual((await getPayrollPreview()).corrections, []);
});

test("a chef never ends below zero in a batch, and the office reads for whom", async () => {
  const { hours, chef } = await approved();
  await approved("payroll", "2026-10-20");
  await make();
  await correct(hours.id, until("12:00"));
  const to = await make({ correctionHoursId: hours.id });
  assert.match(to, /error=below-zero/);
  assert.equal((await batches()).length, 1);
  const query = Object.fromEntries(new URL(to, "https://app.test.invalid").searchParams);
  assert.match(read(await payrollPage(query)), new RegExp(`Er is geen batch gemaakt: voor ${chef.fullName} gaat er meer af dan erbij komt`));

  const more = await approved("payroll", "2026-10-21", {}, chef.id);
  assert.match(await make({ correctionHoursId: hours.id }), /ok=created/);
  const batch = (await batches()).at(-1)!;
  assert.equal(batch.totalChefCostCents, 22_400 - 16_800);
  assert.equal((await rowOf(more.hours.id)).status, "admin_approved");
});

test("the correction of a zzp chef never goes through payroll", async () => {
  const { hours, chef } = await approved("zzp");
  await correct(hours.id, until("18:30"));
  const { ownInvoice, corrections } = await getPayrollPreview();
  assert.deepEqual([ownInvoice[0]!.chefCents, corrections.length], [23_800, 0]);
  assert.match(await make({ hoursId: hours.id, correctionHoursId: hours.id }), /error=no-rows/);
  assert.match(read(await detail(hours.id)), /de chef stuurt zelf een factuur/);

  // The chef who works both ways: the correction follows the hours.
  await db.update(chefs).set({ employmentType: "both" }).where(eq(chefs.id, chef.id));
  assert.match(await make(), /error=no-rows/);
  assert.match(await make({ hoursId: hours.id }), /ok=created/);
  assert.equal((await batches())[0]!.totalChefCostCents, 23_800);
});

test("hours that went through payroll stay there when the chef sends invoices from then on", async () => {
  const { hours, chef } = await approved();
  await make();
  await redirectOf(markExportedAction(form({ batchId: (await batches())[0]!.id })));
  await db.update(chefs).set({ employmentType: "zzp" }).where(eq(chefs.id, chef.id));

  const seen = (await actionOn(await detail(hours.id), "correctHours")(null, typed(hours, { endedAt: "2026-10-12T18:30" }))) as CorrectionAnswer;
  assert.match(seen!.preview!.notes[0]!, /Verschil voor de chef: .*14,00\. Dat gaat mee met de eerstvolgende payroll-batch\./);
  await correct(hours.id, { ...until("18:30"), chefRateCents: 3000 });
  assert.match(read(await detail(hours.id)), /Verschil voor de chef .*: nog niet in een payroll-batch\./);
  await make();
  const batch = (await batches()).at(-1)!;
  assert.deepEqual(await amountsIn(batch.id), [["correction", 25_500 - 22_400, 2250]]);
  // Another rate alone: the minutes stay what they were.
  await correct(hours.id, { chefRateCents: 3100 });
  await make();
  const texts = (await Promise.all((await batches()).slice(1).map((b) => csvOf(b.id)))).flat().map((r) => r.omschrijving);
  assert.deepEqual(texts, ["gewerkt: 8:00 uur wordt 8:30 uur", "tarief of toeslag aangepast"]);
});

test("hours lapse with their correction, unless that is in a batch", async () => {
  const { hours } = await approved();
  await correct(hours.id, until("17:30"));
  const drop = (hoursId: string) => voidHours({ hoursId, actorUserId: office.id, reason: "No-show" });
  await make();
  assert.deepEqual(await drop(hours.id), { ok: false, reason: "in-payroll" });
  // A batch is only closed with corrections that still count.
  await db.update(shiftHourCorrections).set({ status: "rejected" });
  assert.match(await redirectOf(markExportedAction(form({ batchId: (await batches())[0]!.id }))), /error=hours-changed/);
  await db.update(shiftHourCorrections).set({ status: "approved" });
  await redirectOf(cancelBatchAction(form({ batchId: (await batches())[0]!.id })));
  assert.deepEqual(await drop(hours.id), { ok: true });
  assert.deepEqual((await correctionsOf(hours.id)).map((c) => c.status), ["rejected"]);
  assert.equal((await currentHours(hours.id))!.lastCorrectionId, null);
  assert.match(await make(), /error=no-rows/);
});

test("hours on an approved invoice of the chef do not lapse, also not when only their correction is on it", async () => {
  for (const what of ["hours", "correction"] as const) {
    const { hours, chef } = await approved("zzp");
    await correct(hours.id, until("17:30"));
    assert.match(read(await detail(hours.id)), /Verschil voor de chef .*: de chef stuurt zelf een factuur\..*Markeer als vervallen/);
    const lapse = actionOn(await detail(hours.id), "voidHours");
    const [correction] = await correctionsOf(hours.id);
    const [invoice] = await db.insert(chefInvoices).values({ chefId: chef.id, amountCents: 22_400, status: "approved" }).returning();
    const work = what === "hours" ? { shiftHoursId: hours.id } : { correctionId: correction!.id };
    await db.insert(chefInvoiceItems).values({ chefInvoiceId: invoice!.id, amountCents: 22_400, ...work });

    assert.deepEqual(await voidHours({ hoursId: hours.id, actorUserId: office.id, reason: "No-show" }), { ok: false, reason: "on-chef-invoice" });
    const said = String(await lapse(null, form({ hoursId: hours.id, reason: "No-show" })));
    assert.match(said, /^De uren zijn niet vervallen\. Deze uren staan op een goedgekeurde factuur van de chef\. Corrigeer de uren,/);
    assert.equal((await rowOf(hours.id)).status, "admin_approved");
    assert.deepEqual((await correctionsOf(hours.id)).map((c) => c.status), ["approved"]);
    const text = read(await detail(hours.id));
    assert.doesNotMatch(text, /Markeer als vervallen/);
    assert.match(text, what === "hours" ? /de chef stuurt zelf een factuur\./ : /staat op een goedgekeurde factuur van de chef\./);
  }
});

test("without the right to approve hours nobody corrects them", async () => {
  const { hours } = await approved();
  const correctHours = actionOn(await detail(hours.id), "correctHours");
  await signIn({ role: "planner", grants: [] });
  assert.doesNotMatch(
    await redirectOf(correctHours(null, typed(hours, { endedAt: "2026-10-12T17:30", step: "save", seenChef: "-1400", seenClient: "-2250" }))),
    /ok=/,
  );
  assert.deepEqual(await db.select().from(shiftHourCorrections), []);
});

/* ---------- telling the chef and the client ---------- */

/** From here on chefs and clients hear of corrections. */
function told(t: { after: (fn: () => void) => void }) {
  (env as Record<string, unknown>).HOURS_CORRECTION_NOTICE_ENABLED = "true";
  t.after(() => void ((env as Record<string, unknown>).HOURS_CORRECTION_NOTICE_ENABLED = undefined));
}
/** Both sides have a login. */
async function withLogins() {
  const job = await approved();
  const [chefUser, clientUser] = [await makeUser(), await makeUser()];
  await db.update(chefs).set({ userId: chefUser.id }).where(eq(chefs.id, job.chef.id));
  await db.update(clients).set({ userId: clientUser.id }).where(eq(clients.id, job.client.id));
  return { ...job, chefUser, clientUser };
}
const mailTo = (address: string | null) => mails.filter((m) => m.to.includes(address!)).map((m) => textOf(m.html));

test("chef and client both read the new and the old hours, each with only the own amount and never the reason", async (t) => {
  told(t);
  const { hours, chef, client, shift, placement, chefUser, clientUser } = await withLogins();
  assert.ok((await correct(hours.id, until("17:30"))).ok);

  const [[toChef], [toClient]] = [mailTo(chef.email), mailTo(client.email)];
  assert.equal(mails.length, 2);
  assert.match(toChef!, /maandag 12 oktober.*Gewerkt 10:00 tot 17:30, pauze 0 min, samen 7 uur 30 min.*Dat was 10:00 tot 18:00.*€\s?210,00 \(was €\s?224,00\)/);
  assert.match(toClient!, new RegExp(`${chef.fullName}.*10:00 tot 17:30.*€\\s?337,50 \\(was €\\s?360,00\\)`));
  // Hours without an invoice, or credited for good, bring no difference on one.
  assert.match(toClient!, /Staan deze uren al op een factuur\? Dan verwerken we het verschil op de volgende\./);
  assert.doesNotMatch(toChef!, /337,50|360,00|45,00|Eerder klaar/);
  assert.doesNotMatch(toClient!, /210,00|224,00|28,00|Eerder klaar/);

  const bell = await db.select().from(notifications).orderBy(asc(notifications.actionUrl));
  assert.deepEqual(bell.map((b) => [b.userId, b.type, b.actionUrl]), [
    [chefUser.id, "hours_corrected", `/chef/hours/${placement.id}`],
    [clientUser.id, "hours_corrected", `/client/shifts/${shift.id}/hours`],
  ]);
  assert.doesNotMatch(JSON.stringify(bell), /Eerder klaar|€/);
  assert.deepEqual((await db.select().from(emailMessages)).map((m) => m.toEmail).sort(), [chef.email, client.email].sort());
});

test("a correction that changes nothing for one side is not told to that side", async (t) => {
  told(t);
  const { hours, chef, client } = await withLogins();
  assert.ok((await correct(hours.id, { clientRateCents: 5000 })).ok);
  assert.deepEqual([mailTo(chef.email).length, mailTo(client.email).length], [0, 1]);
  mails.length = 0;
  assert.ok((await correct(hours.id, { chefRateCents: 3000 })).ok);
  assert.deepEqual([mailTo(chef.email).length, mailTo(client.email).length], [1, 0]);
});

test("a mail that does not go out leaves the correction and the bell as they are", async (t) => {
  told(t);
  mailService.refuse = "limit";
  t.after(() => void delete mailService.refuse);
  const { hours } = await withLogins();
  assert.ok((await correct(hours.id, until("17:30"))).ok);
  assert.equal((await correctionsOf(hours.id)).length, 1);
  assert.equal(await db.$count(notifications), 2);
  assert.deepEqual((await db.select().from(emailMessages)).map((m) => m.status), ["failed", "failed"]);
});

test("until the switch is on, nobody outside the office hears of a correction", async () => {
  const { hours } = await withLogins();
  assert.ok((await correct(hours.id, until("17:30"))).ok);
  assert.deepEqual([mails.length, await db.$count(notifications)], [0, 0]);
});
