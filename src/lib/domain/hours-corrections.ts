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
 * Chef and client hear of it, and read the new figures, with HOURS_CORRECTION_NOTICE_ENABLED on. As
 * long as it is off nobody gets a message: the office reads that on the screen, and tells it.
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
import { berekenToeslagenVoorUren, chefSurchargeCents, clientSurchargeCents } from "@/lib/domain/surcharges";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { computeChefAmountCents, formatShiftDay } from "@/lib/hours-labels";
import { createNotification, recordEmailMessage } from "@/lib/integrations";

type Conn = typeof db | TxConn;

/** What was worked and what it costs. */
export type HoursFigures = Pick<
  ShiftHours,
  "startedAt" | "endedAt" | "breakMinutes" | "workedMinutes" | "chefRateCents" | "clientRateCents"
> & { chefSurchargeCents: number; clientSurchargeCents: number };

/** With the surcharge. Whole cents, excluding VAT. */
type HoursAmounts = { chefCents: number; clientCents: number };

export type CurrentHours = HoursFigures &
  HoursAmounts & {
    hoursId: string;
    shiftId: string;
    status: ShiftHours["status"];
    /** The correction that made the hours what they are now, or null when nobody corrected them. */
    lastCorrectionId: string | null;
  };

function amountsOf(f: HoursFigures): HoursAmounts {
  return {
    chefCents: computeChefAmountCents(f.workedMinutes, f.chefRateCents) + f.chefSurchargeCents,
    clientCents: computeChefAmountCents(f.workedMinutes, f.clientRateCents) + f.clientSurchargeCents,
  };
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
    })
    .from(shiftHours)
    .where(inArray(shiftHours.id, hoursIds));
  return new Map(rows.map((row) => [row.hoursId, { ...row, ...amountsOf(row), lastCorrectionId: null }]));
}

/** How hours stand now, corrections included, per hours row. Unknown ids are not in the map. */
export async function currentHoursOf(hoursIds: string[], conn: Conn = db): Promise<Map<string, CurrentHours>> {
  if (hoursIds.length === 0) return new Map();
  const current = await approvedHoursOf(hoursIds, conn);

  const corrections = await conn
    .select()
    .from(shiftHourCorrections)
    .where(and(inArray(shiftHourCorrections.originalShiftHoursId, hoursIds), isFinal))
    .orderBy(asc(shiftHourCorrections.createdAt), asc(shiftHourCorrections.id));
  for (const c of corrections) {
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
    current.set(was.hoursId, { ...was, ...figures, ...amountsOf(figures), lastCorrectionId: c.id });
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
function changedFor(side: Side, was: HoursFigures & HoursAmounts, now: HoursFigures & HoursAmounts): boolean {
  return (
    was[side] !== now[side] ||
    was.workedMinutes !== now.workedMinutes ||
    was.breakMinutes !== now.breakMinutes ||
    !sameMoment(was.startedAt, now.startedAt) ||
    !sameMoment(was.endedAt, now.endedAt)
  );
}

/** For a page of a chef or client: how the hours stand that were corrected in a way this side may read. */
export async function correctedHoursOf(hoursIds: string[], side: Side): Promise<Map<string, CurrentHours>> {
  if (!correctionsAreTold() || hoursIds.length === 0) return new Map();
  const approved = await approvedHoursOf(hoursIds, db);
  const current = await currentHoursOf(hoursIds);
  return new Map([...current].filter(([id, now]) => changedFor(side, approved.get(id)!, now)));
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

async function surchargesToday(shiftId: string, f: Omit<HoursFigures, "chefSurchargeCents" | "clientSurchargeCents">, conn: Conn) {
  const found = f.workedMinutes > 0 ? await berekenToeslagenVoorUren({ shiftId, ...f }, conn) : [];
  return {
    chefSurchargeCents: found.reduce((sum, s) => sum + s.chefAmountCents, 0),
    clientSurchargeCents: found.reduce((sum, s) => sum + s.clientAmountCents, 0),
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
  const worked = { startedAt, endedAt, breakMinutes, workedMinutes, chefRateCents, clientRateCents };
  const figures: HoursFigures = { ...worked, ...(await surchargesToday(before.shiftId, worked, conn)) };
  const after = { ...figures, ...amountsOf(figures) };
  const again = await surchargesToday(before.shiftId, before, conn);
  const preview: CorrectionPreview = {
    before,
    after,
    chefDeltaCents: after.chefCents - before.chefCents,
    clientDeltaCents: after.clientCents - before.clientCents,
    rulesChanged:
      again.chefSurchargeCents !== before.chefSurchargeCents || again.clientSurchargeCents !== before.clientSurchargeCents,
  };

  const type: CorrectionType | null =
    after.workedMinutes === 0
      ? before.workedMinutes === 0
        ? null
        : "void"
      : before.workedMinutes === 0 ||
          !sameMoment(after.startedAt, before.startedAt) ||
          !sameMoment(after.endedAt, before.endedAt)
        ? "time_change"
        : after.breakMinutes !== before.breakMinutes
          ? "break_change"
          : after.chefRateCents !== before.chefRateCents || after.clientRateCents !== before.clientRateCents
            ? "rate_change"
            : preview.chefDeltaCents || preview.clientDeltaCents
              ? "manual_adjustment" // only the surcharge rules are different now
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

/**
 * Mail and bell for the chef and the client, each only when something changed for them: what one side
 * earns or pays is never told to the other. The reason is for the office and is not in it.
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
    cents: Side;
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
        was: { ...before, amountCents: before[side.cents] },
        now: { ...after, amountCents: after[side.cents] },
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
        cents: "chefCents",
      }),
    );
  }
  if (changedFor("clientCents", before, after)) {
    told.push(
      recipientsForClient(who.clientId, "hours_approved").then((to) =>
        tell({
          to,
          userId: who.clientUserId,
          page: `/client/shifts/${who.shiftId}/hours`,
          title: `Uren van ${who.chefName} zijn gecorrigeerd`,
          mail: { reader: "client", recipientName: who.clientName, otherName: who.chefName },
          cents: "clientCents",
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
