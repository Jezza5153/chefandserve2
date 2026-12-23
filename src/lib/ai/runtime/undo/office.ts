/** Putting back what the assistant did in the agenda. */
import { eq } from "drizzle-orm";

import { undoKind, type AnyUndoKind } from "@/lib/ai/runtime/undo/kind";
import { db } from "@/lib/db/client";
import { agendaEvents, type AgendaEventRow, type UndoStep } from "@/lib/db/schema";
import { setAgendaEventStatus } from "@/lib/domain/agenda-events";

type AgendaStep = { id: string; updatedAt: string };

/** Takes a new item off the agenda again, as long as nobody finished, moved or ticked anything in it. */
export const agendaStep = ({ id, title, updatedAt }: AgendaEventRow): UndoStep => ({
  kind: "agenda_item",
  data: { id, updatedAt: updatedAt.toISOString() } satisfies AgendaStep,
  label: `het agendapunt "${title}"`,
});

export const officeUndo: Record<string, AnyUndoKind> = {
  agenda_item: undoKind<AgendaStep>({
    right: { resource: "planning", action: "write" },
    still: async ({ id, updatedAt }) => {
      const { status, updatedAt: at } = agendaEvents;
      const [item] = await db.select({ status, at }).from(agendaEvents).where(eq(agendaEvents.id, id));
      return item?.status === "open" && item.at.toISOString() === updatedAt;
    },
    back: async ({ id, updatedAt }) => (await setAgendaEventStatus(id, "cancelled", new Date(updatedAt))) !== null,
  }),
};
