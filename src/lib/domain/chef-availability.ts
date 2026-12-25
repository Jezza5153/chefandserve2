/**
 * The days of a chef. No row for a day means unknown, `available: false` means the chef cannot
 * work, `available: true` means the chef said yes ("Deze dagen kan ik werken").
 *
 * `source` says who set the day: the chef, the office, or time off that was approved. A chef
 * changes only own days. Nobody is taken off a shift by a day that is set here.
 */
import { and, eq, gte, inArray, lt, lte, ne, or } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { recordChefEvent } from "@/lib/chef-events";
import { db } from "@/lib/db/client";
import { chefAvailability, clients, placements, shifts } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import {
  addDaysToKey,
  amsterdamCalendarDayUTC,
  amsterdamDayKey,
  amsterdamMidnightUtc,
  daysBetweenKeys,
  formatDutchDay,
} from "@/lib/dutch-time";

/* ----- cannot work, or can again ---------------------------------------------- */

export type DaySource = (typeof chefAvailability.$inferSelect)["source"];
export type BookedShift = { shiftId: string; startsAt: Date; endsAt: Date; client: string };

export type SetDaysResult =
  | {
      ok: true;
      /** Days that were changed. Days before today never are. */
      days: number;
      /** Days that stay blocked because the office set them. Only when a chef frees days. */
      kept: number;
      /** Shifts on the blocked days that the chef already said yes to. They stay as they are. */
      booked: BookedShift[];
    }
  | { ok: false; error: "bad-dates" | "too-many-days" };

/** What is wrong with a period of Dutch days ("YYYY-MM-DD"), both ends included. */
export function periodProblem(from: string, to: string): "bad-dates" | "too-many-days" | null {
  const isDay = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(key) && addDaysToKey(key, 0) === key;
  if (!isDay(from) || !isDay(to) || to < from) return "bad-dates";
  return daysBetweenKeys(from, to) >= 366 ? "too-many-days" : null;
}

/** Every Dutch day of a period, both ends included. */
export const daysOf = (from: string, to: string) =>
  Array.from({ length: daysBetweenKeys(from, to) + 1 }, (_, i) => addDaysToKey(from, i));

/** "ma 5 jul 2027 t/m vr 9 jul 2027", or the one day. */
export function periodInWords(from: string, to: string): string {
  const day = (key: string) => formatDutchDay(key, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  return from === to ? day(from) : `${day(from)} t/m ${day(to)}`;
}

/** Why a period was not taken, for the office. */
export const PERIOD_PROBLEMS = {
  "bad-dates": "Kies een eerste en een laatste dag. De laatste kan niet voor de eerste liggen.",
  "too-many-days": "Kies hooguit een jaar.",
  past: "Deze dagen zijn al voorbij.",
};

/** Whose days are taken over by a new block. Approved time off says more than a block of the office. */
const TAKES_OVER: Record<DaySource, DaySource[]> = {
  chef: ["chef"],
  office: ["chef", "office"],
  time_off: ["chef", "office", "time_off"],
};

/**
 * Block or free these days, inside the transaction of the caller, and say how many changed.
 * Days before today are left out. Freeing takes the block away; a day the chef confirmed stays.
 */
export async function writeChefDays(
  tx: TxConn,
  args: { chefId: string; days: string[]; state: "blocked" | "free"; source: DaySource },
): Promise<number> {
  const { chefId, source } = args;
  const today = amsterdamDayKey(new Date());
  const dates = args.days.filter((d) => d >= today).map((d) => new Date(d));
  if (dates.length === 0) return 0;
  if (args.state === "blocked") {
    const blocked = await tx
      .insert(chefAvailability)
      .values(dates.map((date) => ({ chefId, date, available: false, source })))
      .onConflictDoUpdate({
        target: [chefAvailability.chefId, chefAvailability.date],
        set: { available: false, source },
        setWhere: or(eq(chefAvailability.available, true), inArray(chefAvailability.source, TAKES_OVER[source])),
      })
      .returning({ id: chefAvailability.id });
    return blocked.length;
  }
  const freed = await tx
    .delete(chefAvailability)
    .where(
      and(
        eq(chefAvailability.chefId, chefId),
        eq(chefAvailability.available, false),
        inArray(chefAvailability.date, dates),
        source === "chef" ? eq(chefAvailability.source, "chef") : undefined,
      ),
    )
    .returning({ id: chefAvailability.id });
  return freed.length;
}

type DaysChange = {
  chefId: string;
  state: "blocked" | "free";
  /** Who does this. Decides which days may change. */
  source: DaySource;
  actorUserId: string;
};

/** Write the days with their audit line. Nothing changed: no line. */
async function saveDays(change: DaysChange, days: string[], action: string): Promise<number> {
  const { chefId, state, source } = change;
  const after = { from: days[0], to: days.at(-1), state, source };
  const audit = await stampFromRequest({
    userId: change.actorUserId,
    action,
    resource: "chef_availability",
    resourceId: chefId,
    after,
  });
  const changed = await withTx(async (tx) => {
    const n = await writeChefDays(tx, { chefId, days, state, source });
    if (n > 0) await recordAuditCore({ ...audit, after: { ...(audit.after as object), days: n } }, tx);
    return n;
  });
  if (changed > 0 && source === "chef") {
    await recordChefEvent({
      chefId,
      eventType: "availability_updated",
      entityType: "chef_availability",
      entityId: chefId,
      payload: { ...after, days: changed },
    });
  }
  return changed;
}

/** Block or free a period. `from` and `to` are Dutch days, both included. */
export async function setChefDays(args: DaysChange & { from: string; to: string }): Promise<SetDaysResult> {
  const { from, to, ...change } = args;
  const error = periodProblem(from, to);
  if (error) return { ok: false, error };
  const today = amsterdamDayKey(new Date());
  const first = from < today ? today : from;
  if (first > to) return { ok: true, days: 0, kept: 0, booked: [] };

  const action = from === to ? "chef.availability_updated" : "chef.availability_range_updated";
  const days = await saveDays(change, daysOf(first, to), action);
  if (change.state === "blocked") {
    return { ok: true, days, kept: 0, booked: await bookedShifts([change.chefId], first, to) };
  }
  const kept = await db.$count(
    chefAvailability,
    and(
      eq(chefAvailability.chefId, change.chefId),
      eq(chefAvailability.available, false),
      gte(chefAvailability.date, new Date(first)),
      lte(chefAvailability.date, new Date(to)),
    ),
  );
  return { ok: true, days, kept, booked: [] };
}

/** Who set a day, in words. */
export const SET_BY: Record<DaySource, string> = {
  chef: "door de chef",
  office: "door het kantoor",
  time_off: "goedgekeurd vrij",
};

/** Days in a row that say the same, both ends included, as Dutch day keys. */
export type SetPeriod = { from: string; to: string; available: boolean; source: DaySource };

/** What is set for this chef from today on, and by whom. A day that is not in here is not known. */
export async function setPeriods(chefId: string): Promise<SetPeriod[]> {
  const rows = await db
    .select({ date: chefAvailability.date, available: chefAvailability.available, source: chefAvailability.source })
    .from(chefAvailability)
    .where(and(eq(chefAvailability.chefId, chefId), gte(chefAvailability.date, new Date(amsterdamDayKey(new Date())))))
    .orderBy(chefAvailability.date);
  const periods: SetPeriod[] = [];
  for (const { date, available, source } of rows) {
    const day = date.toISOString().slice(0, 10);
    const last = periods.at(-1);
    if (last && last.available === available && last.source === source && addDaysToKey(last.to, 1) === day) last.to = day;
    else periods.push({ from: day, to: day, available, source });
  }
  return periods;
}

/** Block the same days as the chef blocked in the seven days before today, a week later. */
export async function repeatLastWeek(args: { chefId: string; userId: string }): Promise<void> {
  const today = amsterdamDayKey(new Date());
  const last = await db
    .select({ date: chefAvailability.date })
    .from(chefAvailability)
    .where(
      and(
        eq(chefAvailability.chefId, args.chefId),
        eq(chefAvailability.available, false),
        // Time off and days the office set were for that week only.
        eq(chefAvailability.source, "chef"),
        gte(chefAvailability.date, new Date(addDaysToKey(today, -7))),
        lt(chefAvailability.date, new Date(today)),
      ),
    )
    .orderBy(chefAvailability.date);
  if (last.length === 0) return;
  await saveDays(
    { chefId: args.chefId, state: "blocked", source: "chef", actorUserId: args.userId },
    last.map((r) => addDaysToKey(r.date.toISOString().slice(0, 10), 7)),
    "chef.availability_repeat_week",
  );
}

/** The shifts these chefs said yes to, or are confirmed on, that start on these Dutch days. */
export async function bookedShifts(
  chefIds: string[],
  from: string,
  to: string,
): Promise<(BookedShift & { chefId: string })[]> {
  if (chefIds.length === 0) return [];
  return db
    .select({
      chefId: placements.chefId,
      shiftId: shifts.id,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      client: clients.companyName,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        inArray(placements.chefId, chefIds),
        inArray(placements.status, ["accepted", "confirmed"]),
        ne(shifts.status, "cancelled"),
        gte(shifts.startsAt, amsterdamMidnightUtc(from)),
        lt(shifts.startsAt, amsterdamMidnightUtc(addDaysToKey(to, 1))),
      ),
    )
    .orderBy(shifts.startsAt);
}

/* ----- "Deze dagen kan ik werken" ---------------------------------------------- */

export type ConfirmDaysResult = { ok: true } | { ok: false; error: "no_days" | "failed" };

/**
 * Save which of the next seven days the chef can work. `days` ("YYYY-MM-DD") is the full list of
 * ticked days: a day in it is confirmed, an earlier confirmed day that is missing is withdrawn.
 * A day the chef blocked stays blocked, and days outside the seven are ignored.
 */
export async function confirmDays(args: {
  chefId: string;
  userId: string;
  days: string[];
}): Promise<ConfirmDaysResult> {
  const { chefId, userId } = args;
  const today = amsterdamCalendarDayUTC(new Date());
  const week = Array.from({ length: 7 }, (_, i) => new Date(today.getTime() + i * 86_400_000));
  const isTicked = (d: Date) => args.days.includes(d.toISOString().slice(0, 10));
  const ticked = week.filter(isTicked);
  const unticked = week.filter((d) => !isTicked(d));

  try {
    const audit = await stampFromRequest({
      userId,
      action: "chef.availability_confirmed",
      resource: "chef_availability",
      resourceId: chefId,
    });
    const saved = await withTx(async (tx) => {
      if (ticked.length > 0) {
        await tx
          .insert(chefAvailability)
          .values(ticked.map((date) => ({ chefId, date, available: true })))
          .onConflictDoNothing({ target: [chefAvailability.chefId, chefAvailability.date] });
      }
      const withdrawn =
        unticked.length === 0
          ? []
          : await tx
              .delete(chefAvailability)
              .where(
                and(
                  eq(chefAvailability.chefId, chefId),
                  eq(chefAvailability.available, true),
                  inArray(chefAvailability.date, unticked),
                ),
              )
              .returning({ id: chefAvailability.id });
      // Read back what stands: a ticked day may turn out to be blocked.
      const confirmed = await tx
        .select({ date: chefAvailability.date })
        .from(chefAvailability)
        .where(
          and(
            eq(chefAvailability.chefId, chefId),
            eq(chefAvailability.available, true),
            inArray(chefAvailability.date, week),
          ),
        )
        .orderBy(chefAvailability.date);
      if (confirmed.length === 0 && withdrawn.length === 0) return false;
      const days = confirmed.map((r) => r.date.toISOString().slice(0, 10));
      await recordAuditCore({ ...audit, after: { ...(audit.after as object | undefined), days } }, tx);
      return true;
    });
    if (!saved) return { ok: false, error: "no_days" };
  } catch (e) {
    console.error("[chef-availability] confirming days failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: "failed" };
  }

  await recordChefEvent({ chefId, eventType: "availability_updated", entityType: "availability" });
  return { ok: true };
}
