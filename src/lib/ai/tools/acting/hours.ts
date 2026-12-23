/** What the assistant can do about worked hours, once "hours" is in AI_ACTS. */
import { z } from "zod";

import { MAX_LINES, runLines } from "@/lib/ai/runtime/lines";
import type { ActingTools } from "@/lib/ai/tools/acting/area";
import { hoursIdField, mustReadTime, timeField } from "@/lib/ai/tools/fields";
import { hoursApprove } from "@/lib/ai/tools/hours";
import { defineTool } from "@/lib/ai/tools/registry";
import { approveHoursRow } from "@/lib/domain/hours";
import { adminEditHours, findHoursClaim, voidHours } from "@/lib/domain/hours-admin";
import { correctApprovedHours, currentHours, previewCorrection, type HoursChange } from "@/lib/domain/hours-corrections";
import { claimText, CORRECTION_REFUSED, paidSoFar, whoHearsOf } from "@/lib/domain/hours-in-words";
import { approvalRefusedText } from "@/lib/hours-labels";

const GONE = "Deze urenregel bestaat niet (meer).";
/** It is kept with the hours or in the log. */
const reasonField = (min: number) => z.string().min(min, `geef een korte reden (min. ${min} tekens)`).max(1000);

export const hoursFinalize = defineTool({
  name: "hours.finalize",
  title: "Uren goedkeuren",
  description: `Keurt uren definitief goed: één regel, of alles wat klopt in één keer, hoogstens ${MAX_LINES}. Ze gaan mee in de volgende uitbetaling. Voor 'keur alle uren goed die kloppen': geef dan alle hoursIds uit hours.list_awaiting_approval mee. De kaart laat zelf liggen waar iets mee is, zoals andere tijden dan gepland of een notitie; die keur je daarna één voor één goed, na hours.detail. Heeft de klant niet getekend, herinner dan met hours.send_reminder. Zegt de gebruiker zelf waarom de uren toch goed zijn, dan kan één regel met unsignedReason.`,
  risk: "financial",
  permission: hoursApprove.permission,
  input: z.object({
    hoursIds: z.array(z.string()).min(1).max(MAX_LINES).describe("Ids van urenregels, uit hours.list_awaiting_approval of shifts.detail"),
    unsignedReason: reasonField(5).optional().describe("Waarom het goed is zonder handtekening van de klant, in de woorden van de gebruiker. Alleen bij één regel. Verzin dit niet"),
  }),
  describeAction: ({ hoursIds }) => `${hoursIds.length} urenregel(s) definitief goedkeuren (gaat mee in payroll).`,
  run: async ({ hoursIds, unsignedReason }, { actor }) => {
    const approve = (hoursId: string) => approveHoursRow({ hoursId, approverUserId: actor.requestedByUserId, unsignedReason });
    if (hoursIds.length === 1) {
      const res = await approve(hoursIds[0]!);
      if (!res.ok) throw new Error(approvalRefusedText(res.reason));
      return { data: { goedgekeurd: hoursIds }, summary: "Uren goedgekeurd." };
    }
    const ran = await runLines(hoursIds, async (id) => {
      const res = await approve(id);
      return res.ok ? { ok: true, ids: [id] } : { ok: false, why: approvalRefusedText(res.reason) };
    });
    return { ...ran, data: { goedgekeurd: ran.ids }, summary: `${ran.ids.length} van ${hoursIds.length} goedgekeurd.` };
  },
});

/* ----- other times -------------------------------------------------------------------- */

const correction = z.object({
  hoursId: hoursIdField.describe("Id van de urenregel, uit hours.detail of shifts.detail"),
  startsAt: timeField("Wanneer de chef echt begon").optional(),
  endsAt: timeField("Wanneer de chef echt klaar was").optional(),
  breakMinutes: z.number().int().min(0).max(24 * 60).optional().describe("Pauze in minuten"),
  notWorked: z.boolean().optional().describe("true als er niet gewerkt is en de uren al goedgekeurd zijn: ze gaan naar nul"),
  reason: reasonField(3).describe("Waarom, voor kantoor. Chef en klant lezen dit niet"),
});
export type CorrectionInput = z.infer<typeof correction>;

/** The hours as they stand and as they become. The card and the tool read it with this same function. */
export async function readCorrection({ hoursId, startsAt, endsAt, breakMinutes, notWorked }: CorrectionInput) {
  const now = await currentHours(hoursId);
  if (!now) throw new Error(GONE);
  const approved = now.status === "admin_approved" || now.status === "exported";
  if (now.status === "void") throw new Error("Deze uren zijn vervallen. Daar valt niets meer aan te corrigeren.");
  if (notWorked && !approved) throw new Error("Deze uren zijn nog niet goedgekeurd. Is er niet gewerkt, laat ze dan vervallen (hours.void).");
  const change: HoursChange = {
    startedAt: startsAt ? mustReadTime(startsAt) : now.startedAt,
    endedAt: endsAt ? mustReadTime(endsAt) : now.endedAt,
    breakMinutes: breakMinutes ?? now.breakMinutes,
    chefRateCents: now.chefRateCents,
    clientRateCents: now.clientRateCents,
    notWorked,
  };
  // The card only shows the times, so another day would go by unseen.
  const far = [change.startedAt, change.endedAt].some((at) => Math.abs(at.getTime() - now.startedAt.getTime()) > 24 * 3_600_000);
  if (far) throw new Error("Die tijd is op een andere dag dan deze uren. Kijk of dit de goede regel is.");
  const minutes = Math.floor((change.endedAt.getTime() - change.startedAt.getTime()) / 60_000) - change.breakMinutes;
  if (!notWorked && change.endedAt <= change.startedAt) throw new Error(CORRECTION_REFUSED["end-before-start"]);
  if (!notWorked && minutes <= 0) throw new Error(CORRECTION_REFUSED["nothing-left"]);
  const same = +change.startedAt === +now.startedAt && +change.endedAt === +now.endedAt && change.breakMinutes === now.breakMinutes;
  if (!approved && same) throw new Error(CORRECTION_REFUSED["nothing-changed"]);
  return { now, change, approved, minutes };
}

export const hoursCorrect = defineTool({
  name: "hours.correct",
  title: "Uren corrigeren",
  description:
    "Zet de tijden of de pauze van één urenregel recht, vóór of na de goedkeuring: 'Daniel stopte om 23:00, niet om 23:30'. Geef alleen wat verandert. De kaart laat zien wat het wordt, ook in geld. Had de klant al getekend, dan tekent die opnieuw. Na de goedkeuring wordt het verschil verrekend. Niet voor tarieven (dat doet iemand op het uurbriefje) en niet om uren terug te sturen naar de chef (hours.reject).",
  risk: "financial",
  permission: hoursApprove.permission,
  input: correction,
  describeAction: () => "De tijden of de pauze van een urenregel corrigeren.",
  run: async (input, { actor }) => {
    const { hoursId, reason } = input;
    const actorUserId = actor.requestedByUserId;
    const { now, change, approved } = await readCorrection(input);
    if (!approved) {
      const res = await adminEditHours({ hoursId, actorUserId, reason, startedAt: change.startedAt, endedAt: change.endedAt, breakMinutes: change.breakMinutes });
      if (!res.ok) throw new Error(res.reason === "stale-or-locked" ? approvalRefusedText("stale") : CORRECTION_REFUSED[res.reason]);
      return { data: { hoursId, signAgain: res.signAgain }, summary: res.signAgain ? "Uren gecorrigeerd. De klant moet opnieuw tekenen." : "Uren gecorrigeerd." };
    }
    const worked = await previewCorrection({ hoursId, ...change });
    if (!worked.ok) throw new Error(CORRECTION_REFUSED[worked.reason]);
    const { chefDeltaCents, clientDeltaCents } = worked.preview;
    const res = await correctApprovedHours({ hoursId, ...change, reason, basedOn: now.lastCorrectionId, seen: { chefDeltaCents, clientDeltaCents }, actorUserId });
    if (!res.ok) throw new Error(CORRECTION_REFUSED[res.reason]);
    return { data: { hoursId }, summary: `Correctie vastgelegd. ${await whoHearsOf(hoursId, (await paidSoFar(hoursId))!.creditedForGood)}` };
  },
});

/* ----- taking them out of the count ------------------------------------------------------ */

/** Why these hours cannot be voided, or null. */
export async function whyNotVoid(hoursId: string): Promise<string | null> {
  const [claim, hours] = await Promise.all([findHoursClaim(hoursId), paidSoFar(hoursId)]);
  if (!hours) return GONE;
  return claim && claimText(claim, hours);
}

export const hoursVoid = defineTool({
  name: "hours.void",
  title: "Uren laten vervallen",
  description:
    "Laat één urenregel vervallen, omdat er niet gewerkt is: 'hij is niet gekomen, haal die uren eraf'. De regel telt niet meer mee voor uitbetaling of factuur. Kan niet meer als de uren al op een factuur staan of uitbetaald worden; het antwoord zegt dan wat eerst moet. Niet voor verkeerde tijden (hours.correct).",
  risk: "financial",
  permission: hoursApprove.permission,
  input: z.object({ hoursId: correction.shape.hoursId, reason: reasonField(3).describe("Waarom, voor kantoor") }),
  describeAction: () => "Een urenregel laten vervallen.",
  run: async ({ hoursId, reason }, { actor }) => {
    const res = await voidHours({ hoursId, reason, actorUserId: actor.requestedByUserId });
    if (!res.ok) throw new Error(res.reason === "reason-too-short" ? "Geef een reden van minimaal 3 tekens." : ((await whyNotVoid(hoursId)) ?? approvalRefusedText("stale")));
    return { data: { hoursId }, summary: "De uren zijn vervallen en tellen niet meer mee. Niemand krijgt hiervan bericht." };
  },
});

export const hoursTools: ActingTools = {
  tools: [hoursFinalize, hoursCorrect, hoursVoid],
  replaces: { "hours.approve": "hours.finalize" },
};
