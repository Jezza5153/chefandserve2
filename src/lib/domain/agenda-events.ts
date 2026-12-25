/**
 * What the office puts on the agenda itself: intakes, follow-ups, tasks for somebody new, the start of a
 * contract and promises. The writing side with the words for each kind; agenda.ts reads. Every change is one
 * statement with its own line in the log.
 */
import { and, eq, ne, sql, type SQL } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";

import { recordAuditFromRequest } from "@/lib/audit";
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

/** Why this end cannot be, or nothing. */
export function mustEndLater(startsAt: Date, endsAt: Date | null | undefined): void {
  if (endsAt && endsAt <= startsAt) {
    throw new Error("Een afspraak kan niet eindigen voordat hij begint. Kies een eindtijd na het begin, of laat hem weg.");
  }
}

/** Every way to make an appointment comes through here: the screens and the assistant. */
export async function createAgendaEvent(input: CreateAgendaEventInput): Promise<AgendaEventRow> {
  mustEndLater(input.startsAt, input.endsAt);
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

/** Which item and who changes it. With `asOf` nothing happens when somebody changed it after that moment. */
export type AgendaChange = { id: string; actorUserId: string; asOf?: Date };

/** One change in one statement, with its line in the log. Null: the item is gone, or `only` is not true (any more). */
async function changeEvent(
  { id, actorUserId, asOf }: AgendaChange,
  action: string,
  set: PgUpdateSetSource<typeof agendaEvents>,
  only: SQL | undefined,
  after: object = {},
): Promise<AgendaEventRow | null> {
  const [row] = await db
    .update(agendaEvents)
    .set({ ...set, updatedAt: new Date() })
    .where(
      and(
        eq(agendaEvents.id, id),
        only,
        // The database keeps more digits of a second than a Date.
        asOf && sql`date_trunc('milliseconds', ${agendaEvents.updatedAt}) = ${asOf.toISOString()}::timestamptz`,
      ),
    )
    .returning();
  if (!row) return null;
  await recordAuditFromRequest({ userId: actorUserId, action, resource: "agenda_event", resourceId: id, after });
  return row;
}

const STATUS_LOG = {
  open: "agenda_event.reopened",
  done: "agenda_event.completed",
  cancelled: "agenda_event.cancelled",
} as const;

/** Null when it stands like that already, so a second click does nothing. */
export const setAgendaEventStatus = ({ status, ...change }: AgendaChange & { status: AgendaEventRow["status"] }) =>
  changeEvent(change, STATUS_LOG[status], { status }, ne(agendaEvents.status, status));

/**
 * To another moment, as long as it is open. Without `endsAt` it takes as long as it did. The bell of the job
 * belongs to one person and one moment, so for a new moment it has not rung yet.
 */
export async function moveAgendaEvent({
  startsAt,
  endsAt,
  ...change
}: AgendaChange & { startsAt: Date; endsAt?: Date | null }): Promise<AgendaEventRow | null> {
  mustEndLater(startsAt, endsAt);
  const start = sql`${startsAt.toISOString()}::timestamptz`;
  return changeEvent(
    change,
    "agenda_event.moved",
    {
      startsAt,
      endsAt: endsAt === undefined ? sql`${start} + (${agendaEvents.endsAt} - ${agendaEvents.startsAt})` : endsAt,
      remindedAt: sql`case when ${agendaEvents.startsAt} = ${start} then ${agendaEvents.remindedAt} end`,
    },
    eq(agendaEvents.status, "open"),
    { startsAt: startsAt.toISOString() },
  );
}

/** Gives the item to somebody else, for whom the bell has not rung yet. Null when it is theirs already. */
export const reassignAgendaEvent = ({ assignedTo, ...change }: AgendaChange & { assignedTo: string | null }) =>
  changeEvent(
    change,
    "agenda_event.reassigned",
    { assignedTo, remindedAt: null },
    sql`${agendaEvents.assignedTo} is distinct from ${assignedTo}::text`,
    { assignedTo },
  );

/**
 * Tick or untick one item of the checklist, by its place. In one statement, so two items ticked at the same
 * moment both stay. Null when there is no such item.
 */
export const setChecklistItem = ({ index, done, ...change }: AgendaChange & { index: number; done: boolean }) =>
  changeEvent(
    change,
    "agenda_event.checked",
    { checklist: sql`jsonb_set(${agendaEvents.checklist}, array[${String(index)}, 'done'], to_jsonb(${done}::boolean))` },
    sql`${index}::int >= 0 and ${index}::int < jsonb_array_length(${agendaEvents.checklist})`,
    { index, done },
  );
