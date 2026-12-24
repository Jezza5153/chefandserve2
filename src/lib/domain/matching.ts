/**
 * Smart-match v1 — rule-based scoring (no AI yet).
 *
 * Score = vakniveau_match × segment_overlap × availability × experience_bonus
 *
 * Returns top N chefs ranked by score for a given shift. Each result includes
 * a reasoning string so the owner understands WHY a chef is suggested.
 *
 * Phase 9 will plug in an LLM/embedding-based scorer here while keeping the
 * function signature stable — UI never changes when AI ships.
 */

import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { withTx, type TxConn } from "@/lib/db/tx";
import {
  chefAvailability,
  chefs,
  chefClientHistory,
  clients,
  placements,
  shifts,
  type Chef,
} from "@/lib/db/schema";
import { getReliabilityForChefs, type ChefReliabilitySignal } from "@/lib/chef-events";
import { recordAuditCore } from "@/lib/audit";
import { BEDIENING_LADDER, VAKNIVEAU_LADDER } from "@/lib/domain/chef-level";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { keptAnswer } from "@/lib/domain/concept-rows";
import {
  checkPlacement,
  lockForPlacement,
  officeVerdict,
  overrideReason,
  programPassesOver,
  rulesInWords,
  type CheckOptions,
  type Finding,
  type SaidRule,
} from "@/lib/domain/placement-guard";
import { skillTagLabel, skillTagOverlap } from "@/lib/domain/skill-tags";
import { getClientPrefsForChefs, type ChefClientPrefKind } from "@/lib/domain/chef-client-prefs";
import { type LatLng } from "@/lib/domain/geo";
import { answerBefore, offerExpiresAt } from "@/lib/domain/offer-deadline";
import { amsterdamCalendarDayUTC } from "@/lib/dutch-time";
import { estimateTravel } from "@/lib/domain/travel";
import { sendEmail, formatShiftWhen } from "@/lib/email";
import { env } from "@/lib/env";
import { formatChefRole, formatSegment, formatShiftRole } from "@/lib/labels";
import { createNotification, notifyUser, recordEmailMessage } from "@/lib/integrations";
import { ChefProposedKlantEmail } from "@/emails/ChefProposedKlantEmail";
import { ShiftProposedEmail } from "@/emails/ShiftProposedEmail";

/* ----- scoring helpers --------------------------------------------- */

/** Only for their own role, so no ladder. */
const SPECIALISTS = [
  "patissier",
  "banqueting",
  "breakfast",
  "roomservice",
] as const;

function vakniveauScore(chefLevel: string | null, shiftLevel: string): number {
  if (!chefLevel) return 0;
  if (chefLevel === shiftLevel) return 1.0;

  // Specialists only match their own role exactly
  if (SPECIALISTS.includes(shiftLevel as typeof SPECIALISTS[number])) return 0;
  if (SPECIALISTS.includes(chefLevel as typeof SPECIALISTS[number])) return 0;

  // Bediening ladder
  const bIdxChef = BEDIENING_LADDER.indexOf(chefLevel as typeof BEDIENING_LADDER[number]);
  const bIdxShift = BEDIENING_LADDER.indexOf(shiftLevel as typeof BEDIENING_LADDER[number]);
  if (bIdxChef !== -1 && bIdxShift !== -1) {
    const gap = bIdxChef - bIdxShift;
    return gap === 1 ? 0.7 : gap === -1 ? 0.5 : 0.4;
  }

  // Chef ladder
  const cIdxChef = VAKNIVEAU_LADDER.indexOf(chefLevel as typeof VAKNIVEAU_LADDER[number]);
  const cIdxShift = VAKNIVEAU_LADDER.indexOf(shiftLevel as typeof VAKNIVEAU_LADDER[number]);
  if (cIdxChef !== -1 && cIdxShift !== -1) {
    const gap = cIdxChef - cIdxShift;
    if (gap === 1) return 0.7; // one level above what is asked: can do the job
    if (gap === -1) return 0.5; // one level below: possible, second choice
    return 0.2;
  }

  return 0;
}

/** Can this chef be ranked for this level at all? Another trade or no level filled in: no. */
export const fitsLevel = (chefLevel: string | null, shiftLevel: string): boolean => vakniveauScore(chefLevel, shiftLevel) > 0;

function segmentScore(
  chefSegments: string[] | null,
  shiftSegment: string | null,
): number {
  if (!shiftSegment) return 0.5; // no segment specified = neutral
  if (!chefSegments || chefSegments.length === 0) return 0.5;
  return chefSegments.includes(shiftSegment) ? 1.0 : 0.3;
}

function experienceBonus(years: number | null, shiftSegment: string | null): number {
  if (!years) return 0.5;
  // Fine-dining + Michelin demands experience
  if (shiftSegment === "fine_dining" || shiftSegment === "michelin") {
    if (years >= 8) return 1.0;
    if (years >= 5) return 0.8;
    if (years >= 3) return 0.5;
    return 0.3;
  }
  // Other segments — less steep
  if (years >= 5) return 1.0;
  if (years >= 2) return 0.8;
  return 0.6;
}

/* ----- PR-2B: chef preference ↔ shift signal (deterministic) -------- */
/**
 * Maps a chef's normalized Jotform preference (PREF_MAP in intake/jotform.ts)
 * to the structured shift signals it satisfies. Preferences with no structured
 * counterpart yet (bbq, flexible) are intentionally absent — we never invent a
 * reason we can't prove from real data.
 */
const PREFERENCE_SIGNALS: Record<
  string,
  { segments?: string[]; clientTypes?: string[]; clientTags?: string[]; label: string }
> = {
  breakfast: { clientTags: ["ontbijt"], label: "ontbijt" },
  banqueting: { segments: ["banqueting"], clientTags: ["banqueting"], label: "banqueting" },
  beachclub: { clientTypes: ["beachclub"], label: "beachclub" },
  early_shifts: { clientTags: ["early_start"], label: "vroege shifts" },
  hotels: { segments: ["hotel"], clientTypes: ["hotel"], label: "hotels" },
  restaurants: { clientTypes: ["restaurant"], label: "restaurants" },
  michelin: { segments: ["michelin"], label: "Michelin" },
};

type SignalDef = { segments?: string[]; clientTypes?: string[]; clientTags?: string[]; label: string };

/** Does a (preference|avoid) signal match this shift's segment / klanttype / tags? */
function signalHits(
  sig: SignalDef,
  shift: { segment: string | null; clientType: string | null; clientTags: string[] | null },
): boolean {
  const segHit = !!(sig.segments && shift.segment && sig.segments.includes(shift.segment));
  const typeHit = !!(sig.clientTypes && shift.clientType && sig.clientTypes.includes(shift.clientType));
  const tagHit = !!(sig.clientTags && shift.clientTags && sig.clientTags.some((t) => shift.clientTags!.includes(t)));
  return segHit || typeHit || tagHit;
}

function matchedPreferenceLabels(
  preferences: string[],
  shift: { segment: string | null; clientType: string | null; clientTags: string[] | null },
): string[] {
  const out: string[] = [];
  for (const pref of preferences) {
    const sig = PREFERENCE_SIGNALS[pref];
    if (sig && signalHits(sig, shift)) out.push(sig.label);
  }
  return out;
}

/* ----- CHEF-PR5: chef AVOID signals (inverse of preferences). Provable keys only —
 * zorg / late_night have no reliable structured counterpart, so they're absent
 * (same "never invent a reason we can't prove" rule as PREFERENCE_SIGNALS). */
const AVOID_SIGNALS: Record<string, SignalDef> = {
  ontbijt: { clientTags: ["ontbijt"], label: "ontbijt" },
  banqueting: { segments: ["banqueting"], clientTags: ["banqueting"], label: "banqueting" },
  events: { clientTypes: ["event_venue"], segments: ["event"], label: "evenementen" },
};

function toLL(lat: string | null | undefined, lng: string | null | undefined): LatLng | null {
  if (lat == null || lng == null) return null;
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) ? { lat: a, lng: b } : null;
}

/**
 * CHEF-PR5: SOFT, flag-gated adjustment for the chef's own travel-radius + avoid
 * preferences (the prefs captured in PR-1, finally enforced). Default OFF
 * (MATCHING_PREFS_ENABLED) → returns `base` unchanged, so live planner ranking does
 * NOT shift until the flag flips. Penalties are multiplicative + soft — a far/avoided
 * chef ranks lower but still appears; never a hard exclude (planner stays in control).
 */
function prefsAdjust(
  base: number,
  chef: {
    latitude?: string | null;
    longitude?: string | null;
    travelRadiusKm?: number | null;
    avoidPreferences?: string[] | null;
  },
  shift: {
    segment: string | null;
    clientType?: string | null;
    clientTags?: string[] | null;
    latitude?: string | null;
    longitude?: string | null;
  },
): { score: number; reasons: string[]; warnings: string[] } {
  if (env.MATCHING_PREFS_ENABLED !== "true") return { score: base, reasons: [], warnings: [] };
  const reasons: string[] = [];
  const warnings: string[] = [];
  let factor = 1;
  const s = { segment: shift.segment, clientType: shift.clientType ?? null, clientTags: shift.clientTags ?? null };

  for (const a of chef.avoidPreferences ?? []) {
    const sig = AVOID_SIGNALS[a];
    if (sig && signalHits(sig, s)) {
      factor *= 0.4;
      warnings.push(`Chef vermijdt liever: ${sig.label}`);
      break;
    }
  }
  const cll = toLL(chef.latitude, chef.longitude);
  const sll = toLL(shift.latitude, shift.longitude);
  if (chef.travelRadiusKm != null && chef.travelRadiusKm > 0 && cll && sll) {
    const km = estimateTravel({ from: cll, to: sll, mode: null }).km;
    if (km > chef.travelRadiusKm) {
      factor *= 0.6;
      warnings.push(`Buiten reisafstand (${Math.round(km)} > ${chef.travelRadiusKm} km)`);
    } else {
      reasons.push("Binnen reisafstand");
    }
  }
  return { score: Math.round(base * factor), reasons, warnings };
}

/**
 * CHEF-PR6: SOFT, flag-gated reliability adjustment from behaviour signals
 * (chef_events). Default OFF (MATCHING_RELIABILITY_ENABLED) → returns `base`
 * unchanged. Multiplicative + soft — a flaky chef ranks lower but still appears
 * (planner stays in control; never a hard exclude). AVG: the raw numbers stay
 * INTERNAL — only warm/neutral reasons + internal warnings leave this function,
 * never a "reliability 73%" surfaced to chefs.
 */
function reliabilityAdjust(
  base: number,
  rel: ChefReliabilitySignal | undefined,
): { score: number; reasons: string[]; warnings: string[] } {
  if (env.MATCHING_RELIABILITY_ENABLED !== "true" || !rel) {
    return { score: base, reasons: [], warnings: [] };
  }
  const reasons: string[] = [];
  const warnings: string[] = [];
  let factor = 1;

  // Cancellations are the red flag — graded so one slip ≠ a write-off.
  if (rel.cancellations >= 3) {
    factor *= 0.8;
    warnings.push(`Meerdere annuleringen (${rel.cancellations})`);
  } else if (rel.cancellations === 2) {
    factor *= 0.9;
    warnings.push("Eerder geannuleerd");
  }

  // Acceptance rate only matters once there's a meaningful sample (≥4 proposals).
  if (rel.proposals >= 4 && rel.acceptanceRate != null) {
    if (rel.acceptanceRate < 0.3) {
      factor *= 0.92;
      warnings.push("Reageert zelden met ja op voorstellen");
    } else if (rel.acceptanceRate >= 0.75) {
      factor *= 1.05;
      reasons.push("Reageert betrouwbaar op voorstellen");
    }
  }

  // Keep the boost from inflating past the 0..100 band the planner expects.
  return { score: Math.min(100, Math.round(base * factor)), reasons, warnings };
}

/**
 * CHEF-PR1: SOFT, flag-gated chef→klant preference. The chef told us how they feel
 * about THIS klant; nudge ranking accordingly. Never a hard exclude (the planner
 * decides). Gated by MATCHING_PREFS_ENABLED (the chef-prefs flag). Reasons are
 * klant-safe-ish but live in `warnings` when they signal reluctance (internal-only).
 */
function chefClientPrefAdjust(
  base: number,
  pref: ChefClientPrefKind | undefined,
  isEmergency: boolean,
): { score: number; reasons: string[]; warnings: string[] } {
  if (env.MATCHING_PREFS_ENABLED !== "true" || !pref) {
    return { score: base, reasons: [], warnings: [] };
  }
  switch (pref) {
    case "favourite":
      return { score: Math.min(100, Math.round(base * 1.1)), reasons: ["Werkt hier graag"], warnings: [] };
    case "block":
      return { score: Math.round(base * 0.2), reasons: [], warnings: ["Chef wil hier liever niet meer heen"] };
    case "only_emergency":
      return isEmergency
        ? { score: base, reasons: [], warnings: [] }
        : { score: Math.round(base * 0.3), reasons: [], warnings: ["Chef: alleen bij spoed hier"] };
    case "only_better_brief":
      return { score: Math.round(base * 0.7), reasons: [], warnings: ["Chef: alleen met een betere briefing"] };
    case "only_higher_rate":
      return { score: Math.round(base * 0.7), reasons: [], warnings: ["Chef: alleen tegen een hoger tarief"] };
    default:
      return { score: base, reasons: [], warnings: [] };
  }
}

/**
 * What the office agreed about this chef at this client, in points: "liever niet" weighs the same
 * for everybody. "Niet meer" takes no points, it puts the chef at the end of the list.
 */
export function factsAdjust(base: number, rule: Pick<SaidRule, "effect"> | undefined): number {
  const points = rule?.effect === "penalty" ? -20 : rule?.effect === "boost" ? 10 : 0;
  return Math.max(0, Math.min(100, base + points));
}

/**
 * CHEF-PR5: SOFT, flag-gated skill-tag adjustment. When the chef's curated skill
 * tags overlap the client's requirement tags, nudge the score up and add a
 * klant-safe reason ("matcht klantwensen: …"). Default OFF (MATCHING_TAGS_ENABLED)
 * → base unchanged. Never a hard exclude — a missing tag just means no boost.
 */
function tagsAdjust(
  base: number,
  chefSkillTags: string[] | null | undefined,
  requirementTags: string[] | null | undefined,
): { score: number; reasons: string[] } {
  if (env.MATCHING_TAGS_ENABLED !== "true") return { score: base, reasons: [] };
  const matched = skillTagOverlap(chefSkillTags, requirementTags);
  if (matched.length === 0) return { score: base, reasons: [] };
  // +6% per matched tag, capped at +18% so two-three good matches help but
  // don't swamp the vakniveau/segment core.
  const factor = 1 + Math.min(0.18, matched.length * 0.06);
  return {
    score: Math.min(100, Math.round(base * factor)),
    reasons: [`Matcht klantwensen: ${matched.map(skillTagLabel).join(", ")}`],
  };
}

/**
 * Build the human-readable reasons + warnings for a match. Extracted so both
 * findMatchesForShift (admin scoring) and getMatchReasonsForPlacement (klant
 * "Waarom voorgesteld?") share ONE source of truth.
 *
 * IMPORTANT: `reasons` are klant-safe (positive, clientVisible). `warnings`
 * are INTERNAL only — never render them to a klant.
 */
function buildReasonsAndWarnings(
  chef: Pick<
    Chef,
    "vakniveau" | "yearsExperience" | "city" | "status" | "segments" | "languages" | "preferences"
  >,
  shift: {
    roleNeeded: string;
    segment: string | null;
    city: string | null;
    minExperience?: number | null;
    languageRequired?: string | null;
    clientType?: string | null;
    clientTags?: string[] | null;
  },
  v: number,
  s: number,
): { reasons: string[]; warnings: string[] } {
  const reasons: string[] = [];
  const warnings: string[] = [];

  const [has, asked] = [formatChefRole(chef.vakniveau), formatChefRole(shift.roleNeeded)];
  if (chef.vakniveau === shift.roleNeeded) {
    reasons.push(`Precies het gevraagde niveau: ${has}`);
  } else if (v >= 0.7) {
    reasons.push(`Eén niveau hoger dan gevraagd: ${has} (gevraagd: ${asked})`);
  } else if (v === 0.5) {
    warnings.push(`Eén niveau lager dan gevraagd: ${has} (gevraagd: ${asked})`);
  } else if (chef.vakniveau) {
    warnings.push(`Ander niveau dan gevraagd: ${has} (gevraagd: ${asked})`);
  } else {
    warnings.push("Vakniveau is nog niet ingevuld");
  }

  if (s === 1.0 && shift.segment) {
    reasons.push(`Segment-ervaring: ${formatSegment(shift.segment)}`);
  } else if (s < 0.5 && shift.segment) {
    warnings.push(`Niet eerder in segment ${formatSegment(shift.segment)}`);
  }

  if (chef.yearsExperience && chef.yearsExperience >= 5) {
    reasons.push(`${chef.yearsExperience} jaar ervaring`);
  }

  if (chef.city && shift.city && chef.city.toLowerCase() === shift.city.toLowerCase()) {
    reasons.push(`Zelfde stad (${chef.city})`);
  }

  if (chef.status === "onboarding") {
    warnings.push("Nog in onboarding");
  }

  // PR-2B: shift requirements (the other half of the matching brain).
  if (
    shift.minExperience != null &&
    chef.yearsExperience != null &&
    chef.yearsExperience < shift.minExperience
  ) {
    warnings.push(`Onder gevraagde ervaring (${chef.yearsExperience}j < ${shift.minExperience}j)`);
  }
  if (shift.languageRequired) {
    const langs = (chef.languages ?? []).map((l) => l.toLowerCase());
    const req = shift.languageRequired.toLowerCase();
    if (langs.some((l) => l.includes(req) || req.includes(l))) {
      reasons.push(`Spreekt ${shift.languageRequired}`);
    } else if (langs.length > 0) {
      warnings.push(`Mist gevraagde taal: ${shift.languageRequired}`);
    }
  }

  // PR-2B: chef preference ↔ this shift's segment / klanttype / tags.
  for (const label of matchedPreferenceLabels(chef.preferences ?? [], {
    segment: shift.segment,
    clientType: shift.clientType ?? null,
    clientTags: shift.clientTags ?? null,
  })) {
    reasons.push(`Voorkeur sluit aan: ${label}`);
  }

  return { reasons, warnings };
}

/* ----- CHEF-PR1: score ONE chef against ONE shift (chef-facing) ----------- */

/** Chef fields needed to score a single shift (subset of the full row). */
export type ScorableChef = Pick<
  Chef,
  | "vakniveau"
  | "yearsExperience"
  | "city"
  | "status"
  | "segments"
  | "languages"
  | "preferences"
  // CHEF-PR5: own travel-radius + avoid prefs (soft, flag-gated in prefsAdjust)
  | "latitude"
  | "longitude"
  | "travelRadiusKm"
  | "avoidPreferences"
>;

/** Shift fields needed to score + explain a single match. */
export type ScorableShift = {
  roleNeeded: string;
  segment: string | null;
  city: string | null;
  minExperience?: number | null;
  languageRequired?: string | null;
  clientType?: string | null;
  clientTags?: string[] | null;
  // CHEF-PR5: for the chef's travel-radius check
  latitude?: string | null;
  longitude?: string | null;
};

export type ChefShiftScore = {
  /** 0-100 composite, SAME formula as findMatchesForShift. */
  score: number;
  /** Klant-safe positive reasons ("Waarom krijg ik deze shift?"). */
  reasons: string[];
  /** Internal-only warnings — never render to chef OR klant. */
  warnings: string[];
};

/**
 * Score one chef against one shift, reusing the exact scoring helpers +
 * weights that findMatchesForShift uses (vakniveau 0.5 · segment 0.3 ·
 * experience 0.2). Pure + synchronous so the open-shifts list can call it per
 * row without extra DB round-trips. Powers the chef-facing fit% + "waarom" on
 * /chef/open (CHEF-PR1). Stable signature so AI/Phase-9 can swap the scorer.
 */
export function scoreChefForShift(
  chef: ScorableChef,
  shift: ScorableShift,
): ChefShiftScore {
  const v = vakniveauScore(chef.vakniveau, shift.roleNeeded);
  const s = segmentScore(chef.segments, shift.segment);
  const e = experienceBonus(chef.yearsExperience, shift.segment);
  const composite = v * 0.5 + s * 0.3 + e * 0.2;
  const { reasons, warnings } = buildReasonsAndWarnings(chef, shift, v, s);
  // CHEF-PR5: soft, flag-gated travel-radius + avoid-pref adjustment (default off = no-op).
  const adj = prefsAdjust(Math.round(composite * 100), chef, shift);
  return {
    score: adj.score,
    reasons: [...reasons, ...adj.reasons],
    warnings: [...warnings, ...adj.warnings],
  };
}

/**
 * Klant-facing "Waarom voorgesteld?" reasons for ONE placement. Returns only
 * the positive, clientVisible reasons — never internal warnings. Used by the
 * shift hub (PR-KLANT-3). Stable signature so AI can call it later.
 */
export async function getMatchReasonsForPlacement(
  placementId: string,
): Promise<string[]> {
  const [row] = await db
    .select({
      chefVakniveau: chefs.vakniveau,
      chefYears: chefs.yearsExperience,
      chefCity: chefs.city,
      chefStatus: chefs.status,
      chefSegments: chefs.segments,
      chefLanguages: chefs.languages,
      chefPreferences: chefs.preferences,
      shiftRole: shifts.roleNeeded,
      shiftSegment: shifts.segment,
      shiftCity: shifts.city,
      shiftMinExperience: shifts.minExperience,
      shiftLanguageRequired: shifts.languageRequired,
      clientType: clients.clientType,
      clientTags: clients.clientTags,
    })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(placements.id, placementId))
    .limit(1);
  if (!row) return [];

  const v = vakniveauScore(row.chefVakniveau, row.shiftRole);
  const s = segmentScore(row.chefSegments, row.shiftSegment);
  const { reasons } = buildReasonsAndWarnings(
    {
      vakniveau: row.chefVakniveau,
      yearsExperience: row.chefYears,
      city: row.chefCity,
      status: row.chefStatus,
      segments: row.chefSegments,
      languages: row.chefLanguages,
      preferences: row.chefPreferences,
    },
    {
      roleNeeded: row.shiftRole,
      segment: row.shiftSegment,
      city: row.shiftCity,
      minExperience: row.shiftMinExperience,
      languageRequired: row.shiftLanguageRequired,
      clientType: row.clientType,
      clientTags: row.clientTags,
    },
    v,
    s,
  );
  return reasons;
}

/* ----- main matching function -------------------------------------- */

export type MatchResult = {
  chef: Chef;
  score: number; // 0-100
  scoreBreakdown: {
    vakniveau: number;
    segment: number;
    experience: number;
  };
  reasons: string[];
  warnings: string[];
  /** What `checkPlacement` says about this chef on this shift. */
  findings: Finding[];
};

/**
 * P3b: PURE — stable favorite-up / klant-blocked-down ordering layered on top of the
 * composite score. Mirrors the shift-detail re-rank intent (getRankScore: favorite
 * boost, blocked sink) but BLOCKED stays in the list (sink-visible, never excluded) so
 * the planner can still see + override/un-block. Within a tier, higher score wins.
 */
export function applyFavoriteBlockedOrder<T extends { chef: { id: string }; score: number }>(
  results: T[],
  favoriteIds: Set<string>,
  blockedIds: Set<string>,
  rejectedIds: Set<string> = new Set(),
): T[] {
  // A chef who REJECTED this shift sinks to the bottom tier even when they're a klant
  // favorite — a decliner must never LEAD the shortlist (else the "eerder afgewezen"
  // warning rides along buried under the #1 slot). Still visible, never excluded.
  const tier = (id: string) => (rejectedIds.has(id) ? 0 : favoriteIds.has(id) ? 2 : blockedIds.has(id) ? 0 : 1);
  return [...results].sort((a, b) => tier(b.chef.id) - tier(a.chef.id) || b.score - a.score);
}

/**
 * Find the best chefs for a shift. Filters out:
 *   - Inactive / archived / soft-deleted chefs
 *   - Chefs who cannot work on the day of the shift, or are on another shift at that time.
 *     A concept there only warns. A program that plans asks for more with `alsoCount`: then what
 *     it counts leaves a chef out, concepts included.
 *   - Chefs already placed on this shift (no double-rows)
 *
 * Everything else the check finds stays in the list, with a warning.
 *
 * Ranks remaining chefs by composite score (P3b: klant favorites up / blocked down when
 * MATCHING_FAVORITES_ENABLED). A chef the office does not want at this client any more comes last,
 * whatever the switch. Returns top `limit` (default 10).
 */
export async function findMatchesForShift(shiftId: string, options: MatchOptions = {}): Promise<MatchResult[]> {
  return (await rankChefsForShift(shiftId, options)).matches;
}

type MatchOptions = { limit?: number; includeOverqualified?: boolean } & CheckOptions;

/** With `keptOut`: who would be in this list without a rule of the office, the best first. A screen that cuts its list names them. */
export async function rankChefsForShift(
  shiftId: string,
  options: MatchOptions = {},
): Promise<{ matches: MatchResult[]; keptOut: Chef[] }> {
  const limit = options.limit ?? 10;

  const shift = await db.query.shifts.findFirst({
    where: eq(shifts.id, shiftId),
  });
  if (!shift) throw new Error(`Shift ${shiftId} not found`);

  // Side by side: none of these needs the answer of another.
  const [matchClient, candidateChefs, confirmedRows, legacyPairRows, alreadyPlaced, rejectedRows] = await Promise.all([
    // PR-2B: klanttype + tags feed the preference-match reasons.
    db.query.clients.findFirst({ where: eq(clients.id, shift.clientId) }),

    // 1. Active chefs only (not soft-deleted)
    db
      .select()
      .from(chefs)
      .where(
        and(
          isNull(chefs.deletedAt),
          or(eq(chefs.status, "active"), eq(chefs.status, "onboarding"))!,
        ),
      )
      // Sorting on the score keeps this order for an equal score: the same list every time.
      .orderBy(asc(chefs.fullName), asc(chefs.id)),

    // 2. FLYWHEEL: explicit available:true = the chef THEMSELF confirmed this day. The
    // confirm-strip copy promises "sta je hoger bij het matchen" — this is the read half
    // that makes that true. A flat +8 with a visible reason: enough to break the dense
    // score ties (composite quantises to ~60 values), never enough to beat a vakniveau gap.
    // The date is the Dutch day the shift starts, stored as UTC midnight.
    db
      .select({ chefId: chefAvailability.chefId })
      .from(chefAvailability)
      .where(
        and(eq(chefAvailability.date, amsterdamCalendarDayUTC(shift.startsAt)), eq(chefAvailability.available, true)),
      ),

    // Oude-systeem historie bij DEZE klant. "Die heeft daar al eens gestaan" is the planner's
    // strongest human signal, and for the 204 migrated chefs it exists nowhere else — our own
    // `placements` start empty. Same shape as the self-confirm boost: a flat bump big enough
    // to break score ties, never enough to beat a vakniveau gap, and always with a visible
    // reason so nobody has to guess why someone moved up.
    db
      .select({
        chefId: chefClientHistory.chefId,
        minutes: chefClientHistory.legacyMinutes,
        rating: chefClientHistory.legacyRating,
        ratingCount: chefClientHistory.legacyRatingCount,
      })
      .from(chefClientHistory)
      .where(eq(chefClientHistory.clientId, shift.clientId)),

    // 3. Exclude chefs already placed on this shift
    db
      .select({ chefId: placements.chefId })
      .from(placements)
      .where(
        and(
          eq(placements.shiftId, shift.id),
          // a live status — OR a "draft" already placed onto this shift — blocks re-proposal
          inArray(placements.status, ["draft", "proposed", "accepted", "confirmed", "completed"]),
        ),
      ),

    // 3b. Chefs who already REJECTED this shift. The exclusion above only covers ACTIVE
    // statuses, so a decliner would otherwise be silently re-suggested — in the fill drawer,
    // the planner, AND the AI "Stel voor" shortlist. We don't hard-exclude (the owner may
    // re-ask with new info, mirroring how klant-blocked chefs stay sink-visible); instead we
    // attach a warning below so the choice is informed.
    db
      .select({ chefId: placements.chefId })
      .from(placements)
      .where(and(eq(placements.shiftId, shift.id), eq(placements.status, "rejected"))),
  ]);
  const confirmedSet = new Set(confirmedRows.map((r) => r.chefId));
  const legacyPair = new Map(legacyPairRows.map((r) => [r.chefId, r]));
  const placedSet = new Set(alreadyPlaced.map((r) => r.chefId));
  const rejectedSet = new Set(rejectedRows.map((r) => r.chefId));

  // P3b: klant favorite/blocked sets (flag-gated). Empty when off → ordering unchanged.
  const favEnabled = env.MATCHING_FAVORITES_ENABLED === "true";
  const favoriteSet = new Set(favEnabled ? matchClient?.favoriteChefIds ?? [] : []);
  const klantBlockedSet = new Set(favEnabled ? matchClient?.blockedChefIds ?? [] : []);

  const candidateIds = candidateChefs.map((c) => c.id);
  const [checked, rules, reliabilityByChef, chefClientPrefByChef] = await Promise.all([
    // 4. May they work this shift? Somebody who is away or already busy then is no candidate.
    checkPlacement(db, shift.id, candidateIds, { alsoCount: options.alsoCount ?? ["draft"] }),
    // What the office agreed. "Niet meer" and "liever niet" are findings above; "graag" is not.
    rulesInWords(db, candidateIds, [shift.clientId], shift.startsAt),
    // CHEF-PR6: batch-load reliability for all candidates in ONE query (flag-gated;
    // when MATCHING_RELIABILITY_ENABLED is off the map is unused, so skip the query).
    env.MATCHING_RELIABILITY_ENABLED === "true"
      ? getReliabilityForChefs(candidateIds)
      : new Map<string, ChefReliabilitySignal>(),
    // CHEF-PR1: batch-load each candidate's chef→klant preference for THIS klant
    // (flag-gated; skip the query when off).
    env.MATCHING_PREFS_ENABLED === "true"
      ? getClientPrefsForChefs(shift.clientId, candidateIds)
      : new Map<string, ChefClientPrefKind>(),
  ]);
  const ruleByChef = new Map(rules.map((r) => [r.chefId, r]));
  const officeBlocked = new Set(rules.filter((r) => r.effect === "block").map((r) => r.chefId));

  // 5. Score remaining candidates
  const results: MatchResult[] = [];
  for (const chef of candidateChefs) {
    if (placedSet.has(chef.id)) continue;
    const findings = checked.get(chef.id) ?? [];
    if (findings.some((f) => f.kind === "away" || (f.kind === "overlap" && (!f.concept || options.alsoCount)))) continue;

    const v = vakniveauScore(chef.vakniveau, shift.roleNeeded);
    const s = segmentScore(chef.segments, shift.segment);
    const e = experienceBonus(chef.yearsExperience, shift.segment);

    // Composite — weighted product. Vakniveau is the gate — EXCEPT klant favorites/blocked,
    // which must stay visible (pinned / sink-visible) per the favorite contract even on a
    // vakniveau mismatch, so the planner can still see + override them.
    const favOrBlocked = favoriteSet.has(chef.id) || klantBlockedSet.has(chef.id);
    if (v === 0 && !options.includeOverqualified && !favOrBlocked) continue;
    const composite = v * 0.5 + s * 0.3 + e * 0.2;

    const { reasons, warnings } = buildReasonsAndWarnings(
      chef,
      {
        roleNeeded: shift.roleNeeded,
        segment: shift.segment,
        city: shift.city,
        minExperience: shift.minExperience,
        languageRequired: shift.languageRequired,
        clientType: matchClient?.clientType ?? null,
        clientTags: matchClient?.clientTags ?? null,
      },
      v,
      s,
    );

    // CHEF-PR5: soft, flag-gated travel-radius + avoid-pref adjustment (default off = no-op).
    const adj = prefsAdjust(Math.round(composite * 100), chef, {
      segment: shift.segment,
      clientType: matchClient?.clientType ?? null,
      clientTags: matchClient?.clientTags ?? null,
      latitude: shift.latitude,
      longitude: shift.longitude,
    });

    // CHEF-PR6: soft, flag-gated reliability adjustment from chef_events (default off = no-op).
    const rel = reliabilityAdjust(adj.score, reliabilityByChef.get(chef.id));

    // CHEF-PR5: soft, flag-gated skill-tag ∩ client-requirement-tag boost (default off = no-op).
    const tag = tagsAdjust(rel.score, chef.skillTags, matchClient?.clientTags);

    // CHEF-PR1: soft, flag-gated chef→klant preference (favourite/block/only-*) (default off = no-op).
    const ccp = chefClientPrefAdjust(tag.score, chefClientPrefByChef.get(chef.id), shift.isEmergency === true);

    const selfConfirmed = confirmedSet.has(chef.id);
    // Worked there before (old system): +6, or +10 when the klant also rated them well
    // (that rating is on the old 1..10 scale — 8+ is "graag terug").
    const pair = legacyPair.get(chef.id);
    const pairHours = pair ? Math.round(pair.minutes / 60) : 0;
    const pairRated = pair && pair.ratingCount > 0 ? Number(pair.rating) : 0;
    const legacyBoost = pairHours > 0 ? (pairRated >= 8 ? 10 : 6) : 0;
    const rule = ruleByChef.get(chef.id);
    results.push({
      chef,
      // Last, so the other points cannot fill up what "liever niet" takes off.
      score: factsAdjust(Math.min(100, ccp.score + (selfConfirmed ? 8 : 0) + legacyBoost), rule),
      scoreBreakdown: { vakniveau: v, segment: s, experience: e },
      // P3b annotations match the existing Dutch strings so the shift-detail
      // allWarnings Set dedupes "door klant geblokkeerd" against staffing-intelligence.
      reasons: [
        ...(rule?.effect === "boost" ? [rule.named] : []),
        ...reasons,
        ...adj.reasons,
        ...rel.reasons,
        ...tag.reasons,
        ...ccp.reasons,
        ...(favoriteSet.has(chef.id) ? ["klant-favoriet"] : []),
        ...(selfConfirmed ? ["heeft zelf aangegeven deze dag te kunnen"] : []),
        ...(pairHours > 0
          ? [
              pairRated >= 8
                ? `heeft hier al ±${pairHours} uur gewerkt (oude systeem, beoordeling ${pairRated}/10)`
                : `heeft hier al ±${pairHours} uur gewerkt (oude systeem)`,
            ]
          : []),
      ],
      warnings: [
        // The level and the block list have their own words below, and a full shift says
        // nothing about this chef.
        ...findings
          .filter((f) => !["level", "full"].includes(f.kind))
          .filter((f) => f.kind !== "client_blocked" || !klantBlockedSet.has(chef.id))
          .map((f) => f.label),
        ...warnings,
        ...adj.warnings,
        ...rel.warnings,
        ...ccp.warnings,
        ...(klantBlockedSet.has(chef.id) ? ["door klant geblokkeerd"] : []),
        ...(rejectedSet.has(chef.id) ? ["heeft deze dienst eerder afgewezen"] : []),
      ],
      findings,
    });
  }

  // P3b: favorites up / klant-blocked down (sink-visible) when flagged; else score-only. A favorite
  // the office would rather not send stands where the points put him: on top they would count for nothing.
  const first = new Set([...favoriteSet].filter((id) => ruleByChef.get(id)?.effect !== "penalty"));
  const declined = favEnabled ? rejectedSet : new Set<string>();
  const inOrder = (last: Set<string>) => applyFavoriteBlockedOrder(results, first, klantBlockedSet, last).slice(0, limit);
  const matches = inOrder(new Set([...declined, ...officeBlocked]));
  const shown = new Set(matches.map((m) => m.chef.id));
  const keptOut = inOrder(declined).filter((m) => officeBlocked.has(m.chef.id) && !shown.has(m.chef.id));
  return { matches, keptOut: keptOut.map((m) => m.chef) };
}

/**
 * Chefs who could work but have no level on file. They cannot be ranked, so
 * `findMatchesForShift` leaves them out; show them next to the list so the office can
 * fill in the level.
 */
export async function chefsWithoutLevel(): Promise<{ id: string; fullName: string }[]> {
  return db
    .select({ id: chefs.id, fullName: chefs.fullName })
    .from(chefs)
    .where(
      and(isNull(chefs.deletedAt), isNull(chefs.vakniveau), inArray(chefs.status, ["active", "onboarding"])),
    )
    .orderBy(chefs.fullName);
}

/**
 * CHEF-PR4 "niet storen": is the chef working a shift RIGHT NOW? True when they
 * have an accepted/confirmed placement whose shift window contains `at`. Used to
 * mute non-urgent offer pushes during active service (the in-app bell still lands).
 */
export async function chefIsInActiveShift(chefId: string, at: Date = new Date()): Promise<boolean> {
  const [row] = await db
    .select({ id: placements.id })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .where(
      and(
        eq(placements.chefId, chefId),
        inArray(placements.status, ["accepted", "confirmed"]),
        sql`${shifts.startsAt} <= ${at} AND ${shifts.endsAt} >= ${at}`,
      ),
    )
    .limit(1);
  return !!row;
}

/** Outcome of {@link proposePlacement}. `already_proposed` means a live
 * (proposed/accepted/confirmed) or finished row already exists — nothing changed, no
 * second notification fires. `proposed` covers a fresh row AND a re-proposal
 * that reset a prior rejected/cancelled/expired row back to `proposed`. */
export type ProposeResult =
  /** `warnings`: what the office should know but need not solve, in Dutch. */
  | { placementId: string; status: "proposed"; warnings: string[] }
  | { placementId: string; status: "already_proposed" }
  /** Something stands in the way (see `checkPlacement`) and no valid override was given, or no
   *  reason helps. No placement was created. `blockers` are Dutch labels for the office. */
  | { status: "blocked"; blockers: string[] };

/** P3a override: the office goes on anyway WITH a reason (audited).
 *  overriddenBy is the auth-resolved actor — NEVER from form data. */
export type ProposeOverride = { overriddenBy: string; reason: string };

/** Only these may be turned into a new offer or a new draft. */
const REOPENABLE: (typeof placements.$inferSelect)["status"][] = ["draft", "rejected", "cancelled"];

/**
 * Propose a chef for a shift. IDEMPOTENT against the
 * `placements_chef_shift_unique` (chefId, shiftId) index — re-proposing must
 * never crash the server action:
 *
 *   - No row yet            → insert a fresh `proposed` row.
 *   - Prior rejected/cancelled row → RESET it back to `proposed` (clear the
 *     responded/confirmed/cancelled stamps, refresh proposedAt/proposedBy/
 *     matchScore/notes) via `onConflictDoUpdate`.
 *   - Offer past its deadline → the same: the chef can no longer accept the old one.
 *   - Prior active row (proposed/accepted/confirmed) → no-op, returns
 *     `already_proposed` so the caller can show a friendly "al voorgesteld"
 *     message instead of throwing on the unique constraint.
 *
 * Notifications (chef + klant) only fire when a NEW proposal is actually made.
 */
export async function proposePlacement(
  shiftId: string,
  chefId: string,
  options: {
    proposedBy: string;
    matchScore?: number;
    notes?: string;
    /** The office goes on although something stands in the way. */
    override?: ProposeOverride;
    /** P3c-2 margin override: a human knowingly proposes a NEGATIVE-margin placement WITH
     *  a reason. Audit-only (margin is a business prompt, not a security gate) — recorded
     *  as placements.margin_override; the propose itself is never blocked on margin. */
    marginOverride?: ProposeOverride;
  },
): Promise<ProposeResult> {
  // Friendly guard: a still-active row means the chef is already on the table
  // for this shift. Don't reset it, don't notify twice — just report it back.
  const now = new Date();
  const current = async (conn: typeof db | TxConn) => {
    const [row] = await conn
      .select({ id: placements.id, status: placements.status, expiresAt: placements.expiresAt })
      .from(placements)
      .where(and(eq(placements.shiftId, shiftId), eq(placements.chefId, chefId)))
      .limit(1);
    const expired = row?.status === "proposed" && row.expiresAt !== null && row.expiresAt <= now;
    return row && !expired && !REOPENABLE.includes(row.status) ? row.id : null;
  };
  const existing = await current(db);
  if (existing) return { placementId: existing, status: "already_proposed" };

  // A human may push through WITH a reason (audited); the AI propose-tool passes no
  // override and can therefore never bypass a check.
  const reason = overrideReason(options.override);
  // Past this, while still 'proposed', it reads as "verlopen" and can no longer be accepted.
  const expiresAt = offerExpiresAt(now);
  const result = await withTx(async (tx): Promise<ProposeResult> => {
    await lockForPlacement(tx, { chefId, shiftId });
    const [shift] = await tx.select({ status: shifts.status }).from(shifts).where(eq(shifts.id, shiftId)).limit(1);
    // Nobody works a cancelled shift, so no reason gets past this one.
    if (shift?.status === "cancelled") return { status: "blocked", blockers: ["dienst is geannuleerd"] };
    const { refused, blockers, warnings } = officeVerdict(
      (await checkPlacement(tx, shiftId, [chefId])).get(chefId) ?? [],
      reason,
    );
    if (refused) return { status: "blocked", blockers };

    // Insert-or-reset on the unique (chefId, shiftId) target. A prior
    // rejected/cancelled/expired row is reset to a clean `proposed` state.
    const [placement] = await tx
      .insert(placements)
      .values({
        shiftId,
        chefId,
        status: "proposed",
        proposedBy: options.proposedBy,
        matchScore: options.matchScore ?? null,
        notes: options.notes ?? null,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: [placements.chefId, placements.shiftId],
        set: {
          status: "proposed",
          proposedAt: now,
          proposedBy: options.proposedBy,
          matchScore: options.matchScore ?? null,
          notes: options.notes ?? null,
          // Clear the prior lifecycle stamps so the timeline restarts cleanly.
          respondedAt: null,
          confirmedAt: null,
          cancelledAt: null,
          completedAt: null,
          // A fresh offer is unseen again, with a fresh deadline, and there is nothing it differs from.
          seenAt: null,
          expiresAt,
          changedFrom: null,
          beforeDraft: null,
          updatedAt: now,
        },
        setWhere: or(
          inArray(placements.status, REOPENABLE),
          and(eq(placements.status, "proposed"), lte(placements.expiresAt, now)),
        ),
      })
      .returning({ id: placements.id });
    // Somebody else was first: the row went live after the check above.
    if (!placement) return { placementId: (await current(tx))!, status: "already_proposed" };

    // Why the office went on anyway, next to the normal propose trail. Labels only, no PII.
    if (blockers.length > 0) {
      await recordAuditCore(
        {
          userId: options.override!.overriddenBy,
          action: "placements.compliance_override",
          resource: "placements",
          resourceId: placement.id,
          after: { reason, blockers, phase: "propose" },
        },
        tx,
      );
    }
    // Move shift to "open" if it was still in "request"
    await tx
      .update(shifts)
      .set({ status: "open", updatedAt: now })
      .where(and(eq(shifts.id, shiftId), eq(shifts.status, "request")));
    return { placementId: placement.id, status: "proposed", warnings };
  });
  if (result.status !== "proposed") return result;
  const { placementId } = result;

  // P3c-2: record a margin override (a human knowingly proposed at negative margin with a
  // reason). Audit-only — margin is a business judgement, not a hard gate; the propose
  // already happened. Creates the deliberate-loss trail. No PII.
  if (options.marginOverride && overrideReason(options.marginOverride)) {
    await recordAuditCore({
      userId: options.marginOverride.overriddenBy,
      action: "placements.margin_override",
      resource: "placements",
      resourceId: placementId,
      after: { reason: options.marginOverride.reason.trim(), phase: "propose" },
    }).catch((e) => console.error("[propose] margin override audit failed:", e));
  }

  await sendProposalNotifications(placementId).catch((e) =>
    console.error("[propose] notification(s) failed:", e),
  );

  return result;
}

/**
 * Fire the proposal notifications for ONE placement: the chef's invitation mail,
 * the klant's "voorgestelde chef" mail (via recipientsForClient), and the klant
 * in-app notification — each tracked with recordEmailMessage. Publishing a week does not come
 * here: `publishDraftsForPeriod` sends one mail per chef and per klant for the whole week.
 * Best-effort: callers wrap in `.catch` — a mail failure must never roll back the placement.
 */
export async function sendProposalNotifications(placementId: string): Promise<void> {
  const placement = await db.query.placements.findFirst({ where: eq(placements.id, placementId) });
  if (!placement) return;
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, placement.chefId) });
  const shift = await db.query.shifts.findFirst({ where: eq(shifts.id, placement.shiftId) });
  if (!shift) return;
  const client = await db.query.clients.findFirst({ where: eq(clients.id, shift.clientId) });
  const role = formatShiftRole(shift.roleNeeded);
  const rateCents = placement.chefRateCents ?? shift.chefRateCents;

  // 1. Chef email
  if (chef?.email) {
    const placementUrl = `${env.NEXT_PUBLIC_APP_URL}/chef/shifts/${placementId}`;
    const send = await sendEmail({
      to: chef.email,
      subject: `Nieuwe shift bij ${client?.companyName ?? "een klant"} — ${role}`,
      react: ShiftProposedEmail({
        chefName: chef.fullName,
        clientName: client?.companyName ?? "Onze klant",
        shiftWhen: formatShiftWhen(shift.startsAt, shift.endsAt),
        shiftRole: role,
        shiftCity: shift.city,
        shiftRateEur: rateCents ? rateCents / 100 : null,
        shiftNotes: shift.chefVisibleNotes,
        answerBefore: answerBefore(placement.expiresAt, shift.startsAt),
        placementUrl,
      }),
    });
    // PR-AUDIT-4: track the chef-proposal send (parity with the klant email).
    if (send.ok) {
      await recordEmailMessage({
        providerMessageId: send.id,
        toEmail: chef.email,
        template: "ShiftProposedEmail",
        eventKey: "shift_proposed",
        entityType: "placements",
        entityId: placementId,
        userId: chef.userId ?? undefined,
      });
    }
  }

  // 1b. Chef in-app + phone (CHEF-14/15): the new-shift alert lands on their
  //     phone (push + WhatsApp are dark until their flags; the bell always lands).
  //     CHEF-PR4 "niet storen": if the chef is mid-shift right now, the offer still
  //     hits their inbox (the bell) but we don't buzz them (no push/WhatsApp) —
  //     dark-launched via DND_DURING_SHIFT_ENABLED.
  if (chef?.userId) {
    const quiet =
      env.DND_DURING_SHIFT_ENABLED === "true" && (await chefIsInActiveShift(chef.id));
    await notifyUser({
      userId: chef.userId,
      type: "shift_proposed",
      title: `Nieuwe shift bij ${client?.companyName ?? "een klant"}`,
      body: `${role} — ${formatShiftWhen(shift.startsAt, shift.endsAt)}`,
      actionUrl: `/chef/shifts/${placementId}`,
      entityType: "placements",
      entityId: placementId,
      push: !quiet,
      ...(quiet
        ? {}
        : {
            whatsapp: {
              template: "chef_nieuwe_dienst",
              params: {
                voornaam: (chef.fullName ?? "chef").split(" ")[0],
                klant: client?.companyName ?? "een klant",
                datum: formatShiftWhen(shift.startsAt, shift.endsAt),
              },
            },
          }),
    });
  }

  // 2. Klant email + notification (PR-KLANT-3) — they see the proposed chef on
  //    the hub and can send a comment before it's confirmed.
  if (client) {
    const hubUrl = `${env.NEXT_PUBLIC_APP_URL}/client/shifts/${shift.id}`;
    const to = await recipientsForClient(client.id, "chef_proposed");
    if (to.length > 0 && chef) {
      const send = await sendEmail({
        to,
        subject: `Voorgestelde chef voor ${role} — ${formatShiftWhen(shift.startsAt, shift.endsAt)}`,
        react: ChefProposedKlantEmail({
          contactName: client.contactName,
          companyName: client.companyName,
          chefName: chef.fullName,
          chefVakniveau: chef.vakniveau && formatChefRole(chef.vakniveau),
          chefYears: chef.yearsExperience,
          shiftWhen: formatShiftWhen(shift.startsAt, shift.endsAt),
          shiftRole: role,
          hubUrl,
        }),
      });
      if (send.ok) {
        for (const addr of to) {
          await recordEmailMessage({
            providerMessageId: send.id,
            toEmail: addr,
            template: "ChefProposedKlantEmail",
            eventKey: "chef_proposed",
            entityType: "placements",
            entityId: placementId,
          });
        }
      }
    }
    if (client.userId) {
      await createNotification({
        userId: client.userId,
        type: "chef_proposed",
        title: `Voorgestelde chef voor ${role}`,
        body: "Bekijk het voorstel en stuur eventueel een opmerking.",
        actionUrl: `/client/shifts/${shift.id}`,
        entityType: "placements",
        entityId: placementId,
      });
    }
  }
}

/**
 * Planbord "concept" insert — place a chef onto a shift as a private DRAFT.
 * Same idempotent conflict-safety as proposePlacement (the unique (chefId,
 * shiftId) index) but: status = 'draft', NO notifications, NO shift recompute —
 * a draft is invisible to chef + klant and to shift-status until "Publiceer".
 * Refuses to overwrite a live or finished row.
 *
 * A person may draft anything that a reason could allow: the findings come back, and
 * publishing asks again. A program may not: `pickedByProgram` keeps out every chef
 * somebody should look at first. It also leaves a concept that is there alone, and adds
 * nobody to a shift that has a chef for every place (`no_place`), also when two people
 * fill the same week at the same moment. `onlyIfFree` is that last part for a person.
 *
 * An older refusal or cancellation in the same row is kept: see `concept-rows.ts`.
 */
export type DraftResult =
  | { placementId: string; status: "draft"; findings: Finding[] }
  | { placementId: string; status: "already_active" }
  | { placementId: null; status: "shift_cancelled" | "no_place" }
  | { placementId: null; status: "refused"; findings: Finding[] };

export async function draftPlacement(
  shiftId: string,
  chefId: string,
  options: { proposedBy: string; matchScore?: number; notes?: string; pickedByProgram?: boolean; onlyIfFree?: boolean },
): Promise<DraftResult> {
  const onlyIfFree = options.onlyIfFree || options.pickedByProgram;
  return withTx(async (tx): Promise<DraftResult> => {
    const current = () =>
      tx
        .select({ id: placements.id, status: placements.status })
        .from(placements)
        .where(and(eq(placements.shiftId, shiftId), eq(placements.chefId, chefId)));
    await lockForPlacement(tx, { chefId, shiftId });
    const [shift] = await tx
      .select({ status: shifts.status, headcount: shifts.headcount })
      .from(shifts)
      .where(eq(shifts.id, shiftId))
      .limit(1);
    if (shift?.status === "cancelled") return { placementId: null, status: "shift_cancelled" };

    const [existing] = await current();
    if (existing && (!REOPENABLE.includes(existing.status) || (onlyIfFree && existing.status === "draft"))) {
      return { placementId: existing.id, status: "already_active" };
    }
    if (onlyIfFree && shift) {
      const taken = await tx.$count(
        placements,
        and(eq(placements.shiftId, shiftId), inArray(placements.status, ["draft", "proposed", "accepted", "confirmed"])),
      );
      if (taken >= shift.headcount) return { placementId: null, status: "no_place" };
    }

    const checked = await checkPlacement(tx, shiftId, [chefId], { alsoCount: ["draft", "proposed"] });
    const findings = checked.get(chefId) ?? [];
    const refuses = options.pickedByProgram ? programPassesOver : (f: Finding) => f.weight === "stop";
    if (findings.some(refuses)) return { placementId: null, status: "refused", findings };

    const now = new Date();
    const [placement] = await tx
      .insert(placements)
      .values({
        shiftId,
        chefId,
        status: "draft",
        proposedBy: options.proposedBy,
        matchScore: options.matchScore ?? null,
        notes: options.notes ?? null,
      })
      .onConflictDoUpdate({
        target: [placements.chefId, placements.shiftId],
        set: {
          status: "draft",
          proposedBy: options.proposedBy,
          matchScore: options.matchScore ?? null,
          notes: options.notes ?? null,
          // Re-drafting a prior rejected/cancelled row clears its lifecycle stamps.
          respondedAt: null,
          confirmedAt: null,
          cancelledAt: null,
          completedAt: null,
          changedFrom: null,
          beforeDraft: keptAnswer,
          updatedAt: now,
        },
        setWhere: inArray(placements.status, REOPENABLE),
      })
      .returning({ id: placements.id });
    // Between the check and this write the chef got a live offer: leave that alone.
    if (!placement) return { placementId: (await current())[0]!.id, status: "already_active" };
    return { placementId: placement.id, status: "draft", findings };
  });
}
