/**
 * /admin/business — the staffing dashboard (the operator's control room).
 *
 * Owner home screen: bezetting en uurtarief chefs → Vandaag & morgen table →
 * Aandacht-nodig queue (ranked, named, per-row CTA) + Chef spotlight → KPI strip
 * → system footer. Reuses the shipped helpers (roster-format intel, profile-
 * completeness, dashboard-intel ranking) and is honest about missing data.
 *
 * NB: the user-facing name is "Vandaag" (nav + title); the route, the
 * `cockpit.read` permission and the AI-tool internals deliberately keep the
 * "cockpit" identifier (renaming them is churn with no user benefit).
 */

import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { Icon, type IconName } from "@/components/admin/icons";
import { shiftStatusChip } from "@/components/admin/shiftVisuals";
import { OpsCard } from "@/components/dashboard/OpsCard";
import { MoneyStrip } from "@/components/dashboard/MoneyStrip";
import { DrawerShell } from "@/components/dashboard/drawer/DrawerShell";
import { OpenShiftDrawer } from "@/components/dashboard/drawer/OpenShiftDrawer";
import { QueueDrawer, type QueueKind } from "@/components/dashboard/drawer/QueueDrawer";
import { TimelineDrawer } from "@/components/dashboard/drawer/TimelineDrawer";
import { EmergencyDrawer } from "@/components/dashboard/drawer/EmergencyDrawer";
import { emergencyModeEnabled, syncEmergencies, listOpenEscalations } from "@/lib/domain/emergencies";
import { db } from "@/lib/db/client";
import {
  chefAvailability,
  chefMetricsDaily,
  chefs,
  clientChangeRequests,
  clients,
  payrollBatches,
  placements,
  profileChangeRequests,
  profileDataRequests,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import {
  rankAttentionItems,
  weekDelta,
  type AttentionItem,
  type AttentionTone,
} from "@/lib/domain/dashboard-intel";
import { loadSignalStates, isSignalHidden } from "@/lib/domain/dashboard-signal-state";
import { toCard, type CardType } from "@/lib/domain/dashboard-cards";
import { AutoRefresh } from "@/components/admin/AutoRefresh";
import { CommandBar } from "@/components/dashboard/CommandBar";
import { BenchStrip } from "@/components/dashboard/BenchStrip";
import { MyReminders } from "@/components/dashboard/MyReminders";
import { PreparedWork } from "@/components/dashboard/PreparedWork";
import { ChefCard } from "@/components/ChefCard";
import { getChefCards, type ChefCardData } from "@/lib/domain/chef-cards";
import { countInbox } from "@/lib/domain/conversions";
import { documentsRunningOut, documentsToCheck, SOON_DAYS } from "@/lib/domain/documents-to-check";
import { listAgenda } from "@/lib/ai/read-model/agenda";
import { getPeopleMoments } from "@/lib/domain/people-moments";
import { getLegacySummary } from "@/lib/domain/legacy-ops";
import { legacyHistory } from "@/lib/legacy-notes";
import { createAgendaEvent } from "@/lib/domain/agenda-events";
import { recordAuditFromRequest } from "@/lib/audit";
import { assistantReady } from "@/lib/ai/read-model/assistant-ready";
import { snoozeSignal, dismissSignal } from "./_actions";
import { PLANNING_ANSWERS } from "./answers";
import { formatShiftRole } from "@/lib/labels";
import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { getRosterSettings } from "@/lib/domain/user-settings";
import { getPlatformRollups } from "@/lib/domain/platform-rollups";
import { getUnbilledByClient } from "@/lib/domain/invoicing";
import { formatDutchDay, formatDutchTime, getAmsterdamWeekRange, parseDutchDateTime } from "@/lib/dutch-time";
import { agreedShift, filledPlaces } from "@/lib/domain/report-definitions";
import { detectSwing, getPlatformTimeSeries, getUnapprovedHours } from "@/lib/domain/reporting";
import { approvalRefusedText, formatEuro } from "@/lib/hours-labels";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { listSavedSearches } from "@/lib/domain/saved-searches";
import {
  addDaysToKey,
  amsterdamDayKey,
  amsterdamMidnightUtc,
  getShiftHealth,
  needsAttention,
  type ShiftIntelInput,
} from "@/lib/roster-format";

export const metadata = { title: "Vandaag" };

const MONTH = { month: "long", year: "numeric" } as const;
export const dynamic = "force-dynamic";

// The name report-definitions.ts expects.
const s = alias(shifts, "s");

export default async function BusinessDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ drawer?: string; shiftId?: string; kind?: string; escalationId?: string; done?: string }>;
}) {
  const sp = await searchParams;
  const QUEUE_KINDS: QueueKind[] = ["accepted_unconfirmed", "hours_to_approve", "proposed_no_response"];
  const QUEUE_TITLE: Record<QueueKind, string> = {
    accepted_unconfirmed: "Te bevestigen",
    hours_to_approve: "Uren te keuren",
    proposed_no_response: "Wacht op reactie",
  };
  const session = await requirePermission("cockpit", "read");
  const rights = await effectivePermissionKeys(session);
  /** The address for somebody who may open that page, or "": then the text stands there without a link. */
  const to = (right: string, href: string) => (rights.has(right) ? href : "");
  const rosterHref = to("roster.read", "/admin/business/roster");
  const inboxHref = to("inbox.triage", "/admin/business/inbox");
  const invoicesHref = to("invoices.read", "/admin/business/invoices");
  const newShiftHref = to("shifts.write", "/admin/business/shifts/new");
  const papersHref = to("chefs.write", "/admin/business/chefs/documenten");

  // FLYWHEEL: "Belofte" quick-add — verbal reality captured where the owner already is.
  // Same domain function as the assistant's agenda.remember.
  async function quickBelofte(formData: FormData) {
    "use server";
    const s = await requirePermission("planning", "write");
    const title = String(formData.get("title") ?? "").trim().slice(0, 200);
    if (title.length < 3) redirect("/admin/business?done=belofte-te-kort");
    const chefId = String(formData.get("chefId") ?? "").trim() || null;
    const day = String(formData.get("date") ?? "").trim();
    const startsAt =
      parseDutchDateTime(day, "09:00") ?? parseDutchDateTime(amsterdamDayKey(new Date()), "09:00")!;
    const row = await createAgendaEvent({
      type: "internal_reminder",
      startsAt,
      title,
      linkedChefId: chefId,
      createdBy: s.user.id,
    });
    await recordAuditFromRequest({
      userId: s.user.id,
      action: "agenda.quick_belofte",
      resource: "agenda_events",
      resourceId: row.id,
    });
    redirect("/admin/business?done=belofte");
  }

  const now = new Date();
  const todayKey = amsterdamDayKey(now);
  const tomorrowKey = addDaysToKey(todayKey, 1);
  const todayStart = amsterdamMidnightUtc(todayKey);
  const horizonEnd = amsterdamMidnightUtc(addDaysToKey(todayKey, 2)); // end of tomorrow
  const week = getAmsterdamWeekRange(todayKey);
  const lastWeek = getAmsterdamWeekRange(addDaysToKey(todayKey, -7));
  const sameTimeLastWeek = parseDutchDateTime(addDaysToKey(todayKey, -7), formatDutchTime(now))!;
  const weekAgo = new Date(now.getTime() - 7 * 864e5);
  const fiveDaysAgo = new Date(now.getTime() - 5 * 864e5);

  const [
    horizonShifts,
    horizonPlacements,
    activeChefRows,
    dataReqRows,
    [latestPayroll],
    [{ openShifts }],
    [{ proposedAwaiting }],
    [{ acceptedNotConfirmed }],
    [{ hoursToApprove }],
    [{ hoursKlantTimeout }],
    { chefs: newChefSubs, newClients: newClientSubs, portalRequests },
    [{ shiftsThisWeek }],
    [{ shiftsPrevWeek }],
    [{ confirmedThisWeek }],
    [{ confirmedPrevWeek }],
    [{ pendingProfileChanges }],
    [{ pendingClientChanges }],
    chefNameRows,
    blockedTodayRows,
    lifetimeRows,
    runningOut,
    toCheck,
    staleContacts,
    roll,
    unbilledList,
    weekSeries,
    unapprovedHours,
    openEscalations,
    myButtons,
    rosterSettings,
    legacySummary,
    momentRows,
    agendaItems,
    signalStates,
    aiAvailable,
  ] = await Promise.all([
    db
      .select({
        id: s.id,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        roleNeeded: s.roleNeeded,
        segment: s.segment,
        status: s.status,
        headcount: s.headcount,
        city: s.city,
        location: s.location,
        clientId: s.clientId,
        companyName: clients.companyName,
        chefRateCents: s.chefRateCents,
        clientRateCents: s.clientRateCents,
        // The figures count as the reports do; see DEFINITIONS.filled.
        agreed: sql<boolean>`${agreedShift}`,
        filled: sql<number>`${filledPlaces}`,
      })
      .from(s)
      .leftJoin(clients, eq(clients.id, s.clientId))
      .where(and(gte(s.startsAt, todayStart), lt(s.startsAt, horizonEnd)))
      .orderBy(s.startsAt),
    // Placed chefs for today+tomorrow — for counts + distinct chefs.
    db
      .select({ shiftId: placements.shiftId, chefId: placements.chefId })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(
        and(
          gte(shifts.startsAt, todayStart),
          lt(shifts.startsAt, horizonEnd),
          inArray(placements.status, ["accepted", "confirmed", "completed"]),
        ),
      ),
    // Active chefs — completeness columns (small N) for missing-data count + spotlight.
    db
      .select({
        id: chefs.id,
        fullName: chefs.fullName,
        vakniveau: chefs.vakniveau,
        city: chefs.city,
        segments: chefs.segments,
        yearsExperience: chefs.yearsExperience,
        hourlyRateMinCents: chefs.hourlyRateMinCents,
        hourlyRateMaxCents: chefs.hourlyRateMaxCents,
        email: chefs.email,
        phone: chefs.phone,
        specialties: chefs.specialties,
        languages: chefs.languages,
        postcode: chefs.postcode,
        transportMode: chefs.transportMode,
        preferences: chefs.preferences,
        // DASH-PEOPLE: the human dimension — bench strip, birthdays, anniversaries.
        dateOfBirth: chefs.dateOfBirth,
        joinedAt: chefs.joinedAt,
        availableForEmergency: chefs.availableForEmergency,
        // Oude-systeem historie — ONLY the stats line, not the whole notes blob (this
        // page auto-refreshes; ~215 full blobs per render would be pure waste). The
        // bench "most proven" sort would otherwise degrade to alphabetical while
        // chef_metrics_daily is empty.
        legacyLine: sql<string | null>`substring(${chefs.notes} from 'Historie oud systeem: [0-9]+ uitnodigingen · ±[0-9]+ uur gewerkt')`,
      })
      .from(chefs)
      .where(and(isNull(chefs.deletedAt), eq(chefs.status, "active")))
      .orderBy(chefs.fullName),
    // Chefs with an outstanding (sent, not completed) profile-data request → spotlight "opgevraagd".
    db
      .select({ chefId: profileDataRequests.chefId, fullName: chefs.fullName })
      .from(profileDataRequests)
      .innerJoin(chefs, eq(chefs.id, profileDataRequests.chefId))
      .where(eq(profileDataRequests.status, "sent"))
      .limit(10),
    db
      .select({ exportedAt: payrollBatches.exportedAt })
      .from(payrollBatches)
      .where(and(isNotNull(payrollBatches.exportedAt), ne(payrollBatches.status, "void")))
      .orderBy(desc(payrollBatches.exportedAt))
      .limit(1),
    db.select({ openShifts: sql<number>`count(*)::int` }).from(shifts).where(and(eq(shifts.status, "open"), gte(shifts.startsAt, now))),
    db.select({ proposedAwaiting: sql<number>`count(*)::int` }).from(placements).innerJoin(shifts, eq(shifts.id, placements.shiftId)).where(and(eq(placements.status, "proposed"), ne(shifts.status, "cancelled"))),
    db.select({ acceptedNotConfirmed: sql<number>`count(*)::int` }).from(placements).innerJoin(shifts, eq(shifts.id, placements.shiftId)).where(and(eq(placements.status, "accepted"), ne(shifts.status, "cancelled"))),
    db.select({ hoursToApprove: sql<number>`count(*)::int` }).from(shiftHours).where(eq(shiftHours.status, "client_signed")),
    db.select({ hoursKlantTimeout: sql<number>`count(*)::int` }).from(shiftHours).where(and(eq(shiftHours.status, "submitted"), lt(shiftHours.submittedAt, fiveDaysAgo))),
    countInbox(weekAgo),
    db.select({ shiftsThisWeek: sql<number>`count(*)::int` }).from(s).where(and(agreedShift, gte(s.startsAt, week.startUtc), lt(s.startsAt, week.endUtc))),
    db.select({ shiftsPrevWeek: sql<number>`count(*)::int` }).from(s).where(and(agreedShift, gte(s.startsAt, lastWeek.startUtc), lt(s.startsAt, lastWeek.endUtc))),
    // PR-AUDIT-3: bucket by confirmedAt (when it was confirmed), not createdAt
    // (when the placement row was first created) — else count + WoW arrow skew.
    // This week is not over yet, so last week counts up to the same day and time.
    db.select({ confirmedThisWeek: sql<number>`count(*)::int` }).from(placements).where(and(eq(placements.status, "confirmed"), gte(placements.confirmedAt, week.startUtc))),
    db.select({ confirmedPrevWeek: sql<number>`count(*)::int` }).from(placements).where(and(eq(placements.status, "confirmed"), gte(placements.confirmedAt, lastWeek.startUtc), lt(placements.confirmedAt, sameTimeLastWeek))),
    db.select({ pendingProfileChanges: sql<number>`count(*)::int` }).from(profileChangeRequests).where(eq(profileChangeRequests.status, "pending")),
    db.select({ pendingClientChanges: sql<number>`count(*)::int` }).from(clientChangeRequests).where(eq(clientChangeRequests.status, "pending")),
    // DASH-PEOPLE: id→name for EVERY non-deleted chef (any status) — placements on the
    // horizon can reference onboarding chefs, so the active-only rows above are not enough.
    db.select({ id: chefs.id, fullName: chefs.fullName }).from(chefs).where(isNull(chefs.deletedAt)),
    // Chefs who explicitly blocked TODAY ("no row = available" — this only excludes real blocks).
    db
      .select({ chefId: chefAvailability.chefId })
      .from(chefAvailability)
      .where(and(sql`${chefAvailability.date} = ${todayKey}::date`, eq(chefAvailability.available, false))),
    // Lifetime totals per chef (FINAL hours only) — milestones + tenure at a glance.
    db
      .select({
        chefId: chefMetricsDaily.chefId,
        totalMinutes: sql<number>`coalesce(sum(${chefMetricsDaily.hoursWorkedMinutes}), 0)::int`,
        totalShifts: sql<number>`coalesce(sum(${chefMetricsDaily.completedShifts}), 0)::int`,
      })
      .from(chefMetricsDaily)
      .groupBy(chefMetricsDaily.chefId),
    documentsRunningOut(30),
    documentsToCheck(),
    // Relationship rot: active chefs nobody has TOUCHED in 21+ days (contact log or,
    // for never-contacted chefs, their join date as the baseline). Chef intimacy is a
    // practice, not a feeling — this is the quiet-Tuesday work list.
    db.execute(sql`
      select c.id, c.full_name as "fullName",
             (now() AT TIME ZONE 'Europe/Amsterdam')::date - (coalesce(max(cl.created_at), c.joined_at) AT TIME ZONE 'Europe/Amsterdam')::date as "daysSilent",
             count(*) over ()::int as "totalStale"
      from ${chefs} c
      left join contact_logs cl on cl.target_type = 'chef' and cl.target_id = c.id
      where c.deleted_at is null and c.status = 'active'
      group by c.id, c.full_name, c.joined_at
      having coalesce(max(cl.created_at), c.joined_at) < now() - interval '21 days'
      order by coalesce(max(cl.created_at), c.joined_at) asc
      limit 3
    `),
    // Previously 5 sequential awaits AFTER this block — each its own neon-http round trip,
    // serialized for no reason. ~100-150ms off every render by riding the same Promise.all.
    getPlatformRollups(),
    getUnbilledByClient(),
    getPlatformTimeSeries({ bucket: "week" }),
    getUnapprovedHours(),
    listOpenEscalations(),
    listSavedSearches(session.user.id, "chef_search"),
    getRosterSettings(session.user.id),
    getLegacySummary(),
    // People moments — same domain function as chefs.momenten (AI) and the briefing.
    getPeopleMoments(),
    // FLYWHEEL: today's agenda (intakes, opvolgingen, beloftes) — the same read-model the
    // assistant's agenda.vandaag uses, so chat and dashboard can never disagree.
    listAgenda(),
    loadSignalStates(session.user.id),
    // Command bar only when the assistant is there for this person.
    assistantReady(),
  ]);
  const intelSettings = {
    criticalHours: rosterSettings.criticalHours,
    labels: rosterSettings.labels,
  };
  const activeChefs = activeChefRows.length;

  const unbilledCents = unbilledList.reduce((sum, u) => sum + u.totalCents, 0);
  // Anomaly: a noise-guarded week-over-week revenue swing (C5).
  const revSwing = detectSwing(weekSeries.points, "revenueCents");

  /* ---- derive per-shift intel + day metrics ---- */
  const countByShift = new Map<string, number>();
  const chefsByDay = new Map<string, Set<string>>();
  for (const p of horizonPlacements) {
    countByShift.set(p.shiftId, (countByShift.get(p.shiftId) ?? 0) + 1);
  }
  const shiftDayKey = new Map(horizonShifts.map((s) => [s.id, amsterdamDayKey(s.startsAt)]));
  for (const p of horizonPlacements) {
    const day = shiftDayKey.get(p.shiftId);
    if (!day) continue;
    if (!chefsByDay.has(day)) chefsByDay.set(day, new Set());
    chefsByDay.get(day)!.add(p.chefId);
  }

  function intel(s: (typeof horizonShifts)[number]): ShiftIntelInput {
    return {
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      status: s.status,
      headcount: s.headcount,
      confirmedCount: countByShift.get(s.id) ?? 0,
      location: s.location,
      city: s.city,
      hasClient: s.companyName != null,
      settings: intelSettings,
      now,
    };
  }

  const todayShifts = horizonShifts.filter((s) => shiftDayKey.get(s.id) === todayKey);
  const tomorrowShifts = horizonShifts.filter((s) => shiftDayKey.get(s.id) === tomorrowKey);

  /* ---- DASH-PEOPLE: the human dimension --------------------------------- */
  // Names on the day tables: id→name over ALL non-deleted chefs (placements can
  // reference onboarding chefs that the active-only rows miss).
  const chefName = new Map(chefNameRows.map((c) => [c.id, c.fullName]));
  const chefNamesByShift = new Map<string, { id: string; name: string }[]>();
  for (const pl of horizonPlacements) {
    const nm = chefName.get(pl.chefId);
    if (!nm) continue;
    if (!chefNamesByShift.has(pl.shiftId)) chefNamesByShift.set(pl.shiftId, []);
    chefNamesByShift.get(pl.shiftId)!.push({ id: pl.chefId, name: nm });
  }

  // The bench: who can the owner CALL today? Active chefs minus everyone already placed
  // today minus explicit availability blocks. "No row = available" means this can only
  // exclude a real block — an empty chef_availability table simply excludes nobody.
  const workingToday = chefsByDay.get(todayKey) ?? new Set<string>();
  const blockedToday = new Set(blockedTodayRows.map((r) => r.chefId));
  const lifetimeByChef = new Map(lifetimeRows.map((r) => [r.chefId, r]));
  const benchRows = activeChefRows
    .filter((c) => !workingToday.has(c.id) && !blockedToday.has(c.id))
    .map((c) => ({
      id: c.id,
      fullName: c.fullName,
      vakniveau: c.vakniveau,
      city: c.city,
      phone: c.phone,
      spoed: c.availableForEmergency,
      // Kept SEPARATE: the strip must never present oude-systeem uren as new-system
      // hours (they render as "±N u (oude systeem)"), and the rank must be the SUM —
      // an || would drop a veteran to the bottom the day their first new shift lands.
      totalHours: Math.round((lifetimeByChef.get(c.id)?.totalMinutes ?? 0) / 60),
      legacyHours: legacyHistory(c.legacyLine)?.hours ?? 0,
    }))
    // Spoed-ready first, then the most proven (old + new together) — the panic call order.
    .sort(
      (a, b) =>
        Number(b.spoed) - Number(a.spoed) ||
        b.totalHours + b.legacyHours - (a.totalHours + a.legacyHours) ||
        a.fullName.localeCompare(b.fullName),
    );

  const momentIcon: Record<string, "gift" | "award" | "star"> = { birthday: "gift", anniversary: "award", milestone: "star" };
  const peopleMoments = momentRows.map((m) => ({
    chefId: m.chefId,
    name: m.name,
    label: m.label,
    sub: m.kind === "birthday" ? "stuur een berichtje" : m.kind === "anniversary" ? "werkjubileum" : "mijlpaal in zicht",
    icon: momentIcon[m.kind] ?? "star",
  }));

  // One batched load (3 queries total) for every chef name this page will render —
  // the ChefCard hover data: face, tenure, hours, rating, best-used-for, birthday.
  const cardIds = [
    ...benchRows.map((c) => c.id),
    ...horizonPlacements.map((p) => p.chefId),
    ...peopleMoments.map((m) => m.chefId),
  ];
  const chefCards = await getChefCards(cardIds);

  // Bestand-samenstelling: "hoeveel sous-chefs heb ik eigenlijk" at a glance (Q2).
  const niveauCounts = new Map<string, number>();
  for (const c of activeChefRows) {
    if (c.vakniveau) niveauCounts.set(c.vakniveau, (niveauCounts.get(c.vakniveau) ?? 0) + 1);
  }
  const niveauMix = [...niveauCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, n]) => `${n}× ${formatShiftRole(k)}`)
    .join(" · ");
  const spoedCount = activeChefRows.filter((c) => c.availableForEmergency).length;
  // Rate coverage: the margin guard + shifts.margin are only as good as the rates on
  // file — surface the gap where the owner looks every morning.
  const withRate = activeChefRows.filter((c) => c.hourlyRateMinCents != null).length;

  function dayMetrics(dayShifts: typeof horizonShifts, dayKey: string) {
    let slots = 0;
    let filled = 0;
    let loonCents = 0;
    let rateMissing = 0;
    const clientSet = new Set<string>();
    for (const s of dayShifts) {
      if (!s.agreed) continue;
      const cnt = s.filled;
      slots += s.headcount;
      filled += cnt;
      clientSet.add(s.clientId);
      if (s.chefRateCents) {
        const hours = (new Date(s.endsAt).getTime() - new Date(s.startsAt).getTime()) / 3_600_000;
        loonCents += cnt * s.chefRateCents * hours;
      } else if (cnt > 0) {
        // PR-AUDIT-9: a filled slot with no chefRateCents → the chef rate total undercounts.
        rateMissing += 1;
      }
    }
    return {
      slots,
      filled,
      pct: slots > 0 ? Math.round((filled / slots) * 100) : 0,
      chefs: chefsByDay.get(dayKey)?.size ?? 0,
      clients: clientSet.size,
      loonEur: Math.round(loonCents / 100),
      rateMissing,
    };
  }
  const todayMetrics = dayMetrics(todayShifts, todayKey);
  const tomorrowMetrics = dayMetrics(tomorrowShifts, tomorrowKey);
  const tomorrowAttention = tomorrowShifts.filter((s) => needsAttention(intel(s))).length;

  /* ---- chef completeness (missing-data count; the spotlight card is gone — it was
         the 4th duplicate of this same fact, the attention item is the one surface) ---- */
  void dataReqRows; // query kept in the Promise.all (positional destructure); no longer rendered
  const missingChefs = activeChefRows
    .map((c) => {
      const comp = getProfileCompleteness({
        vakniveau: c.vakniveau,
        city: c.city,
        segments: c.segments,
        yearsExperience: c.yearsExperience,
        hourlyRateMinCents: c.hourlyRateMinCents,
        hourlyRateMaxCents: c.hourlyRateMaxCents,
        email: c.email,
        phone: c.phone,
        specialties: c.specialties,
        languages: c.languages,
        postcode: c.postcode,
        transportMode: c.transportMode,
        preferences: c.preferences,
      });
      return { id: c.id, name: c.fullName, comp };
    })
    .filter((c) => c.comp.missingCritical.length > 0 || !c.comp.canEstimateTravel);
  const missingDataCount = missingChefs.length;


  /* ---- build the Aandacht-nodig queue ---- */
  const items: AttentionItem[] = [];
  for (const s of horizonShifts) {
    const inp = intel(s);
    if (!needsAttention(inp)) continue;
    const health = getShiftHealth(inp);
    const cnt = countByShift.get(s.id) ?? 0;
    const open = Math.max(s.headcount - cnt, 0);
    const dayLabel = shiftDayKey.get(s.id) === todayKey ? "Vandaag" : "Morgen";
    const kind =
      health === "critical" ? "critical_shift" : health === "empty" ? "open_shift" : "underfilled_shift";
    items.push({
      kind,
      tone: kind === "critical_shift" ? "red" : "amber",
      icon: "alert-triangle",
      title: `${s.companyName ?? "Onbekende klant"} · ${dayLabel} ${formatDutchTime(s.startsAt)}`,
      // The same count as the roster above it, and next to it who said yes but is not confirmed yet.
      detail: [open > 0 && `mist ${open} ${plural(open, "chef", "chefs")}`, `${s.filled}/${s.headcount} bevestigd`, cnt > s.filled && `${cnt - s.filled} zei ja`]
        .filter(Boolean)
        .join(" · "),
      // DASH-2a: open the "Vul deze dienst" drawer in place (search-param driven) instead of a page jump.
      href: `/admin/business?drawer=open-shift&shiftId=${s.id}`,
      cta: "Vul deze dienst",
      signalKey: `${kind}:${s.id}`,
      fingerprint: `${health}:${cnt}/${s.headcount}`,
    });
  }
  if (acceptedNotConfirmed > 0)
    items.push({ kind: "accepted_unconfirmed", tone: "amber", icon: "alert-triangle", title: `${acceptedNotConfirmed} ${plural(acceptedNotConfirmed, "shift wacht", "shifts wachten")} op bevestiging`, detail: "chef zei ja — bevestig met de klant", href: "/admin/business?drawer=queue&kind=accepted_unconfirmed", cta: "Bevestigen", signalKey: "accepted_unconfirmed", fingerprint: String(acceptedNotConfirmed) });
  if (proposedAwaiting > 0)
    items.push({ kind: "proposed_no_response", tone: "blue", icon: "info", title: `${proposedAwaiting} ${plural(proposedAwaiting, "chef voorgesteld", "chefs voorgesteld")}`, detail: "wacht op reactie van de chef", href: "/admin/business?drawer=queue&kind=proposed_no_response", cta: "Opvolgen", signalKey: "proposed_no_response", fingerprint: String(proposedAwaiting) });
  if (hoursToApprove > 0)
    items.push({ kind: "hours_to_approve", tone: "amber", icon: "clock", title: `${hoursToApprove} ${plural(hoursToApprove, "urenbriefje", "urenbriefjes")} te keuren`, detail: "klant heeft getekend", href: "/admin/business?drawer=queue&kind=hours_to_approve", cta: "Keur uren", signalKey: "hours_to_approve", fingerprint: String(hoursToApprove) });
  const pendingChanges = pendingProfileChanges + pendingClientChanges;
  if (pendingChanges > 0)
    items.push({ kind: "change_request", tone: "blue", icon: "info", title: `${pendingChanges} ${plural(pendingChanges, "profielupdate wacht", "profielupdates wachten")}`, detail: "wijzigingsverzoeken ter beoordeling", href: pendingProfileChanges >= pendingClientChanges ? to("chefs.read", "/admin/business/chefs") : to("clients.write", "/admin/business/clients"), cta: "Bekijken", signalKey: "change_request", fingerprint: String(pendingChanges) });
  const inboxCount = newChefSubs + newClientSubs + portalRequests;
  const inboxParts = [
    `${newChefSubs} chef`,
    `${newClientSubs} nieuwe klant`,
    ...(portalRequests > 0 ? [`${portalRequests} van bestaande klanten`] : []),
  ].join(" · ");
  if (inboxCount > 0)
    items.push({ kind: "inbox", tone: "blue", icon: "inbox", title: `${inboxCount} ${plural(inboxCount, "aanmelding of aanvraag", "aanmeldingen en aanvragen")} in de inbox`, detail: inboxParts, href: inboxHref, cta: "Open inbox", signalKey: "inbox", fingerprint: String(inboxCount) });
  if (missingDataCount > 0)
    items.push({ kind: "missing_data", tone: "amber", icon: "user-round", title: `${missingDataCount} chef-${plural(missingDataCount, "profiel", "profielen")} onvolledig`, detail: "postcode of tarief ontbreekt", href: to("chefs.read", "/admin/business/chefs?data=incomplete"), cta: "Aanvullen", signalKey: "missing_data", fingerprint: String(missingDataCount) });
  // On its last day a document still counts.
  const expiring = runningOut.filter((doc) => doc.daysLeft >= 0);
  if (expiring.length > 0) {
    const first = expiring[0]!;
    items.push({ kind: "doc_expiring", tone: "amber", icon: "clock", title: `${expiring.length} ${plural(expiring.length, "document verloopt", "documenten verlopen")} binnen 30 dagen`, detail: `eerste: ${first.chef} (${formatDutchDay(first.lastDay, { day: "numeric", month: "short" })})`, href: papersHref, cta: "Bekijk", signalKey: "doc_expiring", fingerprint: `${expiring.length}:${first.chefId}` });
  }
  {
    const stale = (Array.isArray(staleContacts) ? staleContacts : (staleContacts as { rows?: unknown[] }).rows ?? []) as { id: string; fullName: string; daysSilent: number; totalStale: number }[];
    if (stale.length > 0) {
      const worst = stale[0]!;
      // Honest count (window over the FULL stale set, not the LIMIT-3 sample), framed
      // as today's doable bite — a 200-strong backlog must not become a guilt banner.
      const total = worst.totalStale ?? stale.length;
      items.push({ kind: "chef_contact_stale", tone: "blue", icon: "user-round", title: `${total} ${plural(total, "chef", "chefs")} 3+ weken niet gesproken — bel er vandaag ${Math.min(3, total)}`, detail: `stilste: ${worst.fullName} (${worst.daysSilent} dagen)`, href: to("chefs.write", `/admin/business/chefs/${worst.id}`), cta: "Bel of app", signalKey: "chef_contact_stale", fingerprint: `${total}:${worst.id}` });
    }
  }

  // P4b: open escalations → top-priority emergency signals (flag-gated). syncEmergencies()
  // opens newly-detected ones on load; both the detection + the escalations table are dark
  // behind EMERGENCY_MODE_ENABLED, so this is a no-op until the owner flips it.
  if (emergencyModeEnabled()) {
    await syncEmergencies().catch(() => {});
    for (const e of openEscalations) {
      items.push({
        kind: "emergency",
        tone: "red",
        icon: "alert-triangle",
        title: `Spoed — ${e.companyName ?? "Onbekende klant"} · ${formatDutchTime(e.shiftStartsAt)}`,
        detail: e.reason,
        href: `/admin/business?drawer=emergency&escalationId=${e.id}`,
        cta: "Open",
        signalKey: `emergency:${e.id}`,
        fingerprint: e.status,
      });
    }
  }

  // DASH-3b: drop snoozed/dismissed signals (the snooze auto-reappears; the dismiss
  // auto-reappears the moment its fingerprint changes). `ranked` is the live, non-hidden
  // set, so every downstream count reflects what actually needs attention now.
  const rankedAll = rankAttentionItems(items);
  const ranked = rankedAll.filter((it) => !isSignalHidden(signalStates.get(it.signalKey ?? ""), it.fingerprint, now));
  const visible = ranked.slice(0, 6);

  // DASH-4: control-room banner — "vandaag onder controle / N aandachtspunten" + Fix-first.
  const sev = {
    emergency: ranked.filter((r) => r.kind === "emergency").length,
    spoed: ranked.filter((r) => r.kind === "critical_shift").length,
    open: ranked.filter((r) => r.kind === "open_shift" || r.kind === "underfilled_shift").length,
    bevestigen: ranked.filter((r) => r.kind === "accepted_unconfirmed").length,
    uren: ranked.filter((r) => r.kind === "hours_to_approve").length,
  };
  const breakdown = [
    sev.emergency && `${sev.emergency} spoed-situatie${sev.emergency === 1 ? "" : "s"}`,
    sev.spoed && `${sev.spoed} kritiek`,
    sev.open && `${sev.open} open`,
    sev.bevestigen && `${sev.bevestigen} te bevestigen`,
    sev.uren && `${sev.uren} uren`,
  ].filter(Boolean).join(" · ");
  const fixFirstHref = ranked.find((r) => r.href)?.href;
  const lastUpdated = formatDutchTime(now);

  // DASH-6a: revenue-at-risk — unfilled slots today+tomorrow × client rate × hours.
  // Honest: only counts shifts with a known client rate (rateless ones can't be valued).
  let revenueAtRiskCents = 0;
  let unfilledShiftCount = 0;
  for (const s of horizonShifts) {
    const openSlots = s.agreed ? s.headcount - s.filled : 0;
    if (openSlots > 0) {
      unfilledShiftCount += 1;
      if (s.clientRateCents) {
        const hours = (new Date(s.endsAt).getTime() - new Date(s.startsAt).getTime()) / 3_600_000;
        revenueAtRiskCents += openSlots * s.clientRateCents * hours;
      }
    }
  }
  // The most urgent unfilled shift to send "Vul nu" at (its fill drawer); else the roster.
  const topOpenShiftHref =
    ranked.find((r) => r.kind === "critical_shift" || r.kind === "open_shift" || r.kind === "underfilled_shift")?.href ??
    rosterHref;

  /* ---- header bits ---- */
  const roles = session.user.roles;
  const roleLabel = roles.includes("owner") ? "Eigenaar" : roles.includes("super_admin") ? "Beheerder" : "Team";
  const firstName = session.user.name?.split(" ")[0];
  const dateLabel = cap(formatDutchDay(now, { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  const subtitle =
    tomorrowAttention > 0
      ? `Morgen ${plural(tomorrowAttention, "vraagt", "vragen")} ${tomorrowAttention} ${plural(tomorrowAttention, "dienst", "diensten")} aandacht.`
      : ranked.length > 0
        ? `${ranked.length} ${plural(ranked.length, "ding vraagt", "dingen vragen")} je aandacht.`
        : "Alles loopt. Bekijk het rooster of de openstaande acties.";

  const longestWait = Math.max(0, ...toCheck.map((doc) => doc.waiting));
  const soonAtWork = new Set(toCheck.filter((doc) => doc.nextShift).map((doc) => doc.chefId)).size;
  const shiftsDelta = weekDelta(shiftsThisWeek, shiftsPrevWeek);
  const confirmedDelta = weekDelta(confirmedThisWeek, confirmedPrevWeek);

  return (
    <div className="-mx-6 -my-10 md:-mx-10 md:-my-12">
      <div className="px-6 py-7 md:px-10 md:py-8">

        {/* Confirmation flash — every drawer/rail action redirects here with ?done= */}
        {sp.done && <DoneFlash done={sp.done} />}

        {/* In-place drawers (search-param driven) — fix the signal without a page jump */}
        {sp.drawer === "open-shift" && sp.shiftId && (
          <DrawerShell title="Vul deze dienst" closeHref="/admin/business">
            <OpenShiftDrawer shiftId={sp.shiftId} />
          </DrawerShell>
        )}
        {sp.drawer === "queue" && sp.kind && QUEUE_KINDS.includes(sp.kind as QueueKind) && (
          <DrawerShell title={QUEUE_TITLE[sp.kind as QueueKind]} closeHref="/admin/business">
            <QueueDrawer kind={sp.kind as QueueKind} />
          </DrawerShell>
        )}
        {sp.drawer === "timeline" && sp.shiftId && (
          <DrawerShell title="Tijdlijn" closeHref="/admin/business">
            <TimelineDrawer shiftId={sp.shiftId} />
          </DrawerShell>
        )}

        {sp.drawer === "emergency" && sp.escalationId && (
          <DrawerShell title="Spoed" closeHref="/admin/business">
            <EmergencyDrawer escalationId={sp.escalationId} />
          </DrawerShell>
        )}

        {/* Top bar */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-ui text-[11px] uppercase tracking-[0.2em] text-ink-500">Operations · {roleLabel}</p>
            <h1 className="mt-1 font-serif text-3xl text-ink-900 md:text-4xl">
              {greeting()}
              {firstName ? `, ${firstName}` : ""}
            </h1>
            <p className="mt-1 text-sm text-ink-700">{subtitle}</p>
          </div>
          <span className="flex items-center gap-2 rounded-lg border border-ink-200 bg-white px-3 py-2 font-ui text-[12px] text-ink-700">
            <Icon name="calendar" className="h-4 w-4" /> {dateLabel}
          </span>
        </div>

        {/* Action toolbar */}
        <div className="mt-5 flex flex-wrap gap-2">
          <SpoedLink href={to("shifts.write", "/admin/business/spoed")} />
          <ToolbarLink href={newShiftHref} icon="plus-circle" label="Nieuwe shift" primary />
          <ToolbarLink href={to("templates.write", "/admin/business/templates")} icon="copy" label="Shift kopiëren" />
          <ToolbarLink href={to("chefs.read", "/admin/business/chefs")} icon="search" label="Chef zoeken" />
          <ToolbarLink href={inboxHref} icon="message" label="Berichten" />
          <ToolbarLink href={to("payroll.read", "/admin/business/payroll")} icon="upload" label="Exporteren" />
          {/* B3: the owner's own pinned chef-searches (saved on /chefs via "Bewaar als knop"). */}
          {rights.has("chefs.read") && myButtons.map((b) => (
            <Link
              key={b.id}
              href={`/admin/business/chefs${b.query ? `?${b.query}` : ""}`}
              title="Mijn opgeslagen zoekopdracht"
              className="inline-flex items-center gap-1.5 rounded-full border border-burgundy/30 bg-burgundy/5 px-3.5 py-2 font-ui text-[11px] font-medium text-burgundy transition hover:bg-burgundy/10"
            >
              ★ {b.label}
            </Link>
          ))}
        </div>

        {/* DASH-5b: operations command bar — type an intent, the assistant resolves it */}
        {aiAvailable && <CommandBar />}

        {/* DASH-4: control-room banner — instant safe/not-safe read + Fix-first */}
        <div
          className={`mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-5 py-4 ${
            ranked.length === 0
              ? "border-emerald-200 bg-emerald-50"
              : sev.emergency > 0 || sev.spoed > 0
                ? "border-red-300 bg-red-50"
                : "border-amber-300 bg-amber-50"
          }`}
        >
          <div className="min-w-0">
            <p
              className={`font-serif text-lg ${
                ranked.length === 0 ? "text-emerald-800" : sev.emergency > 0 || sev.spoed > 0 ? "text-red-800" : "text-amber-900"
              }`}
            >
              {ranked.length === 0
                ? "Vandaag onder controle"
                : `Vandaag: ${ranked.length} ${plural(ranked.length, "aandachtspunt", "aandachtspunten")}`}
            </p>
            <p className="mt-0.5 text-xs text-ink-600">
              {ranked.length === 0 ? "Geen open risico's — alles loopt op schema." : breakdown || "verspreide signalen"}
              <span className="text-ink-400"> · laatst bijgewerkt {lastUpdated}</span>
            </p>
          </div>
          {fixFirstHref && (
            <Link
              href={fixFirstHref}
              className="shrink-0 rounded-full bg-burgundy px-4 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900"
            >
              Pak het belangrijkste op →
            </Link>
          )}
        </div>

        {/* Keep the rail + banner quietly current; strip the ?done= toast after ~6s. */}
        <AutoRefresh seconds={60} clearParam="done" />

        {/* Rooster overzicht — bezetting / uurtarief chefs. Collapses when there are no
            shifts in the window: two €0/0%-cards as the first content block train
            the eye to skip the page; the DayTable empty state carries the CTA. */}
        {horizonShifts.length > 0 && (
          <section className="mt-6">
            <div className="flex items-baseline justify-between">
              <h2 className="font-serif text-xl text-ink-900">Rooster overzicht</h2>
              {rosterHref && (
                <Link href={rosterHref} className="flex items-center gap-1 font-ui text-[12px] font-medium text-burgundy hover:underline">
                  Bekijk volledig rooster <Icon name="arrow-right" className="h-3.5 w-3.5" />
                </Link>
              )}
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <BezettingCard label="Vandaag" date={cap(formatDutchDay(todayKey, { weekday: "long", day: "numeric", month: "long" }))} accent metrics={todayMetrics} href={rosterHref} cta="Bekijk vandaag" />
              <BezettingCard label="Morgen" date={cap(formatDutchDay(tomorrowKey, { weekday: "long", day: "numeric", month: "long" }))} metrics={tomorrowMetrics} href={rosterHref} cta="Bekijk morgen" />
            </div>
          </section>
        )}

        {/* Vandaag & morgen table + right rail */}
        <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
          <section className="overflow-hidden rounded-xl border border-ink-200 bg-white">
            <div className="px-5 pt-4 pb-2">
              <h2 className="font-serif text-xl text-ink-900">Vandaag &amp; morgen</h2>
            </div>
            <DayTable title={`Vandaag · ${cap(formatDutchDay(todayKey, { weekday: "long", day: "numeric", month: "long" }))}`} accent shifts={todayShifts} namesByShift={chefNamesByShift} cards={chefCards} rights={rights} />
            <DayTable title={`Morgen · ${cap(formatDutchDay(tomorrowKey, { weekday: "long", day: "numeric", month: "long" }))}`} shifts={tomorrowShifts} namesByShift={chefNamesByShift} cards={chefCards} rights={rights} />
            {horizonShifts.length === 0 && (
              <div className="px-5 py-10 text-center">
                <p className="font-serif text-lg text-ink-900">Geen diensten vandaag of morgen</p>
                {(newShiftHref || inboxHref) && (
                  <p className="mt-1 text-sm text-ink-500">Maak een shift aan of verwerk een aanvraag uit de inbox.</p>
                )}
                <div className="mt-4 flex justify-center gap-2">
                  {newShiftHref && <Link href={newShiftHref} className="rounded-full bg-burgundy px-4 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900">Nieuwe shift</Link>}
                  {inboxHref && <Link href={inboxHref} className="rounded-full border border-ink-200 px-4 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-ink-700 hover:border-burgundy hover:text-burgundy">Open inbox</Link>}
                </div>
              </div>
            )}
            {rosterHref && (
              <Link href={rosterHref} className="flex items-center gap-1 px-5 py-3 font-ui text-[12px] font-medium text-burgundy hover:underline">
                Naar volledig rooster <Icon name="arrow-right" className="h-3.5 w-3.5" />
              </Link>
            )}
          </section>

          {/* Right rail */}
          <div className="space-y-5">
            <section className="rounded-xl border border-ink-200 bg-white p-5">
              <div className="flex items-center gap-2">
                <h2 className="font-serif text-lg text-ink-900">Aandacht nodig</h2>
                {ranked.length > 0 && (
                  <span className="rounded-full bg-burgundy px-1.5 py-0.5 text-[10px] font-semibold text-white">{ranked.length}</span>
                )}
              </div>
              {visible.length === 0 ? (
                <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-4">
                  <p className="text-sm font-medium text-emerald-800">✓ Alles onder controle</p>
                  <p className="mt-0.5 text-xs text-ink-600">
                    {horizonShifts.length === 0
                      ? "Er staan nog geen diensten gepland."
                      : "Geen open risico's. Een blik op vandaag & morgen:"}
                  </p>
                  {horizonShifts.length > 0 && (
                    <ul className="mt-2 space-y-1 text-xs text-ink-700">
                      <li>· {todayShifts.length} {plural(todayShifts.length, "dienst", "diensten")} vandaag</li>
                      <li>· {tomorrowShifts.length} {plural(tomorrowShifts.length, "dienst", "diensten")} morgen</li>
                    </ul>
                  )}
                  {rosterHref && (
                    <Link
                      href={rosterHref}
                      className="mt-2 inline-block font-ui text-[11px] uppercase tracking-[0.14em] text-burgundy hover:underline"
                    >
                      Bekijk het rooster →
                    </Link>
                  )}
                </div>
              ) : (
                <div className="mt-3 divide-y divide-ink-100">
                  {visible.map((it, i) => (
                    <AttentionRow key={i} item={it} />
                  ))}
                </div>
              )}
              {ranked.length > visible.length && rosterHref && (
                <Link href={rosterHref} className="mt-3 inline-block font-ui text-[11px] uppercase tracking-[0.16em] text-burgundy hover:underline">
                  Bekijk alles ({ranked.length}) →
                </Link>
              )}
            </section>

            {/* DASH-PEOPLE: the call list — who is NOT working today. Directly under the
                queue on purpose: with a 200+ real roster, queue → bellen is the panic
                path; the agenda (and its form) moved one card down. */}
            <BenchStrip rows={benchRows} cards={chefCards} mayOpenList={rights.has("chefs.read")} mayOpenChef={rights.has("chefs.write")} />
            <PreparedWork
              userId={session.user.id}
              rights={rights}
              page="/admin/business"
              alreadyShown={rankedAll.flatMap((it) => it.signalKey ?? [])}
            />
            <MyReminders userId={session.user.id} page="/admin/business" />

            {/* FLYWHEEL: today's commitments — intakes, opvolgingen, beloftes. */}
            <section className="rounded-xl border border-ink-200 bg-white p-5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="font-serif text-lg text-ink-900">Vandaag op de agenda</h2>
                {rights.has("planning.read") && (
                  <Link href="/admin/planning" className="font-ui text-[11px] text-burgundy hover:underline">Planning</Link>
                )}
              </div>
              {agendaItems.length === 0 ? (
                <p className="mt-2 text-sm text-ink-500">Geen afspraken of beloftes vandaag.</p>
              ) : (
                <ul className="mt-2 divide-y divide-ink-100">
                  {agendaItems.slice(0, 5).map((a) => (
                    <li key={a.id} className="py-2">
                      <p className="text-sm text-ink-900">
                        <span className="font-ui text-[11px] text-ink-500">{a.time}</span>{" "}
                        {a.title}
                      </p>
                      <p className="text-xs text-ink-500">
                        {a.type}
                        {a.chefName ? ` · ${a.chefName}` : ""}
                        {a.clientName ? ` · ${a.clientName}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {rights.has("planning.write") && (
                <form action={quickBelofte} className="mt-3 border-t border-ink-100 pt-3">
                  <p className="font-ui text-[10px] uppercase tracking-[0.15em] text-ink-500">Belofte vastleggen</p>
                  <input
                    name="title"
                    required
                    minLength={3}
                    maxLength={200}
                    placeholder='bijv. "Daniel vrijdag vrij houden"'
                    className="mt-1.5 w-full rounded border border-ink-200 bg-white px-2.5 py-1.5 text-sm placeholder-ink-400 focus:border-burgundy focus:outline-none"
                  />
                  <div className="mt-2 flex items-center gap-2">
                    <input type="date" name="date" defaultValue={todayKey} className="rounded border border-ink-200 bg-white px-2 py-1.5 text-xs text-ink-700" />
                    <select name="chefId" defaultValue="" className="min-w-0 flex-1 rounded border border-ink-200 bg-white px-2 py-1.5 text-xs text-ink-700">
                      <option value="">— geen chef —</option>
                      {activeChefRows.map((c) => (
                        <option key={c.id} value={c.id}>{c.fullName}</option>
                      ))}
                    </select>
                    <button type="submit" className="rounded-full bg-burgundy px-3 py-1.5 font-ui text-[10px] font-semibold uppercase tracking-[0.12em] text-white hover:bg-burgundy-900">
                      Vastleggen
                    </button>
                  </div>
                </form>
              )}
            </section>

            {/* DASH-PEOPLE: birthdays, jubilea, milestones — the boss who remembers. */}
            {peopleMoments.length > 0 && (
              <section className="rounded-xl border border-ink-200 bg-white p-5">
                <h2 className="font-serif text-lg text-ink-900">Deze week bij je chefs</h2>
                <div className="mt-3 space-y-3">
                  {peopleMoments.slice(0, 6).map((m) => (
                    <MayLink key={`${m.chefId}:${m.label}`} href={to("chefs.write", `/admin/business/chefs/${m.chefId}`)} className="flex items-center gap-3" hover="hover:opacity-80">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-burgundy/10 text-burgundy">
                        <Icon name={m.icon} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm text-ink-900">{m.name}</p>
                        <p className="truncate text-xs text-ink-500">{m.label} · {m.sub}</p>
                      </div>
                    </MayLink>
                  ))}
                </div>
              </section>
            )}

          </div>
        </div>

        {/* KPI strip — zero-value operational cards hide themselves (a row of dead
            zeros erodes trust in the numbers that ARE real); they reappear with data.
            "Spoed-inzetbaar 0" was actively misleading: the import never set the
            spoed-flag, so 0 reads as "nobody can help" over a 200-strong roster. */}
        <div className="mt-5 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
          {(shiftsThisWeek > 0 || openShifts > 0) && (
            <OpsCard icon="calendar" label="Diensten · deze week" value={shiftsThisWeek} href={to("planning.read", "/admin/planning")} cta="Naar planning"
              lines={[{ text: `${openShifts} open` }, deltaLine(shiftsDelta)]} />
          )}
          <OpsCard icon="users" label="Chefs" value={activeChefs} href={to("chefs.read", "/admin/business/chefs")} cta="Naar chefs"
            lines={[{ text: "actief" }, missingDataCount > 0 ? { text: `${missingDataCount} mist profieldata`, tone: "amber" } : { text: "data compleet", tone: "muted" }]} />
          <OpsCard icon="inbox" label="Inbox" value={inboxCount} badge={inboxCount} href={inboxHref} cta="Naar inbox"
            lines={[{ text: "aanmeldingen en aanvragen" }, { text: inboxParts, tone: "muted" }]} />
          {toCheck.length > 0 && (
            <OpsCard icon="upload" label="Documenten te controleren" value={toCheck.length} href={papersHref} cta="Naar documenten"
              lines={[{ text: longestWait === 0 ? "vandaag binnengekomen" : `de oudste wacht al ${longestWait} ${plural(longestWait, "dag", "dagen")}`, tone: "muted" }, ...(soonAtWork > 0 ? [{ text: `${soonAtWork} ${plural(soonAtWork, "chef werkt", "chefs werken")} binnen ${SOON_DAYS} dagen`, tone: "amber" as const }] : [])]} />
          )}
          {(hoursToApprove > 0 || hoursKlantTimeout > 0) && (
            <OpsCard icon="clock" label="Uren" value={hoursToApprove} href={to("hours.read", "/admin/business/hours?filter=wacht_op_mij")} cta="Naar uren"
              lines={[{ text: "te keuren" }, hoursKlantTimeout > 0 ? { text: `${hoursKlantTimeout} wacht op klant`, tone: "amber" } : { text: "geen achterstand", tone: "muted" }]} />
          )}
          {confirmedThisWeek > 0 && (
            <OpsCard icon="check-circle" label="Bevestigd" value={confirmedThisWeek} href={to("shifts.read", "/admin/business/shifts")} cta="Naar shifts"
              lines={[{ text: "deze week" }, deltaLine(confirmedDelta)]} />
          )}
          {spoedCount > 0 && (
            <OpsCard icon="shield-check" label="Spoed-inzetbaar" value={spoedCount} href={to("chefs.read", "/admin/business/chefs?spoed=1")} cta="Naar chefs"
              lines={[{ text: niveauMix || "nog geen niveaus ingevuld", tone: "muted" }, withRate < activeChefRows.length ? { text: `${withRate}/${activeChefRows.length} met tarief — vul aan voor tariefmarge`, tone: "amber" } : missingDataCount > 0 ? { text: `${missingDataCount} mist profieldata`, tone: "amber" } : { text: "profieldata compleet", tone: "emerald" }]} />
          )}
        </div>

        {/* KPI-5: money overview (FINAL hours). All-zero → one muted line instead of
            three €0-cards: dead sections train the eye to skip the whole page. */}
        {roll.ytd.revenueCents === 0 && unbilledCents === 0 && revenueAtRiskCents === 0 && !revSwing ? (
          <div className="mt-6">
            <h2 className="mb-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-500">Omzet &amp; tariefmarge</h2>
            <p className="text-sm text-ink-500">Nog geen financiële data in het nieuwe systeem — verschijnt zodra de eerste uren zijn goedgekeurd.</p>
            {legacySummary?.van && legacySummary.tot && legacySummary.bijgewerkt ? (
              /* A zero here is a migration artefact, not a dead business: show what the
                 archive of the old system says so the section carries context, not a void. */
              <p className="mt-1 text-sm text-ink-600">
                Ter referentie, uit het oude systeem, {formatDutchDay(legacySummary.van, MONTH)} t/m{" "}
                {formatDutchDay(legacySummary.tot, MONTH)}{" "}
                (kopie van {formatDutchDay(legacySummary.bijgewerkt, { day: "numeric", ...MONTH })}):{" "}
                <strong className="text-ink-900">{legacySummary.diensten.toLocaleString("nl-NL")} diensten</strong> en{" "}
                <strong className="text-ink-900">{legacySummary.uren.toLocaleString("nl-NL")} gewerkte uren</strong>
                {legacySummary.bezettingPct != null ? `, bezetting ${legacySummary.bezettingPct}%` : ""}.
              </p>
            ) : null}
          </div>
        ) : (
        <div className="mt-6">
          <h2 className="mb-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-500">Omzet &amp; tariefmarge</h2>
          <MoneyStrip week={roll.week} month={roll.month} ytd={roll.ytd} unapproved={unapprovedHours} />
          {revenueAtRiskCents > 0 ? (
            <MayLink
              href={topOpenShiftHref}
              className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50/60 px-4 py-2.5"
              hover="hover:border-burgundy/40"
            >
              <span className="text-sm text-ink-700">
                <strong className="text-ink-900">{formatEuro(revenueAtRiskCents)}</strong> omzet loopt risico —{" "}
                {unfilledShiftCount} {plural(unfilledShiftCount, "onvervulde dienst", "onvervulde diensten")} vandaag &amp; morgen
              </span>
              {topOpenShiftHref && (
                <span className="shrink-0 font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">Vul nu →</span>
              )}
            </MayLink>
          ) : null}
          {unbilledCents > 0 ? (
            <MayLink
              href={invoicesHref}
              className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/60 px-4 py-2.5"
              hover="hover:border-burgundy/40"
            >
              <span className="text-sm text-ink-700">
                <strong className="text-ink-900">{formatEuro(unbilledCents)}</strong> aan
                kosten en goedgekeurde uren te factureren
              </span>
              {invoicesHref && (
                <span className="shrink-0 font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                  Maak facturen →
                </span>
              )}
            </MayLink>
          ) : null}
          {revSwing ? (
            <div
              className={`mt-3 rounded-lg border px-4 py-2.5 text-sm ${
                revSwing.direction === "down"
                  ? "border-amber-200 bg-amber-50/60 text-amber-800"
                  : "border-emerald-200 bg-emerald-50/60 text-emerald-800"
              }`}
            >
              {revSwing.direction === "down" ? "↓" : "↑"} Omzet in {revSwing.lastLabel} was{" "}
              <strong>
                {revSwing.pct}% {revSwing.direction === "down" ? "lager" : "hoger"}
              </strong>{" "}
              dan in {revSwing.prevLabel} ({formatEuro(revSwing.prevCents)} → {formatEuro(revSwing.lastCents)}).{" "}
              <Link href="/admin/business/reporting" className="underline">
                Bekijk rapportage
              </Link>
            </div>
          ) : null}
        </div>
        )}

        {/* Operational footer — system/integration health lives on the
            super_admin /admin/system + /admin/business/integrations surfaces
            (owners don't manage error-handling). */}
        {latestPayroll?.exportedAt && (
          <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-ink-200 pt-4 font-ui text-[11px] text-ink-500">
            <span>Laatste payroll-export {formatDutchDay(latestPayroll.exportedAt, { day: "numeric", month: "short" })}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ----- inline presentational helpers ----- */

/** A block that is a link for somebody who may open the page behind it. */
function MayLink({ href, className, hover, children }: { href: string; className: string; hover?: string; children: ReactNode }) {
  if (!href) return <div className={className}>{children}</div>;
  return <Link href={href} className={hover ? `${className} ${hover}` : className}>{children}</Link>;
}

function SpoedLink({ href }: { href: string }) {
  if (!href) return null;
  return (
    <Link
      href={href}
      className="flex items-center gap-2 rounded-full bg-red-700 px-4 py-2 font-ui text-[11px] font-semibold uppercase tracking-[0.15em] text-white hover:bg-red-800"
    >
      <Icon name="alert-triangle" className="h-[15px] w-[15px]" />
      Spoed
    </Link>
  );
}

function ToolbarLink({ href, icon, label, primary }: { href: string; icon: IconName; label: string; primary?: boolean }) {
  if (!href) return null;
  return (
    <Link
      href={href}
      className={
        primary
          ? "flex items-center gap-2 rounded-full bg-burgundy px-4 py-2 font-ui text-[12px] font-medium text-white hover:bg-burgundy-900"
          : "flex items-center gap-2 rounded-full border border-ink-200 bg-white px-4 py-2 font-ui text-[12px] text-ink-700 hover:border-burgundy/40 hover:text-burgundy"
      }
    >
      <Icon name={icon} className="h-4 w-4" />
      {label}
    </Link>
  );
}

type DayMetrics = { slots: number; filled: number; pct: number; chefs: number; clients: number; loonEur: number; rateMissing: number };

function BezettingCard({ label, date, metrics, href, cta, accent }: { label: string; date: string; metrics: DayMetrics; href: string; cta: string; accent?: boolean }) {
  const barTone = metrics.pct >= 80 ? "bg-emerald-500" : metrics.pct >= 50 ? "bg-amber-500" : "bg-red-500";
  return (
    <div className="rounded-xl border border-ink-200 bg-white p-5">
      <div className="flex items-start justify-between">
        <div>
          <p className={`font-ui text-[11px] font-semibold uppercase tracking-[0.16em] ${accent ? "text-burgundy" : "text-ink-700"}`}>{label}</p>
          <p className="text-sm text-ink-500">{date}</p>
        </div>
        <Icon name={accent ? "sun" : "cloud"} className={`h-5 w-5 ${accent ? "text-amber-500" : "text-ink-500"}`} />
      </div>
      <div className="mt-4 flex items-end gap-8">
        <div>
          <p className="font-serif text-4xl text-ink-900">{metrics.filled} <span className="text-2xl text-ink-500">/ {metrics.slots}</span></p>
          <p className="font-ui text-[11px] uppercase tracking-[0.14em] text-ink-500">ingevuld</p>
        </div>
        <div>
          <p className="font-serif text-4xl text-ink-900">{metrics.pct}%</p>
          <p className="font-ui text-[11px] uppercase tracking-[0.14em] text-ink-500">bezetting</p>
        </div>
      </div>
      <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-ink-100">
        <div className={`h-full rounded-full ${barTone}`} style={{ width: `${metrics.pct}%` }} />
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-ink-100 pt-3 text-sm">
        <span className="text-ink-700"><b className="font-semibold text-ink-900">{metrics.chefs}</b> Chefs</span>
        <span className="text-ink-700"><b className="font-semibold text-ink-900">{metrics.clients}</b> Klanten</span>
        <span className="text-ink-700" title={metrics.rateMissing > 0 ? `${metrics.rateMissing} shift(s) zonder tarief — niet meegerekend` : undefined}><b className="font-semibold text-ink-900">€{metrics.loonEur.toLocaleString("nl-NL")}{metrics.rateMissing > 0 ? "*" : ""}</b> Uurtarief chefs</span>
      </div>
      {href && (
        <Link href={href} className="mt-4 flex items-center justify-center gap-1 rounded-lg border border-burgundy/40 py-2.5 font-ui text-[12px] font-medium text-burgundy hover:bg-burgundy/5">
          {cta} <Icon name="arrow-right" className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  );
}

function DayTable({ title, shifts: dayShifts, namesByShift, cards, rights, accent }: { title: string; shifts: { id: string; startsAt: Date; endsAt: Date; roleNeeded: string; status: string; headcount: number; filled: number; city: string | null; companyName: string | null }[]; namesByShift: Map<string, { id: string; name: string }[]>; cards: Map<string, ChefCardData>; rights: Set<string>; accent?: boolean }) {
  if (dayShifts.length === 0) return null;
  return (
    <>
      <div className={`flex items-center justify-between gap-2 border-y border-ink-100 px-5 py-2 ${accent ? "bg-burgundy/5" : "bg-bg-gray"}`}>
        <span className={`font-ui text-[11px] font-semibold uppercase tracking-[0.16em] ${accent ? "text-burgundy" : "text-ink-700"}`}>{title}</span>
        <span className="font-ui text-[11px] text-ink-500">{dayShifts.length} {plural(dayShifts.length, "dienst", "diensten")}</span>
      </div>
      <table className="w-full text-sm">
        <tbody className="divide-y divide-ink-100">
          {dayShifts.map((s) => {
            const chip = shiftStatusChip({ status: s.status, confirmedCount: s.filled, headcount: s.headcount });
            return (
              <tr key={s.id} className="hover:bg-bg-gray">
                <td className="px-5 py-3 font-ui text-[13px] text-ink-900 whitespace-nowrap align-top">{formatDutchTime(s.startsAt)}–{formatDutchTime(s.endsAt)}</td>
                <td className="px-2 py-3 align-top">
                  <p className="text-ink-900">{s.companyName ?? "Onbekende klant"}</p>
                  <p className="text-xs text-ink-500">{formatShiftRole(s.roleNeeded)}{s.city ? ` · ${s.city}` : ""}</p>
                  {/* DASH-PEOPLE: names, not counts — "wie komt er vanavond?" answered from
                      the row the owner is already looking at. */}
                  {(namesByShift.get(s.id) ?? []).length > 0 && (
                    <p className="mt-0.5 text-xs text-burgundy">
                      {(namesByShift.get(s.id) ?? []).map((c, i) => {
                        const card = cards.get(c.id);
                        return (
                          <span key={c.id}>
                            {i > 0 && " · "}
                            {card ? (
                              <ChefCard data={card} mayOpen={rights.has("chefs.write")}>
                                <span className="hover:underline">{c.name}</span>
                              </ChefCard>
                            ) : (
                              c.name
                            )}
                          </span>
                        );
                      })}
                    </p>
                  )}
                </td>
                <td className="px-2 py-3 align-top"><span className={`inline-flex items-center gap-1.5 ${chip.text}`}><span className={`h-2 w-2 rounded-full ${chip.dot}`} />{chip.label}</span></td>
                <td className={`px-2 py-3 align-top font-ui ${chip.text}`}>{s.filled} / {s.headcount}</td>
                <td className="px-3 py-3 align-top text-ink-500">{rights.has("shifts.write") && <Link href={`/admin/business/shifts/${s.id}`}><Icon name="chevron-right" className="h-[18px] w-[18px]" /></Link>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

const TONE_ICON_CLASS: Record<AttentionTone, string> = {
  red: "text-red-600",
  amber: "text-amber-600",
  blue: "text-blue-600",
  grey: "text-ink-500",
};

function DoneFlash({ done }: { done: string }) {
  const MAP: Record<string, { msg: string; tone: "good" | "warn" | "info" }> = {
    voorstel: { msg: "✓ Voorgesteld — de chef krijgt de aanvraag. Gelogd.", tone: "good" },
    "al-voorgesteld": { msg: "Deze chef stond al op deze dienst.", tone: "info" },
    bevestigd: { msg: "✓ Bevestigd — chef en klant zijn op de hoogte. Gelogd.", tone: "good" },
    "niet-bevestigd": { msg: "Niets gewijzigd — de dienst was al bevestigd of veranderd.", tone: "warn" },
    "uren-goedgekeurd": { msg: "✓ Uren goedgekeurd — klaar voor de loonadministratie.", tone: "good" },
    "uren-geen-tarief": { msg: `Niet goedgekeurd. ${approvalRefusedText("no_rate")}`, tone: "warn" },
    "uren-veranderd": { msg: `Niet goedgekeurd. ${approvalRefusedText("stale")}`, tone: "warn" },
    "contact-gelogd": { msg: "✓ Contact gelogd — zichtbaar op de tijdlijn.", tone: "good" },
    belofte: { msg: "✓ Belofte vastgelegd — staat op de agenda.", tone: "good" },
    "belofte-te-kort": { msg: "Niet vastgelegd — schrijf in een paar woorden wat je hebt beloofd.", tone: "warn" },
    snoozed: { msg: "Signaal gesnoozed — komt over 4 uur terug.", tone: "info" },
    opgelost: { msg: "✓ Gemarkeerd als opgelost. Komt terug als de situatie verandert.", tone: "good" },
    "reden-vereist": { msg: "Geef een reden op om een signaal als opgelost te markeren.", tone: "warn" },
    geblokkeerd: { msg: PLANNING_ANSWERS.geblokkeerd.text, tone: "warn" },
    "spoed-opgelost": { msg: "✓ Spoedsituatie opgelost. Gelogd.", tone: "good" },
    "spoed-stilgelegd": { msg: "Spoedsituatie stilgelegd (loos alarm / extern afgehandeld).", tone: "info" },
    "spoed-ongewijzigd": { msg: "Niets gewijzigd — de spoedsituatie was al afgehandeld.", tone: "warn" },
  };
  const f = Object.hasOwn(MAP, done) ? MAP[done] : null;
  if (!f) return null;
  const cls =
    f.tone === "good"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : f.tone === "warn"
        ? "border-amber-300 bg-amber-50 text-amber-800"
        : "border-ink-200 bg-bg-gray text-ink-700";
  return <div className={`mb-4 rounded-lg border px-4 py-2.5 text-sm ${cls}`}>{f.msg}</div>;
}

const CARD_TYPE_CHIP: Record<CardType, { label: string; cls: string }> = {
  fire: { label: "Spoed", cls: "bg-red-100 text-red-700" },
  risk: { label: "Risico", cls: "bg-amber-100 text-amber-800" },
  money: { label: "Geld", cls: "bg-emerald-100 text-emerald-700" },
  task: { label: "Taak", cls: "bg-blue-100 text-blue-700" },
  opportunity: { label: "Kans", cls: "bg-emerald-100 text-emerald-700" },
};

function AttentionRow({ item }: { item: AttentionItem }) {
  const chip = CARD_TYPE_CHIP[toCard(item).cardType];
  // Dismiss only on per-shift signals (their fingerprint auto-clears correctly); aggregates snooze-only.
  const dismissable =
    item.kind === "critical_shift" || item.kind === "open_shift" || item.kind === "underfilled_shift";
  return (
    <div className="-mx-2 rounded px-2 py-2 hover:bg-bg-gray">
      <MayLink href={item.href} className="flex items-start gap-3 py-1">
        <span className={`mt-0.5 ${TONE_ICON_CLASS[item.tone]}`}><Icon name={item.icon} className="h-[18px] w-[18px]" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider ${chip.cls}`}>{chip.label}</span>
            <p className="truncate text-sm text-ink-900">{item.title}</p>
          </div>
          {item.detail && <p className="text-xs text-ink-500">{item.detail}</p>}
        </div>
        {item.href && item.cta && <span className="mt-0.5 shrink-0 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-burgundy">{item.cta}</span>}
      </MayLink>
      {/* DASH-3b: snooze (time-based, all signals) + dismiss-with-reason. Dismiss is shown
          ONLY for per-shift signals, whose fingerprint (health:cnt/headcount) auto-clears
          correctly; count-aggregate signals get snooze only (their bare-count fingerprint
          would keep a dismiss alive even when the underlying items change — HARDEN-3). */}
      {item.signalKey && (
        <div className="mt-1 flex flex-wrap items-center gap-2 pl-[30px]">
          <form action={snoozeSignal}>
            <input type="hidden" name="signalKey" value={item.signalKey} />
            <input type="hidden" name="hours" value="4" />
            <button type="submit" className="rounded px-2 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.1em] text-ink-400 hover:bg-ink-100 hover:text-burgundy">
              Snooze 4u
            </button>
          </form>
          {dismissable && (
            <>
              <span className="text-[10px] text-ink-200">·</span>
              <form action={dismissSignal} className="flex items-center gap-1">
                <input type="hidden" name="signalKey" value={item.signalKey} />
                <input type="hidden" name="fingerprint" value={item.fingerprint ?? ""} />
                <input
                  name="reason"
                  required
                  aria-label="Reden waarom dit is afgehandeld"
                  placeholder="reden…"
                  className="w-24 rounded border border-ink-200 bg-white px-1.5 py-1 text-[10px] text-ink-700 placeholder-ink-400 focus:border-burgundy focus:outline-none"
                />
                <button type="submit" className="rounded px-2 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.1em] text-ink-400 hover:bg-ink-100 hover:text-emerald-700">
                  Klaar
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ----- pure utils ----- */

function greeting(): string {
  const h = Number(formatDutchTime(new Date()).slice(0, 2));
  if (h < 12) return "Goedemorgen";
  if (h < 18) return "Goedemiddag";
  return "Goedenavond";
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}


function deltaLine(d: ReturnType<typeof weekDelta>): { text: string; tone: "muted" | "emerald" | "red" } {
  if (d.mode === "hidden") return { text: " ", tone: "muted" };
  return { text: d.label, tone: d.mode === "arrow" ? (d.dir === "down" ? "red" : "emerald") : "muted" };
}
