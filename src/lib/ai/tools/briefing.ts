/**
 * briefing.daily — the "dagstart" on demand: the same story as the morning bell and mail
 * (read-model/briefing.ts), for whoever asks, with the titles of their new notifications. Read-only.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { buildDailyBriefing } from "@/lib/ai/read-model/briefing";
import { isImpersonating } from "@/lib/domain/impersonation";
import { getUnreadCount, listRecent } from "@/lib/integrations/notifications";

const LOOKED_AT = 30;
const SHOWN = 6;

export const briefingDaily = defineTool({
  name: "briefing.daily",
  title: "Dagstart",
  description:
    "De dagstart in één verhaal, voor wie het vraagt. Eerst wat klaarstaat, de eigen afspraken en taken van vandaag en de titels van nieuwe meldingen. Gisteren: gedraaide diensten, uren die nog niet rond zijn (hotel moet nog tekenen, chef moet nog indienen) en nieuwe opmerkingen van hotels. Vandaag: geplande diensten en open plekken, uren die op goedkeuring wachten en documenten die binnenkort verlopen. Voor 'geef me mijn dagstart', 'hoe staan we er vanochtend voor', 'wat is er gisteren blijven liggen'. Niet voor de losse werklijst van dit moment (planner.cockpit) of alleen de agenda (agenda.vandaag).",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({}),
  run: async (_input, { actor }) => {
    const userId = actor.requestedByUserId;
    const [b, unread, recent] = await Promise.all([
      buildDailyBriefing(new Date(), { userId, rights: actor.effectivePerms, lookingAlong: await isImpersonating() }),
      getUnreadCount(userId),
      listRecent(userId, LOOKED_AT),
    ]);
    // This story itself also rings the bell in the morning.
    const titles = recent.filter((n) => !n.readAt && n.type !== "daily_briefing").map((n) => n.title);
    const news = titles.length > 0 ? `\n\n🔔 *Nieuwe meldingen*\n${titles.slice(0, SHOWN).map((title) => `• ${title}`).join("\n")}` : "";
    return { data: { ...b.data, notifications: { unread, titles: titles.slice(0, SHOWN) } }, summary: `${b.text}${news}` };
  },
});
