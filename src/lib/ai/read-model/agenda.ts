/**
 * The items on the agenda for the assistant and for "Vandaag" on the dashboard: open ones of today, or of
 * the days somebody asks for. With names and words, never the code of a kind or a status.
 */
import { and, asc, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { agendaEvents, chefs, clients, users } from "@/lib/db/schema";
import { agendaEventLabel, type ChecklistItem } from "@/lib/domain/agenda-events";
import { dayInWords } from "@/lib/domain/office-reminders";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc, formatDutchTime } from "@/lib/dutch-time";

export type AgendaItem = {
  id: string;
  /** "vandaag", "vrijdag". */
  day: string;
  /** "09:00" in Dutch time. */
  time: string;
  until: string | null;
  title: string;
  type: string;
  /** Null while it is open. */
  state: "afgerond" | "gaat niet door" | null;
  notes: string | null;
  checklist: ChecklistItem[] | null;
  /** Who does it. */
  forWhom: string | null;
  chefId: string | null;
  chefName: string | null;
  clientId: string | null;
  clientName: string | null;
};

type Days = {
  /** Day keys, both counted. */
  from?: string;
  until?: string;
  /** Also what is done or does not go on. */
  closed?: boolean;
  /** Only what this person does, and what is on nobody's name. */
  forUser?: string;
};

export async function listAgenda({ from, until, closed, forUser }: Days = {}): Promise<AgendaItem[]> {
  const today = amsterdamDayKey(new Date());
  const first = from ?? today;

  const rows = await db
    .select({
      id: agendaEvents.id,
      startsAt: agendaEvents.startsAt,
      endsAt: agendaEvents.endsAt,
      title: agendaEvents.title,
      type: agendaEvents.type,
      status: agendaEvents.status,
      notes: agendaEvents.notes,
      checklist: agendaEvents.checklist,
      forWhom: users.name,
      chefId: chefs.id,
      chefName: chefs.fullName,
      clientId: clients.id,
      clientName: clients.companyName,
    })
    .from(agendaEvents)
    .leftJoin(users, eq(users.id, agendaEvents.assignedTo))
    .leftJoin(chefs, and(eq(chefs.id, agendaEvents.linkedChefId), isNull(chefs.deletedAt)))
    .leftJoin(clients, eq(clients.id, agendaEvents.linkedClientId))
    .where(
      and(
        closed ? undefined : eq(agendaEvents.status, "open"),
        forUser ? or(eq(agendaEvents.assignedTo, forUser), isNull(agendaEvents.assignedTo)) : undefined,
        gte(agendaEvents.startsAt, amsterdamMidnightUtc(first)),
        lt(agendaEvents.startsAt, amsterdamMidnightUtc(addDaysToKey(until ?? first, 1))),
        inArray(agendaEvents.type, ["intake_call", "follow_up", "onboarding_task", "contract_start", "internal_reminder"]),
      ),
    )
    .orderBy(asc(agendaEvents.startsAt), asc(agendaEvents.id));

  return rows.map(({ startsAt, endsAt, type, status, ...row }) => ({
    ...row,
    day: dayInWords(amsterdamDayKey(startsAt), today),
    time: formatDutchTime(startsAt),
    until: endsAt && formatDutchTime(endsAt),
    type: agendaEventLabel(type),
    state: status === "done" ? "afgerond" : status === "cancelled" ? "gaat niet door" : null,
  }));
}
