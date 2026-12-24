/**
 * Shift interests (CHEF-OPEN) — "rooster: vraag een dienst aan".
 *
 * A chef browses OPEN shifts and raises their hand; the planner still curates
 * the actual placement (express-interest, NOT self-assign). Dark behind
 * CHEF_OPEN_SHIFTS_ENABLED. Open-headcount uses a GROUPED query + Map (never a
 * projection subquery — neon-http renders those uncorrelated).
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { withTx } from "@/lib/db/tx";
import {
  chefs,
  clients,
  placements,
  shiftInterests,
  shifts,
} from "@/lib/db/schema";
import { assertChefDeployable } from "@/lib/domain/chef-deployability-gate";
import { type LatLng } from "@/lib/domain/geo";
import { scoreChefForShift } from "@/lib/domain/matching";
import { recordAgreement, sendClientConfirmation } from "@/lib/domain/placement-confirmation";
import {
  checkPlacement,
  checkPlacements,
  lockForPlacement,
  programPassesOver,
  standsInTheWay,
  type FindingKind,
} from "@/lib/domain/placement-guard";
import { shortWhen } from "@/lib/domain/shift-news";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";
import { estimateTravel, type TransportMode } from "@/lib/domain/travel";
import { env } from "@/lib/env";
import { notifyUser } from "@/lib/integrations";
import { formatShiftRole } from "@/lib/labels";
import { tellOffice } from "@/lib/notifications";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc } from "@/lib/dutch-time";

/** Parse a numeric lat/lng pair (Drizzle returns numerics as strings). */
function toLatLng(lat: string | null, lng: string | null): LatLng | null {
  if (lat == null || lng == null) return null;
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { lat: a, lng: b };
}

/** Takes up a place on the shift. An offer past its deadline does not: nobody can accept it. */
const holdsPlace = () =>
  and(
    inArray(placements.status, ["draft", "proposed", "accepted", "confirmed", "completed"]),
    or(ne(placements.status, "proposed"), isNull(placements.expiresAt), gt(placements.expiresAt, new Date())),
  );

export function chefOpenShiftsEnabled(): boolean {
  return env.CHEF_OPEN_SHIFTS_ENABLED === "true";
}

async function liveCounts(shiftIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (shiftIds.length === 0) return map;
  const rows = await db
    .select({ shiftId: placements.shiftId, n: sql<number>`count(*)::int` })
    .from(placements)
    .where(and(inArray(placements.shiftId, shiftIds), holdsPlace()))
    .groupBy(placements.shiftId);
  for (const r of rows) map.set(r.shiftId, Number(r.n));
  return map;
}

export type OpenShift = {
  shiftId: string;
  clientName: string;
  role: string;
  startsAt: Date;
  endsAt: Date;
  city: string | null;
  rateCents: number | null;
  interested: boolean;
  /* ----- CHEF-PR1: chef-facing match signals (best-effort; null = unknown) -- */
  /** 0-100 fit for THIS chef (matching.ts scorer). null if chef profile thin. */
  fitScore: number | null;
  /** Klant-safe positive reasons — "Waarom krijg ik deze shift?". */
  reasons: string[];
  /** One-way road-distance estimate in km (chef ↔ shift). null if no geo. */
  distanceKm: number | null;
  /** Hours until the shift starts — drives the urgency label. */
  hoursUntilStart: number;
  /** Gross indicatie in cents for the whole shift (hours × chef rate). */
  grossCents: number | null;
  /** Shift length in hours (rounded to 0.5) — pairs with the gross for clarity. */
  durationHours: number;
  /** Perks from the shift (real flags; null = unknown). */
  mealIncluded: boolean | null;
  parkingAvailable: boolean | null;
  startFlexible: boolean | null;
  /** CHEF-PR2: spoeddienst — claimable first-qualified-wins (when flag on). */
  isEmergency: boolean;
};

/**
 * Open shifts a chef can raise their hand on: future, not cancelled/completed,
 * with open headcount, the chef not already placed, and nothing of `checkPlacement`
 * in the way. Only shifts closed by the chef's own papers stay in: the page has to be
 * able to say that those are what is missing.
 *
 * CHEF-PR1: each card now carries chef-facing signals — fit% + klant-safe
 * reasons (matching.ts scorer), a road-distance estimate (travel.ts), urgency
 * (hours-until-start), and a gross money indicatie. All best-effort: a thin
 * chef profile or missing geo simply yields null fields, never an error.
 */
export async function listOpenShiftsForChef(chefId: string, daysAhead = 28): Promise<OpenShift[]> {
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, chefId) });
  if (!chef) return [];
  const chefLatLng = toLatLng(chef.latitude, chef.longitude);
  const chefMode = (chef.transportMode ?? null) as TransportMode | null;

  const now = new Date();
  const horizon = amsterdamMidnightUtc(addDaysToKey(amsterdamDayKey(now), daysAhead));
  const rows = await db
    .select({
      id: shifts.id,
      clientName: clients.companyName,
      role: shifts.roleNeeded,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      city: shifts.city,
      rateCents: shifts.chefRateCents,
      headcount: shifts.headcount,
      // CHEF-PR1: scoring + reasons inputs
      segment: shifts.segment,
      minExperience: shifts.minExperience,
      languageRequired: shifts.languageRequired,
      latitude: shifts.latitude,
      longitude: shifts.longitude,
      clientType: clients.clientType,
      clientTags: clients.clientTags,
      // CHEF-PR1: rate-clarity perks (real shift flags)
      mealIncluded: shifts.mealIncluded,
      parkingAvailable: shifts.parkingAvailable,
      startFlexible: shifts.startFlexible,
      // CHEF-PR2: spoeddienst flag
      isEmergency: shifts.isEmergency,
    })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        gt(shifts.startsAt, now),
        lt(shifts.startsAt, horizon),
        sql`${shifts.status} not in ('cancelled','completed')`,
        // Klant-blacklist: don't even SHOW the shift to a chef this klant blocked —
        // the claim path re-checks (race safety), but rendering it with an
        // "Accepteer nu"-knop would be a promise the claim then breaks.
        sql`not (${chefId} = any(coalesce(${clients.blockedChefIds}, '{}')))`,
      ),
    )
    .orderBy(asc(shifts.startsAt));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const [live, placed, checked, interests] = await Promise.all([
    liveCounts(ids),
    db
      .select({ shiftId: placements.shiftId })
      .from(placements)
      .where(and(eq(placements.chefId, chefId), inArray(placements.shiftId, ids))),
    checkPlacements(db, ids, [chefId]),
    db
      .select({ shiftId: shiftInterests.shiftId })
      .from(shiftInterests)
      .where(
        and(
          eq(shiftInterests.chefId, chefId),
          inArray(shiftInterests.shiftId, ids),
          isNull(shiftInterests.withdrawnAt),
        ),
      ),
  ]);
  const placedSet = new Set(placed.map((p) => p.shiftId));
  const isClosed = (shiftId: string) =>
    (checked.get(shiftId)?.get(chefId) ?? []).some((f) => standsInTheWay(f) && f.kind !== "papers");
  const interestSet = new Set(interests.map((i) => i.shiftId));

  const out: OpenShift[] = [];
  for (const r of rows) {
    if (placedSet.has(r.id)) continue;
    if (r.headcount - (live.get(r.id) ?? 0) <= 0) continue;
    if (isClosed(r.id)) continue;

    // Fit + klant-safe reasons (same scorer/weights the planner sees).
    const { score, reasons } = scoreChefForShift(chef, {
      roleNeeded: r.role,
      segment: r.segment,
      city: r.city,
      minExperience: r.minExperience,
      languageRequired: r.languageRequired,
      clientType: r.clientType,
      clientTags: r.clientTags,
      latitude: r.latitude,
      longitude: r.longitude,
    });

    // Road-distance estimate (best-effort — needs both endpoints geocoded).
    const shiftLatLng = toLatLng(r.latitude, r.longitude);
    const distanceKm =
      chefLatLng && shiftLatLng
        ? estimateTravel({ from: chefLatLng, to: shiftLatLng, mode: chefMode }).km
        : null;

    // Gross money indicatie for the whole shift (hours × chef rate).
    const hours = (r.endsAt.getTime() - r.startsAt.getTime()) / 3_600_000;
    const grossCents =
      r.rateCents != null && hours > 0 ? Math.round(r.rateCents * hours) : null;

    out.push({
      shiftId: r.id,
      clientName: r.clientName,
      role: r.role,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      city: r.city,
      rateCents: r.rateCents,
      interested: interestSet.has(r.id),
      fitScore: score > 0 ? score : null,
      reasons,
      distanceKm,
      hoursUntilStart: (r.startsAt.getTime() - now.getTime()) / 3_600_000,
      grossCents,
      durationHours: Math.max(0, Math.round(hours * 2) / 2),
      mealIncluded: r.mealIncluded,
      parkingAvailable: r.parkingAvailable,
      startFlexible: r.startFlexible,
      isEmergency: r.isEmergency,
    });
  }
  return out;
}

/** Why a chef cannot have a shift. Each has a text for the chef under `shifts.claim` in the dictionaries. */
type Refusal = {
  ok: false;
  reason:
    | "disabled"
    | "not_found"
    | "not_emergency"
    | "closed"
    | "opted_out"
    | "blocked"
    | "klant_blocked"
    | "inactive"
    | "level"
    | "documents"
    | "conflict"
    | "working_time"
    | "already"
    | "full";
};

/**
 * The labels of the findings are for the office: they can name another client, or say what was agreed
 * about this chef.
 */
const FOR_THE_CHEF: Record<FindingKind, Refusal["reason"]> = {
  overlap: "conflict",
  full: "full",
  away: "blocked",
  level: "level",
  papers: "documents",
  client_blocked: "klant_blocked",
  office_rule: "klant_blocked",
  rest: "working_time",
  weekly_rest: "working_time",
  long_day: "working_time",
  long_week: "working_time",
};
const refuse = (kind: FindingKind): Refusal => ({ ok: false, reason: FOR_THE_CHEF[kind] });

const isOver = (shift: { status: string; startsAt: Date }) =>
  ["cancelled", "completed"].includes(shift.status) || shift.startsAt <= new Date();

/** What would only be a warning for the office does not stop a chef who asks: the office reads it. */
export async function expressInterest(args: { chefId: string; shiftId: string }): Promise<{ ok: true } | Refusal> {
  const { chefId, shiftId } = args;
  const shift = await db.query.shifts.findFirst({ where: eq(shifts.id, shiftId) });
  if (!shift) return { ok: false, reason: "not_found" };
  if (isOver(shift)) return { ok: false, reason: "closed" };
  const findings = (await checkPlacement(db, shiftId, [chefId])).get(chefId) ?? [];
  const block = findings.find(standsInTheWay);
  if (block) return refuse(block.kind);
  const [raised] = await db
    .insert(shiftInterests)
    .values({ chefId, shiftId })
    .onConflictDoUpdate({
      target: [shiftInterests.shiftId, shiftInterests.chefId],
      set: { withdrawnAt: null },
      setWhere: isNotNull(shiftInterests.withdrawnAt),
    })
    .returning({ id: shiftInterests.id });
  // A second click: the hand was up already, and the office knows.
  if (!raised) return { ok: true };
  await tellOfficeOfInterest(chefId, shiftId, findings.map((f) => f.label)).catch((e) =>
    console.error("[shift-interest] office not told:", e),
  );
  return { ok: true };
}

export async function withdrawInterest(args: { chefId: string; shiftId: string }): Promise<void> {
  await db
    .update(shiftInterests)
    .set({ withdrawnAt: new Date() })
    .where(and(eq(shiftInterests.chefId, args.chefId), eq(shiftInterests.shiftId, args.shiftId)));
}

/**
 * CHEF-PR1: "interesse, maar ik heb een vraag" — a chef asks the office about an
 * open shift instead of silently raising/declining their hand. Schema-light:
 * just an office notification (no new tables). The chef's free text is DATA only
 * — rendered in the notification body, never fed to any prompt; capped at 500.
 */
export async function askAboutOpenShift(args: {
  chefId: string;
  shiftId: string;
  question: string;
}): Promise<void> {
  const q = args.question.trim().slice(0, 500);
  if (!q) return;
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, args.chefId) });
  const shift = await shiftInWords(args.shiftId);
  if (!chef || !shift) return;
  await tellOffice("shift_alert", {
    type: "shift_question",
    title: `${chef.fullName} heeft een vraag over een dienst`,
    body: `${shift}: "${q}"`,
    actionUrl: `/admin/business/shifts/${args.shiftId}`,
    entityType: "shifts",
    entityId: args.shiftId,
  });
}

/* ============================================================================
 * CHEF-PR2 — emergency first-qualified-wins claim.
 * Normal open shifts stay interest-only (express/withdraw above). A shift flagged
 * is_emergency, with EMERGENCY_CLAIM_ENABLED on, can be claimed instantly by the
 * first qualified chef → a CONFIRMED placement. The claim is race-safe: it checks and
 * writes under the lock of placement-guard.ts. The owner is never bypassed on
 * normal shifts and can always override (cancel) after the fact.
 * ========================================================================== */

export function emergencyClaimEnabled(): boolean {
  return env.EMERGENCY_CLAIM_ENABLED === "true";
}

export type ClaimResult = { ok: true; placementId: string } | Refusal;

export async function claimEmergencyShift(args: {
  chefId: string;
  shiftId: string;
}): Promise<ClaimResult> {
  if (!emergencyClaimEnabled()) return { ok: false, reason: "disabled" };

  const shift = await db.query.shifts.findFirst({ where: eq(shifts.id, args.shiftId) });
  if (!shift) return { ok: false, reason: "not_found" };
  if (!shift.isEmergency) return { ok: false, reason: "not_emergency" };
  if (isOver(shift)) return { ok: false, reason: "closed" };

  // CHEF-PR5: honour the chef's own emergency opt-in. The UI already hides
  // "Accepteer nu" for opted-out chefs; this guards a direct POST too (defence
  // in depth — never act against a stated preference).
  const me = await db.query.chefs.findFirst({ where: eq(chefs.id, args.chefId) });
  if (!me?.availableForEmergency) return { ok: false, reason: "opted_out" };

  // Nobody of the office looks at this chef before the client does. So the block list of the
  // client, the level and the papers count here whatever the gates of the office are set to.
  const client = await db.query.clients.findFirst({ where: eq(clients.id, shift.clientId) });
  if (client?.blockedChefIds?.includes(args.chefId)) return { ok: false, reason: "klant_blocked" };
  if (me.status !== "active" || me.deletedAt) return { ok: false, reason: "inactive" };
  if (!(await assertChefDeployable(args.chefId)).deployable) return { ok: false, reason: "documents" };

  const now = new Date();
  const audit = await stampFromRequest({
    userId: me.userId,
    action: "placements.emergency_claimed",
    resource: "placements",
    after: { shiftId: args.shiftId, chefId: args.chefId },
  });
  // First qualified chef wins: everything below runs for one chef at a time per shift.
  const result = await withTx(async (tx): Promise<Refusal | { placementId: string; full: boolean; ratherNot: string[] }> => {
    await lockForPlacement(tx, args);
    const [current] = await tx
      .select({ status: shifts.status, headcount: shifts.headcount })
      .from(shifts)
      .where(eq(shifts.id, args.shiftId));
    if (!current || ["cancelled", "completed"].includes(current.status)) {
      return { ok: false, reason: "closed" };
    }
    if (current.status === "filled") return { ok: false, reason: "full" };
    const onShift = await tx
      .select({ chefId: placements.chefId, status: placements.status })
      .from(placements)
      .where(and(eq(placements.shiftId, args.shiftId), holdsPlace()));
    // A draft is the office's own plan: the chef does not know about it.
    if (onShift.some((p) => p.chefId === args.chefId && p.status !== "draft")) {
      return { ok: false, reason: "already" };
    }
    const findings = (await checkPlacement(tx, args.shiftId, [args.chefId])).get(args.chefId) ?? [];
    const block = findings.find((f) => f.kind === "level" || programPassesOver(f));
    if (block) return refuse(block.kind);
    // Open offers hold their place too: the office is waiting for those answers.
    const taken = onShift.filter((p) => p.chefId !== args.chefId).length;
    if (taken >= current.headcount) return { ok: false, reason: "full" };

    const [claimed] = await tx
      .insert(placements)
      .values({
        shiftId: args.shiftId,
        chefId: args.chefId,
        status: "confirmed",
        proposedAt: now,
        respondedAt: now,
        confirmedAt: now,
      })
      .onConflictDoUpdate({
        target: [placements.chefId, placements.shiftId],
        set: {
          status: "confirmed",
          respondedAt: now,
          confirmedAt: now,
          cancelledAt: null,
          completedAt: null,
          // What changed in an earlier offer is no news about this one.
          changedFrom: null,
          updatedAt: now,
        },
      })
      .returning({ id: placements.id });
    const agreed = await recordAgreement(tx, claimed!.id);
    await recordAuditCore({ ...audit, resourceId: claimed!.id, after: { ...(audit.after as object), ...agreed } }, tx);
    await recomputeShiftStatus(args.shiftId, tx);
    const ratherNot = findings.filter((f) => f.kind === "office_rule").map((f) => f.label);
    return { placementId: claimed!.id, full: taken + 1 >= current.headcount, ratherNot };
  });
  if ("reason" in result) return result;
  const { placementId } = result;

  // Losing-chef message: tell everyone who raised their hand that it's gone.
  if (result.full) await notifyShiftFilledToInterested(args.shiftId, args.chefId).catch(() => {});

  await notifyEmergencyClaim(args.chefId, args.shiftId, placementId, result.ratherNot).catch((e) =>
    console.error("[emergency-claim] notify failed:", e),
  );
  await sendClientConfirmation(placementId).catch((e) =>
    console.error("[emergency-claim] confirmation to the client failed:", e),
  );

  return { ok: true, placementId };
}

/** Losing-chef message: notify everyone with active interest (minus the winner)
 *  that the shift is filled, so nobody keeps waiting on a gone dienst. */
async function notifyShiftFilledToInterested(shiftId: string, winnerChefId: string): Promise<void> {
  const shift = await shiftInWords(shiftId);
  if (!shift) return;
  const losers = await db
    .select({ userId: chefs.userId })
    .from(shiftInterests)
    .innerJoin(chefs, eq(chefs.id, shiftInterests.chefId))
    .where(
      and(
        eq(shiftInterests.shiftId, shiftId),
        isNull(shiftInterests.withdrawnAt),
        ne(shiftInterests.chefId, winnerChefId),
      ),
    );
  for (const l of losers) {
    if (!l.userId) continue;
    await notifyUser({
      userId: l.userId,
      type: "shift_filled",
      title: "Dienst is vervuld",
      body: `${shift}: door een andere chef opgepakt.`,
      actionUrl: "/chef/open",
      entityType: "shifts",
      entityId: shiftId,
    }).catch(() => {});
  }
}

/**
 * Office alert + chef confirmation for a claimed emergency shift (best-effort). `ratherNot`: what the
 * office agreed about this chef there. Nobody looked before the chef had the shift, so the alert says it.
 */
async function notifyEmergencyClaim(chefId: string, shiftId: string, placementId: string, ratherNot: string[]): Promise<void> {
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, chefId) });
  const shift = await shiftInWords(shiftId);
  if (!shift) return;

  await tellOffice("shift_alert", {
    type: "emergency_claimed",
    title: `${chef?.fullName ?? "Een chef"} heeft een spoeddienst geclaimd`,
    body: withRemarks(shift, ratherNot),
    actionUrl: `/admin/business/shifts/${shiftId}`,
    entityType: "placements",
    entityId: placementId,
  });

  if (chef?.userId) {
    await notifyUser({
      userId: chef.userId,
      type: "shift_confirmed",
      title: "Je hebt de spoeddienst — bevestigd!",
      body: shift,
      actionUrl: `/chef/shifts/${placementId}`,
      entityType: "placements",
      entityId: placementId,
      push: true,
    });
  }
}

export type InterestedChef = { chefId: string; name: string; since: Date };

/** Active interests for a shift (planner view) — who raised their hand. */
export async function listInterestedChefs(shiftId: string): Promise<InterestedChef[]> {
  const rows = await db
    .select({ chefId: shiftInterests.chefId, name: chefs.fullName, since: shiftInterests.createdAt })
    .from(shiftInterests)
    .innerJoin(chefs, eq(chefs.id, shiftInterests.chefId))
    .where(and(eq(shiftInterests.shiftId, shiftId), isNull(shiftInterests.withdrawnAt)))
    .orderBy(asc(shiftInterests.createdAt), asc(chefs.fullName));
  return rows.map((r) => ({ chefId: r.chefId, name: r.name, since: r.since }));
}

async function tellOfficeOfInterest(chefId: string, shiftId: string, findings: string[]): Promise<void> {
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, chefId) });
  const shift = await shiftInWords(shiftId);
  if (!chef || !shift) return;
  await tellOffice("shift_alert", {
    type: "shift_interest",
    title: `${chef.fullName} heeft interesse in een dienst`,
    body: withRemarks(shift, findings),
    actionUrl: `/admin/business/shifts/${shiftId}`,
    entityType: "shifts",
    entityId: shiftId,
  });
}

/** For the office only. */
const withRemarks = (shift: string, findings: string[]): string =>
  findings.length > 0 ? `${shift}. Let op: ${findings.join("; ")}` : shift;

/** "Sous-chef bij Hotel De Kade, zaterdag 12 juni, 17:00–01:00" */
async function shiftInWords(shiftId: string): Promise<string | null> {
  const [shift] = await db
    .select({ role: shifts.roleNeeded, startsAt: shifts.startsAt, endsAt: shifts.endsAt, client: clients.companyName })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, shiftId));
  return shift ? `${formatShiftRole(shift.role)} bij ${shift.client}, ${shortWhen(shift)}` : null;
}
