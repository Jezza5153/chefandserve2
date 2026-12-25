/**
 * Changing hours that are already approved.
 *
 * The approved row stays as it is: that is what the client signed, what the chef got a mail about,
 * and what a batch or an invoice was made from. A correction is a row of its own. It holds the hours
 * as they are from now on, the difference in money with the hours as they were, who did it and why.
 * The last one says how the hours stand, and the next correction starts from there.
 *
 * Where the difference goes: for the chef to a payroll batch (`./payroll`), for the client to the
 * first invoice that is made (`./invoicing`). A batch or an invoice that exists never changes.
 *
 * A correction is final when it is made ('approved'). Hours that lapse take their corrections with
 * them ('rejected').
 *
 * What was written on an invoice or in a batch is never worked out again: a difference is counted from
 * the amount that stands there. And the client gets nothing back twice: what a credit invoice took back
 * for good is not in the difference.
 *
 * Chef and client hear of it, and read the new figures, with HOURS_CORRECTION_NOTICE_ENABLED on. As
 * long as it is off nobody gets a message: the office reads that on the screen, and tells it. A client
 * whose hours were credited for good hears nothing, because that client does not pay them.
 */
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import { HoursCorrectedEmail } from "@/emails/HoursCorrectedEmail";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  invoiceLines,
  invoices,
  payrollBatchLines,
  shiftHourCorrections,
  shiftHours,
  shifts,
  users,
  type ShiftHours,
} from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { billedHoursCents, correctionCreditedForGood, hoursCreditedForGood, surchargesCreditedForGood } from "@/lib/domain/invoicing";
import { paidHoursCents } from "@/lib/domain/payroll";
import { berekenToeslagenVoorUren, chefSurchargeCents, clientSurchargeCents } from "@/lib/domain/surcharges";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { computeChefAmountCents, formatShiftDay, hoursCentsAsWritten } from "@/lib/hours-labels";
import { createNotification, recordEmailMessage } from "@/lib/integrations";

type Conn = typeof db | TxConn;

/** What was worked and what it costs. */
export type HoursFigures = Pick<
  ShiftHours,
  "startedAt" | "endedAt" | "breakMinutes" | "workedMinutes" | "chefRateCents" | "clientRateCents"
> & { chefSurchargeCents: number; clientSurchargeCents: number };

type Worked = Omit<HoursFigures, "chefSurchargeCents" | "clientSurchargeCents">;

/** With the surcharge. Whole cents, excluding VAT. */
type HoursAmounts = { chefCents: number; clientCents: number };

/** What a correction made of an amount for the client. */
type Step = { from: number; to: number };

/**
 * What credit invoices took back for good from hours that are still billed. It is part of `clientCents`,
 * as the invoice it was on did not change, but the client does not pay it.
 */
type Credited = {
  /** The rules of the surcharges that were stored with the approval, and what those come to. */
  rules: string[];
  rulesCents: number;
  /** The corrections that were credited: what they come to, and what they changed for the hours and for the surcharge. */
  correctionsCents: number;
  hours: Step[];
  surcharge: Step[];
};

export type CurrentHours = HoursFigures &
  HoursAmounts & {
    /** What the hours cost the client, without surcharge and whatever was credited. */
    clientHoursCents: number;
    credited: Credited;
    hoursId: string;
    shiftId: string;
    status: ShiftHours["status"];
    /** The correction that made the hours what they are now, or null when nobody corrected them. */
    lastCorrectionId: string | null;
  };

const sumOf = <T>(rows: T[], cents: (row: T) => number) => rows.reduce((sum, row) => sum + cents(row), 0);

/** The part of the amount for the client that a credit invoice took back for good. */
export const creditedCents = ({ credited }: CurrentHours): number => credited.rulesCents + credited.correctionsCents;

/**
 * What the client pays of an amount when these steps were credited for good, the oldest first. The credit
 * invoice undid the step, so between its two amounts the client keeps paying what it was before. Outside it
 * every cent counts. Two steps can overlap: the second one starts from what the first one left.
 */
function owed(cents: number, credited: Step[]): number {
  const step = credited.at(-1);
  if (!step) return cents;
  const before = (amount: number) => owed(amount, credited.slice(0, -1));
  const inStep = Math.min(Math.max(cents, Math.min(step.from, step.to)), Math.max(step.from, step.to));
  return before(cents) + before(step.from) - before(inStep);
}

/** The hours at their rate. As long as time and rate stay the same, so does what was written down for them. */
function hoursCentsAfter(rate: "chefRateCents" | "clientRateCents", was: HoursFigures, wasCents: number, now: Worked): number {
  return now.workedMinutes === was.workedMinutes && now[rate] === was[rate]
    ? wasCents
    : computeChefAmountCents(now.workedMinutes, now[rate]);
}

const isFinal = eq(shiftHourCorrections.status, "approved");

/** The hours as they were approved, before any correction. */
async function approvedHoursOf(hoursIds: string[], conn: Conn): Promise<Map<string, CurrentHours>> {
  const rows = await conn
    .select({
      hoursId: shiftHours.id,
      shiftId: shiftHours.shiftId,
      status: shiftHours.status,
      startedAt: shiftHours.startedAt,
      endedAt: shiftHours.endedAt,
      breakMinutes: shiftHours.breakMinutes,
      workedMinutes: shiftHours.workedMinutes,
      chefRateCents: shiftHours.chefRateCents,
      clientRateCents: shiftHours.clientRateCents,
      chefSurchargeCents,
      clientSurchargeCents,
      paidCents: paidHoursCents,
      billedCents: billedHoursCents,
    })
    .from(shiftHours)
    .where(inArray(shiftHours.id, hoursIds));
  const taken = await surchargesCreditedForGood(hoursIds, conn);
  return new Map(
    rows.map(({ paidCents, billedCents, ...row }) => {
      const paid = paidCents === null ? null : paidCents - row.chefSurchargeCents;
      const surcharges = taken.get(row.hoursId) ?? [];
      const clientHoursCents = hoursCentsAsWritten(row.workedMinutes, row.clientRateCents, billedCents);
      const hours: CurrentHours = {
        ...row,
        chefCents: hoursCentsAsWritten(row.workedMinutes, row.chefRateCents, paid) + row.chefSurchargeCents,
        clientHoursCents,
        clientCents: clientHoursCents + row.clientSurchargeCents,
        credited: {
          rules: surcharges.map((t) => t.code),
          rulesCents: sumOf(surcharges, (t) => t.clientAmountCents),
          correctionsCents: 0,
          hours: [],
          surcharge: [],
        },
        lastCorrectionId: null,
      };
      return [row.hoursId, hours];
    }),
  );
}

/**
 * How hours stand now, corrections included, per hours row. Unknown ids are not in the map. The amounts
 * are those of the approval plus the difference of every correction: what is paid and billed for them.
 */
export async function currentHoursOf(hoursIds: string[], conn: Conn = db): Promise<Map<string, CurrentHours>> {
  if (hoursIds.length === 0) return new Map();
  const current = await approvedHoursOf(hoursIds, conn);

  const corrections = await conn
    .select({ correction: shiftHourCorrections, credited: correctionCreditedForGood })
    .from(shiftHourCorrections)
    .where(and(inArray(shiftHourCorrections.originalShiftHoursId, hoursIds), isFinal))
    .orderBy(asc(shiftHourCorrections.createdAt), asc(shiftHourCorrections.id));
  for (const { correction: c, credited } of corrections) {
    const was = current.get(c.originalShiftHoursId)!;
    const figures: HoursFigures = {
      startedAt: c.newStartedAt ?? was.startedAt,
      endedAt: c.newEndedAt ?? was.endedAt,
      breakMinutes: c.newBreakMinutes ?? was.breakMinutes,
      workedMinutes: c.newWorkedMinutes ?? was.workedMinutes,
      chefRateCents: c.newChefRateCents ?? was.chefRateCents,
      clientRateCents: c.newClientRateCents ?? was.clientRateCents,
      chefSurchargeCents: c.newChefSurchargeCents ?? was.chefSurchargeCents,
      clientSurchargeCents: c.newClientSurchargeCents ?? was.clientSurchargeCents,
    };
    const clientHoursCents = hoursCentsAfter("clientRateCents", was, was.clientHoursCents, figures);
    current.set(was.hoursId, {
      ...was,
      ...figures,
      clientHoursCents,
      chefCents: was.chefCents + (c.deltaChefAmountCents ?? 0),
      clientCents: was.clientCents + (c.deltaClientAmountCents ?? 0),
      credited: credited
        ? {
            ...was.credited,
            correctionsCents: was.credited.correctionsCents + (c.deltaClientAmountCents ?? 0),
            hours: [...was.credited.hours, { from: was.clientHoursCents, to: clientHoursCents }],
            surcharge: [...was.credited.surcharge, { from: was.clientSurchargeCents, to: figures.clientSurchargeCents }],
          }
        : was.credited,
      lastCorrectionId: c.id,
    });
  }
  return current;
}

/** The same for one hours row, or null when it does not exist. */
export async function currentHours(hoursId: string, conn: Conn = db): Promise<CurrentHours | null> {
  return (await currentHoursOf([hoursId], conn)).get(hoursId) ?? null;
}

/** Do chefs and clients read corrections, and hear of them? Until then they see what was approved. */
export const correctionsAreTold = (): boolean => env.HOURS_CORRECTION_NOTICE_ENABLED === "true";

/** Whose amount: a chef never hears what the client pays, and a client never what the chef earns. */
type Side = keyof HoursAmounts;

/** Something in the times or in the amount of this side is different now. */
export function changedFor(side: Side, was: HoursFigures & HoursAmounts, now: HoursFigures & HoursAmounts): boolean {
  return (
    was[side] !== now[side] ||
    was.workedMinutes !== now.workedMinutes ||
    was.breakMinutes !== now.breakMinutes ||
    !sameMoment(was.startedAt, now.startedAt) ||
    !sameMoment(was.endedAt, now.endedAt)
  );
}

/**
 * For a page of a chef or client: how the hours stand that were corrected in a way this side may read. The
 * client reads what the client pays, and nothing new about hours that were credited for good.
 */
export async function correctedHoursOf(hoursIds: string[], side: Side): Promise<Map<string, CurrentHours>> {
  if (!correctionsAreTold() || hoursIds.length === 0) return new Map();
  const approved = await approvedHoursOf(hoursIds, db);
  const current = await currentHoursOf(hoursIds);
  const unpaid = side === "clientCents" ? await creditedForGoodAmong(hoursIds) : new Set<string>();
  return new Map(
    [...current]
      .filter(([id, now]) => !unpaid.has(id) && changedFor(side, approved.get(id)!, now))
      .map(([id, now]) => [
        id,
        {
          ...now,
          clientCents: now.clientCents - creditedCents(now),
          clientSurchargeCents: owed(now.clientSurchargeCents, now.credited.surcharge) - now.credited.rulesCents,
        },
      ]),
  );
}

/**
 * The amounts of hours before any correction, for a page of a chef or client: as they were paid or billed
 * when they were. The client's amount is without the surcharges that a credit invoice took back for good.
 */
export async function approvedAmountsOf(
  hoursIds: string[],
): Promise<Map<string, HoursAmounts & Pick<CurrentHours, "clientSurchargeCents">>> {
  if (hoursIds.length === 0) return new Map();
  return new Map(
    [...(await approvedHoursOf(hoursIds, db))].map(([id, was]) => [
      id,
      {
        chefCents: was.chefCents,
        clientCents: was.clientCents - was.credited.rulesCents,
        clientSurchargeCents: was.clientSurchargeCents - was.credited.rulesCents,
      },
    ]),
  );
}

async function creditedForGoodAmong(hoursIds: string[]): Promise<Set<string>> {
  const rows = await db
    .select({ id: shiftHours.id })
    .from(shiftHours)
    .where(and(inArray(shiftHours.id, hoursIds), hoursCreditedForGood));
  return new Set(rows.map((row) => row.id));
}

/** What the office typed. */
export type HoursChange = Pick<
  HoursFigures,
  "startedAt" | "endedAt" | "breakMinutes" | "chefRateCents" | "clientRateCents"
> & {
  /** Nobody worked: the hours go to zero, and the times on the screen do not count. */
  notWorked?: boolean;
};

export type CorrectionRefusal =
  | "not-approved"
  | "end-before-start"
  /** The break takes up all the time. */
  | "nothing-left"
  | "no-rate"
  | "nothing-changed";

export type CorrectionPreview = {
  before: CurrentHours;
  after: HoursFigures & HoursAmounts;
  /** New amount minus old amount. */
  chefDeltaCents: number;
  clientDeltaCents: number;
  /** The surcharge rules give something else for the hours as they stand than when they were stored. */
  rulesChanged: boolean;
};

type CorrectionType = "time_change" | "break_change" | "rate_change" | "void" | "manual_adjustment";

const sameMoment = (a: Date, b: Date) => a.getTime() === b.getTime();

/**
 * The surcharge for these hours with the rules of today. A surcharge that was credited for good stays what
 * it was in the amount for the client: that is what the credit invoice took back, no more and no less.
 */
async function surchargesToday({ shiftId, credited }: CurrentHours, worked: Worked, conn: Conn): Promise<HoursAmounts> {
  const found = worked.workedMinutes > 0 ? await berekenToeslagenVoorUren({ ...worked, shiftId }, conn) : [];
  return {
    chefCents: sumOf(found, (s) => s.chefAmountCents),
    clientCents: credited.rulesCents + sumOf(found.filter((s) => !credited.rules.includes(s.code)), (s) => s.clientAmountCents),
  };
}

/** What hours that are not approved yet come to, with the surcharge that the approval adds. */
export async function amountsWhenApproved(hours: CurrentHours, worked: Worked = hours): Promise<HoursAmounts> {
  const surcharge = await surchargesToday(hours, worked, db);
  return {
    chefCents: computeChefAmountCents(worked.workedMinutes, worked.chefRateCents) + surcharge.chefCents,
    clientCents: computeChefAmountCents(worked.workedMinutes, worked.clientRateCents) + surcharge.clientCents,
  };
}

/** What this change makes of the hours, with the surcharge rules of today. Writes nothing. */
async function workOut(
  before: CurrentHours,
  change: HoursChange,
  conn: Conn,
): Promise<{ ok: true; type: CorrectionType; preview: CorrectionPreview } | { ok: false; reason: CorrectionRefusal }> {
  if (before.status !== "admin_approved" && before.status !== "exported") return { ok: false, reason: "not-approved" };
  const { startedAt, endedAt, chefRateCents, clientRateCents, ...rest } = change.notWorked ? before : change;
  const breakMinutes = Math.max(0, rest.breakMinutes);
  const minutes = Math.floor((endedAt.getTime() - startedAt.getTime()) / 60000) - breakMinutes;
  if (!change.notWorked) {
    if (endedAt.getTime() <= startedAt.getTime()) return { ok: false, reason: "end-before-start" };
    if (minutes <= 0) return { ok: false, reason: "nothing-left" };
    if (!(chefRateCents > 0 && clientRateCents > 0)) return { ok: false, reason: "no-rate" };
  }
  const workedMinutes = change.notWorked ? 0 : minutes;
  const worked: Worked = { startedAt, endedAt, breakMinutes, workedMinutes, chefRateCents, clientRateCents };

  const surcharge = await surchargesToday(before, worked, conn);
  const chefHours = before.chefCents - before.chefSurchargeCents;
  const chefDeltaCents =
    hoursCentsAfter("chefRateCents", before, chefHours, worked) - chefHours + surcharge.chefCents - before.chefSurchargeCents;
  // Counted from what the client pays now: what went off twice, with an earlier correction and with a credit
  // invoice after it, comes back here.
  const { credited } = before;
  const clientPays =
    workedMinutes === 0
      ? 0
      : owed(hoursCentsAfter("clientRateCents", before, before.clientHoursCents, worked), credited.hours) +
        owed(surcharge.clientCents, credited.surcharge) -
        credited.rulesCents;
  const clientDeltaCents = clientPays - (before.clientCents - creditedCents(before));

  const again = await surchargesToday(before, before, conn);
  const after: CorrectionPreview["after"] = {
    ...worked,
    chefSurchargeCents: surcharge.chefCents,
    clientSurchargeCents: surcharge.clientCents,
    chefCents: before.chefCents + chefDeltaCents,
    clientCents: before.clientCents + clientDeltaCents,
  };
  const preview: CorrectionPreview = {
    before,
    after,
    chefDeltaCents,
    clientDeltaCents,
    rulesChanged:
      again.chefCents !== before.chefSurchargeCents ||
      // After a credit invoice another amount for the client need not come from the rules.
      (creditedCents(before) === 0 && again.clientCents !== before.clientSurchargeCents),
  };

  const type: CorrectionType | null =
    after.workedMinutes === 0 && before.workedMinutes !== 0
      ? "void"
      : (after.workedMinutes !== 0 && before.workedMinutes === 0) ||
          !sameMoment(after.startedAt, before.startedAt) ||
          !sameMoment(after.endedAt, before.endedAt)
        ? "time_change"
        : after.breakMinutes !== before.breakMinutes
          ? "break_change"
          : after.chefRateCents !== before.chefRateCents || after.clientRateCents !== before.clientRateCents
            ? "rate_change"
            : preview.chefDeltaCents || preview.clientDeltaCents
              ? "manual_adjustment" // the surcharge rules are different now, or something went off twice
              : null;
  return type ? { ok: true, type, preview } : { ok: false, reason: "nothing-changed" };
}

/** What a correction would do, to show before somebody presses the button. Writes nothing. */
export async function previewCorrection(
  args: { hoursId: string } & HoursChange,
): Promise<{ ok: true; preview: CorrectionPreview } | { ok: false; reason: CorrectionRefusal }> {
  const before = await currentHours(args.hoursId);
  return before ? workOut(before, args, db) : { ok: false, reason: "not-approved" };
}

export type CorrectionSaved =
  | { ok: true; correctionId: string; preview: CorrectionPreview }
  | { ok: false; reason: CorrectionRefusal | "reason-too-short" | "changed-meanwhile" };

/**
 * Correct approved hours. Auth is the caller's job: the right is `hours.approve`.
 *
 * `basedOn` is the last correction the screen knew (null: none), and `seen` the differences it
 * showed. When either is no longer so nothing is saved: the person has to look again first.
 */
export async function correctApprovedHours(
  args: {
    hoursId: string;
    /** For the office itself: chef and client do not read it. */
    reason: string;
    basedOn: string | null;
    seen?: { chefDeltaCents: number; clientDeltaCents: number };
    actorUserId: string;
  } & HoursChange,
): Promise<CorrectionSaved> {
  const reason = args.reason.trim().slice(0, 1000);
  if (reason.length < 3) return { ok: false, reason: "reason-too-short" };

  const audit = await stampFromRequest({
    userId: args.actorUserId,
    action: "shift_hours.corrected",
    resource: "shift_hours",
    resourceId: args.hoursId,
  });
  const saved = await withTx(async (tx): Promise<CorrectionSaved> => {
    // Two corrections of the same hours wait for each other here, and so does a payroll batch.
    await tx.select({ id: shiftHours.id }).from(shiftHours).where(eq(shiftHours.id, args.hoursId)).for("update");
    const before = await currentHours(args.hoursId, tx);
    if (!before) return { ok: false, reason: "not-approved" };
    if (before.lastCorrectionId !== args.basedOn) return { ok: false, reason: "changed-meanwhile" };
    const worked = await workOut(before, args, tx);
    if (!worked.ok) return worked;
    const { after, chefDeltaCents, clientDeltaCents } = worked.preview;
    if (args.seen && (args.seen.chefDeltaCents !== chefDeltaCents || args.seen.clientDeltaCents !== clientDeltaCents)) {
      return { ok: false, reason: "changed-meanwhile" };
    }

    const [row] = await tx
      .insert(shiftHourCorrections)
      .values({
        originalShiftHoursId: args.hoursId,
        correctionType: worked.type,
        reason,
        deltaWorkedMinutes: after.workedMinutes - before.workedMinutes,
        deltaChefAmountCents: chefDeltaCents,
        deltaClientAmountCents: clientDeltaCents,
        newStartedAt: after.startedAt,
        newEndedAt: after.endedAt,
        newBreakMinutes: after.breakMinutes,
        newWorkedMinutes: after.workedMinutes,
        newChefRateCents: after.chefRateCents,
        newClientRateCents: after.clientRateCents,
        newChefSurchargeCents: after.chefSurchargeCents,
        newClientSurchargeCents: after.clientSurchargeCents,
        status: "approved",
        createdBy: args.actorUserId,
        approvedBy: args.actorUserId,
        approvedAt: new Date(),
        // The order counts, and `now()` is the start of a transaction that may have waited.
        createdAt: sql`clock_timestamp()`,
      })
      .returning({ id: shiftHourCorrections.id });
    await recordAuditCore({ ...audit, before, after: { ...(audit.after as object), ...after, reason, correctionId: row.id } }, tx);
    return { ok: true, correctionId: row.id, preview: worked.preview };
  });
  if (saved.ok && correctionsAreTold()) {
    // The correction stands: a mail that fails does not undo it.
    await tellOfCorrection(args.hoursId, saved.preview).catch((e) => console.error("[hours-correction] not told:", e));
  }
  return saved;
}

/** Can a mail or a bell get to them? A chef or client can have no address and no login. */
export async function correctionReaches(hoursId: string): Promise<{ chef: boolean; client: boolean }> {
  const [who] = await db
    .select({
      clientId: shiftHours.clientId,
      chef: sql<boolean>`${chefs.userId} is not null or coalesce(${chefs.email}, '') <> ''`,
      clientHasLogin: sql<boolean>`${clients.userId} is not null`,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .where(eq(shiftHours.id, hoursId));
  if (!who) return { chef: false, client: false };
  return { chef: who.chef, client: who.clientHasLogin || (await recipientsForClient(who.clientId, "hours_approved")).length > 0 };
}

/**
 * Mail and bell for the chef and the client, each only when something changed for them: what one side
 * earns or pays is never told to the other. The reason is for the office and is not in it. A client who
 * got the hours back for good pays nothing for them, so new amounts say nothing to that client.
 */
async function tellOfCorrection(hoursId: string, { before, after }: CorrectionPreview): Promise<void> {
  const [who] = await db
    .select({
      shiftId: shiftHours.shiftId,
      placementId: shiftHours.placementId,
      clientId: shiftHours.clientId,
      startsAt: shifts.startsAt,
      chefName: chefs.fullName,
      chefEmail: chefs.email,
      chefUserId: chefs.userId,
      clientName: clients.companyName,
      clientUserId: clients.userId,
      creditedForGood: hoursCreditedForGood,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .where(eq(shiftHours.id, hoursId));
  if (!who) return;

  const day = formatShiftDay(who.startsAt);

  const tell = async (side: {
    to: string[];
    userId: string | null;
    page: string;
    title: string;
    mail: Pick<Parameters<typeof HoursCorrectedEmail>[0], "reader" | "recipientName" | "otherName">;
    /** What this side gets or pays of an amount. */
    amount: (figures: HoursAmounts) => number;
  }) => {
    if (side.userId) {
      await createNotification({
        userId: side.userId,
        type: "hours_corrected",
        title: side.title,
        body: `${side.mail.otherName}, ${day}. Bekijk hoe de uren nu staan.`,
        actionUrl: side.page,
        entityType: "shift_hours",
        entityId: hoursId,
      });
    }
    if (side.to.length === 0) return;
    const send = await sendEmail({
      to: side.to,
      subject: `${side.title}: ${day}`,
      react: HoursCorrectedEmail({
        ...side.mail,
        shiftDay: day,
        was: { ...before, amountCents: side.amount(before) },
        now: { ...after, amountCents: side.amount(after) },
        pageUrl: `${env.NEXT_PUBLIC_APP_URL}${side.page}`,
      }),
    });
    if (!send.ok) return;
    for (const toEmail of side.to) {
      await recordEmailMessage({
        providerMessageId: send.id,
        toEmail,
        template: "HoursCorrectedEmail",
        eventKey: "hours_corrected",
        entityType: "shift_hours",
        entityId: hoursId,
        userId: side.userId ?? undefined,
      });
    }
  };

  const told = [];
  if (changedFor("chefCents", before, after)) {
    told.push(
      tell({
        to: who.chefEmail ? [who.chefEmail] : [],
        userId: who.chefUserId,
        page: `/chef/hours/${who.placementId}`,
        title: "Je uren zijn gecorrigeerd",
        mail: { reader: "chef", recipientName: who.chefName, otherName: who.clientName },
        amount: ({ chefCents }) => chefCents,
      }),
    );
  }
  if (!who.creditedForGood && changedFor("clientCents", before, after)) {
    told.push(
      recipientsForClient(who.clientId, "hours_approved").then((to) =>
        tell({
          to,
          userId: who.clientUserId,
          page: `/client/shifts/${who.shiftId}/hours`,
          title: `Uren van ${who.chefName} zijn gecorrigeerd`,
          mail: { reader: "client", recipientName: who.clientName, otherName: who.chefName },
          amount: ({ clientCents }) => clientCents - creditedCents(before),
        }),
      ),
    );
  }
  // One side that fails does not keep the other from hearing it.
  for (const result of await Promise.allSettled(told)) {
    if (result.status === "rejected") console.error("[hours-correction] not told:", result.reason);
  }
}

/** Every correction of one hours row with who, why and where the difference went, the oldest first. */
export async function listCorrections(hoursId: string) {
  return db
    .select({
      id: shiftHourCorrections.id,
      type: shiftHourCorrections.correctionType,
      reason: shiftHourCorrections.reason,
      madeAt: shiftHourCorrections.createdAt,
      madeBy: users.name,
      startedAt: shiftHourCorrections.newStartedAt,
      endedAt: shiftHourCorrections.newEndedAt,
      breakMinutes: shiftHourCorrections.newBreakMinutes,
      workedMinutes: shiftHourCorrections.newWorkedMinutes,
      chefRateCents: shiftHourCorrections.newChefRateCents,
      clientRateCents: shiftHourCorrections.newClientRateCents,
      chefDeltaCents: sql<number>`coalesce(${shiftHourCorrections.deltaChefAmountCents}, 0)`.mapWith(Number),
      clientDeltaCents: sql<number>`coalesce(${shiftHourCorrections.deltaClientAmountCents}, 0)`.mapWith(Number),
      /** The payroll batch the chef's part is in, or null. */
      batchId: payrollBatchLines.batchId,
      /** The invoice the client's part is on, or null. */
      invoiceNumber: invoices.number,
    })
    .from(shiftHourCorrections)
    .leftJoin(users, eq(users.id, shiftHourCorrections.createdBy))
    .leftJoin(
      payrollBatchLines,
      and(eq(payrollBatchLines.correctionId, shiftHourCorrections.id), ne(payrollBatchLines.status, "void")),
    )
    .leftJoin(
      invoiceLines,
      and(
        eq(invoiceLines.correctionId, shiftHourCorrections.id),
        isNull(invoiceLines.releasedAt),
        isNull(invoiceLines.creditsLineId),
      ),
    )
    .leftJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
    .where(and(eq(shiftHourCorrections.originalShiftHoursId, hoursId), isFinal))
    .orderBy(asc(shiftHourCorrections.createdAt), asc(shiftHourCorrections.id));
}
