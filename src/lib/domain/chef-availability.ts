/**
 * "Deze dagen kan ik werken" — the positive half of a chef's availability. No row for a day
 * means unknown, `available: false` means blocked, `available: true` means the chef said yes.
 */
import { and, eq, inArray } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { recordChefEvent } from "@/lib/chef-events";
import { chefAvailability } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { amsterdamCalendarDayUTC } from "@/lib/dutch-time";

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
