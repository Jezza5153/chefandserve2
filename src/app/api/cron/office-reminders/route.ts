/**
 * GET /api/cron/office-reminders — one bell at the moment somebody asked to be reminded: for a task on
 * the own list at the person himself, for an item on the agenda at the name on it. Nobody else hears it.
 *
 * A task for a whole day rings at nine in the morning. A moment that had passed when it was typed does
 * not ring, and neither does one of more than a day ago.
 *
 * OFFICE_REMINDERS_ENABLED=true runs it as a trial; it rings with OFFICE_REMINDERS_SEND=true as well
 * (`runReminders`). `?dryRun=1` shows the trial without any flag. It never says what a task is about:
 * the list is private.
 * Auth: Bearer CRON_SECRET (503 without secret, 401 mismatch).
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";
import { and, eq, gt, isNull, lte } from "drizzle-orm";

import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { db } from "@/lib/db/client";
import { agendaEvents, officeReminders, users } from "@/lib/db/schema";
import { agendaEventLabel } from "@/lib/domain/agenda-events";
import { dayInWords, ringsAt } from "@/lib/domain/office-reminders";
import { runReminders } from "@/lib/domain/reminder-run";
import { amsterdamDayKey, formatDutchDateTime, formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { createNotification } from "@/lib/integrations/notifications";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_PER_RUN = 100;
const DAY_MS = 86_400_000;
/** A title that fits on one line of the bell. */
const SHORT = 80;

function authorized(req: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(req.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request): Promise<Response> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });

  const answer = await runReminders({
    job: "OFFICE_REMINDERS",
    req,
    max: MAX_PER_RUN,
    find: findDue,
    describe: (r) => ({
      voor: r.name ?? r.userId,
      soort: r.kind === "task" ? "eigen lijstje" : "agenda",
      moment: formatDutchDateTime(r.at),
    }),
    send: ring,
  });
  return NextResponse.json(answer, { status: answer.ok ? 200 : 502 });
}

type Due = {
  kind: "task" | "agenda";
  id: string;
  userId: string;
  name: string | null;
  text: string;
  /** When it rings. */
  at: Date;
  createdAt: Date;
  label?: string;
};

/** What rings now, the first moment first. Older than a week is not even counted. */
async function findDue(): Promise<{ due: Due[]; tooOld: number }> {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
  const works = and(eq(users.kind, "internal"), eq(users.status, "active"));
  const [tasks, items] = await Promise.all([
    db
      .select({ row: officeReminders, name: users.name })
      .from(officeReminders)
      .innerJoin(users, and(eq(users.id, officeReminders.userId), works))
      .where(
        and(
          isNull(officeReminders.doneAt),
          isNull(officeReminders.remindedAt),
          gt(officeReminders.dueAt, weekAgo),
          lte(officeReminders.dueAt, now),
        ),
      )
      .orderBy(officeReminders.dueAt, officeReminders.id),
    db
      .select({
        id: agendaEvents.id,
        userId: users.id,
        name: users.name,
        text: agendaEvents.title,
        type: agendaEvents.type,
        at: agendaEvents.startsAt,
        createdAt: agendaEvents.createdAt,
      })
      .from(agendaEvents)
      .innerJoin(users, and(eq(users.id, agendaEvents.assignedTo), works))
      .where(
        and(
          eq(agendaEvents.status, "open"),
          isNull(agendaEvents.remindedAt),
          gt(agendaEvents.startsAt, weekAgo),
          lte(agendaEvents.startsAt, now),
        ),
      )
      .orderBy(agendaEvents.startsAt, agendaEvents.id),
  ]);

  const passed = [
    ...tasks.map(({ row, name }): Due => ({
      kind: "task", id: row.id, userId: row.userId, name, text: row.body, at: ringsAt(row)!, createdAt: row.createdAt,
    })),
    ...items.map(({ type, ...item }): Due => ({ kind: "agenda", ...item, label: agendaEventLabel(type) })),
  ]
    .filter((r) => r.at <= now && r.createdAt < r.at)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const due = passed.filter((r) => r.at.getTime() > now.getTime() - DAY_MS);
  return { due, tooOld: passed.length - due.length };
}

/** Only while it is still open, still for this moment and of this person, and nobody rang yet. */
async function claim({ kind, id, userId }: Due): Promise<boolean> {
  const now = new Date();
  const rows =
    kind === "task"
      ? await db
          .update(officeReminders)
          .set({ remindedAt: now })
          .where(
            and(
              eq(officeReminders.id, id),
              isNull(officeReminders.doneAt),
              isNull(officeReminders.remindedAt),
              lte(officeReminders.dueAt, now),
            ),
          )
          .returning({ id: officeReminders.id })
      : await db
          .update(agendaEvents)
          .set({ remindedAt: now })
          .where(
            and(
              eq(agendaEvents.id, id),
              eq(agendaEvents.assignedTo, userId),
              eq(agendaEvents.status, "open"),
              isNull(agendaEvents.remindedAt),
              lte(agendaEvents.startsAt, now),
            ),
          )
          .returning({ id: agendaEvents.id });
  return rows.length > 0;
}

/** Where somebody finds it, as far as they may go there. */
async function pageFor({ kind, userId }: Due): Promise<string | undefined> {
  const { effectivePerms: rights } = await resolveAiActor(userId);
  if (rights.has("cockpit.read")) return kind === "task" ? "/admin/business" : "/admin/business/agenda";
  return kind === "task" && rights.has("planning.read") ? "/admin/planning" : undefined;
}

async function ring(r: Due): Promise<"sent" | "already" | "failed"> {
  // Written down first: two runs at once ring one bell.
  if (!(await claim(r))) return "already";

  const long = r.text.length > SHORT;
  const about =
    r.kind === "task"
      ? `Op je lijstje gezet op ${formatDutchDay(r.createdAt, { day: "numeric", month: "long" })}.`
      : `${r.label} op de agenda, ${dayInWords(amsterdamDayKey(r.at), amsterdamDayKey(new Date()))} om ${formatDutchTime(r.at)}.`;
  const told = await pageFor(r)
    .then((actionUrl) =>
      createNotification({
        userId: r.userId,
        type: "office_reminder",
        title: `Herinnering: ${long ? `${r.text.slice(0, SHORT - 1).trimEnd()}…` : r.text}`,
        body: long ? `${r.text} ${about}` : about,
        actionUrl,
      }),
    )
    .catch(() => ({ ok: false }));
  if (told.ok) return "sent";
  // Not told, so not written down: the next run tries again.
  if (r.kind === "task") await db.update(officeReminders).set({ remindedAt: null }).where(eq(officeReminders.id, r.id));
  else await db.update(agendaEvents).set({ remindedAt: null }).where(eq(agendaEvents.id, r.id));
  return "failed";
}
