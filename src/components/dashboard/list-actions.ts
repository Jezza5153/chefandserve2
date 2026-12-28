"use server";

/** The buttons of "Mijn lijstje" and "Klaar voor jou", the same on every page that shows them. */
import { revalidatePath } from "next/cache";

import { recordAuditFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { dashboardSignalState } from "@/lib/db/schema";
import { userSignalKey } from "@/lib/domain/dashboard-signal-state";
import { isImpersonating } from "@/lib/domain/impersonation";
import { addReminder, finishReminder, postponeReminder, reopenReminder } from "@/lib/domain/office-reminders";
import { addDaysToKey, amsterdamDayKey, parseDutchDateTime, skippedTimeMessage } from "@/lib/dutch-time";
import { requirePermission } from "@/lib/permissions";
import { PORTAL_ANSWERS } from "@/lib/portal-answers";

const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

/** Who presses, and on which page. */
async function pressed(data: FormData) {
  const page = field(data, "page") === "/admin/planning" ? "/admin/planning" : "/admin/business";
  const { user } = await requirePermission(page === "/admin/planning" ? "planning" : "cockpit", "read");
  return { userId: user.id, page, refused: (await isImpersonating()) ? PORTAL_ANSWERS.viewing_as.text : null };
}

/** "Klaar", "Morgen", "Volgende week" and "Zet terug". */
export async function stepReminder(_previous: string | null, data: FormData): Promise<string | null> {
  const { userId, page, refused } = await pressed(data);
  if (refused) return refused;
  const which = { userId, id: field(data, "id") };
  const later = (days: number) => postponeReminder({ ...which, day: addDaysToKey(amsterdamDayKey(new Date()), days) });

  let changed = false;
  switch (field(data, "step")) {
    case "done":
      changed = await finishReminder(which);
      break;
    case "reopen":
      changed = await reopenReminder(which);
      break;
    case "tomorrow":
      changed = await later(1);
      break;
    case "next-week":
      changed = await later(7);
  }
  revalidatePath(page);
  return changed ? null : "Er is niets veranderd: je lijstje was intussen al bijgewerkt. Laad de pagina opnieuw.";
}

export async function addToMyList(_previous: string | null, data: FormData): Promise<string | null> {
  const { userId, page, refused } = await pressed(data);
  if (refused) return refused;
  const [body, day, time] = [field(data, "body"), field(data, "day"), field(data, "time")];
  if (!body) return "Schrijf in een paar woorden wat je wilt onthouden.";
  if (body.length > 300) return "Dat is te lang voor een lijstje. Houd het onder de 300 tekens.";
  if (time && !day) return "Kies ook een dag bij die tijd.";
  const dueAt = day ? parseDutchDateTime(day, time || "12:00") : null;
  if (day && !dueAt) return "Dat is geen bestaande dag of tijd. Kies een andere.";
  if (day && day < amsterdamDayKey(new Date())) return "Die dag is al voorbij. Kies vandaag of later.";
  const skipped = time && skippedTimeMessage(day, time);
  if (skipped) return skipped;

  await addReminder({ userId, body, dueAt, wholeDay: !time });
  revalidatePath(page);
  return null;
}

const LATER_HOURS = 4;

/**
 * "Later" and "Niet meer hierover" at a line of "Klaar voor jou". Only for whoever presses. The second
 * holds for what stood on the screen: when that changes the line comes back.
 */
export async function putAway(_previous: string | null, data: FormData): Promise<string | null> {
  const { userId, page, refused } = await pressed(data);
  if (refused) return refused;
  const key = field(data, "key");
  if (!/^[a-z_]+:[\w-]+$/.test(key)) return "Er is niets veranderd. Laad de pagina opnieuw.";
  const forGood = field(data, "step") === "dismiss";
  const state = {
    snoozeUntil: forGood ? null : new Date(Date.now() + LATER_HOURS * 3_600_000),
    dismissedReason: forGood ? "Niet meer hierover" : null,
    fingerprint: forGood ? field(data, "fingerprint") : null,
    updatedBy: userId,
    updatedAt: new Date(),
  };
  await db
    .insert(dashboardSignalState)
    .values({ signalKey: userSignalKey(userId, key), ...state })
    .onConflictDoUpdate({ target: dashboardSignalState.signalKey, set: state });
  await recordAuditFromRequest({
    userId,
    action: forGood ? "dashboard.signal.dismiss" : "dashboard.signal.snooze",
    resource: "dashboard",
    resourceId: key,
    after: forGood ? { reason: state.dismissedReason } : { hours: LATER_HOURS },
  }).catch(() => {});
  revalidatePath(page);
  return null;
}
