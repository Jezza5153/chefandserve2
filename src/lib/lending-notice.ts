/** The sentence with which a client hears, before the start, that a worker is lent out. */
import { amsterdamDayKey } from "@/lib/dutch-time";
import { env } from "@/lib/env";

/**
 * PROPOSAL, not checked by a lawyer. Leave WAADI_NOTICE_ENABLED off until the owner has the answers:
 * is this text right, are a mail and the shift page enough, must a client whose shift was confirmed
 * earlier get it as well, and does it hold for somebody who sends invoices.
 * This is the only place with the text.
 */
export const LENDING_NOTICE =
  "Chef & Serve leent deze medewerker aan u uit. Het gaat om het ter beschikking stellen van een arbeidskracht, zoals bedoeld in artikel 12c van de Waadi.";

/** The first Dutch day on which a shift can start that needs the sentence. */
const FROM_DAY = "2027-01-01";

/**
 * The sentence for one chef on one shift, or null. The day the shift starts counts, not the day it is
 * confirmed. Not for a chef who works as "zzp" only: calling them lent out is a legal position.
 */
export function lendingNotice(on: { startsAt: Date; employmentType: string | null }): string | null {
  if (env.WAADI_NOTICE_ENABLED !== "true" || on.employmentType === "zzp") return null;
  return amsterdamDayKey(on.startsAt) >= FROM_DAY ? LENDING_NOTICE : null;
}
