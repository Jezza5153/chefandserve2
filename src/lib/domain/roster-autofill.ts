/**
 * Planbord "Vul de week" — auto-draft the week's open slots (PR-PLANBORD-3).
 *
 * Greedy assignment over the SAME matching brain the rail uses
 * (findMatchesForShift): walk the period's shifts earliest-first, and for each
 * open slot pick the best AVAILABLE chef — re-querying per slot so a chef just
 * drafted is excluded from an overlapping slot (the 'draft' conflict wiring) and
 * is never placed twice on one shift. A light fairness tiebreak spreads load:
 * among candidates within 12 pts of the best, take the least-assigned this pass.
 *
 * Nobody looks at a pick before it is there. So a chef about whom somebody should
 * think first is left out and counted (`programPassesOver`): too little rest or too
 * many hours by law, papers, the client's block list, "niet meer bij deze klant" of the office.
 *
 * Picks land as DRAFTS (concepts) — invisible to chef + klant until the planner
 * reviews and hits Publiceer. Deterministic today; the LLM/embedding scorer can
 * swap in behind findMatchesForShift later with NO change here.
 */
import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { draftPlacement, findMatchesForShift } from "@/lib/domain/matching";
import { programPassesOver, type Finding, type FindingKind } from "@/lib/domain/placement-guard";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc, weekdayOfKey } from "@/lib/dutch-time";

/** Live placements (draft/proposed/accepted/confirmed) per shift — grouped query + Map.
 *  ⚠ Never compute this as a correlated subquery in a select PROJECTION: drizzle+neon-http
 *  renders those uncorrelated (always 0 — verified in the W3 idempotency E2E). */
async function liveCounts(shiftIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (shiftIds.length === 0) return map;
  const counts = await db
    .select({ shiftId: placements.shiftId, n: sql<number>`count(*)::int` })
    .from(placements)
    .where(
      and(
        inArray(placements.shiftId, shiftIds),
        inArray(placements.status, ["draft", "proposed", "accepted", "confirmed"]),
      ),
    )
    .groupBy(placements.shiftId);
  for (const c of counts) map.set(c.shiftId, Number(c.n));
  return map;
}

/** How many chefs were left out, by the heaviest thing in the way. A chef counts once. */
export type PassedOver = Partial<Record<FindingKind, number>>;

/** `out`: per chef what was found the first time. */
function countPassedOver(out: Map<string, FindingKind>): PassedOver {
  const counts: PassedOver = {};
  for (const kind of out.values()) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}

function passOver(out: Map<string, FindingKind>, chefId: string, findings: Finding[]): void {
  const why = findings.find(programPassesOver);
  // A full shift says nothing about the chef.
  if (why && why.kind !== "full" && !out.has(chefId)) out.set(chefId, why.kind);
}

export type Place = { shiftId: string; client: string; startsAt: Date; role: string };
/** A concept that was made. `why`: what speaks for this chef. */
export type Pick = Place & { placementId: string; chefId: string; chefName: string; why: string[] };
/** A shift that still misses `open` chefs, with who came closest and what is in the way. */
export type EmptyPlace = Place & { open: number; closest: { chefName: string; why: string }[] };

const PLACE = { shiftId: shifts.id, client: clients.companyName, startsAt: shifts.startsAt, role: shifts.roleNeeded };

/** At most two, the best first. That a shift is full says nothing about the chef. */
function cameClose(ranked: { chefName: string; findings: Finding[] }[]): EmptyPlace["closest"] {
  return ranked
    .flatMap(({ chefName, findings }) => {
      const why = findings.find((f) => programPassesOver(f) && f.kind !== "full");
      return why ? [{ chefName, why: why.label }] : [];
    })
    .slice(0, 2);
}

export type AutofillResult = {
  /** Concepts created this pass. */
  filled: number;
  /** Total open slots in the period before the pass. */
  openSlotsBefore: number;
  /** Distinct shifts that got at least one concept. */
  shiftsTouched: number;
  /** Chefs who fitted better than the one that was picked, or the only ones who fitted. */
  passedOver: PassedOver;
  picks: Pick[];
  empty: EmptyPlace[];
};

export async function autofillWeek(args: {
  startUtc: Date;
  endUtc: Date;
  actorUserId: string;
}): Promise<AutofillResult> {
  const rows = await db
    .select({ ...PLACE, headcount: shifts.headcount })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        gte(shifts.startsAt, args.startUtc),
        lt(shifts.startsAt, args.endUtc),
        sql`${shifts.status} not in ('cancelled','completed')`,
      ),
    )
    .orderBy(asc(shifts.startsAt), asc(shifts.id));

  // ⚠ Live counts via grouped query + Map — a correlated subquery in the PROJECTION renders
  // uncorrelated (always 0) under drizzle+neon-http, which made autofill non-idempotent and
  // over-fill already-full shifts (found in the W3 idempotency E2E).
  const liveByShift = await liveCounts(rows.map((r) => r.shiftId));

  const openShifts = rows
    .map(({ headcount, ...place }) => ({ place, id: place.shiftId, open: Math.max(0, headcount - (liveByShift.get(place.shiftId) ?? 0)) }))
    .filter((s) => s.open > 0);
  const openSlotsBefore = openShifts.reduce((a, s) => a + s.open, 0);

  const picks: Pick[] = [];
  const empty: EmptyPlace[] = [];
  const assigned = new Map<string, number>(); // chefId → # assigned this pass
  const passed = new Map<string, FindingKind>();

  for (const shift of openShifts) {
    for (let slot = 0; slot < shift.open; slot++) {
      // Re-query each slot: a chef drafted a moment ago is now excluded from this
      // shift (already-placed) and from any overlapping shift (draft conflict).
      const ranked = await findMatchesForShift(shift.id, { limit: Infinity, alsoCount: ["draft", "proposed"] });
      const matches = ranked.filter((m) => !m.findings.some(programPassesOver)).slice(0, 6);
      const ahead = matches[0] ? ranked.indexOf(matches[0]) : ranked.length;
      ranked.forEach((m, i) => {
        // A chef the office does not want there stands at the end of the list, however well he fits.
        const sentBack = matches[0] && m.score >= matches[0].score && m.findings.some((f) => f.kind === "office_rule");
        if (i < ahead || sentBack) passOver(passed, m.chef.id, m.findings);
      });
      if (matches.length === 0) {
        const closest = cameClose(ranked.map((m) => ({ chefName: m.chef.fullName, findings: m.findings })));
        empty.push({ ...shift.place, open: shift.open - slot, closest });
        break; // nobody fits this shift right now
      }

      // Fairness: within 12 pts of the best, prefer the least-loaded chef.
      const best = matches[0].score;
      const band = matches.filter((m) => m.score >= best - 12);
      band.sort((a, b) => (assigned.get(a.chef.id) ?? 0) - (assigned.get(b.chef.id) ?? 0));
      const pick = band[0];

      const res = await draftPlacement(shift.id, pick.chef.id, {
        proposedBy: args.actorUserId,
        matchScore: pick.score,
        pickedByProgram: true,
      });
      if (res.status !== "draft") break; // somebody else was planning too (defensive) — next shift
      picks.push({ ...shift.place, placementId: res.placementId, chefId: pick.chef.id, chefName: pick.chef.fullName, why: pick.reasons });
      assigned.set(pick.chef.id, (assigned.get(pick.chef.id) ?? 0) + 1);
    }
  }

  const shiftsTouched = new Set(picks.map((p) => p.shiftId)).size;
  return { filled: picks.length, openSlotsBefore, shiftsTouched, passedOver: countPassedOver(passed), picks, empty };
}

/* ----- "Kopieer vorige week" (PR-PLANBORD-9) ------------------------------- */

/** Amsterdam weekday (0=Sun … 6=Sat) — same for a shift and its −7d twin. */
const amsWeekday = (d: Date | string) => weekdayOfKey(amsterdamDayKey(d));

/** The same Dutch midnight a week earlier. */
const aWeekBefore = (edge: Date) => amsterdamMidnightUtc(addDaysToKey(amsterdamDayKey(edge), -7));

export type CopyResult = {
  /** Concepts created from last week. */
  filled: number;
  /** Distinct shifts that got at least one concept. */
  matchedShifts: number;
  /** Open slots in the period before the copy. */
  openSlotsBefore: number;
  /** Chefs of last week who cannot come back this week. */
  passedOver: PassedOver;
  picks: Pick[];
  /** `closest`: only out of the chefs of last week. */
  empty: EmptyPlace[];
};

/**
 * Seed this week's open slots from LAST week's roster: for each open shift, find
 * last week's placement(s) on the same (klant, weekday, rol) and draft that chef
 * as a CONCEPT — the "same chef every Friday at Hotel X" pattern. Drafts only. A chef
 * who is away or busy that day, or about whom somebody should think first, is left out
 * and counted.
 */
export async function copyLastWeek(args: {
  startUtc: Date;
  endUtc: Date;
  actorUserId: string;
}): Promise<CopyResult> {
  const prevStart = aWeekBefore(args.startUtc);
  const prevEnd = aWeekBefore(args.endUtc);

  // This week's shifts that still have open slots.
  const thisRows = await db
    .select({ ...PLACE, clientId: shifts.clientId, headcount: shifts.headcount })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        gte(shifts.startsAt, args.startUtc),
        lt(shifts.startsAt, args.endUtc),
        sql`${shifts.status} not in ('cancelled','completed')`,
      ),
    )
    .orderBy(asc(shifts.startsAt), asc(shifts.id));

  // Same projection-subquery fix as autofillWeek — grouped counts via liveCounts().
  const liveByShift = await liveCounts(thisRows.map((r) => r.shiftId));

  const openShifts = thisRows
    .map(({ clientId, headcount, ...place }) => ({
      place,
      id: place.shiftId,
      key: `${clientId}|${amsWeekday(place.startsAt)}|${place.role}`,
      open: Math.max(0, headcount - (liveByShift.get(place.shiftId) ?? 0)),
    }))
    .filter((s) => s.open > 0);
  const openSlotsBefore = openShifts.reduce((a, s) => a + s.open, 0);
  if (openShifts.length === 0) return { filled: 0, matchedShifts: 0, openSlotsBefore: 0, passedOver: {}, picks: [], empty: [] };

  // Last week: who worked what (klant, weekday, rol) → ordered chef list.
  const prevRows = await db
    .select({
      chefId: placements.chefId,
      chefName: chefs.fullName,
      clientId: shifts.clientId,
      startsAt: shifts.startsAt,
      roleNeeded: shifts.roleNeeded,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(
      and(
        gte(shifts.startsAt, prevStart),
        lt(shifts.startsAt, prevEnd),
        inArray(placements.status, ["proposed", "accepted", "confirmed", "completed"]),
      ),
    )
    .orderBy(asc(shifts.startsAt), asc(placements.proposedAt));

  const nameOf = new Map(prevRows.map((r) => [r.chefId, r.chefName]));
  const byKey = new Map<string, string[]>();
  for (const r of prevRows) {
    const key = `${r.clientId}|${amsWeekday(r.startsAt)}|${r.roleNeeded}`;
    const arr = byKey.get(key) ?? [];
    if (!arr.includes(r.chefId)) arr.push(r.chefId);
    byKey.set(key, arr);
  }

  const picks: Pick[] = [];
  const empty: EmptyPlace[] = [];
  const passed = new Map<string, FindingKind>();
  const cameBack = new Set<string>();
  for (const s of openShifts) {
    let slotsLeft = s.open;
    const refused: { chefName: string; findings: Finding[] }[] = [];
    for (const chefId of byKey.get(s.key) ?? []) {
      if (slotsLeft <= 0) break;
      const place = `${s.key}|${chefId}`;
      const res = await draftPlacement(s.id, chefId, { proposedBy: args.actorUserId, pickedByProgram: true });
      if (res.status === "draft") {
        slotsLeft--;
        picks.push({ ...s.place, placementId: res.placementId, chefId, chefName: nameOf.get(chefId)!, why: ["stond er een week eerder ook"] });
        cameBack.add(place);
      } else if (res.status === "no_place") {
        slotsLeft = 0; // somebody else filled it meanwhile
      } else if (res.status === "refused" && !cameBack.has(place)) {
        // The early and the late shift of one day share a key: nobody missed a chef who has the other one.
        passOver(passed, chefId, res.findings);
        refused.push({ chefName: nameOf.get(chefId)!, findings: res.findings });
      }
    }
    if (slotsLeft > 0) empty.push({ ...s.place, open: slotsLeft, closest: cameClose(refused) });
  }
  const matchedShifts = new Set(picks.map((p) => p.shiftId)).size;
  return { filled: picks.length, matchedShifts, openSlotsBefore, passedOver: countPassedOver(passed), picks, empty };
}
