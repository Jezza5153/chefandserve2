/** agenda.update: finish, call off, open again, move, tick or hand over one item on the agenda. */
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { agendaChangeStep, type AgendaBack } from "@/lib/ai/runtime/undo/office";
import { forWhomField } from "@/lib/ai/tools/agenda";
import { mustReadTime } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { agendaEvents, users, type AgendaEventRow } from "@/lib/db/schema";
import {
  mustEndLater,
  moveAgendaEvent,
  reassignAgendaEvent,
  setAgendaEventStatus,
  setChecklistItem,
  type AgendaChange,
} from "@/lib/domain/agenda-events";
import { findColleague } from "@/lib/domain/office-people";
import { amsterdamDayKey, formatDutchDateTime, formatDutchTime } from "@/lib/dutch-time";

const ACTIONS = ["done", "cancel", "reopen", "move", "check", "uncheck", "assign"] as const;

const input = z.object({
  id: z.string().min(1).describe("Id van het agendapunt, uit agenda.vandaag"),
  action: z
    .enum(ACTIONS)
    .describe(
      "done = klaar, cancel = gaat niet door, reopen = toch weer open, move = andere dag of tijd, check of uncheck = een punt van de checklist, assign = een collega doet het",
    ),
  date: z.string().optional().describe("Bij move: nieuwe dag als JJJJ-MM-DD. Weglaten = zelfde dag"),
  time: z.string().optional().describe("Bij move: nieuwe begintijd als UU:MM. Weglaten = zelfde tijd"),
  endTime: z.string().optional().describe("Bij move: nieuwe eindtijd als UU:MM. Weglaten = duurt even lang"),
  item: z.string().max(200).optional().describe("Bij check en uncheck: het punt, zoals het in de checklist staat"),
  assignedTo: forWhomField.describe("Bij assign: naam van de collega"),
});
type Input = z.infer<typeof input>;

const STANDS = { open: "staat nog open", done: "is al afgerond", cancelled: "gaat al niet door" } as const;
const plain = (text: string) => text.trim().toLowerCase();
const nameOf = async (id: string | null) =>
  id ? ((await db.select({ name: users.name }).from(users).where(eq(users.id, id)))[0]?.name ?? "een collega") : "niemand";

type Plan = {
  /** What it becomes: "afgerond", "verzet naar vr 27 dec, 10:00". */
  becomes: string;
  lines: [label: string, value: string][];
  /** How it goes back to what it was. */
  back: AgendaBack;
  apply: (by: AgendaChange) => Promise<AgendaEventRow | null>;
};

/** What would change. Throws in words when it cannot. The card reads it with this same function. */
export async function readAgendaUpdate(asked: Input): Promise<Plan & { event: AgendaEventRow }> {
  // As text: an id that is no uuid finds nothing.
  const [event] = await db.select().from(agendaEvents).where(eq(sql`${agendaEvents.id}::text`, asked.id.trim()));
  if (!event) throw new Error("Dat punt staat niet op de agenda. Zoek het op met agenda.vandaag.");
  return { event, ...(await planFor(event, asked)) };
}

async function planFor(event: AgendaEventRow, asked: Input): Promise<Plan> {
  const { action } = asked;
  if (action === "done" || action === "cancel" || action === "reopen") {
    const status = ({ done: "done", cancel: "cancelled", reopen: "open" } as const)[action];
    if (event.status === status) throw new Error(`"${event.title}" ${STANDS[status]}.`);
    return {
      becomes: { done: "afgerond", cancelled: "gaat niet door", open: "weer open" }[status],
      lines: [],
      back: { status: event.status },
      apply: (by) => setAgendaEventStatus({ ...by, status }),
    };
  }
  if (event.status !== "open") throw new Error(`"${event.title}" ${STANDS[event.status]}. Zet het eerst weer open.`);

  if (action === "move") {
    const { date, time, endTime } = asked;
    if (!date?.trim() && !time?.trim() && !endTime?.trim()) throw new Error("Naar welke dag of tijd? Vraag het na.");
    const day = date?.trim() || amsterdamDayKey(event.startsAt);
    const startsAt = mustReadTime(`${day}T${time?.trim() || formatDutchTime(event.startsAt)}`);
    const length = event.endsAt && event.endsAt.getTime() - event.startsAt.getTime();
    const endsAt = endTime?.trim() ? mustReadTime(`${day}T${endTime.trim()}`) : length && new Date(startsAt.getTime() + length);
    mustEndLater(startsAt, endsAt || null);
    if (day < amsterdamDayKey(new Date())) throw new Error(`${formatDutchDateTime(startsAt)} is al voorbij. Vraag naar welke dag het moet.`);
    const same = (a: Date | null, b: Date | null) => a?.getTime() === b?.getTime();
    if (same(startsAt, event.startsAt) && same(endsAt || null, event.endsAt)) throw new Error(`"${event.title}" staat al op dat moment.`);
    const said = (from: Date, to: Date | null) => `${formatDutchDateTime(from)}${to ? ` tot ${formatDutchTime(to)}` : ""}`;
    const [was, becomes] = [said(event.startsAt, event.endsAt), said(startsAt, endsAt || null)];
    return {
      becomes: `verzet naar ${becomes}`,
      lines: [["Was", was], ["Wordt", becomes]],
      back: { startsAt: event.startsAt.toISOString(), endsAt: event.endsAt?.toISOString() ?? null },
      apply: (by) => moveAgendaEvent({ ...by, startsAt, endsAt: endsAt || null }),
    };
  }

  if (action === "assign") {
    if (!asked.assignedTo?.trim()) throw new Error("Welke collega gaat het doen? Vraag het na.");
    const colleague = await findColleague(asked.assignedTo);
    if (colleague.id === event.assignedTo) throw new Error(`"${event.title}" staat al op naam van ${colleague.name}.`);
    return {
      becomes: `voor ${colleague.name}`,
      lines: [["Was voor", await nameOf(event.assignedTo)], ["Wordt voor", colleague.name]],
      back: { assignedTo: event.assignedTo },
      apply: (by) => reassignAgendaEvent({ ...by, assignedTo: colleague.id }),
    };
  }

  const done = action === "check";
  const list = event.checklist ?? [];
  if (list.length === 0) throw new Error(`"${event.title}" heeft geen checklist.`);
  const wanted = plain(asked.item ?? "");
  const places = (fits: (label: string) => boolean) => list.flatMap(({ label }, index) => (fits(plain(label)) ? [index] : []));
  const exact = places((label) => label === wanted);
  const found = exact.length > 0 || !wanted ? exact : places((label) => label.includes(wanted));
  if (found.length !== 1) throw new Error(`Welk punt van de checklist? Er staat: ${list.map(({ label }) => label).join(", ")}.`);
  const { label, done: was } = list[found[0]!]!;
  if (was === done) throw new Error(`"${label}" ${done ? "is al afgevinkt" : "staat nog open"}.`);
  return {
    becomes: `"${label}" ${done ? "afgevinkt" : "weer open"}`,
    lines: [["Punt", label], ["Wordt", done ? "afgevinkt" : "weer open"]],
    back: { index: found[0]!, done: was },
    apply: (by) => setChecklistItem({ ...by, index: found[0]!, done }),
  };
}

export const agendaUpdate = defineTool({
  name: "agenda.update",
  title: "Agendapunt bijwerken",
  description:
    "Werkt één punt op de agenda bij: klaar, gaat niet door, weer open, verzetten, een punt van de checklist afvinken, of aan een collega geven. Voor 'die intake is geweest', 'verzet het bellen naar vrijdag 10 uur', 'laat een collega dat doen'. Zoek het id met agenda.vandaag. Er gaat niets naar de chef of klant. Niet voor de eigen takenlijst (reminders.complete) of een dienst (shifts.update).",
  risk: "self",
  permission: { resource: "planning", action: "write" },
  input,
  run: async (asked, { actor }) => {
    const { event, becomes, back, apply } = await readAgendaUpdate(asked);
    const row = await apply({ id: event.id, actorUserId: actor.requestedByUserId, asOf: event.updatedAt });
    if (!row) throw new Error(`"${event.title}" is net door iemand anders gewijzigd. Zoek het opnieuw op.`);
    return {
      data: { id: row.id, becomes },
      summary: `"${row.title}": ${becomes}.`,
      undo: [agendaChangeStep(row, back)],
    };
  },
});
