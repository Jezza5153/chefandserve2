/**
 * Who has to be reminded, and when they last were. The times are those of the job that sends reminders
 * by itself (`workers/hours-reminders.ts`). While that job is on, nobody has to do it here as well.
 */
import { and, eq, inArray, ne, notInArray, sql } from "drizzle-orm";

import { hoursThatHang } from "@/lib/ai/read-model/risks";
import { getFlag, SETTING_KEYS } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import { auditLog, emailMessages, profileDataRequests, shiftHours } from "@/lib/db/schema";
import { amsterdamDayKey, formatDutchTime } from "@/lib/dutch-time";

const DAY_MS = 86_400_000;
const CHEF_AFTER_DAYS = 1;
/** Not again within so many days, about whatever hours it was. */
const HOURS_AGAIN_DAYS = 3;
const PAPERS_AGAIN_DAYS = 7;

type Party = "chef" | "client";
type Reminder = { hoursId: string; chefId: string; clientId: string; to: Party; at: Date };

const HOURS_OF = { hoursId: shiftHours.id, chefId: shiftHours.chefId, clientId: shiftHours.clientId };

/** Every reminder about hours: from the office, and from the job. A mail that did not arrive is none. */
async function hoursReminders(about?: { chefId: string; clientId: string }): Promise<Reminder[]> {
  const those = about && sql`(${shiftHours.chefId} = ${about.chefId} or ${shiftHours.clientId} = ${about.clientId})`;
  const [mailed, byJob] = await Promise.all([
    db
      .select({ ...HOURS_OF, template: emailMessages.template, at: emailMessages.createdAt })
      .from(emailMessages)
      .innerJoin(shiftHours, sql`${shiftHours.id}::text = ${emailMessages.entityId}`)
      .where(
        and(
          eq(emailMessages.entityType, "shift_hours"),
          eq(emailMessages.eventKey, "hours_reminder"),
          notInArray(emailMessages.status, ["bounced", "failed", "suppressed"]),
          those,
        ),
      ),
    db
      .select({ ...HOURS_OF, action: auditLog.action, at: auditLog.createdAt })
      .from(auditLog)
      .innerJoin(shiftHours, sql`${shiftHours.id}::text = ${auditLog.resourceId}`)
      .where(
        and(
          eq(auditLog.resource, "shift_hours"),
          inArray(auditLog.action, ["shift_hours.reminder_chef", "shift_hours.reminder_klant"]),
          // That one goes to the office.
          ne(sql`${auditLog.after} ->> 'stage'`, "admin_10d"),
          those,
        ),
      ),
  ]);
  return [
    ...mailed.map(({ template, ...row }) => ({ ...row, to: template === "HoursReminderChefEmail" ? ("chef" as const) : ("client" as const) })),
    ...byJob.map(({ action, ...row }) => ({ ...row, to: action === "shift_hours.reminder_chef" ? ("chef" as const) : ("client" as const) })),
  ];
}
const latest = (reminders: Reminder[]): Date | null =>
  reminders.reduce<Date | null>((last, { at }) => (last && last > at ? last : at), null);
const idOf = (party: Party, row: { chefId: string; clientId: string }) => (party === "chef" ? row.chefId : row.clientId);

/** The hours for which somebody is due for a reminder now, longest waiting first. */
export async function hoursToChase(now: Date): Promise<Awaited<ReturnType<typeof hoursThatHang>>> {
  if (await getFlag(SETTING_KEYS.hoursReminders)) return [];
  const [hanging, reminders] = await Promise.all([hoursThatHang(now, { chefAfterDays: CHEF_AFTER_DAYS }), hoursReminders()]);
  const justHeard = new Set(
    reminders
      .filter(({ at }) => now.getTime() - at.getTime() < HOURS_AGAIN_DAYS * DAY_MS)
      .map((r) => `${r.to}:${idOf(r.to, r)}`),
  );
  return hanging.filter((h) => !justHeard.has(`${h.waitsFor}:${idOf(h.waitsFor, h)}`));
}

/**
 * When this chef or client was last reminded of hours, and whether these same hours were today already:
 * then there is no second one.
 */
export async function lastHoursReminder(
  hours: { hoursId: string; chefId: string; clientId: string },
  to: Party,
): Promise<{ last: Date | null; refused: string | null }> {
  const sent = (await hoursReminders(hours)).filter((r) => r.to === to && idOf(to, r) === idOf(to, hours));
  const same = latest(sent.filter((r) => r.hoursId === hours.hoursId));
  const today = same !== null && amsterdamDayKey(same) === amsterdamDayKey(new Date());
  return {
    last: latest(sent),
    refused: today ? `Hierover is vandaag om ${formatDutchTime(same)} al een herinnering gestuurd.` : null,
  };
}

/** When each of these chefs was last asked to complete their data. */
export async function lastAskedForData(chefIds: string[]): Promise<Map<string, Date>> {
  if (chefIds.length === 0) return new Map();
  const rows = await db
    .select({ chefId: profileDataRequests.chefId, at: sql<string>`max(${profileDataRequests.createdAt})` })
    .from(profileDataRequests)
    .where(and(inArray(profileDataRequests.chefId, chefIds), inArray(profileDataRequests.status, ["sent", "completed", "expired"])))
    .groupBy(profileDataRequests.chefId);
  return new Map(rows.map(({ chefId, at }) => [chefId, new Date(at)]));
}
export const mayAskAgain = (last: Date | undefined, now: Date) => !last || now.getTime() - last.getTime() >= PAPERS_AGAIN_DAYS * DAY_MS;

/** For a mail to everybody: whoever was asked in the past week is left out. */
export async function splitByLastAsked<T extends { chefId: string }>(chefs: T[]): Promise<{ due: T[]; justAsked: T[] }> {
  const asked = await lastAskedForData(chefs.map((c) => c.chefId));
  const now = new Date();
  const isDue = (c: T) => mayAskAgain(asked.get(c.chefId), now);
  return { due: chefs.filter(isDue), justAsked: chefs.filter((c) => !isDue(c)) };
}
