import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { db } from "@/lib/db/client";
import { isImpersonating } from "@/lib/domain/impersonation";
import {
  recordAuditCore,
  recordAuditFromRequest,
  stampFromRequest,
} from "@/lib/audit";
import { withTx } from "@/lib/db/tx";
import {
  chefAvailability,
  chefs,
  clients,
  contactLogs,
  matchIntel,
  placements,
  shifts,
} from "@/lib/db/schema";
import { listVisibleComments, sendOfficeMessage } from "@/lib/domain/comments";
import { listInterestedChefs } from "@/lib/domain/shift-interests";
import { saveMatchIntel } from "@/lib/domain/intel";
import { completePlacement } from "@/lib/domain/hours-admin";
import { resendClientConfirmation } from "@/lib/domain/placement-confirmation";
import { checkPlacement, officeVerdict, type Verdict } from "@/lib/domain/placement-guard";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { getChefCards } from "@/lib/domain/chef-cards";
import { recordChefEvent } from "@/lib/chef-events";
import {
  chefsWithoutLevel,
  type MatchResult,
  proposePlacement,
  rankChefsForShift,
} from "@/lib/domain/matching";
import { cancelShift as cancelWholeShift, type CancelShiftRefusal } from "@/lib/domain/shift-cancel";
import { clientDefaults } from "@/lib/domain/shift-defaults";
import { newsInWords, type ShiftNewsReport } from "@/lib/domain/shift-news";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";
import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { beoordeelTarief, getNormVoor } from "@/lib/domain/rate-card";
import { filledPlaces } from "@/lib/domain/report-definitions";
import {
  estimateMargin,
  estimateTravel,
  type TransportMode,
} from "@/lib/domain/travel";
import {
  getRankScore,
  type CandidateSignals,
} from "@/lib/domain/staffing-intelligence";
import { amsterdamDayKey, formatDutchRange } from "@/lib/dutch-time";
import { formatSegment, formatShiftRole } from "@/lib/labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { answerUrl, shownAnswer, type Answer } from "@/lib/portal-answers";
import { KeptOut } from "@/components/KeptOut";
import { LetOp, OverrideDeployabilityBlock } from "@/components/OverrideDeployabilityBlock";
import { btnSecondaryClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { DetailShell } from "@/components/ui/DetailShell";
import { AnswerNote } from "../../AnswerNote";
import { newsFrom, PAGE_ANSWERS, refusedUrl, withNews, type PageAnswerCode } from "./shift-page-answers";
import { SummaryCard } from "./_components/SummaryCard";
import { NotesForm } from "./_components/NotesForm";
import { ExistingPlacements } from "./_components/ExistingPlacements";
import { MatchSuggestions, type PairIntelBadge } from "./_components/MatchSuggestions";
import { EmptyState } from "./_components/EmptyState";
import { MatchIntelSection, type PairValue } from "./_components/MatchIntelSection";

export const metadata = { title: "Shift" };

const shiftUrl = (id: string, code: PageAnswerCode, news?: ShiftNewsReport) => {
  const url = answerUrl(`/admin/business/shifts/${id}`, PAGE_ANSWERS, code);
  return news ? withNews(url, news) : url;
};

export default async function ShiftDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string; told?: string; missed?: string; chef?: string }>;
}) {
  const session = await requirePermission("shifts", "write");
  const { id } = await params;
  const sp = await searchParams;

  const shift = await db.query.shifts.findFirst({
    where: eq(shifts.id, id),
    with: undefined,
  });
  if (!shift) notFound();
  const cancelled = shift.status === "cancelled";

  const client = await db.query.clients.findFirst({
    where: eq(clients.id, shift.clientId),
  });

  const existingPlacements = await db
    .select({
      placement: placements,
      chef: chefs,
    })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(eq(placements.shiftId, id))
    .orderBy(desc(placements.proposedAt), chefs.fullName, placements.id);

  // Suggested chefs (skip if every place is filled, or nobody is needed any more)
  const s = alias(shifts, "s"); // the name report-definitions expects
  const [places] = await db
    .select({ filled: sql<number>`${filledPlaces}` })
    .from(s)
    .where(eq(s.id, id));
  const confirmedCount = places?.filled ?? 0;
  const looking = !cancelled && confirmedCount < shift.headcount;
  const { matches, keptOut } = looking ? await rankChefsForShift(id, { limit: 10 }) : { matches: [], keptOut: [] };
  const listed = new Set([
    ...matches.map((m) => m.chef.id),
    ...existingPlacements.map((p) => p.chef.id),
  ]);
  const withoutLevel = looking ? (await chefsWithoutLevel()).filter((c) => !listed.has(c.id)) : [];

  // CHEF-OPEN: chefs who raised their hand via "Open diensten" (express-interest).
  const interestedChefs = cancelled ? [] : await listInterestedChefs(id);

  const listedAbove = new Set(
    existingPlacements
      .filter((p) => !["rejected", "cancelled"].includes(p.placement.status))
      .map((p) => p.placement.chefId),
  );
  // Somebody tried to propose this chef. Not among the matches below when away or busy that day.
  const wanted =
    typeof sp.chef === "string" && !cancelled
      ? (
          await db
            .select({ chefId: chefs.id, name: chefs.fullName })
            .from(chefs)
            .where(and(sql`${chefs.id}::text = ${sp.chef}`, isNull(chefs.deletedAt)))
        )[0]
      : undefined;
  const onPage = new Set([
    ...matches.map((m) => m.chef.id),
    ...interestedChefs.map((c) => c.chefId),
    ...listedAbove,
  ]);
  const refused = wanted && !onPage.has(wanted.chefId) ? wanted : null;

  // What stands between these chefs and this shift. Shown before the click, with a field
  // for the reason to go on anyway.
  const askedChefIds = [
    ...interestedChefs.map((c) => c.chefId),
    ...existingPlacements.map((p) => p.placement.chefId),
    ...(refused ? [refused.chefId] : []),
  ];
  // A concept on another shift is no promise yet, so it only shows as "Let op".
  const found = await checkPlacement(db, id, askedChefIds, { alsoCount: ["draft"] });
  const checkOf = (chefId: string) => officeVerdict(found.get(chefId) ?? [], null);

  // PR-1.5 "Vul deze dienst" — enrich candidates with proof signals (current
  // data only: full chef row for rate/contact/completeness + worked-here count
  // for THIS client). Availability is deferred to PR-4, so it reads "onbekend".
  const candidateChefIds = matches.map((m) => m.chef.id);
  const candChefs = candidateChefIds.length
    ? await db.select().from(chefs).where(inArray(chefs.id, candidateChefIds))
    : [];
  const chefById = new Map(candChefs.map((c) => [c.id, c]));
  const workedHereRows = candidateChefIds.length
    ? await db
        .select({ chefId: placements.chefId, n: sql<number>`count(*)::int` })
        .from(placements)
        .innerJoin(shifts, eq(shifts.id, placements.shiftId))
        .where(
          and(
            inArray(placements.chefId, candidateChefIds),
            eq(shifts.clientId, shift.clientId),
            inArray(placements.status, ["confirmed", "completed"]),
          ),
        )
        .groupBy(placements.chefId)
    : [];
  const workedHereById = new Map(workedHereRows.map((r) => [r.chefId, r.n]));

  // PR-4: availability for THIS shift's Amsterdam day (no row = unknown).
  const shiftDayKey = amsterdamDayKey(shift.startsAt);
  const availRows = candidateChefIds.length
    ? await db
        .select({ chefId: chefAvailability.chefId, available: chefAvailability.available })
        .from(chefAvailability)
        .where(
          and(
            inArray(chefAvailability.chefId, candidateChefIds),
            sql`${chefAvailability.date}::date = ${shiftDayKey}::date`,
          ),
        )
    : [];
  const availabilityById = new Map(availRows.map((r) => [r.chefId, r.available]));
  // PR-2B: klant favorite/blocked sets.
  const favoriteSet = new Set(client?.favoriteChefIds ?? []);
  const blockedSet = new Set(client?.blockedChefIds ?? []);

  // PR-INTEL-P6: captured pair-memory + post-shift thumbs for each candidate at
  // THIS klant — surfaced in the rail so the data Maarten/chefs captured drives
  // the choice. Two batched queries (note/wouldRehire + thumb tallies).
  const pairIntelByChef = new Map<string, PairIntelBadge>();
  if (candidateChefIds.length > 0) {
    const [pairRows, thumbRows] = await Promise.all([
      db
        .select({
          chefId: matchIntel.chefId,
          note: matchIntel.note,
          wouldRehire: matchIntel.wouldRehire,
        })
        .from(matchIntel)
        .where(
          and(
            eq(matchIntel.clientId, shift.clientId),
            inArray(matchIntel.chefId, candidateChefIds),
          ),
        ),
      db
        .select({
          chefId: placements.chefId,
          up: sql<number>`coalesce(count(*) filter (where ${placements.chefReturnSignal} = true),0)::int`,
          down: sql<number>`coalesce(count(*) filter (where ${placements.chefReturnSignal} = false),0)::int`,
        })
        .from(placements)
        .innerJoin(shifts, eq(shifts.id, placements.shiftId))
        .where(
          and(
            inArray(placements.chefId, candidateChefIds),
            eq(shifts.clientId, shift.clientId),
          ),
        )
        .groupBy(placements.chefId),
    ]);
    for (const cid of candidateChefIds) {
      pairIntelByChef.set(cid, { note: null, wouldRehire: null, up: 0, down: 0 });
    }
    for (const r of pairRows) {
      const e = pairIntelByChef.get(r.chefId);
      if (e) {
        e.note = r.note;
        e.wouldRehire = r.wouldRehire;
      }
    }
    for (const r of thumbRows) {
      const e = pairIntelByChef.get(r.chefId);
      if (e) {
        e.up = Number(r.up);
        e.down = Number(r.down);
      }
    }
  }

  function candidateSignals(chefId: string, score: number): CandidateSignals {
    const c = chefById.get(chefId);
    const availability = availabilityById.has(chefId)
      ? availabilityById.get(chefId)
        ? "available"
        : "unavailable"
      : "unknown";
    return {
      matchScore: score,
      rateCents: c?.hourlyRateMinCents ?? null,
      workedHereCount: workedHereById.get(chefId) ?? 0,
      availability,
      isFavorite: favoriteSet.has(chefId),
      isBlocked: blockedSet.has(chefId),
      completeness: c
        ? getProfileCompleteness({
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
          })
        : null,
    };
  }

  // PR-3: travel + margin per candidate (shown when both ends are geocoded).
  const shiftCoords =
    shift.latitude != null && shift.longitude != null
      ? { lat: Number(shift.latitude), lng: Number(shift.longitude) }
      : null;
  const shiftHoursDuration =
    (new Date(shift.endsAt).getTime() - new Date(shift.startsAt).getTime()) / 3_600_000;
  function travelFor(chefId: string) {
    const c = chefById.get(chefId);
    if (!shiftCoords || !c?.latitude || !c?.longitude) return null;
    const t = estimateTravel({
      from: { lat: Number(c.latitude), lng: Number(c.longitude) },
      to: shiftCoords,
      mode: (c.transportMode as TransportMode | null) ?? "none",
    });
    const margin = estimateMargin({
      clientRateCents: shift!.clientRateCents,
      chefRateCents: c.hourlyRateMinCents ?? shift!.chefRateCents,
      hours: shiftHoursDuration,
      travelCents: t.costCents,
    });
    return { t, margin };
  }

  // PR-3.1: full signal (incl. distance/margin) + rank. Blocked → bottom.
  function signalsFor(chefId: string, score: number): CandidateSignals {
    const base = candidateSignals(chefId, score);
    const tm = travelFor(chefId);
    return { ...base, distanceKm: tm?.t.km ?? null, marginTone: tm?.margin.tone ?? null };
  }
  // A chef the office does not want at this client any more stays last, however good the match.
  const sentBack = (m: MatchResult) => m.findings.some((f) => f.kind === "office_rule" && f.weight === "reason");
  const rankedMatches = [...matches].sort(
    (a, b) =>
      Number(sentBack(a)) - Number(sentBack(b)) ||
      getRankScore(signalsFor(b.chef.id, b.score)) - getRankScore(signalsFor(a.chef.id, a.score)),
  );
  // PR-5: top candidate's signals — drives the "waarom niet nr 1?" comparison.
  const topSignals = rankedMatches.length
    ? signalsFor(rankedMatches[0].chef.id, rankedMatches[0].score)
    : null;

  const clientId = shift.clientId;
  const onList = { favorite: client?.favoriteChefIds ?? [], blocked: client?.blockedChefIds ?? [] };
  async function toggleClientChef(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    const chefId = String(formData.get("chefId") ?? "");
    const kind = String(formData.get("kind") ?? "") === "blocked" ? "blocked" : "favorite";
    if (!chefId) return;
    // The opposite of what the button showed, so a second click never turns it back.
    const turningOn = !onList[kind].includes(chefId);
    const others = sql`array_remove(${kind === "blocked" ? clients.blockedChefIds : clients.favoriteChefIds}, ${chefId})`;
    const next = turningOn ? sql`array_append(${others}, ${chefId})` : others;
    await db
      .update(clients)
      .set(kind === "blocked" ? { blockedChefIds: next } : { favoriteChefIds: next })
      .where(eq(clients.id, clientId));
    await recordAuditFromRequest({
      userId: session.user.id,
      action: kind === "blocked" ? "clients.block_chef" : "clients.favorite_chef",
      resource: "clients",
      resourceId: clientId,
      after: { chefId, on: turningOn },
    });
    redirect(shiftUrl(id, `chef-${turningOn ? "" : "not-"}${kind === "blocked" ? "blocked" : "favorite"}`));
  }

  async function logContact(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    const chefId = String(formData.get("chefId") ?? "").trim();
    if (!chefId) return;
    const outcome = String(formData.get("outcome") ?? "note_only");
    const note = String(formData.get("note") ?? "").trim() || null;
    await db.insert(contactLogs).values({
      actorUserId: session.user.id,
      targetType: "chef",
      targetId: chefId,
      channel: "phone",
      entityType: "shift",
      entityId: id,
      outcome,
      note,
    });
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "contact_logs.created",
      resource: "contact_logs",
      resourceId: chefId,
      after: { shiftId: id, outcome },
    });
    redirect(shiftUrl(id, "contact-logged"));
  }

  async function propose(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    const chefId = String(formData.get("chefId") ?? "").trim();
    const matchScore = formData.get("matchScore")
      ? Number(formData.get("matchScore"))
      : undefined;
    if (!chefId) throw new Error("chefId missing");

    // P3a compliance override (auth-resolved actor, never form data); absent → block.
    const overrideReason = String(formData.get("overrideReason") ?? "").trim();
    const override = overrideReason ? { overriddenBy: session.user.id, reason: overrideReason } : undefined;

    const res = await proposePlacement(id, chefId, {
      proposedBy: session.user.id,
      matchScore,
      override,
    });

    if (res.status === "blocked") redirect(refusedUrl(id, chefId));
    const { placementId, status } = res;

    // Already-active placement → friendly notice, no second audit/notify.
    if (status === "already_proposed") {
      redirect(shiftUrl(id, "al-voorgesteld"));
    }

    await recordAuditFromRequest({
      userId: session.user.id,
      action: "placements.propose",
      resource: "placements",
      resourceId: placementId,
      after: { shiftId: id, chefId, matchScore, ...(overrideReason ? { reason: overrideReason } : {}) },
    });

    // Keep the shift status aligned (request → open, or → filled if this was a
    // re-propose of an already-confirmed-elsewhere chef count).
    await recomputeShiftStatus(id);

    redirect(shiftUrl(id, "proposed"));
  }

  /* ---- DASH-PANIC: "Chef valt uit" — the 09:40 sick call as one motion ---------
   * Cancels a COMMITTED placement with a captured reason, then lands straight in the
   * dashboard fill drawer so the replacement search starts immediately. Reuses
   * transitionPlacement — the same atomic transition (expectedStatus guard, terminal
   * guard, shift-status recompute in-tx, news to the chef and the client) the AI path uses.
   * The reason feeds two places: the audit trail always, and chef_events ONLY for ziek/no-show —
   * "anders" (klant verzette de dienst, fout van ons) must never dent the chef's reliability
   * score now MATCHING_RELIABILITY is live.
   */
  async function chefValtUit(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    if (await isImpersonating()) redirect(shiftUrl(id, "viewing-as")); // destructive — never during "Bekijk als"
    const placementId = String(formData.get("placementId") ?? "").trim();
    const reason = String(formData.get("reason") ?? "");
    const note = String(formData.get("note") ?? "").trim().slice(0, 300);
    if (!placementId || !["ziek", "no_show", "anders"].includes(reason)) {
      redirect(shiftUrl(id, "uitval"));
    }

    const [pl] = await db
      .select({ chefId: placements.chefId, status: placements.status })
      .from(placements)
      .where(eq(placements.id, placementId))
      .limit(1);
    if (!pl || !["accepted", "confirmed"].includes(pl.status)) {
      redirect(shiftUrl(id, "uitval"));
    }

    const res = await transitionPlacement({
      placementId,
      newStatus: "cancelled",
      actorUserId: session.user.id,
      // Atomic: if the status moved between our read and this update, it's a clean no-op.
      expectedStatus: pl!.status as "accepted" | "confirmed",
      noShow: reason === "no_show",
    });
    if (!res.ok || !res.changed) {
      redirect(shiftUrl(id, "uitval"));
    }

    await recordAuditFromRequest({
      userId: session.user.id,
      action: "placements.chef_valt_uit",
      resource: "placements",
      resourceId: placementId,
      after: { reason, ...(note ? { note } : {}) },
    });
    if (reason !== "anders" && pl!.chefId) {
      await recordChefEvent({
        chefId: pl!.chefId,
        eventType: "shift_cancelled_by_chef",
        entityType: "placement",
        entityId: placementId,
        payload: { reason, recordedBy: "office", ...(note ? { note } : {}) },
      });
    }

    // Somebody does not know it yet: this page says who, with the way to a replacement next to it.
    if (res.news?.notTold.length) redirect(shiftUrl(id, "chef-off", res.news));
    // Straight into the panic toolkit: ranked matches, one-click Stel voor, WhatsApp. The names
    // of who was told go along, so nobody is called twice.
    redirect(res.news ? withNews(findReplacement(id), res.news) : findReplacement(id));
  }

  async function setPlacementStatus(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    const placementId = String(formData.get("placementId") ?? "").trim();
    const newStatus = String(formData.get("newStatus") ?? "");
    if (newStatus !== "accepted" && newStatus !== "rejected" && newStatus !== "confirmed") return;
    const reason = String(formData.get("overrideReason") ?? "").trim();

    const res = await transitionPlacement({
      placementId,
      newStatus,
      actorUserId: session.user.id,
      expectedStatus: newStatus === "confirmed" ? "accepted" : "proposed",
      override: reason ? { overriddenBy: session.user.id, reason } : undefined,
    });
    if (!res.ok) redirect(shiftUrl(id, "geblokkeerd"));
    redirect(shiftUrl(id, res.changed ? newStatus : "placement-terminal", res.news));
  }

  async function resendConfirmation(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    const res = await resendClientConfirmation(String(formData.get("placementId") ?? "").trim(), session.user.id);
    if (!res.ok) redirect(shiftUrl(id, "confirmation-refused"));
    redirect(shiftUrl(id, res.mailed ? "confirmation-sent" : "confirmation-not-mailed"));
  }

  // Hours-ops: force-complete a CONFIRMED placement on demand (instead of
  // waiting for the complete-placements cron). Mints the draft shift_hours row
  // and jumps straight to it so the admin can keep the loop moving.
  async function completePlacementAction(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    const placementId = String(formData.get("placementId") ?? "").trim();
    if (!placementId) return;

    const result = await completePlacement({
      placementId,
      actorUserId: session.user.id,
    });

    if (!result.ok) {
      redirect(shiftUrl(id, result.reason));
    }
    // The placement is now completed — let the shift follow (→ completed once it
    // has ended and every non-cancelled placement is done).
    await recomputeShiftStatus(id);
    if (result.hoursId) {
      redirect(`/admin/business/hours/${result.hoursId}`);
    }
    redirect(shiftUrl(id, "completed"));
  }

  // Destructive, so never during "Bekijk als".
  async function cancelShift(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    if (await isImpersonating()) redirect(shiftUrl(id, "viewing-as"));
    const sid = String(formData.get("shiftId") ?? "").trim();
    if (sid !== id) return;
    const res = await cancelWholeShift({
      shiftId: id,
      reason: String(formData.get("reason") ?? ""),
      actorUserId: session.user.id,
    });
    if (!res.ok) redirect(shiftUrl(id, NOT_CANCELLED[res.error]));
    redirect(shiftUrl(id, "cancelled", res.news));
  }

  // PR-KLANT-3: admin replies to / posts placement comments.
  async function replyComment(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    const placementId = String(formData.get("placementId") ?? "");
    const body = String(formData.get("body") ?? "");
    const visibility =
      String(formData.get("visibility") ?? "client_visible") === "internal"
        ? "internal"
        : String(formData.get("visibility")) === "chef_visible"
          ? "chef_visible"
          : "client_visible";
    if (!placementId) redirect(shiftUrl(id, "comment-failed"));
    const res = await sendOfficeMessage({ placementId, authorUserId: session.user.id, visibility, body });
    if (res.ok) redirect(shiftUrl(id, "comment-placed", res.news));
    redirect(shiftUrl(id, NOT_PLACED[res.error]));
  }

  // Admin sees ALL comments (every visibility) per placement.
  // ChefCard hover data for every placed chef on this shift (3 batched queries).
  const placementCards = await getChefCards(existingPlacements.map((x) => x.placement.chefId));
  const commentsByPlacement = new Map(
    await Promise.all(
      existingPlacements.map(
        async ({ placement }) =>
          [
            placement.id,
            await listVisibleComments(placement.id, { kind: "admin" }),
          ] as const,
      ),
    ),
  );

  // PR-INTEL-P5: pair-intel for the chefs who actually have a relationship here
  // (proposed-only chefs share no history yet). Scoped to THIS klant; deduped.
  const pairChefList = (() => {
    const seen = new Set<string>();
    return existingPlacements
      .filter((p) =>
        ["accepted", "confirmed", "completed"].includes(p.placement.status),
      )
      .filter((p) => (seen.has(p.chef.id) ? false : (seen.add(p.chef.id), true)))
      .map((p) => ({ chefId: p.chef.id, chefName: p.chef.fullName }));
  })();
  const pairByChef = new Map<string, PairValue>();
  if (client && pairChefList.length > 0) {
    const rows = await db
      .select({
        chefId: matchIntel.chefId,
        note: matchIntel.note,
        wouldRehire: matchIntel.wouldRehire,
      })
      .from(matchIntel)
      .where(
        and(
          eq(matchIntel.clientId, client.id),
          inArray(
            matchIntel.chefId,
            pairChefList.map((p) => p.chefId),
          ),
        ),
      );
    for (const r of rows) {
      pairByChef.set(r.chefId, { note: r.note, wouldRehire: r.wouldRehire });
    }
  }

  // PR-INTEL-P5: Maarten upserts the chef×klant pair-memory. Partial upsert —
  // never wipes the AI's why-fields. Internal-only; feeds match.intel.
  async function saveMatchIntelAction(formData: FormData) {
    "use server";
    const session = await requirePermission("shifts", "write");
    const chefId = String(formData.get("chefId") ?? "").trim();
    const clientId = String(formData.get("clientId") ?? "").trim();
    if (!chefId || !clientId) return;
    const note = String(formData.get("note") ?? "").trim();
    const rehireRaw = String(formData.get("wouldRehire") ?? "unknown");
    const wouldRehire =
      rehireRaw === "yes" ? true : rehireRaw === "no" ? false : null;
    await saveMatchIntel({
      chefId,
      clientId,
      updatedBy: session.user.id,
      note: note.length > 0 ? note : null,
      wouldRehire,
    });
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "match_intel.upsert",
      resource: "match_intel",
      resourceId: `${chefId}:${clientId}`,
      after: { hasNote: note.length > 0, wouldRehire },
    });
    redirect(shiftUrl(id, "intel-saved"));
  }

  async function updateShiftNotes(formData: FormData) {
    "use server";
    const s = await requirePermission("shifts", "write");
    const sid = String(formData.get("shiftId") ?? "").trim();
    if (!sid) return;
    const notes = String(formData.get("notes") ?? "").trim() || null;
    const chefVisibleNotes =
      String(formData.get("chefVisibleNotes") ?? "").trim() || null;
    const clientVisibleNotes =
      String(formData.get("clientVisibleNotes") ?? "").trim() || null;
    const auditBase = await stampFromRequest({
      userId: s.user.id,
      action: "shifts.update_notes",
      resource: "shifts",
      resourceId: sid,
      after: {
        hasChefNote: Boolean(chefVisibleNotes),
        hasClientNote: Boolean(clientVisibleNotes),
      },
    });
    await withTx(async (tx) => {
      await tx
        .update(shifts)
        .set({ notes, chefVisibleNotes, clientVisibleNotes, updatedAt: new Date() })
        .where(eq(shifts.id, sid));
      await recordAuditCore(auditBase, tx);
    });
    redirect(shiftUrl(id, "notes-saved"));
  }

  const news = newsFrom(sp, [
    ...existingPlacements.map((p) => ({ kind: "chef" as const, id: p.placement.id, name: p.chef.fullName })),
    { kind: "client" as const, id: shift.clientId, name: client?.companyName ?? "de klant" },
    { kind: "all" as const, id, name: "iedereen op deze dienst" },
  ]);
  let answer: Answer | null = shownAnswer(
    PAGE_ANSWERS,
    // Cancelled while the page was open: that is what stood in the way.
    cancelled && sp.err === "geblokkeerd" ? { err: "already-cancelled" } : sp,
  );
  // It worked, and there is still somebody to call.
  if (answer?.tone === "done" && news.notTold.length > 0) answer = { ...answer, tone: "attention" };

  const over = cancelled || shift.status === "completed";
  // The norm of the office for this role, next to what was filled in here. Only a remark.
  const { opmerking: rateRemark } = beoordeelTarief(
    { klantCents: shift.clientRateCents, chefCents: shift.chefRateCents },
    over ? null : await getNormVoor(shift.roleNeeded),
  );
  // What we know about a chef who, says the client, was not there. Nothing to see before the start.
  const wasThere =
    shift.startsAt <= new Date() &&
    existingPlacements.some((p) => ["accepted", "confirmed", "completed", "no_show"].includes(p.placement.status)) &&
    (await hasPermission(session, "cockpit", "read"));

  return (
    <DetailShell
      className="mx-auto max-w-5xl"
      backHref="/admin/business/shifts"
      backLabel="Shifts"
      eyebrow="Shift"
      title={
        <>
          {formatShiftRole(shift.roleNeeded)}
          {shift.segment && (
            <span className="ml-2 text-ink-500">· {formatSegment(shift.segment)}</span>
          )}
        </>
      }
      actions={
        <>
          <StatusBadge status={shift.status} />
          {wasThere && (
            <Link href={`/admin/business/shifts/${id}/dispute`} className={btnSecondaryClass}>
              Was de chef er?
            </Link>
          )}
          {!over && (
            <Link href={`/admin/business/shifts/${id}/bewerken`} className={btnSecondaryClass}>
              Bewerken
            </Link>
          )}
        </>
      }
    >
      <p className="mt-2 text-sm text-ink-700">
        <Link
          href={`/admin/business/clients/${shift.clientId}`}
          className="text-burgundy underline-offset-4 hover:underline"
        >
          {client?.companyName ?? "(klant verwijderd)"}
        </Link>
        {" · "}
        {formatDateRange(shift.startsAt, shift.endsAt)}
        {shift.city && ` · ${shift.city}`}
      </p>

      <AnswerNote
        answer={answer}
        more={
          <>
            {newsInWords(news)}{" "}
            {sp.ok === "chef-off" && (
              <Link href={findReplacement(id)} className="font-medium underline underline-offset-2">
                Zoek vervanging
              </Link>
            )}
          </>
        }
      />

      {refused && (
        <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">De chef die je wilt voorstellen</h2>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <ProposeChef chef={refused} check={checkOf(refused.chefId)} propose={propose} />
          </div>
        </section>
      )}

      {/* Summary card */}
      <SummaryCard
        shift={shift}
        confirmedCount={confirmedCount}
        usual={await clientDefaults(shift.clientId)}
        rateRemark={rateRemark && rateRemark.charAt(0).toUpperCase() + rateRemark.slice(1)}
      />

      {/* PR-CHEF-2b — three note channels with explicit visibility. */}
      <NotesForm updateShiftNotes={updateShiftNotes} shift={shift} />

      {/* Existing placements */}
      {existingPlacements.length > 0 && (
        <ExistingPlacements
          shift={shift}
          existingPlacements={existingPlacements}
          commentsByPlacement={commentsByPlacement}
          setPlacementStatus={setPlacementStatus}
          propose={propose}
          checkOf={checkOf}
          chefValtUit={chefValtUit}
          resendConfirmation={resendConfirmation}
          cards={placementCards}
          replyComment={replyComment}
          completePlacementAction={completePlacementAction}
        />
      )}

      {/* CHEF-OPEN: chefs who raised their hand via "Open diensten" (shown
          independently of the algorithmic suggestions). */}
      {interestedChefs.length > 0 ? (
        <section className="mt-6 rounded-lg border border-emerald-300 bg-emerald-50/40 p-5">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Chefs met interesse ({interestedChefs.length})
          </h2>
          <p className="mt-1 text-sm text-ink-700">
            Deze chefs meldden zich aan via &quot;Open diensten&quot;. Stel er één voor om te bevestigen.
          </p>
          <ul className="mt-3 space-y-2">
            {interestedChefs.map((c) => (
              <li
                key={c.chefId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-200 bg-white p-3"
              >
                <ProposeChef
                  chef={c}
                  check={listedAbove.has(c.chefId) ? null : checkOf(c.chefId)}
                  propose={propose}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Match suggestions */}
      {matches.length > 0 && (
        <MatchSuggestions
          matches={matches}
          rankedMatches={rankedMatches}
          chefById={chefById}
          signalsFor={signalsFor}
          travelFor={travelFor}
          topSignals={topSignals}
          shift={shift}
          propose={propose}
          logContact={logContact}
          toggleClientChef={toggleClientChef}
          pairIntelByChef={pairIntelByChef}
        />
      )}
      <KeptOut names={keptOut.map((c) => c.fullName)} />

      {!cancelled && matches.length === 0 && existingPlacements.length === 0 && <EmptyState />}

      {withoutLevel.length > 0 ? (
        <p className="mt-4 rounded border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          {withoutLevel.length === 1
            ? "1 chef staat niet in de matches, omdat het vakniveau nog niet is ingevuld: "
            : `${withoutLevel.length} chefs staan niet in de matches, omdat hun vakniveau nog niet is ingevuld: `}
          {withoutLevel.slice(0, 10).map((c, i) => (
            <span key={c.id}>
              {i > 0 ? ", " : ""}
              <Link href={`/admin/business/chefs/${c.id}`} className="underline underline-offset-2">
                {c.fullName}
              </Link>
            </span>
          ))}
          {withoutLevel.length > 10 ? ` en nog ${withoutLevel.length - 10}` : ""}. Vul het in op hun
          profiel, dan doen ze mee.
        </p>
      ) : null}

      {/* PR-INTEL-P5 — pair-intel for placed chefs at this klant (DICTATE) */}
      {client && (
        <MatchIntelSection
          clientId={client.id}
          clientName={client.companyName}
          placedChefs={pairChefList}
          pairByChef={pairByChef}
          saveAction={saveMatchIntelAction}
        />
      )}

      {/* P3 — cancel the whole dienst. Hidden once cancelled/completed. */}
      {!over && <CancelShiftSection cancelShift={cancelShift} shiftId={shift.id} />}
    </DetailShell>
  );
}

/** One chef by name, with the button or what stands in the way. `check` is null when the chef is on the shift already. */
function ProposeChef({
  chef,
  check,
  propose,
}: {
  chef: { chefId: string; name: string };
  check: Verdict | null;
  propose: (formData: FormData) => Promise<void>;
}) {
  return (
    <>
      <Link
        href={`/admin/business/chefs/${chef.chefId}`}
        className="text-sm font-medium text-ink-900 hover:text-burgundy"
      >
        {chef.name}
      </Link>
      {!check ? (
        <p className="text-xs text-ink-500">Staat hierboven al bij deze dienst.</p>
      ) : check.blockers.length > 0 ? (
        <OverrideDeployabilityBlock
          step="Voorstellen"
          action={propose}
          hidden={{ chefId: chef.chefId }}
          blockers={check.blockers}
          final={check.final}
        />
      ) : (
        <form action={propose}>
          <input type="hidden" name="chefId" value={chef.chefId} />
          <SubmitButton className="rounded-full bg-burgundy px-4 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy/90">
            Voorstel
          </SubmitButton>
        </form>
      )}
      {check && <LetOp warnings={check.warnings} />}
    </>
  );
}

const findReplacement = (shiftId: string) => `/admin/business?drawer=open-shift&shiftId=${shiftId}`;

const NOT_CANCELLED = {
  "not-found": "already-cancelled",
  "already-cancelled": "already-cancelled",
  completed: "cancel-completed",
  "has-hours": "cancel-has-hours",
} as const satisfies Record<CancelShiftRefusal, PageAnswerCode>;

const NOT_PLACED = {
  empty: "comment-empty",
  "too-long": "comment-long",
  repeated: "comment-twice",
  "insert-failed": "comment-failed",
} as const satisfies Record<string, PageAnswerCode>;

function CancelShiftSection({
  cancelShift,
  shiftId,
}: {
  cancelShift: (formData: FormData) => Promise<void>;
  shiftId: string;
}) {
  return (
    <section className="mt-12 rounded-lg border border-red-200 bg-red-50/50 p-6">
      <h2 className="font-serif text-lg text-red-800">Dienst annuleren</h2>
      <p className="mt-1 text-sm text-ink-700">
        Zet de dienst op <strong>geannuleerd</strong> en trekt alle voorgestelde,
        geaccepteerde en bevestigde plaatsingen in. Elke chef die gevraagd was of
        ja had gezegd, krijgt bericht. Daarna lees je hier wie het nog niet weet.
        Dit kan niet ongedaan gemaakt worden.
      </p>
      <form action={cancelShift} className="mt-4 flex flex-wrap items-end gap-3">
        <input type="hidden" name="shiftId" value={shiftId} />
        <label className="block flex-1 min-w-[220px]">
          <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-red-700">
            Reden (chefs die ja zeiden lezen dit; de klant niet)
          </span>
          <input
            type="text"
            name="reason"
            maxLength={500}
            placeholder="bijv. klant heeft het event afgezegd"
            className="w-full rounded border border-ink-200 bg-white px-3 py-2 text-sm text-ink-900 focus:border-red-400 focus:outline-none focus:ring-1 focus:ring-red-400"
          />
        </label>
        <SubmitButton className="rounded-full bg-red-600 px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-red-700">
          Dienst annuleren
        </SubmitButton>
      </form>
    </section>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "open"
      ? "bg-amber-100 text-amber-700"
      : status === "filled"
        ? "bg-emerald-100 text-emerald-700"
        : status === "completed"
          ? "bg-blue-100 text-blue-700"
          : status === "cancelled"
            ? "bg-red-100 text-red-700"
            : "bg-bg-gray text-ink-500";
  return (
    <span
      className={`rounded-full px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-wider ${tone}`}
    >
      {SHIFT_STATUS[status] ?? "Onbekend"}
    </span>
  );
}

const SHIFT_STATUS: Record<string, string> = {
  request: "Aanvraag",
  open: "Open",
  filled: "Bemand",
  completed: "Afgerond",
  cancelled: "Geannuleerd",
};

/** "zaterdag 12 juni, 17:00–01:00" */
function formatDateRange(start: Date, end: Date): string {
  return formatDutchRange(start, end, { weekday: "long", day: "numeric", month: "long" }).replace(" · ", ", ");
}
