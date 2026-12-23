/**
 * "Mijn lijstje" of whoever asks. risk "self" for create and complete: they only change the own list,
 * so nobody has to confirm. No permission: it is not data of the office, and the functions in
 * `office-reminders.ts` only touch rows of that person.
 */
import { z } from "zod";

import { doneTaskStep, newTaskStep } from "@/lib/ai/runtime/undo/office";
import { mustReadTime, readTime } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import type { OfficeReminder } from "@/lib/db/schema";
import { isImpersonating } from "@/lib/domain/impersonation";
import { addReminder, dayInWords, finishReminder, listReminders, ringsAt } from "@/lib/domain/office-reminders";
import { reallySends } from "@/lib/domain/reminder-run";
import { amsterdamDayKey, dutchInputValue, formatDutchDay, formatDutchTime } from "@/lib/dutch-time";

type Due = Pick<OfficeReminder, "dueAt" | "wholeDay">;

/** The day, or the day and time, in Dutch time. Refuses a day that is over; earlier today is fine. */
function dueFrom(text: string): Due {
  const typed = text.trim();
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(typed);
  const at = (dayOnly ? readTime(`${typed}T12:00`) : null) ?? mustReadTime(typed);
  const today = new Date();
  if (amsterdamDayKey(at) < amsterdamDayKey(today)) {
    const day = (d: Date) => formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });
    throw new Error(`${day(at)} is al voorbij, het is vandaag ${day(today)}. Vraag voor welke dag de herinnering is.`);
  }
  return { dueAt: at, wholeDay: dayOnly };
}

/** As the model writes it: a day, or a day and time. */
const typedDue = ({ dueAt, wholeDay }: Due) =>
  dueAt && (wholeDay ? amsterdamDayKey(dueAt) : dutchInputValue(dueAt));

/** What happens with it now. Promises a message only when one will go out. */
function answerFor(reminder: Due, rights: ReadonlySet<string>): string {
  const { dueAt, wholeDay } = reminder;
  const seen = PAGES_WITH_LIST.some((right) => rights.has(right)) ? "Je ziet het op je beginpagina" : "Vraag mij wat er op je lijstje staat";
  if (!dueAt) return `Staat op je lijst, zonder datum. ${seen}.`;
  const today = new Date();
  const day = dayInWords(amsterdamDayKey(dueAt), amsterdamDayKey(today));
  const rings = ringsAt(reminder)!;
  const sends = reallySends("OFFICE_REMINDERS");
  if (sends && rings > today) return `Ik herinner je ${day} om ${formatDutchTime(rings)}.`;
  const when = wholeDay ? day : `${day} ${formatDutchTime(dueAt)}`;
  return `Staat op je lijst voor ${when}. ${seen}${sends ? "" : "; een bericht krijg je nog niet"}.`;
}

/** The two pages that show the list: Vandaag of the office, and Planning. */
const PAGES_WITH_LIST = ["cockpit.read", "planning.read"];

const NO_TASK = "Waar moet ik je aan herinneren?";

export const remindersCreate = defineTool({
  name: "reminders.create",
  title: "Herinnering toevoegen",
  description:
    "Zet een taak op de eigen lijst van de gebruiker ('offerte nakijken', 'maandag printer bestellen'), met een datum als die er is. Geen bevestiging nodig. Niet voor iets dat aan een chef of klant beloofd is of op de agenda hoort (agenda.remember), en niet voor een feit om te onthouden (memory.remember).",
  risk: "self",
  permission: null,
  input: z.object({
    body: z.string().min(1, NO_TASK).describe("De taak in een paar woorden"),
    dueAt: z.string().optional().describe("Wanneer, als JJJJ-MM-DD of met tijd als JJJJ-MM-DDTUU:MM. Weglaten = zonder datum"),
  }),
  run: async (input, ctx) => {
    if (!input.body.trim()) throw new Error(NO_TASK);
    const reminder = await addReminder({
      userId: ctx.actor.requestedByUserId,
      body: input.body,
      ...(input.dueAt?.trim() ? dueFrom(input.dueAt) : { dueAt: null, wholeDay: false }),
    });
    return {
      data: { id: reminder.id, dueAt: typedDue(reminder) },
      summary: answerFor(reminder, ctx.actor.effectivePerms),
      undo: [newTaskStep(reminder)],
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
    if (await isImpersonating()) throw new Error("Dit lijstje is privé. Je ziet het niet terwijl je meekijkt.");
    const items = await listReminders(ctx.actor.requestedByUserId, { includeDone: input.includeDone });
    return {
      data: {
        count: items.length,
        reminders: items.map((r) => ({ id: r.id, body: r.body, dueAt: typedDue(r), done: r.doneAt !== null })),
      },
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
    const userId = ctx.actor.requestedByUserId;
    const task = (await listReminders(userId)).find(({ id }) => id === input.id);
    const ok = await finishReminder({ userId, id: input.id });
    return {
      data: { id: input.id, completed: ok },
      summary: ok ? "Afgevinkt." : "Die herinnering kon ik niet vinden.",
      ...(ok && task && { undo: [doneTaskStep(task)] }),
    };
  },
});
