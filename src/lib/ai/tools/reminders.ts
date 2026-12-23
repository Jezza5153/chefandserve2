/**
 * Personal reminder tools — Maarten's own "to-remember" list. risk "self" (changes only
 * his own state, so no confirmation) for create/complete; "read" for list. permission null
 * because it's the owner's own data, not an RBAC-gated resource (the channel is owner-only).
 */
import { randomUUID } from "node:crypto";

import { z } from "zod";

import { mustReadTime, readTime } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import {
  completeOwnerReminder,
  createOwnerReminder,
  listOwnerReminders,
} from "@/lib/ai/read-model/owner-reminders";
import { amsterdamDayKey, dutchInputValue, formatDutchDay } from "@/lib/dutch-time";

/** The day, or the day and time, in Dutch time. Refuses a day that is over; earlier today is fine. */
function dueFrom(text: string): string {
  const typed = text.trim();
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(typed);
  const at = (dayOnly ? readTime(`${typed}T12:00`) : null) ?? mustReadTime(typed);
  const today = new Date();
  if (amsterdamDayKey(at) < amsterdamDayKey(today)) {
    const day = (d: Date) => formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });
    throw new Error(`${day(at)} is al voorbij, het is vandaag ${day(today)}. Vraag voor welke dag de herinnering is.`);
  }
  return dayOnly ? typed : dutchInputValue(at);
}

export const remindersCreate = defineTool({
  name: "reminders.create",
  title: "Herinnering toevoegen",
  description:
    "Zet een taak op de eigen lijst van de gebruiker ('offerte nakijken', 'maandag printer bestellen'), met een datum als die er is. Geen bevestiging nodig. Niet voor iets dat aan een chef of klant beloofd is of op de agenda hoort (agenda.remember), en niet voor een feit om te onthouden (memory.remember).",
  risk: "self",
  permission: null,
  input: z.object({
    body: z.string().min(1, "Waar moet ik je aan herinneren?").describe("De taak in een paar woorden"),
    dueAt: z.string().optional().describe("Wanneer, als JJJJ-MM-DD of met tijd als JJJJ-MM-DDTUU:MM. Weglaten = zonder datum"),
  }),
  run: async (input, ctx) => {
    const r = await createOwnerReminder({
      userId: ctx.actor.requestedByUserId,
      body: input.body,
      dueAt: input.dueAt?.trim() ? dueFrom(input.dueAt) : null,
      id: randomUUID(),
      now: new Date().toISOString(),
    });
    return {
      data: { id: r.id },
      summary: `Genoteerd: "${r.body}"${r.dueAt ? ` (${r.dueAt})` : ""}.`,
    };
  },
});

export const remindersList = defineTool({
  name: "reminders.list",
  title: "Herinneringen tonen",
  description:
    "De openstaande taken op de eigen lijst van de gebruiker, met per taak het id voor reminders.complete. Voor 'wat staat er op mijn lijstje'. Niet voor afspraken en beloftes (agenda.vandaag) of het werk dat op kantoor wacht (planner.cockpit). Read-only.",
  risk: "read",
  permission: null,
  input: z.object({ includeDone: z.boolean().optional().describe("Ook afgevinkte taken tonen. Standaard nee") }),
  run: async (input, ctx) => {
    const items = await listOwnerReminders(ctx.actor.requestedByUserId, {
      includeDone: input.includeDone ?? false,
    });
    return {
      data: { count: items.length, reminders: items },
      summary: items.length ? `${items.length} herinnering(en) op je lijst.` : "Je lijst is leeg.",
    };
  },
});

export const remindersComplete = defineTool({
  name: "reminders.complete",
  title: "Herinnering afvinken",
  description:
    "Vinkt één taak op de eigen lijst van de gebruiker af. Zoek het id op met reminders.list. Niet om iets te vergeten dat je onthield (memory.forget).",
  risk: "self",
  permission: null,
  input: z.object({ id: z.string().min(1, "id is verplicht").describe("Id van de taak, uit reminders.list") }),
  run: async (input, ctx) => {
    const ok = await completeOwnerReminder({
      userId: ctx.actor.requestedByUserId,
      id: input.id,
      now: new Date().toISOString(),
    });
    return {
      data: { id: input.id, completed: ok },
      summary: ok ? "Afgevinkt." : "Die herinnering kon ik niet vinden.",
    };
  },
});
