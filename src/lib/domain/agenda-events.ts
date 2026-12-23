/**
 * Manual agenda events (P2b/P2d) — the WRITE side + label vocabulary for the one-off
 * ops entries that aren't derived from another row (intake calls, follow-ups,
 * onboarding tasks, contract starts, internal reminders). Owner-only. neon-http has no
 * interactive transactions → every mutation is a single atomic statement (status
 * transitions reject when already in that state). The READ/projection side lives in agenda.ts.
 */
import { and, eq, ne, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { agendaEvents, type AgendaEventRow } from "@/lib/db/schema";

export const AGENDA_EVENT_KINDS = [
  "intake_call",
  "follow_up",
  "onboarding_task",
  "contract_start",
  "internal_reminder",
] as const;
export type AgendaEventKind = (typeof AGENDA_EVENT_KINDS)[number];

const LABELS: Record<string, string> = {
  intake_call: "Intakegesprek",
  follow_up: "Opvolging",
  onboarding_task: "Onboarding-taak",
  contract_start: "Contractstart",
  internal_reminder: "Interne herinnering",
};
export function agendaEventLabel(kind: string): string {
  return LABELS[kind] ?? kind;
}
export function isAgendaEventKind(v: string): v is AgendaEventKind {
  return (AGENDA_EVENT_KINDS as readonly string[]).includes(v);
}

export type ChecklistItem = { label: string; done: boolean };

/** Parse a newline-separated textarea into checklist items (deduped, trimmed, capped). */
export function parseChecklist(raw: string | null | undefined): ChecklistItem[] | null {
  if (!raw) return null;
  const items = raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 30)
    .map((label) => ({ label: label.slice(0, 200), done: false }));
  return items.length > 0 ? items : null;
}

export type CreateAgendaEventInput = {
  type: AgendaEventKind;
  startsAt: Date;
  endsAt?: Date | null;
  title: string;
  notes?: string | null;
  linkedClientId?: string | null;
  linkedChefId?: string | null;
  linkedShiftId?: string | null;
  assignedTo?: string | null;
  checklist?: ChecklistItem[] | null;
  createdBy: string;
};

/** Every way to make an appointment comes through here: the screens and the assistant. */
export async function createAgendaEvent(input: CreateAgendaEventInput): Promise<AgendaEventRow> {
  if (input.endsAt && input.endsAt <= input.startsAt) {
    throw new Error("Een afspraak kan niet eindigen voordat hij begint. Kies een eindtijd na het begin, of laat hem weg.");
  }
  const [row] = await db
    .insert(agendaEvents)
    .values({
      type: input.type,
      startsAt: input.startsAt,
      endsAt: input.endsAt ?? null,
      title: input.title.trim().slice(0, 200),
      notes: input.notes?.trim() || null,
      linkedClientId: input.linkedClientId || null,
      linkedChefId: input.linkedChefId || null,
      linkedShiftId: input.linkedShiftId || null,
      assignedTo: input.assignedTo || input.createdBy,
      checklist: input.checklist ?? null,
      createdBy: input.createdBy,
    })
    .returning();
  return row;
}

/**
 * Atomic status transition — rejects (returns null) if the event is already in that
 * state or gone, so a double-submit can't re-fire side effects. With `asOf`: also when somebody changed
 * the item after that moment.
 */
export async function setAgendaEventStatus(
  id: string,
  status: "open" | "done" | "cancelled",
  asOf?: Date,
): Promise<AgendaEventRow | null> {
  const [row] = await db
    .update(agendaEvents)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(agendaEvents.id, id),
        ne(agendaEvents.status, status),
        // The database keeps more digits of a second than a Date.
        asOf && sql`date_trunc('milliseconds', ${agendaEvents.updatedAt}) = ${asOf.toISOString()}::timestamptz`,
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Gives the item to somebody else. The bell of the job belongs to one person and one moment, so for the
 * new person it has not rung yet. A function that moves an item to another time has to empty
 * `remindedAt` too.
 */
export async function reassignAgendaEvent(id: string, assignedTo: string | null): Promise<boolean> {
  const to = assignedTo || null;
  const [row] = await db
    .update(agendaEvents)
    .set({
      assignedTo: to,
      remindedAt: sql`case when ${agendaEvents.assignedTo} is distinct from ${to}::text then null else ${agendaEvents.remindedAt} end`,
      updatedAt: new Date(),
    })
    .where(eq(agendaEvents.id, id))
    .returning({ id: agendaEvents.id });
  return Boolean(row);
}

/**
 * Tick or untick one checklist item, by index. In one statement, so two items ticked at the
 * same moment both stay. Returns false if the index is out of range or there's no checklist.
 */
export async function setChecklistItem(id: string, index: number, done: boolean): Promise<boolean> {
  const list = agendaEvents.checklist;
  const [updated] = await db
    .update(agendaEvents)
    .set({
      checklist: sql`jsonb_set(${list}, array[${String(index)}, 'done'], to_jsonb(${done}::boolean))`,
      updatedAt: new Date(),
    })
    .where(and(eq(agendaEvents.id, id), sql`${index}::int >= 0 and ${index}::int < jsonb_array_length(${list})`))
    .returning({ id: agendaEvents.id });
  return Boolean(updated);
}
