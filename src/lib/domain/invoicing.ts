/**
 * Invoicing (facturatie) domain — PR-INVOICE-A2: making a draft, and what is still to bill.
 * Issuing and sending: `invoice-issue.ts`. The lines and totals of a draft: `invoice-lines.ts`. Taking
 * back: `invoice-credit.ts`. What came in and what is open: `invoice-payments.ts`, `invoice-balance.ts`.
 *
 * The klant-billing side of the hours chain. Payroll (`/admin/business/payroll`)
 * turns admin_approved hours into a chef-PAYOUT batch; this turns the SAME hours
 * into a klant INVOICE. Both bill by `shifts.startsAt`, so a given shift lands in
 * the same period for cost AND revenue — margin reconciles.
 *
 * Paid to the chef and billed to the klant are two separate facts, in any order. The
 * status of an hours row says how far PAYROLL is; whether it is billed only shows from a
 * live invoice line.
 *
 * Design rules (mirrors payroll + the financial hard-rules in CLAUDE.md):
 *   - `collectBillable` is the one place that decides what a klant still has to be billed: hours
 *     with their surcharges, passed-on costs and corrections. The list, the draft and the reports
 *     all ask it. `workers/weekly-digest.ts` cannot import it and says the same in SQL.
 *   - A draft has no number and no dates of its own yet: it gets them, and the details of
 *     the client and of ourselves, when it is issued. After that nothing on it changes.
 *   - One open draft per (client, period), by a unique index. Work that is approved later is
 *     added to it, or goes on a next invoice when it is issued already.
 *   - Hours, a correction and a receipt are on at most ONE live invoice line, by partial unique
 *     indexes and the link on the receipt. Voiding a draft releases its lines (`releasedAt`).
 *   - Header + lines + audit commit ATOMICALLY (`withTx`) — never a half invoice.
 */
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, not, sql, type SQL, type SQLWrapper } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import {
  chefExpenseClaims,
  chefs,
  clients,
  invoiceLines,
  invoices,
  shiftHourCorrections,
  shiftHours,
  type ShiftHours,
  shifts,
} from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { CATEGORIE_LABEL, getDoorTeBelastenDeclaraties } from "@/lib/domain/expense-claims";
import { isOpenDraft, recomputeInvoiceTotals, releaseLines } from "@/lib/domain/invoice-lines";
import { getToeslagenVoorUren, type BewaardeToeslag } from "@/lib/domain/surcharges";
import { amsterdamCalendarDayUTC, amsterdamDayKey, formatDutchDay, getDutchPeriod, type DutchPeriod } from "@/lib/dutch-time";
import { computeChefAmountCents, formatEuro } from "@/lib/hours-labels";
import { isDraftNumber, newDraftNumber } from "@/lib/invoice-labels";
import { clockHours, surchargeText } from "@/lib/invoice-view";
import { formatChefRole } from "@/lib/labels";
import { percentTekst } from "@/lib/surcharges";

/** NL standard BTW rate, in basis points (21%). */
export const VAT_RATE_BPS = 2100;

export type GenerateInvoiceResult =
  | {
      ok: true;
      /** `extended`: what was new is added to the draft that was open already. */
      status: "created" | "extended";
      invoiceId: string;
      number: string;
      /** How many lines came on it now. */
      lineCount: number;
      subtotalCents: number;
      vatCents: number;
      totalCents: number;
    }
  | { ok: true; status: "exists"; invoiceId: string; number: string }
  | { ok: true; status: "empty" }
  /**
   * `below_zero`: corrections take off more than there is to bill. That takes a credit invoice.
   * `zero`: they take off exactly as much, so there is nothing to ask for.
   */
  | { ok: false; error: "client_not_found" | "below_zero" | "zero" };

/**
 * The dates of an invoice are calendar days without a time, held as midnight UTC. A shift is a
 * moment: `amsterdamCalendarDayUTC` gives the day it starts on.
 */
function toDateOnly(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

const keyOfDate = (d: Date) => d.toISOString().slice(0, 10);
const longDay = (d: Date) => formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });
const shortDay = (d: Date) => formatDutchDay(d, { day: "numeric", month: "long" });

/* ----- what is still to bill ------------------------------------------------ */

/** Final hours. Whether payroll already has them makes no difference to the klant. */
const BILLABLE_STATUSES: ShiftHours["status"][] = ["admin_approved", "exported"];
/** An approved correction. `exported` says that payroll has it, as with hours. */
const FINAL_CORRECTIONS = ["approved", "exported"];

/** Join condition: the line that bills an hours row now. A released line no longer counts. */
const liveInvoiceLine = and(
  eq(invoiceLines.shiftHoursId, shiftHours.id),
  eq(invoiceLines.kind, "hours"),
  isNull(invoiceLines.releasedAt),
);

/** What the live line asks for these hours, without surcharge, or null. For a query that selects from `shiftHours`. */
export const billedHoursCents = sql<number | null>`(
  select billed.amount_cents from invoice_lines billed
  where billed.shift_hours_id = "shift_hours"."id" and billed.kind = 'hours' and billed.released_at is null
)`;

/** A credit invoice that is issued took such a line back, and the line stays billed all the same. */
const creditedForGood = (which: SQL) => sql<boolean>`exists (
  select 1 from invoice_lines billed
  join invoice_lines back on back.credits_line_id = billed.id and back.released_at is null
  join invoices credit on credit.id = back.invoice_id
  where ${which} and billed.released_at is null and (credit.status = 'credit' or credit.issued_at is not null)
)`;

/**
 * A credit invoice took these hours back for good: they stay billed, the klant owes nothing for them,
 * and what is corrected on them changes nothing for the klant. For a query that selects from `shiftHours`.
 */
export const hoursCreditedForGood = creditedForGood(sql`billed.shift_hours_id = "shift_hours"."id" and billed.kind = 'hours'`);

/** The same for a correction that was on an invoice. For a query that selects from `shiftHourCorrections`. */
export const correctionCreditedForGood = creditedForGood(sql`billed.correction_id = "shift_hour_corrections"."id"`);

/** One line an invoice can get, with what it bills. */
export type Billable = {
  clientId: string;
  kind: "hours" | "surcharge" | "expense" | "other";
  description: string;
  /** Without VAT. Only below zero for a correction. */
  amountCents: number;
  vatRateBps: number;
  chefName: string;
  shiftDate: Date | null;
  workedMinutes: number | null;
  rateCents: number | null;
  shiftHoursId: string | null;
  correctionId: string | null;
  claimId: string | null;
};

const LINE = {
  vatRateBps: VAT_RATE_BPS,
  shiftDate: null,
  workedMinutes: null,
  rateCents: null,
  shiftHoursId: null,
  correctionId: null,
  claimId: null,
};

/**
 * Everything a klant still has to be billed, as the lines it becomes and in their order: final hours
 * that are on no live invoice, each with the surcharges that were stored with its approval, then
 * corrections of hours that are billed or stand in this same list, then costs to pass on. A surcharge
 * that was credited for good stays away, also when its hours are billed again.
 *
 * `clientId` null: every klant. `period` only chooses the hours: a correction and a receipt go on the
 * first invoice that is made. Hours that are billed already bring nothing, so also not a surcharge
 * that somebody typed on that invoice by hand.
 */
export async function collectBillable(clientId: string | null, period: DutchPeriod | null): Promise<Billable[]> {
  const hours = await db
    .select({
      id: shiftHours.id,
      clientId: shiftHours.clientId,
      workedMinutes: shiftHours.workedMinutes,
      rateCents: shiftHours.clientRateCents,
      startsAt: shifts.startsAt,
      role: shifts.roleNeeded,
      chefName: chefs.fullName,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .leftJoin(invoiceLines, liveInvoiceLine)
    .where(
      and(
        clientId ? eq(shiftHours.clientId, clientId) : undefined,
        inArray(shiftHours.status, BILLABLE_STATUSES),
        period ? and(gte(shifts.startsAt, period.startUtc), lt(shifts.startsAt, period.endUtc)) : undefined,
        isNull(invoiceLines.id),
      ),
    )
    .orderBy(shifts.startsAt, chefs.fullName, shiftHours.id);
  const surcharges = await openSurcharges(hours.map((h) => h.id));

  const work = hours.flatMap((h): Billable[] => {
    const { workedMinutes, rateCents, chefName } = h;
    const shared = { ...LINE, clientId: h.clientId, chefName, shiftDate: amsterdamCalendarDayUTC(h.startsAt), rateCents, shiftHoursId: h.id };
    return [
      {
        ...shared,
        kind: "hours",
        description: `${chefName} — ${h.role ? formatChefRole(h.role) : "Chef"} op ${longDay(h.startsAt)}`,
        workedMinutes,
        amountCents: computeChefAmountCents(workedMinutes, rateCents),
      },
      // Only what the klant pays. A rule can also be for the chef alone.
      ...(surcharges.get(h.id) ?? [])
        .filter((s) => s.clientAmountCents !== 0)
        .map((s) => ({
          ...shared,
          kind: "surcharge" as const,
          description: surchargeText(s, chefName, shortDay(h.startsAt)),
          workedMinutes: s.minuten,
          amountCents: s.clientAmountCents,
        })),
    ];
  });
  return [...work, ...(await openCorrections(clientId, new Set(hours.map((h) => h.id)))), ...(await openCosts(clientId))];
}

/**
 * The surcharges that go on an invoice with these hours, which are on none now. A credit invoice that
 * frees hours frees their surcharges too, so one that still has a live line was taken back before, for good.
 */
async function openSurcharges(hoursIds: string[]): Promise<Map<string, BewaardeToeslag[]>> {
  const stored = await getToeslagenVoorUren(hoursIds);
  await takeBilled(stored, undefined, db);
  return stored;
}

/**
 * The surcharges of these hours that a credit invoice took back for good, per hours row. The klant does
 * not pay those. Hours without one are not in the map.
 */
export async function surchargesCreditedForGood(hoursIds: string[], conn: typeof db | TxConn = db): Promise<Map<string, BewaardeToeslag[]>> {
  return takeBilled(await getToeslagenVoorUren(hoursIds, conn), creditedForGood(sql`billed.id = "invoice_lines"."id"`), conn);
}

/** Takes the surcharges that have a live invoice line out of `stored`, and gives them back. */
async function takeBilled(
  stored: Map<string, BewaardeToeslag[]>,
  which: SQL | undefined,
  conn: typeof db | TxConn,
): Promise<Map<string, BewaardeToeslag[]>> {
  const taken = new Map<string, BewaardeToeslag[]>();
  if (stored.size === 0) return taken;
  const lines = await conn
    .select({ hoursId: invoiceLines.shiftHoursId, description: invoiceLines.description, amountCents: invoiceLines.amountCents })
    .from(invoiceLines)
    .where(
      and(inArray(invoiceLines.shiftHoursId, [...stored.keys()]), eq(invoiceLines.kind, "surcharge"), isNull(invoiceLines.releasedAt), which),
    );
  for (const line of lines) {
    const open = stored.get(line.hoursId!)!;
    // One night can have two surcharges with the same name and amount: a line stands for one of them.
    const at = open.findIndex(
      (s) => s.clientAmountCents === line.amountCents && line.description.startsWith(`${s.label} ${percentTekst(s.clientPctBps)} `),
    );
    if (at >= 0) taken.set(line.hoursId!, [...(taken.get(line.hoursId!) ?? []), ...open.splice(at, 1)]);
  }
  return taken;
}

/** Corrections nobody was billed for, of hours that are on a live invoice or in `withHours`. */
async function openCorrections(clientId: string | null, withHours: Set<string>): Promise<Billable[]> {
  const c = shiftHourCorrections;
  const rows = await db
    .select({
      id: c.id,
      hoursId: shiftHours.id,
      clientId: shiftHours.clientId,
      chefName: chefs.fullName,
      startsAt: shifts.startsAt,
      type: c.correctionType,
      amountCents: c.deltaClientAmountCents,
      minutes: c.newWorkedMinutes,
      minutesMore: c.deltaWorkedMinutes,
      rateCents: c.newClientRateCents,
      /** The rate as it was: of the correction before this one, or else of the hours. */
      rateBefore: sql<number>`coalesce((
        select earlier.new_client_rate_cents from shift_hour_corrections earlier
        where earlier.original_shift_hours_id = ${c.originalShiftHoursId}
          and earlier.status in ('approved', 'exported') and earlier.created_at < ${c.createdAt}
        order by earlier.created_at desc limit 1
      ), ${shiftHours.clientRateCents})`,
      invoiceNumber: invoices.number,
    })
    .from(c)
    .innerJoin(shiftHours, eq(shiftHours.id, c.originalShiftHoursId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .leftJoin(invoiceLines, liveInvoiceLine)
    .leftJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(
      and(
        clientId ? eq(shiftHours.clientId, clientId) : undefined,
        inArray(c.status, FINAL_CORRECTIONS),
        ne(c.deltaClientAmountCents, 0),
        sql`not exists (
          select 1 from invoice_lines billed
          where billed.correction_id = ${c.id} and billed.released_at is null and billed.credits_line_id is null
        )`,
        not(hoursCreditedForGood),
      ),
    )
    .orderBy(shifts.startsAt, c.createdAt, c.id);
  return rows
    .filter((r) => r.invoiceNumber !== null || withHours.has(r.hoursId))
    .map((r): Billable => {
      const changes = [
        r.minutes !== null && r.minutesMore
          ? `van ${clockHours(r.minutes - r.minutesMore)} naar ${clockHours(r.minutes)} uur`
          : "",
        r.rateCents !== null && r.rateCents !== Number(r.rateBefore)
          ? `tarief van ${formatEuro(Number(r.rateBefore))} naar ${formatEuro(r.rateCents)}`
          : "",
      ].filter(Boolean);
      // Other times with as many hours in them can have another surcharge. And when nothing at all changed
      // about the hours, the rules did, or a credit invoice and a correction had taken the same off.
      if (changes.length === 0) changes.push(r.type === "manual_adjustment" ? "eerdere creditfactuur of toeslag verrekend" : "andere toeslag");
      const on = r.invoiceNumber && !isDraftNumber(r.invoiceNumber) ? ` op factuur ${r.invoiceNumber}` : "";
      return {
        ...LINE,
        clientId: r.clientId,
        kind: "other",
        description: [`Correctie${on} – ${r.chefName}`, shortDay(r.startsAt), ...changes].join(", "),
        amountCents: r.amountCents!,
        chefName: r.chefName,
        shiftDate: amsterdamCalendarDayUTC(r.startsAt),
        correctionId: r.id,
      };
    });
}

/** Approved claims with an amount for the klant that are on no invoice yet. */
async function openCosts(clientId: string | null): Promise<Billable[]> {
  const of = clientId
    ? [clientId]
    : (
        await db
          .selectDistinct({ id: chefExpenseClaims.clientId })
          .from(chefExpenseClaims)
          .where(
            and(
              isNotNull(chefExpenseClaims.clientId),
              eq(chefExpenseClaims.status, "approved"),
              gt(chefExpenseClaims.sellAmountCents, 0),
              isNull(chefExpenseClaims.invoiceLineId),
            ),
          )
      ).map((row) => row.id!);
  const perClient = await Promise.all(
    of.map(async (id) => (await getDoorTeBelastenDeclaraties(id)).map((claim) => ({ ...claim, clientId: id }))),
  );
  const claims = perClient.flat();
  if (claims.length === 0) return [];

  const days = await db
    .select({ id: chefExpenseClaims.id, startsAt: shifts.startsAt })
    .from(chefExpenseClaims)
    .innerJoin(shifts, eq(shifts.id, chefExpenseClaims.shiftId))
    .where(inArray(chefExpenseClaims.id, claims.map((claim) => claim.id)));
  const dayOf = new Map(days.map((row) => [row.id, amsterdamCalendarDayUTC(row.startsAt)]));
  const order = (claim: (typeof claims)[number]) => `${dayOf.get(claim.id)?.toISOString() ?? "9"} ${claim.chefNaam} ${claim.id}`;
  return claims
    .sort((a, b) => order(a).localeCompare(order(b)))
    .map((claim): Billable => ({
      ...LINE,
      clientId: claim.clientId,
      kind: "expense",
      description: `${CATEGORIE_LABEL[claim.categorie] ?? claim.categorie}${claim.omschrijving ? ` — ${claim.omschrijving}` : ""} (${claim.chefNaam})`,
      amountCents: claim.sellAmountCents,
      chefName: claim.chefNaam,
      shiftDate: dayOf.get(claim.id) ?? null,
      claimId: claim.id,
    }));
}

export type UnbilledClient = {
  clientId: string;
  companyName: string;
  hoursCount: number;
  /** Costs to pass on. */
  costsCount: number;
  correctionsCount: number;
  /** Sum of client amounts, ex BTW. Below zero when there are only corrections that take something off. */
  totalCents: number;
  /** The first and last day of the hours, or else of the shifts the rest belongs to, or else today. */
  oldestShiftDate: string; // YYYY-MM-DD
  newestShiftDate: string; // YYYY-MM-DD
};

/**
 * What waits for an invoice, per klant — the "te factureren" worklist. Makes invoicing proactive:
 * the operator sees who has something waiting instead of having to remember + guess a period.
 */
export async function getUnbilledByClient(): Promise<UnbilledClient[]> {
  const perClient = new Map<string, Billable[]>();
  for (const item of await collectBillable(null, null)) {
    perClient.set(item.clientId, [...(perClient.get(item.clientId) ?? []), item]);
  }
  if (perClient.size === 0) return [];
  const names = await db
    .select({ clientId: clients.id, companyName: clients.companyName })
    .from(clients)
    .where(inArray(clients.id, [...perClient.keys()]));

  const today = amsterdamDayKey(new Date());
  return names
    .map(({ clientId, companyName }) => {
      const items = perClient.get(clientId)!;
      const count = (kind: Billable["kind"]) => items.filter((item) => item.kind === kind).length;
      const hoursCount = count("hours");
      const days = items
        .filter((item) => item.shiftDate && (hoursCount === 0 || item.kind === "hours"))
        .map((item) => keyOfDate(item.shiftDate!))
        .sort();
      return {
        clientId,
        companyName,
        hoursCount,
        costsCount: count("expense"),
        correctionsCount: count("other"),
        totalCents: items.reduce((sum, item) => sum + item.amountCents, 0),
        oldestShiftDate: days[0] ?? today,
        newestShiftDate: days.at(-1) ?? today,
      };
    })
    .sort((a, b) => b.totalCents - a.totalCents || a.companyName.localeCompare(b.companyName) || a.clientId.localeCompare(b.clientId));
}

/* ----- making the draft ----------------------------------------------------- */

/** Something was taken or changed between reading it and writing the lines. */
class ChangedMeanwhile extends Error {}
class BelowZero extends Error {}

/** Postgres unique-violation: work that is already on a live line, or a draft that is there already. */
function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  if (code === "23505") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate key|unique constraint/i.test(msg);
}

type GenerateInvoiceArgs = {
  clientId: string;
  periodStart: Date; // calendar day, inclusive (work on/after this day)
  periodEnd: Date; // calendar day, inclusive (work on/before this day)
  actorUserId: string;
};

/**
 * Put everything `collectBillable` finds for one klant and period on a draft. The hours of a period
 * are those of shifts that start in [periodStart, periodEnd], both inclusive, in Dutch days.
 *
 * Returns:
 *   - status:"created"  — a new draft, also when an earlier invoice of this period is issued already.
 *   - status:"extended" — the draft of this period was still open and got what is new.
 *   - status:"exists"   — nothing new; this is the invoice of the period.
 *   - status:"empty"    — nothing to bill; nothing created.
 */
export async function generateInvoiceForPeriod(
  args: GenerateInvoiceArgs,
): Promise<GenerateInvoiceResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await tryGenerateInvoice(args);
    } catch (err) {
      if (err instanceof BelowZero) return { ok: false, error: "below_zero" };
      // Somebody just took some of this work, or made the draft: look again what is left.
      const lookAgain = err instanceof ChangedMeanwhile || isUniqueViolation(err);
      if (!lookAgain || attempt === 5) throw err;
    }
  }
}

/** The newest live invoice for exactly this (client, period), an open draft first. */
export async function findLiveInvoice(clientId: string, periodStart: Date, periodEnd: Date) {
  const [row] = await db
    .select({ id: invoices.id, number: invoices.number })
    .from(invoices)
    .where(
      and(
        eq(invoices.clientId, clientId),
        eq(invoices.periodStart, periodStart),
        eq(invoices.periodEnd, periodEnd),
        ne(invoices.status, "void"),
        isNull(invoices.creditsInvoiceId),
      ),
    )
    .orderBy(desc(sql`(${isOpenDraft})`), desc(invoices.createdAt), invoices.id)
    .limit(1);
  return row;
}

/**
 * The open draft that new work of these days belongs on: the one for exactly these days, or else one
 * for a longer period around them. The list of what waits asks for the days that are left.
 */
export async function findOpenDraft(clientId: string, periodStart: Date, periodEnd: Date): Promise<string | undefined> {
  const [row] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.clientId, clientId),
        isOpenDraft,
        isNull(invoices.creditsInvoiceId),
        lte(invoices.periodStart, periodStart),
        gte(invoices.periodEnd, periodEnd),
      ),
    )
    .orderBy(sql`${invoices.periodEnd} - ${invoices.periodStart}`, desc(invoices.createdAt), invoices.id)
    .limit(1);
  return row?.id;
}

/** One attempt. Throws when somebody else got to the work first. */
async function tryGenerateInvoice(args: GenerateInvoiceArgs): Promise<GenerateInvoiceResult> {
  const { clientId, actorUserId } = args;
  const periodStart = toDateOnly(args.periodStart);
  const periodEnd = toDateOnly(args.periodEnd);
  const startsIn = getDutchPeriod(keyOfDate(periodStart), keyOfDate(periodEnd));

  const items = await collectBillable(clientId, startsIn);
  if (items.length === 0) {
    const existing = await findLiveInvoice(clientId, periodStart, periodEnd);
    return existing
      ? { ok: true, status: "exists", invoiceId: existing.id, number: existing.number }
      : { ok: true, status: "empty" };
  }
  const [client] = await db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!client) return { ok: false, error: "client_not_found" };

  const draftId = await findOpenDraft(clientId, periodStart, periodEnd);
  const addsUpTo = items.reduce((sum, item) => sum + item.amountCents, 0);
  // On a draft that is there already it does belong: then it no longer waits.
  if (!draftId && addsUpTo === 0) return { ok: false, error: "zero" };
  const status = draftId ? "extended" : "created";
  const auditBase = await stampFromRequest({
    userId: actorUserId,
    action: draftId ? "invoices.extended" : "invoices.generated",
    resource: "invoices",
    after: {
      clientId,
      periodStart: startsIn.startKey,
      periodEnd: startsIn.endKey,
      lineCount: items.length,
      declaraties: items.filter((item) => item.claimId).length,
    },
  });

  return withTx(async (tx) => {
    // The order everybody locks in: the invoice, the hours by id, then corrections and receipts.
    const invoice = draftId ? await lockOpenDraft(draftId, tx) : await insertDraft(tx);
    await holdHours(items.flatMap((item) => (item.kind === "hours" ? item.shiftHoursId! : [])), tx);
    await holdCorrections(items.flatMap((item) => item.correctionId ?? []), tx);

    const lines = items.map(({ claimId, ...item }) => ({
      claimId,
      row: { ...item, id: crypto.randomUUID() as string, invoiceId: invoice.id },
    }));
    await tx.insert(invoiceLines).values(lines.map((line) => line.row));
    for (const { claimId, row } of lines) {
      if (!claimId) continue;
      // The only thing that keeps one receipt from being billed twice.
      const taken = await tx
        .update(chefExpenseClaims)
        .set({ invoiceLineId: row.id, updatedAt: new Date() })
        .where(
          and(
            eq(chefExpenseClaims.id, claimId),
            eq(chefExpenseClaims.status, "approved"),
            eq(chefExpenseClaims.sellAmountCents, row.amountCents),
            isNull(chefExpenseClaims.invoiceLineId),
          ),
        )
        .returning({ id: chefExpenseClaims.id });
      if (taken.length === 0) throw new ChangedMeanwhile();
    }
    await placeOrderNumbers(invoice.id, tx);

    const counted = await recomputeInvoiceTotals(invoice.id, tx);
    if (!counted.ok) throw new Error(counted.error);
    const { subtotalCents, vatCents, totalCents } = counted.totals;
    if (totalCents < 0 && addsUpTo < 0) throw new BelowZero();
    await recordAuditCore(
      { ...auditBase, resourceId: invoice.id, after: { ...(auditBase.after as object), subtotalCents, totalCents } },
      tx,
    );
    return { ok: true, status, invoiceId: invoice.id, number: invoice.number, lineCount: items.length, subtotalCents, vatCents, totalCents };
  });

  async function insertDraft(tx: TxConn) {
    // The dates only hold their place: the real ones come when the invoice is issued.
    const today = amsterdamCalendarDayUTC(new Date());
    const [made] = await tx
      .insert(invoices)
      .values({
        number: newDraftNumber(),
        clientId,
        status: "draft",
        billToName: client!.companyName,
        periodStart,
        periodEnd,
        issueDate: today,
        dueDate: today,
        createdBy: actorUserId,
      })
      .returning({ id: invoices.id, number: invoices.number });
    return made!;
  }
}

async function lockOpenDraft(id: string, tx: TxConn) {
  const [draft] = await tx
    .select({ id: invoices.id, number: invoices.number })
    .from(invoices)
    .where(and(eq(invoices.id, id), isOpenDraft))
    .for("update");
  if (!draft) throw new ChangedMeanwhile(); // issued or cancelled since we looked
  return draft;
}

/** Nobody voids these hours while their lines are written. */
async function holdHours(ids: string[], tx: TxConn): Promise<void> {
  if (ids.length === 0) return;
  const held = await tx
    .select({ id: shiftHours.id })
    .from(shiftHours)
    .where(and(inArray(shiftHours.id, ids), inArray(shiftHours.status, BILLABLE_STATUSES)))
    .orderBy(asc(shiftHours.id))
    .for("update");
  if (held.length !== ids.length) throw new ChangedMeanwhile();
}

/** A correction lapses with its hours, and those may just have come off a cancelled draft. */
async function holdCorrections(ids: string[], tx: TxConn): Promise<void> {
  if (ids.length === 0) return;
  const c = shiftHourCorrections;
  const held = await tx
    .select({ id: c.id })
    .from(c)
    .where(and(inArray(c.id, ids), inArray(c.status, FINAL_CORRECTIONS)))
    .orderBy(asc(c.id))
    .for("share"); // payroll may point at it at the same moment
  if (held.length !== ids.length) throw new ChangedMeanwhile();
}

const ORDER_NUMBER_ON_LINE = ", ordernummer ";
/** On one line: it goes into the subject of a mail. */
const orderNumber = (column: SQLWrapper) => sql<string | null>`nullif(trim(regexp_replace(${column}, '\\s+', ' ', 'g')), '')`;

/**
 * The order numbers the client gave with its shifts. One number for all shifts on the draft is the
 * order number of the invoice. Different ones stand on the lines of their hours. What the office made
 * of it on the draft stays, also when it took the number off.
 */
async function placeOrderNumbers(invoiceId: string, tx: TxConn): Promise<void> {
  const onShifts = await tx
    .selectDistinct({ reference: orderNumber(shifts.clientReference) })
    .from(invoiceLines)
    .innerJoin(shiftHours, eq(shiftHours.id, invoiceLines.shiftHoursId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(and(eq(invoiceLines.invoiceId, invoiceId), eq(invoiceLines.kind, "hours")));
  const numbers = onShifts.map((row) => row.reference);
  if (!numbers.some(Boolean)) return;

  const [invoice] = await tx.select({ now: invoices.clientReference }).from(invoices).where(eq(invoices.id, invoiceId));
  const typed = invoice!.now !== null && !numbers.includes(invoice!.now);
  if (typed) return;
  const one = numbers.length === 1 ? numbers[0]! : null;
  await tx.update(invoices).set({ clientReference: one }).where(eq(invoices.id, invoiceId));
  if (one) return;
  await tx.execute(sql`
    update invoice_lines line
    set description = line.description || ${ORDER_NUMBER_ON_LINE} || ${orderNumber(sql`shift.client_reference`)}
    from shift_hours hours join shifts shift on shift.id = hours.shift_id
    where line.invoice_id = ${invoiceId} and line.kind = 'hours' and hours.id = line.shift_hours_id
      and ${orderNumber(sql`shift.client_reference`)} is not null and strpos(line.description, ${ORDER_NUMBER_ON_LINE}) = 0
  `);
}

/**
 * Void a draft (e.g. wrong period). An issued invoice can't be voided, whether it left or not:
 * that takes a credit invoice. Atomic + audited; frees its hours and receipts to re-invoice. Of a
 * credit invoice that is still a draft: frees the lines it was going to take back.
 */
export async function voidInvoice(args: {
  invoiceId: string;
  actorUserId: string;
  reason?: string;
  /** Only when it still adds up to this. */
  seenTotalCents?: number;
}): Promise<{ ok: true; wasCredit: boolean } | { ok: false; error: string }> {
  const auditBase = await stampFromRequest({
    userId: args.actorUserId,
    action: "invoices.voided",
    resource: "invoices",
    resourceId: args.invoiceId,
    after: args.reason ? { reason: args.reason } : undefined,
  });
  const voided = await withTx(async (tx) => {
    const [u] = await tx
      .update(invoices)
      .set({
        status: "void",
        notes: args.reason ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(invoices.id, args.invoiceId), isOpenDraft, args.seenTotalCents === undefined ? undefined : eq(invoices.totalCents, args.seenTotalCents)))
      .returning({ creditsInvoiceId: invoices.creditsInvoiceId });
    if (!u) return null;
    await releaseLines(eq(invoiceLines.invoiceId, args.invoiceId), tx);
    await recordAuditCore(auditBase, tx);
    return u;
  });
  return voided ? { ok: true, wasCredit: voided.creditsInvoiceId !== null } : { ok: false, error: "not_voidable" };
}
