/**
 * The "dagstart": the morning of one person in plain Dutch. First what is ready to decide and what they
 * promised or put on their own list, then yesterday, today, the people and the risks. Only what this
 * person may see: without the right to the hours there is no line about hours.
 *
 * For the tool `briefing.daily` and for the morning bell and mail (`/api/cron/daily-briefing`). No model
 * writes it, and nothing a client or chef typed stands in it: a mail travels further than the app.
 */
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import { chefs, clients, placementComments, placements, shiftHours, shifts } from "@/lib/db/schema";
import { legeAgendaZin } from "@/lib/lege-agenda";
import { listReminders } from "@/lib/domain/office-reminders";
import { preparedWork } from "@/lib/domain/prepared-work";
import { agreedShift, filledPlaces } from "@/lib/domain/report-definitions";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc, formatDutchDay } from "@/lib/dutch-time";
import { listAgenda } from "@/lib/ai/read-model/agenda";
import { expiringDocumentsForAi } from "@/lib/ai/read-model/oversight";
import { listHoursAwaitingApproval } from "@/lib/ai/read-model/hours";
import { scanRisksForAi, type Risk } from "@/lib/ai/read-model/risks";

/** Unresolved hours statuses, in plain Dutch — what's blocking each row from being "rond". */
const HOURS_PROBLEM_NL: Record<string, string> = {
  draft: "chef moet nog indienen",
  submitted: "hotel moet nog tekenen",
  client_rejected: "afgekeurd door hotel",
};
const PROBLEM_STATUSES = ["draft", "submitted", "client_rejected"] as const;

const names = (xs: (string | null)[], max = 3) => {
  const u = [...new Set(xs.filter((x): x is string => !!x))];
  return u.length <= max ? u.join(", ") : `${u.slice(0, max).join(", ")} +${u.length - max}`;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export type DailyBriefing = {
  /** Today's Amsterdam day key (YYYY-MM-DD). */
  date: string;
  /** Rendered Dutch briefing — goes into the notification body / email / WhatsApp. */
  text: string;
  /** True if anything needs attention (lets the cron skip "quiet day" sends if configured). */
  hasUrgent: boolean;
  /** Structured counts (for the tool's data payload + tests). */
  data: {
    /** Of the person it is for. */
    own: { prepared: number; agenda: number; tasks: number };
    yesterday: { shifts: number; unresolvedHours: number; newClientComments: number };
    today: { shifts: number; openShifts: number; hoursAwaitingApproval: number; expiringDocs: number };
    risks: number;
  };
};

/** Which right a risk belongs to. */
const riskNeeds = (risk: Risk) => (risk.uren ? "hours.read" : risk.chefs ? "chefs.read" : "shifts.read");

/** What only this person has: ready to decide, promised, and on the own list. */
async function ownMorning({ userId, rights, lookingAlong }: Reader, now: Date) {
  const today = amsterdamDayKey(now);
  const [prepared, agenda, list] = await Promise.all([
    preparedWork({ userId, rights, now }),
    rights.has("planning.read") ? listAgenda({ from: today, forUser: userId }) : [],
    lookingAlong ? [] : listReminders(userId),
  ]);
  const tasks = list.filter(({ dueAt }) => dueAt && amsterdamDayKey(dueAt) <= today);
  const some = (titles: string[]) => [...titles.slice(0, SHOWN).map((title) => `• ${title}`), ...(titles.length > SHOWN ? [`• en nog ${titles.length - SHOWN}`] : [])];
  const sections: string[] = [];
  if (prepared.length > 0) sections.push(["✅ *Klaar voor jou*", ...some(prepared.map(({ title }) => title))].join("\n"));
  const mine = [
    ...agenda.map(({ time, title, clientName, chefName }) => `${time} ${title}${clientName ?? chefName ? ` (${clientName ?? chefName})` : ""}`),
    ...tasks.map(({ body, dueAt }) => `Op je lijst: ${body}${amsterdamDayKey(dueAt!) < today ? " (te laat)" : ""}`),
  ];
  if (mine.length > 0) sections.push(["🗓 *Niet vergeten*", ...some(mine)].join("\n"));
  return { sections, counts: { prepared: prepared.length, agenda: agenda.length, tasks: tasks.length } };
}
const SHOWN = 6;

/** Who reads it, with what they may see. `lookingAlong`: somebody else sees it on their screen, so not the private list. */
export type Reader = { userId: string; rights: ReadonlySet<string>; lookingAlong?: boolean };

export async function buildDailyBriefing(now: Date, reader: Reader): Promise<DailyBriefing> {
  const may = (right: string) => reader.rights.has(right);
  const todayKey = amsterdamDayKey(now);
  const yStart = amsterdamMidnightUtc(addDaysToKey(todayKey, -1));
  const weekAgo = amsterdamMidnightUtc(addDaysToKey(todayKey, -7));
  const tStart = amsterdamMidnightUtc(todayKey);
  const tEnd = amsterdamMidnightUtc(addDaysToKey(todayKey, 1));
  const s = alias(shifts, "s"); // the name report-definitions expects

  const [own, yShifts, problemRows, newComments, tShifts, awaiting, expiring, riskScan, birthdayRows, staleRows, draftRows, benchRows, weekShiftRows] = await Promise.all([
    ownMorning(reader, now),
    // Yesterday — shifts that ran
    db
      .select({ client: clients.companyName })
      .from(s)
      .leftJoin(clients, eq(clients.id, s.clientId))
      .where(and(agreedShift, gte(s.startsAt, yStart), lt(s.startsAt, tStart))),
    // Past week — hours still not through (the "missing hours")
    db
      .select({ status: shiftHours.status, chef: chefs.fullName, client: clients.companyName })
      .from(shiftHours)
      .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
      .leftJoin(chefs, eq(chefs.id, shiftHours.chefId))
      .leftJoin(clients, eq(clients.id, shiftHours.clientId))
      .where(
        and(
          lt(shifts.startsAt, tStart),
          gte(shifts.startsAt, weekAgo),
          inArray(shiftHours.status, [...PROBLEM_STATUSES]),
        ),
      )
      .orderBy(desc(shifts.startsAt))
      .limit(25),
    // New hotel comments since the start of yesterday
    db
      .select({ client: clients.companyName })
      .from(placementComments)
      .innerJoin(placements, eq(placements.id, placementComments.placementId))
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .innerJoin(clients, eq(clients.id, shifts.clientId))
      .where(and(eq(placementComments.authorKind, "client"), gte(placementComments.createdAt, yStart)))
      .orderBy(desc(placementComments.createdAt)),
    // Today — shifts on the planning
    db
      .select({ open: sql<boolean>`s.status <> 'completed' and ${filledPlaces} < s.headcount` })
      .from(s)
      .where(and(agreedShift, gte(s.startsAt, tStart), lt(s.startsAt, tEnd))),
    listHoursAwaitingApproval(),
    expiringDocumentsForAi({ days: 14, limit: 5 }),
    scanRisksForAi(now),
    // FLYWHEEL: the people-dimension the dashboard got — in the briefing, where a
    // one-owner relationship business actually plans its calls.
    db.execute(sql`
      select full_name as "fullName",
             to_char(date_of_birth, 'DD-MM') as "dayMonth"
      from chefs
      where deleted_at is null and status = 'active' and date_of_birth is not null
        -- Wraparound-safe week window: a plain BETWEEN on 'MM-DD' strings returns
        -- nothing for the Dec-28→Jan-04 week. When the window crosses New Year the
        -- condition flips to an OR.
        and (
          case
            when to_char(now() at time zone 'Europe/Amsterdam', 'MM-DD')
                 <= to_char((now() at time zone 'Europe/Amsterdam') + interval '7 days', 'MM-DD')
            then to_char(date_of_birth, 'MM-DD')
                 between to_char(now() at time zone 'Europe/Amsterdam', 'MM-DD')
                 and to_char((now() at time zone 'Europe/Amsterdam') + interval '7 days', 'MM-DD')
            else to_char(date_of_birth, 'MM-DD') >= to_char(now() at time zone 'Europe/Amsterdam', 'MM-DD')
                 or to_char(date_of_birth, 'MM-DD') <= to_char((now() at time zone 'Europe/Amsterdam') + interval '7 days', 'MM-DD')
          end
        )
      -- days-until order, wraparound-aware (January birthdays after December's in the
      -- New-Year week, not before)
      order by (to_char(date_of_birth, 'MM-DD') < to_char(now() at time zone 'Europe/Amsterdam', 'MM-DD'))::int,
               to_char(date_of_birth, 'MM-DD')
      limit 5
    `),
    db.execute(sql`
      select c.full_name as "fullName",
             (now() AT TIME ZONE 'Europe/Amsterdam')::date - (coalesce(max(cl.created_at), c.joined_at) AT TIME ZONE 'Europe/Amsterdam')::date as "daysSilent"
      from chefs c
      left join contact_logs cl on cl.target_type = 'chef' and cl.target_id = c.id
      where c.deleted_at is null and c.status = 'active'
      group by c.id, c.full_name, c.joined_at
      having coalesce(max(cl.created_at), c.joined_at) < now() - interval '21 days'
      order by coalesce(max(cl.created_at), c.joined_at) asc limit 1
    `),
    // Preplan concepts awaiting review — drafts are invisible on the planbord until
    // published, so without this line they can be silently forgotten.
    db.execute(sql`
      select count(*)::int as n from placements p
      join shifts s on s.id = p.shift_id
      where p.status = 'draft' and s.starts_at >= ${tStart}
    `),
    // Chefs NOT placed today ("no availability row = unknown", so phrased as "niet ingepland").
    db.execute(sql`
      select count(*)::int as n from chefs c
      where c.deleted_at is null and c.status = 'active'
        and not exists (
          select 1 from placements p join shifts s on s.id = p.shift_id
          where p.chef_id = c.id and p.status in ('accepted','confirmed')
            and s.starts_at >= ${tStart} and s.starts_at < ${tEnd}
        )
        -- A chef who blocked today is NOT on the bellijst (the very table this
        -- feature set exists to grow — respect it here too).
        and not exists (
          select 1 from chef_availability a
          -- chef_availability.date stores UTC-MIDNIGHT of the Amsterdam day; tStart is
          -- amsterdamMidnightUtc (22:00Z the previous day in summer) — they NEVER match.
          -- Compare on the day KEY with a ::date cast, like staffing.ts does.
          where a.chef_id = c.id and a.date = ${todayKey}::date and a.available = false
        )
    `),
    // Hoeveel diensten liepen er de afgelopen week überhaupt? Zonder dit getal leest
    // "alle uren zijn rond" hetzelfde bij een afgeronde week als bij een lege week.
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(s)
      .where(and(agreedShift, gte(s.startsAt, weekAgo), lt(s.startsAt, tStart))),
  ]);

  const toApprove = may("hours.read") ? awaiting.length : 0;
  const papers = may("chefs.read") ? expiring.total : 0;
  const weekShiftCount = (Array.isArray(weekShiftRows) ? weekShiftRows : []).at(0)?.n ?? 0;
  const openToday = tShifts.filter((t) => t.open).length;
  const rowsOf = (r: unknown) => (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? []));
  const birthdays = rowsOf(birthdayRows) as { fullName: string; dayMonth: string }[];
  const stale = rowsOf(staleRows) as { fullName: string; daysSilent: number }[];
  const bench = (rowsOf(benchRows) as { n: number }[])[0]?.n ?? 0;
  const drafts = (rowsOf(draftRows) as { n: number }[])[0]?.n ?? 0;

  const risks = riskScan.risks.filter((risk) => may(riskNeeds(risk)));

  // ---- the words ----
  const gisteren: string[] = [];
  if (may("shifts.read")) {
    gisteren.push(
      yShifts.length === 0
        ? `• ${legeAgendaZin("gisteren", { verwijsNaarArchief: false })}`
        : `• ${plural(yShifts.length, "dienst", "diensten")} gedraaid (${names(yShifts.map((y) => y.client))}).`,
    );
  }
  if (may("hours.read") && problemRows.length === 0) {
    // Zonder diensten valt er niets te tekenen of goed te keuren; dat is geen 👍.
    gisteren.push(
      weekShiftCount > 0
        ? "• Alle uren van de afgelopen week zijn rond. 👍"
        : "• Er liepen deze week geen diensten in dit systeem, dus er is ook niets te tekenen of goed te keuren.",
    );
  } else if (may("hours.read")) {
    const byStatus = PROBLEM_STATUSES.map((st) => {
      const rows = problemRows.filter((r) => r.status === st);
      return rows.length ? `${HOURS_PROBLEM_NL[st]}: ${rows.length} (${names(rows.map((r) => r.client))})` : null;
    }).filter(Boolean);
    gisteren.push(`• ⚠ ${plural(problemRows.length, "urenregel", "urenregels")} nog niet rond — ${byStatus.join(" · ")}.`);
  }
  if (may("shifts.read") && newComments.length > 0) {
    gisteren.push(`• 💬 ${plural(newComments.length, "nieuwe opmerking", "nieuwe opmerkingen")} van hotels (${names(newComments.map((c) => c.client))}).`);
  }

  const vandaag: string[] = [];
  if (may("shifts.read")) {
    vandaag.push(
      tShifts.length === 0
        ? `• ${legeAgendaZin("vandaag")}`
        : `• ${plural(tShifts.length, "dienst", "diensten")}${openToday > 0 ? ` — ⚠ ${openToday} nog niet ingevuld` : " — allemaal ingevuld"}.`,
    );
  }
  if (toApprove > 0) {
    vandaag.push(`• ${plural(toApprove, "urenregel", "urenregels")} ${toApprove === 1 ? "wacht" : "wachten"} op goedkeuring.`);
  }
  if (papers > 0) {
    const some = expiring.rows.slice(0, 3).map((e) => `${e.chef} (${e.soort})`).join(", ");
    const rest = papers > 3 ? ` +${papers - 3}` : "";
    vandaag.push(`• ⏰ ${plural(papers, "document", "documenten")} ${papers === 1 ? "verloopt" : "verlopen"} binnen 14 dagen (${some}${rest}).`);
  }
  if (may("shifts.read") && toApprove === 0 && papers === 0 && openToday === 0 && own.sections.length === 0) {
    vandaag.push("• Niets urgents — rustige dag op de planning.");
  }
  if (may("roster.read") && drafts > 0) {
    vandaag.push(`• 🤖 AI heeft ${plural(drafts, "concept-plek", "concept-plekken")} vooringevuld — review & publiceer op het planbord.`);
  }

  const risico = risks.slice(0, 3).map((r) => `• ${r.ernst === "hoog" ? "🔴" : "🟠"} ${r.melding}`);

  // ---- mensen ----
  const mensen: string[] = [];
  if (may("chefs.read")) {
    const [, month, day] = todayKey.split("-");
    for (const b of birthdays) {
      mensen.push(b.dayMonth === `${day}-${month}`
        ? `• 🎉 ${b.fullName} is VANDAAG jarig — bel even!`
        : `• 🎂 ${b.fullName} is binnenkort jarig (${b.dayMonth}) — stuur een berichtje.`);
    }
    // The log hint matters: a bare call clears nothing — telling the assistant does
    // (contacts.log writes the row this very counter reads).
    if (stale.length > 0) mensen.push(`• 📞 ${stale[0]!.fullName} al ${stale[0]!.daysSilent} dagen niet gesproken — bel of app, en zeg daarna "net gesproken met ${stale[0]!.fullName.split(" ")[0]}" tegen de assistent zodat het meetelt.`);
    // A bench only means something on a day that has work.
    if (bench > 0 && tShifts.length > 0) mensen.push(`• ${plural(bench, "chef", "chefs")} vandaag niet ingepland — jouw bellijst bij uitval.`);
  }

  const part = (heading: string, lines: string[]) => (lines.length > 0 ? [[heading, ...lines].join("\n")] : []);
  const sections = [
    ...own.sections,
    ...part("📋 *Gisteren*", gisteren),
    ...part("🔭 *Vandaag*", vandaag),
    ...part("👥 *Je mensen*", mensen),
    ...part("⚠️ *Risico's (vooruit)*", risico),
  ];
  const text = `Goedemorgen. Je dagstart voor ${formatDutchDay(now, { weekday: "long", day: "numeric", month: "long" })}.\n\n${sections.join("\n\n")}`;

  const [open, unresolved, comments] = [may("shifts.read") ? openToday : 0, may("hours.read") ? problemRows.length : 0, may("shifts.read") ? newComments.length : 0];
  return {
    date: todayKey,
    text,
    hasUrgent: own.counts.prepared + unresolved + open + toApprove + papers + comments > 0 || risks.some((r) => r.ernst === "hoog"),
    data: {
      own: own.counts,
      yesterday: { shifts: may("shifts.read") ? yShifts.length : 0, unresolvedHours: unresolved, newClientComments: comments },
      today: { shifts: may("shifts.read") ? tShifts.length : 0, openShifts: open, hoursAwaitingApproval: toApprove, expiringDocs: papers },
      risks: risks.length,
    },
  };
}
