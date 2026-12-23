/**
 * A client got something back for good on a credit invoice, and after that the office corrects the hours.
 * What was given back does not go off once more, and a client who does not pay hears no new amounts.
 */
import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";

import { and, eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { CorrectionAnswer } from "@/app/(admin)/admin/business/hours/[id]/HoursOpsForms";
import HoursDetailPage from "@/app/(admin)/admin/business/hours/[id]/page";
import InvoicePage from "@/app/(admin)/admin/business/invoices/[id]/page";
import { hoursDetailForAi } from "@/lib/ai/read-model/hours";
import { db } from "@/lib/db/client";
import { chefs, clients, invoiceLines, invoices, notifications, surchargeRules } from "@/lib/db/schema";
import { approveHoursRow } from "@/lib/domain/hours";
import {
  approvedAmountsOf,
  correctApprovedHours,
  correctedHoursOf,
  creditedCents,
  currentHours,
  previewCorrection,
  type HoursChange,
} from "@/lib/domain/hours-corrections";
import { createCreditInvoice } from "@/lib/domain/invoice-credit";
import { issueInvoice } from "@/lib/domain/invoice-issue";
import { listInvoiceLines } from "@/lib/domain/invoice-lines";
import { generateInvoiceForPeriod, getUnbilledByClient } from "@/lib/domain/invoicing";
import { nightlyChecks } from "@/lib/domain/nightly-checks";
import { dutchInputValue, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeHours, makeJob, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { fillCompany } from "./_company";
import { actionOn, form, read, textOf } from "./_hours";
import { weeklyMail } from "./_weekly-mail";

useDatabase();

let office: { id: string };
beforeEach(async () => {
  office = await signIn({ role: "owner" });
  await fillCompany();
});

const evening = (time: string) => parseDutchDateTime("2026-10-11", time)!;
const night = (time: string) => parseDutchDateTime("2026-10-12", time)!;

/** Half on top for both sides: on Sunday, and at night. */
const RULES = {
  sunday: { code: "sunday", label: "Zondagtoeslag", kind: "weekday", weekdays: [7], priority: 20 },
  night: { code: "night", label: "Nachttoeslag", kind: "time_window", startMinuteOfDay: 0, endMinuteOfDay: 360, priority: 10 },
} as const;
const switchOn = (...rules: (keyof typeof RULES)[]) =>
  db.insert(surchargeRules).values(
    rules.map((rule) => {
      const { weekdays, ...more } = { weekdays: null, ...RULES[rule] };
      return { ...more, weekdays: weekdays && [...weekdays], clientPctBps: 5000, chefPctBps: 5000, enabled: true };
    }),
  );

/**
 * Worked from 18:00 on Sunday 11 October to 02:00, for € 28 and € 45 an hour. For the client that is € 360,
 * with € 135 for six hours on Sunday and € 45 for two at night.
 */
async function sundayNight() {
  const times = { startsAt: evening("18:00"), endsAt: night("02:00") };
  const job = await makeJob({ shift: times, placement: { status: "completed", agreedClientRateCents: 4500 } });
  await db.update(clients).set({ address: "Kade 2", city: "Teststad", billingEmail: "facturen@test.invalid" }).where(eq(clients.id, job.client.id));
  const { id: hoursId } = await makeHours({
    placementId: job.placement.id, shiftId: job.shift.id, chefId: job.chef.id, clientId: job.client.id,
    startedAt: times.startsAt, endedAt: times.endsAt, status: "client_signed",
  });
  assert.deepEqual(await approveHoursRow({ hoursId, approverUserId: office.id }), { ok: true });
  mails.length = 0;
  await db.delete(notifications);
  return { ...job, hoursId };
}
type Job = Awaited<ReturnType<typeof sundayNight>>;

/** Another shift for this client, € 360 without surcharge, so a next invoice is not below zero. */
async function anotherDay({ client, chef }: Job, day = 13) {
  const startedAt = new Date(Date.UTC(2026, 9, day, 8));
  const shift = await makeShift({ clientId: client.id, startsAt: startedAt, status: "completed" });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
  await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, startedAt });
}

async function bill({ client }: Job) {
  const made = await generateInvoiceForPeriod({
    clientId: client.id, periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31"), actorUserId: office.id,
  });
  assert.ok(made.ok && (made.status === "created" || made.status === "extended"), JSON.stringify(made));
  assert.ok((await issueInvoice({ invoiceId: made.invoiceId, actorUserId: office.id })).ok);
  return made.invoiceId;
}
/** Takes lines back for good: the one that starts like this, or all of them. */
async function creditForGood(invoiceId: string, startsWith = "", billAgain = false) {
  const lines = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
  const lineIds = lines.filter((line) => line.description.startsWith(startsWith)).map((line) => line.id);
  const made = await createCreditInvoice({ invoiceId, lineIds, billAgain, reason: "Afgesproken", actorUserId: office.id });
  assert.ok(made.ok, JSON.stringify(made));
  assert.ok((await issueInvoice({ invoiceId: made.invoiceId, actorUserId: office.id })).ok);
}
/** What the client pays for everything together: invoices minus credit invoices, without VAT. */
const paysTogether = async () => (await db.select().from(invoices)).reduce((sum, invoice) => sum + invoice.subtotalCents, 0);

async function correct({ hoursId }: Job, change: Partial<HoursChange>) {
  const now = (await currentHours(hoursId))!;
  const saved = await correctApprovedHours({
    ...now, ...change, hoursId, reason: "Eerder klaar", basedOn: now.lastCorrectionId, actorUserId: office.id,
  });
  assert.ok(saved.ok, JSON.stringify(saved));
  return [saved.preview.chefDeltaCents, saved.preview.clientDeltaCents];
}
const waiting = async () => (await getUnbilledByClient()).reduce((sum, client) => sum + client.totalCents, 0);
const inMail = async () => Number(/Te factureren: €(-?[\d.]+,\d\d) /.exec(await weeklyMail())![1]!.replace(/[.,]/g, ""));
const noDifference = async () => assert.deepEqual(await nightlyChecks(new Date("2026-10-15T03:00:00Z")), []);

const detail = ({ hoursId }: Job, query: Record<string, string> = {}) =>
  HoursDetailPage({ params: Promise.resolve({ id: hoursId }), searchParams: Promise.resolve(query) });
const previewOn = async (job: Job, endedAt: Date) => {
  const now = (await currentHours(job.hoursId))!;
  const answer = (await actionOn(await detail(job), "correctHours")(
    null,
    form({
      hoursId: job.hoursId, basedOn: now.lastCorrectionId ?? "", startedAt: dutchInputValue(now.startedAt), endedAt: dutchInputValue(endedAt),
      breakMinutes: String(now.breakMinutes), chefRateEur: "28,00", clientRateEur: "45,00", reason: "Eerder klaar", step: "preview",
    }),
  )) as CorrectionAnswer;
  assert.equal(answer!.error, null);
  return answer!.preview!;
};

/* ----- what the client pays ---------------------------------------------------- */

test("a surcharge that was credited for good does not go off a second time when the hours get shorter", async () => {
  await switchOn("sunday", "night");
  const job = await sundayNight();
  await creditForGood(await bill(job), "Nachttoeslag");
  assert.equal(await paysTogether(), 36_000 + 13_500);
  const page = (await approvedAmountsOf([job.hoursId])).get(job.hoursId)!;
  assert.deepEqual([page.clientCents, page.clientSurchargeCents], [36_000 + 13_500, 13_500], "what the client's own page says");

  // An hour less, all of it at night: that hour of 45 euro goes off. The chef never gave the surcharge back.
  const preview = await previewOn(job, night("01:00"));
  assert.deepEqual([preview.chefDeltaCents, preview.clientDeltaCents], [-2_800 - 1_400, -4_500]);
  const told = (await hoursDetailForAi(job.hoursId))!;
  assert.match(String(told.gecrediteerd), /45,00 is definitief gecrediteerd/);
  assert.match(preview.notes.join(" "), /Van het bedrag voor de klant is €\s45,00 definitief gecrediteerd\. Dat is al verrekend/);
  assert.doesNotMatch(preview.notes.join(" "), /toeslagregels zijn veranderd/);
  assert.ok(!preview.rows.some((row) => row.label === "Toeslag klant"));
  assert.deepEqual(await correct(job, { endedAt: night("01:00") }), [-4_200, -4_500]);

  await anotherDay(job);
  assert.deepEqual([await waiting(), await inMail()], [36_000 - 4_500, 36_000 - 4_500]);
  await bill(job);
  assert.equal(await paysTogether(), 7 * 4_500 + 13_500 + 36_000);
  await noDifference();
});

test("the other surcharges still count, and so do more hours, however many corrections follow", async () => {
  await switchOn("sunday", "night");
  const job = await sundayNight();
  await creditForGood(await bill(job), "Nachttoeslag");

  // Every time: the hours and the Sunday are what they are, and the night costs nothing.
  const steps: [Partial<HoursChange>, number][] = [
    [{ startedAt: evening("20:00") }, 6 * 4_500 + 4 * 2_250],
    [{ endedAt: night("04:00") }, 8 * 4_500 + 4 * 2_250],
    [{ clientRateCents: 5_000 }, 8 * 5_000 + 4 * 2_500],
    [{ notWorked: true }, 0],
    [{ startedAt: evening("23:00"), endedAt: night("03:00"), clientRateCents: 4_500 }, 4 * 4_500 + 2_250],
  ];
  for (const [i, [change, pays]] of steps.entries()) {
    await correct(job, change);
    const now = (await currentHours(job.hoursId))!;
    assert.equal(now.clientCents - creditedCents(now), pays, `after correction ${i + 1}`);
    await anotherDay(job, 13 + 2 * i);
    await anotherDay(job, 14 + 2 * i);
    await bill(job);
    assert.equal(await paysTogether(), pays + (i + 1) * 72_000, `on the invoices after correction ${i + 1}`);
  }
  await noDifference();
});

test("the same when the hours themselves were billed again, without that surcharge", async () => {
  await switchOn("night");
  const job = await sundayNight();
  const first = await bill(job);
  await creditForGood(first, "Nachttoeslag");
  await creditForGood(first, job.chef.fullName, true);
  await correct(job, { endedAt: night("01:00") });
  assert.equal(await waiting(), 7 * 4_500);
  await bill(job);
  assert.equal(await paysTogether(), 7 * 4_500);
  await noDifference();
});

test("a surcharge that came with a correction and was credited for good does not go off a second time either", async () => {
  const job = await sundayNight();
  await bill(job);
  // The rule came later: the correction is only the surcharge.
  await switchOn("night");
  assert.deepEqual(await correct(job, {}), [2_800, 4_500]);
  await creditForGood(await bill(job), "Correctie");
  assert.equal(await paysTogether(), 36_000);

  await correct(job, { endedAt: night("01:00") });
  await anotherDay(job);
  await bill(job);
  assert.equal(await paysTogether(), 7 * 4_500 + 36_000);
  await noDifference();
});

test("hours that came with a correction and were credited for good go off once", async () => {
  const job = await sundayNight();
  await bill(job);
  await correct(job, { endedAt: night("04:00") });
  await creditForGood(await bill(job), "Correctie");
  assert.equal(await paysTogether(), 8 * 4_500, "ten hours worked, eight paid");

  // Up to ten hours the client pays eight, as agreed. Seven is less than that, and eleven is one more.
  for (const [until, pays] of [["03:00", 8], ["04:00", 8], ["01:00", 7], ["02:00", 8], ["01:30", 7.5], ["05:00", 9], ["03:30", 8]] as const) {
    await correct(job, { endedAt: night(until) });
    const now = (await currentHours(job.hoursId))!;
    assert.equal(now.clientCents - creditedCents(now), pays * 4_500, until);
    assert.equal(now.chefCents, (now.workedMinutes / 60) * 2_800);
  }
  await anotherDay(job);
  await bill(job);
  assert.equal(await paysTogether(), 8 * 4_500 + 36_000);
  await noDifference();
});

test("hours less that were credited for good stay on the bill, and other hours count", async () => {
  const job = await sundayNight();
  await bill(job);
  await correct(job, { endedAt: night("00:00") });
  await anotherDay(job);
  await creditForGood(await bill(job), "Correctie");
  assert.equal(await paysTogether(), 8 * 4_500 + 36_000, "six hours worked, eight paid");
  for (const [until, pays] of [["01:00", 8], ["02:00", 8], ["03:00", 9], ["00:00", 8], ["23:00", 7]] as const) {
    await correct(job, { endedAt: until === "23:00" ? evening(until) : night(until) });
    const now = (await currentHours(job.hoursId))!;
    assert.equal(now.clientCents - creditedCents(now), pays * 4_500, until);
  }
  await correct(job, { notWorked: true });
  const now = (await currentHours(job.hoursId))!;
  assert.equal(now.clientCents - creditedCents(now), 0, "nobody worked, so the client pays nothing");
  assert.match(read(await detail(job)), /Een correctie van € -90,00 voor de klant is met een creditfactuur teruggedraaid\. De klant betaalt € 0,00\./);
  await noDifference();
});

test("two corrections that were both credited for good: more hours never cost the client less", async () => {
  const job = await sundayNight();
  await bill(job);
  await correct(job, { endedAt: night("04:00") });
  await creditForGood(await bill(job), "Correctie");
  assert.deepEqual(await correct(job, { endedAt: night("01:00") }), [-3 * 2_800, -4_500], "ten hours became seven, and eight were paid");
  await anotherDay(job);
  await creditForGood(await bill(job), "Correctie");
  assert.equal(await paysTogether(), 8 * 4_500 + 36_000);

  // Between seven and ten hours the client pays eight, as agreed twice.
  for (const [until, pays] of [["03:00", 8], ["02:00", 8], ["05:00", 9], ["00:00", 7], ["04:00", 8]] as const) {
    await correct(job, { endedAt: night(until) });
    const now = (await currentHours(job.hoursId))!;
    assert.equal(now.clientCents - creditedCents(now), pays * 4_500, until);
  }
  await noDifference();
});

test("corrected first and credited after that: the office reads that a part went off twice, and puts it right", async () => {
  await switchOn("sunday", "night");
  const job = await sundayNight();
  const first = await bill(job);
  await correct(job, { endedAt: night("01:00") });
  assert.doesNotMatch(read(await detail(job)), /dubbel terug|definitief gecrediteerd/);
  // Before the credit invoice is made the page says so, at every line of those hours.
  const page = renderToStaticMarkup((await InvoicePage({ params: Promise.resolve({ id: first }), searchParams: Promise.resolve({}) })) as ReactElement);
  assert.equal(page.match(/Deze uren zijn na deze factuur gecorrigeerd/g)?.length, (await listInvoiceLines(first)).length);
  assert.ok(page.includes(`href="/admin/business/hours/${job.hoursId}"`));
  await creditForGood(first, "Nachttoeslag");
  await anotherDay(job);
  await bill(job);
  assert.equal(await paysTogether(), 7 * 4_500 + 13_500 + 36_000 - 2_250);
  assert.match(read(await detail(job)), /De klant krijgt € 22,50 dubbel terug: met een correctie en met een creditfactuur\. Corrigeer de uren hieronder zonder iets te veranderen/);

  assert.deepEqual(await correct(job, {}), [0, 2_250]);
  await bill(job);
  assert.equal(await paysTogether(), 7 * 4_500 + 13_500 + 36_000);
  assert.doesNotMatch(read(await detail(job)), /dubbel terug/);
  const now = (await currentHours(job.hoursId))!;
  assert.deepEqual(await previewCorrection(now), { ok: false, reason: "nothing-changed" });
});

test("the same for hours: corrected back, and after that somebody credits the first correction", async () => {
  const job = await sundayNight();
  await bill(job);
  await correct(job, { endedAt: night("04:00") });
  const second = await bill(job);
  await correct(job, { endedAt: night("02:00") });
  await anotherDay(job);
  await bill(job);
  assert.equal(await paysTogether(), 8 * 4_500 + 36_000);
  await creditForGood(second, "Correctie");
  assert.equal(await paysTogether(), 6 * 4_500 + 36_000, "two hours went off twice");
  assert.match(read(await detail(job)), /De klant krijgt € 90,00 dubbel terug: met een correctie en met een creditfactuur\./);

  // An hour less, and all the same more to pay: the office reads why before it is recorded.
  const preview = await previewOn(job, night("01:00"));
  assert.equal(preview.clientDeltaCents, -4_500 + 9_000);
  assert.match(preview.notes.join(" "), /Ging er met een eerdere correctie iets dubbel af, dan is dat hierin rechtgezet\./);
  assert.deepEqual(await correct(job, {}), [0, 9_000]);
  const last = await bill(job);
  const [line] = await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, last));
  assert.match(line!.description, /^Correctie op factuur .*, eerdere creditfactuur of toeslag verrekend$/);
  assert.equal(await paysTogether(), 8 * 4_500 + 36_000);
  assert.doesNotMatch(read(await detail(job)), /dubbel terug/);
  await noDifference();
});

test("the same when nobody worked: the surcharge that went off twice comes back, the hours do not", async () => {
  await switchOn("night");
  const job = await sundayNight();
  const first = await bill(job);
  await correct(job, { notWorked: true });
  await creditForGood(first, "Nachttoeslag");
  await anotherDay(job, 13);
  await anotherDay(job, 14);
  await bill(job);
  assert.equal(await paysTogether(), 72_000 - 4_500);
  assert.match(read(await detail(job)), /De klant krijgt € 45,00 dubbel terug: .* Zet hieronder het vinkje bij ‘Er is niet gewerkt’ en leg dat nog een keer vast/);

  assert.deepEqual(await correct(job, { notWorked: true }), [0, 4_500]);
  await bill(job);
  assert.equal(await paysTogether(), 72_000);
  assert.deepEqual(await previewCorrection({ ...(await currentHours(job.hoursId))!, notWorked: true }), { ok: false, reason: "nothing-changed" });
});

test("a credit invoice that is only a draft took nothing back yet", async () => {
  await switchOn("night");
  const job = await sundayNight();
  const invoiceId = await bill(job);
  const [line] = await db.select().from(invoiceLines).where(and(eq(invoiceLines.invoiceId, invoiceId), eq(invoiceLines.kind, "surcharge")));
  const made = await createCreditInvoice({ invoiceId, lineIds: [line!.id], billAgain: false, reason: "Afgesproken", actorUserId: office.id });
  assert.ok(made.ok);
  assert.equal((await previewOn(job, night("01:00"))).clientDeltaCents, -4_500 - 2_250);
});

/* ----- who hears of it --------------------------------------------------------- */

const flags = env as Record<string, unknown>;
function told(t: TestContext) {
  flags.HOURS_CORRECTION_NOTICE_ENABLED = "true";
  t.after(() => void (flags.HOURS_CORRECTION_NOTICE_ENABLED = undefined));
}
async function withLogins(job: Job) {
  const [chefUser, clientUser] = [await makeUser(), await makeUser()];
  await db.update(chefs).set({ userId: chefUser.id }).where(eq(chefs.id, job.chef.id));
  await db.update(clients).set({ userId: clientUser.id }).where(eq(clients.id, job.client.id));
  return { chefUser, clientUser };
}
const mailsTo = (address: string | null) => mails.filter((m) => m.to.includes(address!)).map((m) => textOf(m.html));
/** The sentence about messages that the page gives to its form. */
function whoHearsOn(page: unknown): string {
  const queue = [page];
  while (queue.length) {
    const item = queue.shift() as ReactElement<Record<string, unknown>> | unknown[] | null;
    if (!item || typeof item !== "object") continue;
    if (Array.isArray(item)) queue.push(...item);
    else if (typeof item.props?.whoHears === "string") return item.props.whoHears;
    else queue.push(item.props?.children);
  }
  throw new Error("No such form on this page");
}

test("a client whose hours were credited for good hears nothing of a correction, and the chef does", async (t) => {
  told(t);
  const job = await sundayNight();
  const { chefUser } = await withLogins(job);
  await creditForGood(await bill(job));
  mails.length = 0;

  const why = /De klant krijgt geen bericht: deze uren zijn definitief gecrediteerd, dus de klant betaalt ze niet\./;
  assert.match(whoHearsOn(await detail(job)), why);
  await correct(job, { endedAt: night("01:00") });
  assert.deepEqual(mails.map((m) => m.to), [[job.chef.email]]);
  assert.match(mailsTo(job.chef.email)[0]!, /196,00 \(was €\s?224,00\)/);
  assert.deepEqual((await db.select().from(notifications)).map((n) => n.userId), [chefUser.id]);
  assert.deepEqual([...(await correctedHoursOf([job.hoursId], "clientCents")).keys()], [], "nor on the page");
  assert.deepEqual([...(await correctedHoursOf([job.hoursId], "chefCents")).keys()], [job.hoursId]);

  const page = read(await detail(job, { ok: "corrected" }));
  assert.match(page, /Correctie vastgelegd\. Verandert er iets voor de chef, dan krijgt de chef bericht\. /);
  assert.match(page, why);
  assert.equal(await paysTogether(), 0);
});

test("a client who got only the surcharge back reads what the client pays", async (t) => {
  told(t);
  await switchOn("sunday", "night");
  const job = await sundayNight();
  await withLogins(job);
  await creditForGood(await bill(job), "Nachttoeslag");
  mails.length = 0;
  await correct(job, { startedAt: evening("19:00"), endedAt: night("01:00") });
  const [toClient] = mailsTo(job.client.email);
  // Six hours and five of those on Sunday; it was eight and six.
  assert.match(toClient!, /€\s?382,50 \(was €\s?495,00\)/);
  const shown = (await correctedHoursOf([job.hoursId], "clientCents")).get(job.hoursId)!;
  assert.deepEqual([shown.clientCents, shown.clientSurchargeCents], [38_250, 11_250]);
  assert.match(read(await detail(job)), /Van het bedrag voor de klant is € 45,00 definitief gecrediteerd\. De klant betaalt € 382,50\./);
});

test("the hours page says who hears of a correction, and that follows the switch", async (t) => {
  const job = await sundayNight();
  const nobody = "Chef en klant krijgen hier geen bericht van. Vertel het zelf.";
  assert.equal(whoHearsOn(await detail(job)), nobody);
  assert.ok(read(await detail(job, { ok: "corrected" })).includes(`Correctie vastgelegd. ${nobody}`));

  told(t);
  const both = "Chef en klant krijgen hier bericht van, ieder alleen als er voor die kant iets verandert. Jouw reden staat er niet in.";
  assert.equal(whoHearsOn(await detail(job)), both);
  const saved = read(await detail(job, { ok: "corrected" }));
  assert.ok(saved.includes(`Correctie vastgelegd. ${both}`));
  assert.ok(!saved.includes("Vertel het zelf"));
});

test("the hours page names who has no address and no login, because that person hears nothing", async (t) => {
  told(t);
  const job = await sundayNight();
  await db.update(clients).set({ email: null, billingEmail: null }).where(eq(clients.id, job.client.id));
  assert.match(whoHearsOn(await detail(job)), /Van de klant hebben we geen e-mailadres en geen account\. Vertel het zelf\.$/);
  await correct(job, { endedAt: night("01:00") });
  assert.deepEqual(mails.map((m) => m.to), [[job.chef.email]]);

  await db.update(chefs).set({ email: null }).where(eq(chefs.id, job.chef.id));
  assert.match(whoHearsOn(await detail(job)), /Van de chef en de klant hebben we /);
  await withLogins(job);
  assert.doesNotMatch(whoHearsOn(await detail(job)), /Vertel het zelf/, "the bell reaches them");
});
