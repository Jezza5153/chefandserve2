/**
 * Platform-eyes tools (audit: the watchdog and the error/metrics workers produced data the
 * assistant could not read).
 *
 *   watchdog.findings — run the §6 decision-point detectors ON DEMAND ("wat ziet je watchdog?").
 *   system.health     — errors last 24h (counts + truncated top messages, never stacks), the
 *                       outbox and our mail, the latest metrics-snapshot date, and what is switched on.
 */
import { z } from "zod";

import { getSystemHealth } from "@/lib/ai/read-model/system-health";
import { runWatchdog } from "@/lib/ai/read-model/watchdog";
import { defineTool } from "@/lib/ai/tools/registry";
import { howMany, partOf } from "@/lib/domain/part-of-list";
import { listSwitches } from "@/lib/domain/switches";
import { getIntegrationHealth } from "@/lib/integrations";

const PER_DETECTOR = 10;

export const watchdogFindings = defineTool({
  name: "watchdog.findings",
  title: "Watchdog-bevindingen",
  description:
    "Wat de waakhond nu vindt: diensten die langer dan 24 uur geleden zijn geplaatst en nog open plekken hebben, actieve chefs die 30 dagen of langer geen plaatsing en geen contact hadden, en beoordelingen van 2 sterren of lager uit de laatste 7 dagen. Voor 'wat ziet je watchdog'. Niet voor goede chefs die stilvielen na eerder werk (chefs.at_risk), dalende beoordelingen (ratings.trends) of noodgevallen (escalations.list).",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({}),
  run: async () => {
    const found = await runWatchdog(new Date(), PER_DETECTOR + 1);
    const [shifts, chefs, ratings] = [
      partOf(found.staleOpenShifts, PER_DETECTOR),
      partOf(found.silentChefs, PER_DETECTOR),
      partOf(found.lowRatings, PER_DETECTOR),
    ];
    const answer = {
      data: { staleOpenShifts: shifts.rows, silentChefs: chefs.rows, lowRatings: ratings.rows },
      lists: [
        { field: "staleOpenShifts", total: shifts.total },
        { field: "silentChefs", total: chefs.total },
        { field: "lowRatings", total: ratings.total },
      ],
    };
    const [shift, chef] = [shifts.rows[0], chefs.rows[0]];
    const parts = [
      shift && `${howMany(shifts)} dienst(en) lang open (bv. ${shift.role} bij ${shift.client}, ${shift.openForHours}u)`,
      chef && `${howMany(chefs)} stille chef(s) (bv. ${chef.chef})`,
      ratings.rows.length > 0 && `${howMany(ratings)} lage beoordeling(en)`,
    ].filter(Boolean);
    return {
      ...answer,
      summary: parts.length
        ? `Watchdog: ${parts.join(" · ")}.`
        : "Watchdog ziet niets urgents: geen stale diensten, stille chefs of lage beoordelingen. 👍",
    };
  },
});

export const systemHealth = defineTool({
  name: "system.health",
  title: "Storingen en koppelingen van het platform",
  description:
    "Of het platform en de koppelingen goed draaien: technische fouten (hoeveel, hoeveel er nog openstaan, de drie meest voorkomende meldingen), berichten die nog in de wachtrij staan of niet verstuurd konden worden, hoeveel e-mails de laatste 7 dagen aankwamen of terugkwamen (bounce), wanneer de nachtelijke cijfers voor het laatst zijn bijgewerkt, en welke functies aan of uit staan. Voor 'zijn er storingen / werken de koppelingen / staan de herinneringen aan'. Niet voor waarom één klant geen mail kreeg (clients.reachability), één bepaalde mail (email.status) of wie iets wijzigde (audit.search).",
  risk: "read",
  permission: { resource: "integrations", action: "read" },
  input: z.object({ windowHours: z.number().int().min(1).max(168).optional().describe("Hoeveel uur terug voor de technische fouten. Standaard 24") }),
  run: async (input) => {
    const [h, { cachedAt: _, ...links }, features] = await Promise.all([
      getSystemHealth({ now: new Date(), windowHours: input.windowHours }),
      getIntegrationHealth(),
      listSwitches(),
    ]);
    const top = h.topErrors.map((e) => `"${e.message.slice(0, 60)}…" (${e.count}×)`).join("; ");
    const errors =
      h.errorsTotal === 0
        ? `Geen fouten in de laatste ${h.windowHours} uur.`
        : `${h.errorsTotal} fout(en) in ${h.windowHours}u (${h.errorsUnresolved} onopgelost). Meest voorkomend: ${top}.`;
    const queue = links.outboxPending === 0 ? "niets in de wachtrij" : `${links.outboxPending} in de wachtrij`;
    const back = links.emailBouncesLast7d > 0 ? `, ${links.emailBouncesLast7d} teruggekomen` : "";
    const attention = links.outboxFailed > 0 || links.emailBouncesLast7d > 0 ? "⚠ " : "";
    return {
      data: { ...h, koppelingen: links, functies: features },
      summary:
        `${errors} ${attention}Koppelingen: ${queue}, ${links.outboxFailed} mislukt, ${links.emailDeliveredLast7d} van ${links.emailTotalLast7d} mails aangekomen in 7 dagen${back}.` +
        ` Laatste metrics-snapshot: ${h.lastMetricsSnapshot ?? "nog nooit"}.` +
        ` Functies: ${features.on.length} aan, ${features.off.length} uit${features.trial.length > 0 ? `, ${features.trial.length} op proef (er gaat niets uit)` : ""}.`,
    };
  },
});
