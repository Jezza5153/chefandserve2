/** Putting back what the assistant did in the agenda, on the list of a person and with what is remembered. */
import { eq } from "drizzle-orm";

import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { undoKind, type AnyUndoKind } from "@/lib/ai/runtime/undo/kind";
import { db } from "@/lib/db/client";
import { agendaEvents, type AgendaEventRow, type OfficeReminder, type UndoStep } from "@/lib/db/schema";
import { moveAgendaEvent, reassignAgendaEvent, setAgendaEventStatus, setChecklistItem } from "@/lib/domain/agenda-events";
import { canUndoFact, undoFact, type By, type FactDone } from "@/lib/domain/facts";
import { listReminders, removeReminder, reopenReminder } from "@/lib/domain/office-reminders";

type AgendaStep = { id: string; updatedAt: string };

/** Takes a new item off the agenda again, as long as nobody finished, moved or ticked anything in it. */
export const agendaStep = ({ id, title, updatedAt }: AgendaEventRow): UndoStep => ({
  kind: "agenda_item",
  data: { id, updatedAt: updatedAt.toISOString() } satisfies AgendaStep,
  label: `het agendapunt "${title}"`,
});

/** What an item was before a change. */
export type AgendaBack =
  | { status: AgendaEventRow["status"] }
  | { startsAt: string; endsAt: string | null }
  | { index: number; done: boolean }
  | { assignedTo: string | null };
type AgendaChanged = AgendaStep & { back: AgendaBack };

/** Puts one change of an item back, as long as nobody changed the item after it. */
export const agendaChangeStep = ({ id, title, updatedAt }: AgendaEventRow, back: AgendaBack): UndoStep => ({
  kind: "agenda_change",
  data: { id, updatedAt: updatedAt.toISOString(), back } satisfies AgendaChanged,
  label: `het agendapunt "${title}"`,
});

/** The item as it stands, when nobody touched it since. */
async function untouched({ id, updatedAt }: AgendaStep) {
  const { status, updatedAt: at } = agendaEvents;
  const [item] = await db.select({ status, at }).from(agendaEvents).where(eq(agendaEvents.id, id));
  return item?.at.toISOString() === updatedAt ? item : null;
}

type TaskStep = { id: string; dueAt: string | null };

/** Takes a new task off the list again, as long as it is open and for the same day. */
export const newTaskStep = ({ id, dueAt, body }: OfficeReminder): UndoStep => ({
  kind: "reminder_new",
  data: { id, dueAt: dueAt?.toISOString() ?? null } satisfies TaskStep,
  label: `de taak "${body}"`,
});
export const doneTaskStep = ({ id, body }: OfficeReminder): UndoStep => ({ kind: "reminder_done", data: { id }, label: `de taak "${body}"` });

/** `name`: who it is about, never what it says. */
export const factStep = (done: FactDone, name: string): UndoStep => ({ kind: "fact", data: done, label: name });
/** A fact asks for the right that belongs to what it is about. */
const speaker = async (userId: string): Promise<By> => ({ userId, rights: (await resolveAiActor(userId)).effectivePerms, source: "chat" });

export const officeUndo: Record<string, AnyUndoKind> = {
  agenda_item: undoKind<AgendaStep>({
    right: { resource: "planning", action: "write" },
    still: async (step) => (await untouched(step))?.status === "open",
    back: async ({ id, updatedAt }, actorUserId) =>
      (await setAgendaEventStatus({ id, actorUserId, asOf: new Date(updatedAt), status: "cancelled" })) !== null,
  }),
  agenda_change: undoKind<AgendaChanged>({
    right: { resource: "planning", action: "write" },
    still: async (step) => (await untouched(step)) !== null,
    back: async ({ id, updatedAt, back }, actorUserId) => {
      const by = { id, actorUserId, asOf: new Date(updatedAt) };
      const row =
        "status" in back
          ? await setAgendaEventStatus({ ...by, ...back })
          : "startsAt" in back
            ? await moveAgendaEvent({ ...by, startsAt: new Date(back.startsAt), endsAt: back.endsAt ? new Date(back.endsAt) : null })
            : "index" in back
              ? await setChecklistItem({ ...by, ...back })
              : await reassignAgendaEvent({ ...by, ...back });
      return row !== null;
    },
  }),
  reminder_new: undoKind<TaskStep>({
    right: null,
    still: async ({ id, dueAt }, userId) =>
      (await listReminders(userId)).some((task) => task.id === id && (task.dueAt?.toISOString() ?? null) === dueAt),
    back: ({ id, dueAt }, userId) => removeReminder({ userId, id, dueAt: dueAt ? new Date(dueAt) : null }),
  }),
  reminder_done: undoKind<{ id: string }>({
    right: null,
    still: async ({ id }, userId) => (await listReminders(userId, { includeDone: true })).some((task) => task.id === id && task.doneAt !== null),
    back: ({ id }, userId) => reopenReminder({ userId, id }),
  }),
  fact: undoKind<FactDone>({
    right: null,
    still: async (done, userId) => canUndoFact(done, await speaker(userId)),
    back: async (done, userId) => undoFact(done, await speaker(userId)),
  }),
};
