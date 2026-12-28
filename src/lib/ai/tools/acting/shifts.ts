/** The part of "planning" in AI_ACTS about shifts themselves, and emergencies on them. */
import { z } from "zod";

import { escalationClosedStep, shiftMadeStep } from "@/lib/ai/runtime/undo/planning";
import { runLines } from "@/lib/ai/runtime/lines";
import { mustReadTime, shiftIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { newShiftFields, type NewShiftInput, shiftArgs, shiftsCreate } from "@/lib/ai/tools/shift-create";
import { resolveEscalation, standDown } from "@/lib/domain/emergencies";
import { cancelShift, type CancelShiftRefusal } from "@/lib/domain/shift-cancel";
import { newsInWords } from "@/lib/domain/shift-news";
import { createShift } from "@/lib/domain/shifts";
import { addDaysToKey, amsterdamDayKey, formatDutchTime, parseDutchDateTime } from "@/lib/dutch-time";
import { shiftInWords } from "@/lib/publish-skip-label";

/* ----- cancelling one ----------------------------------------------------------- */

export const NOT_CANCELLED: Record<CancelShiftRefusal, string> = {
  "not-found": "Deze dienst bestaat niet (meer).",
  "already-cancelled": "Deze dienst is al geannuleerd.",
  completed: "Deze dienst is al afgerond.",
  "has-hours": "Er staan al uren op deze dienst, en die zouden verloren gaan. Zet eerst de uren recht.",
};

export const shiftsCancel = defineTool({
  name: "shifts.cancel",
  title: "Dienst annuleren",
  description:
    "Annuleert een hele dienst, met iedereen die erop staat. Dit kan niet ongedaan worden gemaakt. Voor 'die dienst van vrijdag gaat niet door' als kantoor dat zegt. Heeft de klant er zelf om gevraagd in het portaal, keur dan dat verzoek goed (clients.decide_shift_request). Valt alleen één chef af, dan blijft de dienst staan (placements.take_off). Kan niet als er al gewerkt is.",
  risk: "financial",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    shiftId: shiftIdField,
    reason: z.string().max(300).optional().describe("Waarom. Chefs die ja hadden gezegd lezen dit, de klant niet. Dus niets interns"),
  }),
  describeAction: () => "Een hele dienst annuleren.",
  run: async ({ shiftId, reason }, { actor }) => {
    const res = await cancelShift({ shiftId, reason: reason ?? null, actorUserId: actor.requestedByUserId });
    if (!res.ok) throw new Error(NOT_CANCELLED[res.error]);
    return { data: { shiftId }, summary: `De dienst is geannuleerd. ${newsInWords(res.news)}`.trim() };
  },
});

/* ----- making new ones ----------------------------------------------------------- */

const MAX_DAYS = 14;
const newShifts = newShiftFields.extend({
  dates: z
    .array(z.string())
    .max(MAX_DAYS)
    .optional()
    .describe("Voor meer dagen: JJJJ-MM-DD. startsAt en endsAt geven dan alleen de tijden"),
  clientRateCents: z.number().int().positive().optional().describe("Klanttarief per uur in centen, alleen als iemand dat noemt"),
  chefRateCents: z.number().int().positive().optional().describe("Cheftarief per uur in centen, alleen als iemand dat noemt"),
  requestId: z
    .string()
    .optional()
    .describe("submissionId uit intake.list, als een klant die we al hebben om deze dienst vroeg. De aanvraag is dan verwerkt en de klant krijgt bericht"),
  isEmergency: z.boolean().optional().describe("Spoed: chefs kunnen de dienst dan zelf claimen"),
});
export type NewShiftsInput = NewShiftInput & z.infer<typeof newShifts>;

export type PlannedDay = { date: string } & ({ startsAt: Date; endsAt: Date } | { why: string });

/** The same times on every day. A shift over midnight ends on the next one. */
export function plannedDays({ dates = [], startsAt, endsAt }: Pick<NewShiftsInput, "dates" | "startsAt" | "endsAt">): PlannedDay[] {
  const [start, end] = [mustReadTime(startsAt), mustReadTime(endsAt)];
  const nights = Math.round((Date.parse(amsterdamDayKey(end)) - Date.parse(amsterdamDayKey(start))) / 86_400_000);
  return [...new Set(dates)].sort().map((date) => {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(date) ? parseDutchDateTime(date, formatDutchTime(start)) : null;
    const to = from && parseDutchDateTime(addDaysToKey(date, nights), formatDutchTime(end));
    if (!from || !to) return { date, why: "deze dag of tijd bestaat niet" };
    return from <= new Date() ? { date, why: "is al voorbij" } : { date, startsAt: from, endsAt: to };
  });
}

/** Why this person cannot settle a request with the shift, or null. */
export const whyNotForRequest = (rights: ReadonlySet<string>, dates?: string[]): string | null =>
  !rights.has("inbox.triage")
    ? "Je hebt geen rechten om aanvragen te behandelen. Vraag een collega."
    : dates
      ? "Van één aanvraag komt één dienst. Maak de andere dagen zonder requestId."
      : null;

export const shiftsAdd = defineTool({
  name: "shifts.add",
  title: "Dienst aanmaken",
  description: `Maakt een nieuwe dienst aan voor een klant, als 'open' in de planning; stel daarna chefs voor (shifts.suggest_chefs). Voor 'maak vrijdag een dienst aan bij hotel X'. Dezelfde dienst op meer dagen gaat in één keer met dates, hoogstens ${MAX_DAYS}. Adres, contactpersoon en kleding komen van de klant, tarieven van de tariefkaart: geef ze alleen als iemand iets anders noemt. Vroeg een klant erom in het portaal (intake.list), geef dan requestId. Verder krijgt niemand bericht. Niet om een bestaande dienst te veranderen (shifts.update).`,
  risk: "outbound",
  raise: ({ clientRateCents, chefRateCents }) => (clientRateCents || chefRateCents ? "financial" : null),
  permission: { resource: "shifts", action: "write" },
  input: newShifts,
  describeAction: shiftsCreate.describeAction,
  run: async ({ dates, clientRateCents, chefRateCents, isEmergency, requestId, ...input }, ctx) => {
    const refused = requestId && whyNotForRequest(ctx.actor.effectivePerms, dates);
    if (refused) throw new Error(refused);
    const make = (times: { startsAt: Date; endsAt: Date }) =>
      createShift({ ...shiftArgs(input, ctx.actor.requestedByUserId), ...times, clientRateCents, chefRateCents, isEmergency, fromSubmissionId: requestId });
    if (!dates) {
      const [startsAt, endsAt] = [mustReadTime(input.startsAt), mustReadTime(input.endsAt)];
      const res = await make({ startsAt, endsAt });
      if (!res.ok) throw new Error(res.error);
      const name = shiftInWords({ client: res.client, startsAt });
      return {
        data: { shiftId: res.shiftId },
        summary: `Dienst aangemaakt: ${name}. ${res.noAddress ?? ""} Bekijk: /admin/business/shifts/${res.shiftId}. ${requestId ? `De aanvraag is verwerkt. ${newsInWords(res.news)}` : "Zal ik chefs voorstellen?"}`.replace("  ", " "),
        // The client reads that the request was picked up, so taking the shift away again is for a person.
        undo: requestId ? [] : [shiftMadeStep(res.shiftId, name)],
      };
    }
    const made: { shiftId: string; date: string }[] = [];
    const ran = await runLines(plannedDays({ ...input, dates }), async (day) => {
      if ("why" in day) return { ok: false, why: day.why };
      const res = await make(day);
      if (!res.ok) return { ok: false, why: res.error };
      made.push({ shiftId: res.shiftId, date: day.date });
      return { ok: true, ids: [res.shiftId], undo: [shiftMadeStep(res.shiftId, shiftInWords({ client: res.client, startsAt: day.startsAt }))] };
    });
    return { ...ran, data: { diensten: made }, summary: `${made.length} van ${ran.lines.length} diensten aangemaakt.` };
  },
});

/* ----- emergencies ------------------------------------------------------------------- */

export const escalationsClose = defineTool({
  name: "escalations.close",
  title: "Spoedgeval afsluiten",
  description:
    "Sluit een open spoedgeval af (escalations.list), als iemand zegt dat het geregeld is of niets bleek: 'die spoed bij Hotel A is opgelost'. Er verandert niets aan de dienst en niemand krijgt bericht. Is er nog geen vervanger, los het dan eerst op (placements.take_off, placements.propose).",
  risk: "self",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    escalationId: z.string().min(1).describe("Id van het spoedgeval, uit escalations.list"),
    outcome: z.enum(["solved", "false_alarm"]).describe("solved = opgelost, false_alarm = loos alarm of ergens anders geregeld"),
    note: z.string().max(300).optional().describe("Korte toelichting voor kantoor"),
  }),
  describeAction: ({ outcome }) => `Een spoedgeval afsluiten (${outcome === "solved" ? "opgelost" : "loos alarm"}).`,
  run: async ({ escalationId, outcome, note }, { actor }) => {
    const close = outcome === "solved" ? resolveEscalation : standDown;
    const res = await close({ escalationId, resolvedBy: actor.requestedByUserId, resolutionNotes: note?.trim() || null });
    if (!res.ok) throw new Error("Dit spoedgeval staat niet (meer) open.");
    return {
      data: { escalationId },
      summary: outcome === "solved" ? "Spoedgeval afgesloten als opgelost." : "Spoedgeval afgesloten als loos alarm.",
      undo: [escalationClosedStep(escalationId)],
    };
  },
});
