/**
 * Availability tools: ask chefs to fill in next week (outbound: it mails chefs), and set the days
 * of a chef for the office, with the function of the chef page.
 */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { chefIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { sendAvailabilityReminder } from "@/lib/ai/actions/send-availability-reminder";
import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import { PERIOD_PROBLEMS, periodInWords, periodProblem, setChefDays, setPeriods } from "@/lib/domain/chef-availability";
import { amsterdamDayKey, formatDutchDateTime } from "@/lib/dutch-time";

export const chefsSendAvailabilityReminder = defineTool({
  name: "chefs.send_availability_reminder",
  title: "Beschikbaarheidsherinnering sturen",
  description:
    "Stuurt chefs een herinnering om hun beschikbaarheid voor volgende week in te vullen (e-mail en een melding in de app). Zonder chefId gaat het naar ALLE actieve chefs, met een chefId alleen naar die ene chef. Niet om te zien wat een chef al heeft doorgegeven (chefs.availability) of om uren na te vragen (hours.send_reminder). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "reminders", action: "write" },
  input: z.object({
    chefId: chefIdField.optional().describe("Id van de chef (uuid), uit chefs.find. Weglaten = ALLE actieve chefs"),
  }),
  describeAction: (input) =>
    input.chefId
      ? `Eén chef (${input.chefId}) een herinnering sturen om z'n beschikbaarheid voor volgende week in te vullen.`
      : "ALLE actieve chefs een herinnering sturen om hun beschikbaarheid voor volgende week in te vullen.",
  run: async (input) => {
    const res = await sendAvailabilityReminder(input.chefId ? { chefId: input.chefId } : {});
    if (!res.ok) throw new Error(res.reason);
    return {
      data: { sent: res.sent, skipped: res.skipped },
      summary:
        res.sent === 0
          ? "Geen herinneringen verstuurd — geen geschikte ontvanger gevonden."
          : `Beschikbaarheidsherinnering verstuurd naar ${res.sent} chef(s)${res.skipped ? ` (${res.skipped} overgeslagen)` : ""}.`,
    };
  },
});

/** What is wrong with these days, in words. Null: they can be set. */
export function daysProblem(from: string, to: string): string | null {
  const problem = periodProblem(from, to);
  if (problem) return PERIOD_PROBLEMS[problem];
  return to < amsterdamDayKey(new Date()) ? PERIOD_PROBLEMS.past : null;
}

/** The days that can still change: a period that began before today counts from today. */
export function daysFromToday(from: string, to: string): { from: string; to: string } {
  const today = amsterdamDayKey(new Date());
  return { from: from < today ? today : from, to };
}

/** The days in this period that are approved time off, in words. Freeing them takes that away too. */
export async function timeOffIn(chefId: string, from: string, to: string): Promise<string> {
  const off = (await setPeriods(chefId)).filter((p) => !p.available && p.source === "time_off" && p.from <= to && p.to >= from);
  return off.map((p) => periodInWords(p.from < from ? from : p.from, p.to > to ? to : p.to)).join("; ");
}

const dayField = (what: string) => z.string().date(`${what} is geen datum (JJJJ-MM-DD)`);

export const chefsSetAvailability = defineTool({
  name: "chefs.set_availability",
  title: "Dagen van een chef zetten",
  description:
    "Zet dagen van één chef op 'kan niet werken' of maakt ze weer vrij, namens kantoor, bv. na een telefoontje: 'zet Daan van maandag tot vrijdag op niet beschikbaar'. De chef ziet in de eigen kalender dat kantoor dit heeft gezet en krijgt geen bericht. Van een dienst waar de chef al op staat gaat hij niet af: het antwoord noemt die diensten. Een reden wordt niet bewaard, ziekte dus ook niet: vraag er niet naar en noteer die nergens. Niet voor wat een chef heeft doorgegeven (chefs.availability), en niet om een chef van een dienst te halen (placements.cancel).",
  risk: "self",
  permission: { resource: "chefs", action: "write" },
  input: z.object({
    chefId: chefIdField,
    from: dayField("De eerste dag").describe("De eerste dag"),
    to: dayField("De laatste dag").describe("De laatste dag, die telt mee. Bij één dag dezelfde als from"),
    state: z.enum(["blocked", "free"]).describe("blocked = kan niet werken, free = kan weer werken"),
  }),
  describeAction: (i) =>
    `Chef ${i.chefId} van ${i.from} tot en met ${i.to} op ${i.state === "blocked" ? "niet beschikbaar" : "weer beschikbaar"} zetten.`,
  run: async ({ chefId, state, ...asked }, ctx) => {
    const [chef] = await db.select({ name: chefs.fullName }).from(chefs).where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt)));
    if (!chef) throw new Error("Deze chef bestaat niet (meer).");
    const problem = daysProblem(asked.from, asked.to);
    if (problem) throw new Error(problem);
    const { from, to } = daysFromToday(asked.from, asked.to);
    const timeOff = state === "free" ? await timeOffIn(chefId, from, to) : "";
    const set = await setChefDays({ chefId, from, to, state, source: "office", actorUserId: ctx.actor.requestedByUserId });
    if (!set.ok) throw new Error(PERIOD_PROBLEMS[set.error]);
    const booked = set.booked.map((shift) => ({
      shiftId: shift.shiftId,
      klant: shift.client,
      wanneer: formatDutchDateTime(shift.startsAt),
    }));
    const period = periodInWords(from, to);
    const done =
      set.days === 0
        ? `Er is niets veranderd: ${chef.name} stond al zo voor ${period}.`
        : `${chef.name} staat voor ${period} op ${state === "blocked" ? "niet beschikbaar" : "weer beschikbaar"}.`;
    const still = booked.length
      ? ` Let op: ${chef.name} staat in die dagen nog ingepland bij ${booked.map((b) => `${b.klant} (${b.wanneer})`).join(", ")}. Dat blijft zo staan.`
      : "";
    const wasOff = timeOff
      ? ` Let op: ${timeOff} was goedgekeurd vrij en is dat in de kalender nu niet meer. Overleg dat met ${chef.name}, want er gaat geen bericht uit.`
      : "";
    return {
      data: { chef: chef.name, dagen_veranderd: set.days, nog_ingepland: booked, ...(timeOff && { was_goedgekeurd_vrij: timeOff }) },
      summary: done + still + wasOff,
    };
  },
});
