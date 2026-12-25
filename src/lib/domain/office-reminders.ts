/**
 * "Mijn lijstje": what somebody at the office wants to be reminded of, one row per task. The list is
 * private: every function takes the user, and a row of somebody else does not exist for it. What
 * everybody may see goes on the agenda (`agenda-events.ts`).
 *
 * A task for a whole day has the start of that day in Dutch time as `dueAt`.
 */
import { and, asc, eq, gte, isNotNull, isNull, or, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { officeReminders, type OfficeReminder } from "@/lib/db/schema";
import {
  amsterdamDayKey,
  amsterdamMidnightUtc,
  daysBetweenKeys,
  formatDutchDay,
  formatDutchTime,
  parseDutchDateTime,
} from "@/lib/dutch-time";

type Due = Pick<OfficeReminder, "dueAt" | "wholeDay">;
type Which = { userId: string; id: string };

/** The id as text: one that is no uuid finds nothing. */
const mine = ({ userId, id }: Which) => and(eq(officeReminders.userId, userId), eq(sql`${officeReminders.id}::text`, id));

export async function addReminder(args: {
  userId: string;
  body: string;
  /** Null: without a day. With `wholeDay` any moment on that day. */
  dueAt: Date | null;
  wholeDay: boolean;
}): Promise<OfficeReminder> {
  const { userId, dueAt } = args;
  const wholeDay = args.wholeDay && dueAt !== null;
  const [row] = await db
    .insert(officeReminders)
    .values({
      userId,
      body: args.body.trim(),
      dueAt: wholeDay ? amsterdamMidnightUtc(amsterdamDayKey(dueAt!)) : dueAt,
      wholeDay,
      createdAt: new Date(),
    })
    .returning();
  return row!;
}

/** What is open, the first day first and tasks without a day last. `doneSince` adds what was done after that. */
export async function listReminders(
  userId: string,
  { includeDone = false, doneSince }: { includeDone?: boolean; doneSince?: Date } = {},
): Promise<OfficeReminder[]> {
  const shown = includeDone
    ? undefined
    : or(isNull(officeReminders.doneAt), doneSince ? gte(officeReminders.doneAt, doneSince) : undefined);
  return db
    .select()
    .from(officeReminders)
    .where(and(eq(officeReminders.userId, userId), shown))
    .orderBy(sql`${officeReminders.dueAt} asc nulls last`, asc(officeReminders.createdAt), asc(officeReminders.id));
}

/** False when it was done already or is not on the list of this person. */
export async function finishReminder(which: Which): Promise<boolean> {
  const rows = await db
    .update(officeReminders)
    .set({ doneAt: new Date() })
    .where(and(mine(which), isNull(officeReminders.doneAt)))
    .returning({ id: officeReminders.id });
  return rows.length > 0;
}

/** Off the list as if it was never there. False when it was done or moved to another day since then. */
export async function removeReminder({ dueAt, ...which }: Which & { dueAt: Date | null }): Promise<boolean> {
  const sameDay = dueAt ? eq(officeReminders.dueAt, dueAt) : isNull(officeReminders.dueAt);
  const rows = await db
    .delete(officeReminders)
    .where(and(mine(which), isNull(officeReminders.doneAt), sameDay))
    .returning({ id: officeReminders.id });
  return rows.length > 0;
}

/** Back on the list. */
export async function reopenReminder(which: Which): Promise<boolean> {
  const rows = await db
    .update(officeReminders)
    .set({ doneAt: null })
    .where(and(mine(which), isNotNull(officeReminders.doneAt)))
    .returning({ id: officeReminders.id });
  return rows.length > 0;
}

/**
 * To another day (a day key). A time stays the same time on the clock; a task without a day gets the
 * whole day. The message about it goes out again for the new day.
 */
export async function postponeReminder({ day, ...which }: Which & { day: string }): Promise<boolean> {
  const open = and(mine(which), isNull(officeReminders.doneAt));
  const [was] = await db.select().from(officeReminders).where(open);
  if (!was) return false;
  const time = was.dueAt && !was.wholeDay ? formatDutchTime(was.dueAt) : null;
  const rows = await db
    .update(officeReminders)
    .set({
      dueAt: time ? parseDutchDateTime(day, time) : amsterdamMidnightUtc(day),
      wholeDay: time === null,
      remindedAt: null,
    })
    .where(open)
    .returning({ id: officeReminders.id });
  return rows.length > 0;
}

/** When the message about it goes out: for a whole day at nine in the morning. */
export function ringsAt({ dueAt, wholeDay }: Due): Date | null {
  return dueAt && wholeDay ? parseDutchDateTime(amsterdamDayKey(dueAt), "09:00") : dueAt;
}

/** "vandaag", "vrijdag", or from a week away "vrijdag 8 januari". */
export function dayInWords(day: string, today: string): string {
  const days = daysBetweenKeys(today, day);
  if (days >= -1 && days <= 1) return ["gisteren", "vandaag", "morgen"][days + 1]!;
  if (days > 1 && days < 7) return formatDutchDay(day, { weekday: "long" });
  const year = day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric";
  return formatDutchDay(day, { weekday: "long", day: "numeric", month: "long", year });
}
