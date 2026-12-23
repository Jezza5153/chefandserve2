/**
 * The agenda in the chat. What somebody says in passing ("ik beloofde de chef vrijdag vrij", "donderdag om
 * tien uur intake met Sofie") becomes an item with agenda.remember: it stands on the dashboard, on the
 * planning page and in the calendar feed. Nothing leaves the building, so it runs at once, and one click
 * takes it off again. agenda.vandaag reads it back, with the own tasks of those days.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";

import { listAgenda } from "@/lib/ai/read-model/agenda";
import { agendaStep } from "@/lib/ai/runtime/undo/office";
import { mustReadDay, mustReadTime } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { chefs, clients } from "@/lib/db/schema";
import { AGENDA_EVENT_KINDS, agendaEventLabel, createAgendaEvent, mustEndLater } from "@/lib/domain/agenda-events";
import { isImpersonating } from "@/lib/domain/impersonation";
import { findColleague } from "@/lib/domain/office-people";
import { dayInWords, listReminders } from "@/lib/domain/office-reminders";
import { amsterdamDayKey, daysBetweenKeys, formatDutchDateTime } from "@/lib/dutch-time";

const MAX_DAYS = 62;

export const agendaVandaag = defineTool({
  name: "agenda.vandaag",
  title: "Wat er op de agenda staat",
  description:
    "De agenda van vandaag, of van de dagen die je noemt: intakegesprekken, opvolgingen, herinneringen en beloftes, met de chef of klant die erbij hoort, de checklist en wie het doet. Ook de eigen taken van die dagen en wat te laat is. Voor 'wat staat er vandaag op mijn agenda / wat heb ik beloofd / wat mag ik niet vergeten'. Niet voor de hele eigen takenlijst (reminders.list) en niet voor het werk dat op kantoor wacht (planner.cockpit).",
  risk: "read",
  permission: { resource: "planning", action: "read" },
  input: z.object({
    from: z.string().optional().describe("Eerste dag, als JJJJ-MM-DD. Weglaten = vandaag"),
    until: z.string().optional().describe(`Laatste dag, hoogstens ${MAX_DAYS} dagen verder. Weglaten = alleen de eerste dag`),
    closed: z.boolean().optional().describe("Ook wat klaar is of niet doorgaat. Standaard nee"),
  }),
  run: async (input, ctx) => {
    const today = amsterdamDayKey(new Date());
    const from = input.from?.trim() ? mustReadDay(input.from) : today;
    const until = input.until?.trim() ? mustReadDay(input.until) : from;
    const days = daysBetweenKeys(from, until);
    if (days < 0 || days > MAX_DAYS) throw new Error(`De laatste dag moet na de eerste liggen, en hoogstens ${MAX_DAYS} dagen verder.`);

    const items = await listAgenda({ from, until, closed: input.closed });
    // The list of tasks is private: not for somebody who looks along.
    const own = (await isImpersonating()) ? [] : await listReminders(ctx.actor.requestedByUserId);
    const tasks = own.flatMap(({ id, body, dueAt }) => {
      const day = dueAt && amsterdamDayKey(dueAt);
      const late = day !== null && day < today;
      return day && day <= until && (day >= from || (late && from === today)) ? [{ id, body, day: dayInWords(day, today), late }] : [];
    });
    const list = tasks.length > 0 ? ` Op de eigen lijst: ${tasks.length === 1 ? "1 taak" : `${tasks.length} taken`}.` : "";
    return {
      data: { count: items.length, items, tasks },
      summary:
        items.length === 0
          ? `Niets op de agenda: geen open afspraken of beloftes.${list}`
          : `${items.length} agendapunt(en). Eerstvolgende: ${items[0]!.title}.${list}`,
    };
  },
});

export const forWhomField = z.string().max(100).optional();

export type NewItem = { date?: string; time?: string; endTime?: string; assignedTo?: string };

/** What the words mean. The card reads it with this same function. */
export async function readNewItem({ date, time, endTime, assignedTo }: NewItem) {
  const day = date?.trim() || amsterdamDayKey(new Date());
  const startsAt = mustReadTime(`${day}T${time?.trim() || "09:00"}`);
  const endsAt = endTime?.trim() ? mustReadTime(`${day}T${endTime.trim()}`) : null;
  mustEndLater(startsAt, endsAt);
  return { startsAt, endsAt, colleague: assignedTo?.trim() ? await findColleague(assignedTo) : null };
}

export const agendaRemember = defineTool({
  name: "agenda.remember",
  title: "Belofte of afspraak vastleggen",
  description:
    "Zet een belofte of afspraak op de agenda: 'ik beloofde chef X vrijdag vrij te houden', 'donderdag om 10 uur intake met Sofie', 'morgen hotel Y terugbellen'. Geef een korte titel en een datum, en koppel de chef of klant als er een naam valt: dan staat het ook op hun dossier. Er gaat niets naar de chef of klant. Niet voor een losse taak van de gebruiker zelf (reminders.create), een feit om te onthouden (memory.remember) of een gesprek dat al geweest is (contacts.log).",
  risk: "self",
  permission: { resource: "planning", action: "write" },
  input: z.object({
    title: z.string().min(3).max(200).describe("Kort en concreet, bv. 'Chef X vrijdag vrij houden'"),
    kind: z
      .enum(AGENDA_EVENT_KINDS)
      .optional()
      .describe("intake_call = intakegesprek, follow_up = terugbellen of nagaan, onboarding_task = nieuwe chef of klant op weg helpen, contract_start = begin van een contract, internal_reminder = al het andere (standaard)"),
    date: z.string().optional().describe("Datum als JJJJ-MM-DD. Weglaten = vandaag"),
    time: z.string().optional().describe("Tijd als UU:MM, Nederlandse tijd. Weglaten = 09:00"),
    endTime: z.string().optional().describe("Eindtijd als UU:MM, alleen als iemand die noemt"),
    notes: z.string().max(500).optional().describe("Toelichting voor kantoor"),
    checklist: z.array(z.string().min(1).max(200)).max(30).optional().describe("Punten om af te vinken"),
    assignedTo: forWhomField.describe("Naam van de collega die het doet. Weglaten = de gebruiker zelf"),
    linkedChefId: z.string().optional().describe("Id van de chef om wie het gaat, uit chefs.find"),
    linkedClientId: z.string().optional().describe("Id van de klant om wie het gaat, uit clients.find"),
  }),
  run: async (input, ctx) => {
    const { startsAt, endsAt, colleague } = await readNewItem(input);

    // An id that does not exist would come back as a raw database error.
    if (input.linkedChefId) {
      const [c] = await db.select({ id: chefs.id }).from(chefs).where(eq(chefs.id, input.linkedChefId)).limit(1);
      if (!c) throw new Error("chefId bestaat niet — zoek het juiste id met chefs.find");
    }
    if (input.linkedClientId) {
      const [c] = await db.select({ id: clients.id }).from(clients).where(eq(clients.id, input.linkedClientId)).limit(1);
      if (!c) throw new Error("clientId bestaat niet — zoek het juiste id met clients.find");
    }

    const row = await createAgendaEvent({
      type: input.kind ?? "internal_reminder",
      startsAt,
      endsAt,
      title: input.title,
      notes: input.notes ?? null,
      checklist: input.checklist?.length ? input.checklist.map((label) => ({ label, done: false })) : null,
      assignedTo: colleague?.id,
      linkedChefId: input.linkedChefId || null,
      linkedClientId: input.linkedClientId || null,
      createdBy: ctx.actor.requestedByUserId,
    });
    return {
      data: { id: row.id, title: row.title, startsAt: row.startsAt, type: agendaEventLabel(row.type) },
      summary: `Vastgelegd${colleague ? ` voor ${colleague.name}` : ""}: "${row.title}" op ${formatDutchDateTime(startsAt)}. Staat op ${colleague ? "het" : "je"} dashboard en in de agenda.`,
      undo: [agendaStep(row)],
    };
  },
});
