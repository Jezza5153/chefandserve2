import { and, asc, eq, gt, isNull, ne } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, placements, shifts } from "@/lib/db/schema";
import { sendClientConfirmation } from "@/lib/domain/placement-confirmation";
import { lendingNotice } from "@/lib/lending-notice";

/**
 * A chef who worked as "zzp" only does not any more. The clients who already have a confirmation have to
 * read before the start that this chef is lent out: they get it once more, now with that sentence.
 * Call it after the change is stored, with the type the chef had. Nothing goes out while the sentence is off.
 */
export async function tellClientsAboutLending(chefId: string, was: string | null): Promise<void> {
  if (was !== "zzp") return;
  const booked = await db
    .select({ id: placements.id, startsAt: shifts.startsAt, employmentType: chefs.employmentType })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(
      and(
        eq(placements.chefId, chefId),
        eq(placements.status, "confirmed"),
        isNull(placements.lendingNoticeSentAt),
        ne(shifts.status, "cancelled"),
        gt(shifts.startsAt, new Date()),
      ),
    )
    .orderBy(asc(shifts.startsAt));
  for (const p of booked) {
    if (!lendingNotice(p)) continue;
    const { mailed } = await sendClientConfirmation(p.id).catch((e) => {
      console.error("[lending] client not told:", e);
      return { mailed: false };
    });
    if (mailed) continue;
    // The confirmation the client has is without the sentence: the page of the shift says that it was
    // not mailed, with the button to send it.
    await db
      .update(placements)
      .set({ clientConfirmationSentAt: null })
      .where(and(eq(placements.id, p.id), isNull(placements.lendingNoticeSentAt)));
  }
}
