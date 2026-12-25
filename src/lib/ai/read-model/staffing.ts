/**
 * Staffing read-model — the assistant's "what needs me today" + "who fits this shift".
 * Wraps the existing planner-intel + matching engines. Match results carry the FULL chef
 * row (PII + bulk); shapeMatch strips that to brain-safe display fields + the deterministic
 * match signals (score/reasons/warnings) the matching engine already produced.
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { chefsOfPlacements, clientsOfShifts } from "@/lib/ai/read-model/ids";
import { db } from "@/lib/db/client";
import { chefAvailability, chefs, clients, placements, shifts } from "@/lib/db/schema";
import { countFacts, type By } from "@/lib/domain/facts";
import { matchVerdict } from "@/lib/domain/match-verdict";
import {
  factsAdjust,
  rankChefsForShift,
  fitsLevel,
  scoreChefForShift,
  type MatchResult,
} from "@/lib/domain/matching";
import { checkPlacement, officeVerdict, rulesInWords } from "@/lib/domain/placement-guard";
import { getPlannerCockpit, type UrgentShift } from "@/lib/domain/planner-intel";
import { estimateMargin } from "@/lib/domain/travel";
import { getMoneyAssumptions } from "@/lib/business-settings";
import { parseDutchDateTime } from "@/lib/dutch-time";
import { formatChefRole, formatShiftRole } from "@/lib/labels";

function shapeMatch(m: Pick<MatchResult, "chef" | "score" | "reasons" | "warnings" | "findings">) {
  const check = matchVerdict(m);
  return {
    chefId: m.chef.id,
    chefName: m.chef.fullName,
    vakniveau: formatChefRole(m.chef.vakniveau),
    city: m.chef.city,
    // CHEF-CTA: when the assistant FINDS a chef, the answer must end in an action —
    // "bel of app 'm nu". These shapes feed OWNER/PLANNER-only tools (suggest_chefs /
    // match_requirement / planner.cockpit — portal registries never see them), and the
    // playbook prints the number on the web channel only. Phone is not a BSN/IBAN-class
    // value, but it IS personal data: never let these shapes reach a klant/chef surface.
    phone: m.chef.phone,
    score: m.score,
    reasons: m.reasons,
    // The same words as on the screens, each once, the heaviest first.
    warnings: [...check.blockers.map((b) => `Staat in de weg: ${b}`), ...check.warnings, ...check.remarks],
  };
}

const shapeOpen = (s: UrgentShift, clientIds: Map<string, string>) => ({
  shiftId: s.id,
  clientId: clientIds.get(s.id),
  client: s.clientName,
  role: formatShiftRole(s.roleNeeded),
  startsAt: s.startsAt,
  headcount: s.headcount,
  confirmed: s.confirmed,
  open: s.open,
  city: s.city,
});

export async function plannerCockpit(now: Date) {
  const c = await getPlannerCockpit(now);
  const queues = [...c.toConfirm, ...c.awaitingChef];
  const [clientIds, chefIds] = await Promise.all([
    clientsOfShifts([...c.open48h.map((s) => s.id), ...queues.map((p) => p.shiftId), ...c.pendingChangeRequests.map((r) => r.shiftId)]),
    chefsOfPlacements(queues.map((p) => p.placementId)),
  ]);
  const shapeQueued = (p: (typeof queues)[number]) => ({
    ...p,
    chefId: chefIds.get(p.placementId),
    clientId: clientIds.get(p.shiftId),
    roleNeeded: formatShiftRole(p.roleNeeded),
  });
  const topMatches = c.topMatches.map((tm) => ({
    shift: shapeOpen(tm.shift, clientIds),
    suggestions: tm.matches.map(shapeMatch),
    nietMeerBijDezeKlant: tm.keptOut,
  }));
  return {
    intake: c.intake,
    acceptedUnconfirmed: c.acceptedUnconfirmed,
    open48hSlots: c.open48hSlots,
    open7dCount: c.open7dCount,
    open48h: c.open48h.map((s) => shapeOpen(s, clientIds)),
    topMatches,
    // W1 work-queues — the assistant can now answer "wat moet ik bevestigen / wie is stil?".
    // Humanized like the rest of this read-model: no raw enum labels reach the model.
    toConfirm: c.toConfirm.map(shapeQueued),
    awaitingChef: c.awaitingChef.map(shapeQueued),
    pendingChangeRequests: c.pendingChangeRequests.map((r) => ({
      ...r,
      clientId: clientIds.get(r.shiftId),
      kind: r.kind === "cancel" ? "annulering" : "wijziging",
    })),
  };
}

/** null when the shift doesn't exist — rankChefsForShift throws on a missing shift,
 *  so we guard first and let the tool return a clean "dienst bestaat niet" instead. */
/** One chef on one shift: everything that stands in the way, and everything worth knowing. Null: one of them is gone. */
export async function chefOnShift(shiftId: string, chefId: string) {
  const [[chef], [shift]] = await Promise.all([
    db.select({ name: chefs.fullName }).from(chefs).where(eq(chefs.id, chefId)),
    db.select({ id: shifts.id }).from(shifts).where(eq(shifts.id, shiftId)),
  ]);
  if (!chef || !shift) return null;
  const { blockers, warnings, final } = officeVerdict((await checkPlacement(db, shiftId, [chefId])).get(chefId) ?? [], null);
  return { chefId, chefName: chef.name, kan: blockers.length === 0, staatInDeWeg: blockers, letOp: warnings, redenHelpt: blockers.length > 0 && !final };
}

export async function suggestChefsForShift(shiftId: string, limit: number, reader: By) {
  const [shift] = await db.select({ clientId: shifts.clientId }).from(shifts).where(eq(shifts.id, shiftId)).limit(1);
  if (!shift) return null;
  const { matches, keptOut } = await rankChefsForShift(shiftId, { limit });
  // Only how many: what they say was typed by colleagues, and is read with memory.list.
  const facts = await countFacts(matches.map((m) => m.chef.id), shift.clientId, reader);
  const shaped = matches.map((m) => ({ ...shapeMatch(m), ...(facts.chefs.has(m.chef.id) && { afspraken: facts.chefs.get(m.chef.id) }) }));
  return { matches: shaped, aboutClient: facts.client, keptOut: keptOut.map((chef) => ({ chefId: chef.id, chefName: chef.fullName })) };
}

/** Shift profitability: revenue (client rate) − chef cost over the shift's duration, per
 *  chef and × headcount. Reuses the shared estimateMargin (tone ok/low/negative). null if
 *  the shift is gone; `priced:false` if rates aren't filled in. */
export async function shiftMargin(shiftId: string) {
  const [s] = await db
    .select({
      id: shifts.id,
      roleNeeded: shifts.roleNeeded,
      headcount: shifts.headcount,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      clientRateCents: shifts.clientRateCents,
      chefRateCents: shifts.chefRateCents,
      clientId: shifts.clientId,
      companyName: clients.companyName,
    })
    .from(shifts)
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, shiftId))
    .limit(1);
  if (!s) return null;

  const hoursPerChef = Math.max(
    0,
    (new Date(s.endsAt).getTime() - new Date(s.startsAt).getTime()) / 3_600_000,
  );
  const headcount = s.headcount || 1;
  const shift = {
    id: s.id,
    role: formatShiftRole(s.roleNeeded),
    clientId: s.clientId,
    client: s.companyName,
    headcount: s.headcount,
    hoursPerChef: Math.round(hoursPerChef * 10) / 10,
  };
  if (s.clientRateCents == null || s.chefRateCents == null) {
    return { shift, priced: false as const };
  }
  // CONTRIBUTIEMARGE-INDICATIE: the raw rate spread overstated margin by the
  // werkgeverslasten (sociale premies, vakantiegeld, pensioen) — exactly while the
  // owner is calibrating pricing. Uplift the chef cost by the owner-tuned assumption
  // (money-assumptions page) — but ONLY for payroll: a zzp chef invoices, the agency
  // carries no premies. When every confirmed chef on the shift is zzp, no uplift.
  // Still an INDICATIE: travel/no-show/bad debt excluded — see docs/METRICS.md.
  const assumptions = await getMoneyAssumptions();
  const placedTypes = await db
    .select({ employmentType: chefs.employmentType })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(and(eq(placements.shiftId, shiftId), inArray(placements.status, ["accepted", "confirmed", "completed"])));
  const allZzp = placedTypes.length > 0 && placedTypes.every((r) => r.employmentType === "zzp");
  const basis = allZzp
    ? "zzp — geen werkgeverslasten toegepast"
    : `incl. ${assumptions.employerChargesPct}% werkgeverslasten (payroll-aanname)`;
  const chefRateLoaded = allZzp
    ? s.chefRateCents
    : Math.round(s.chefRateCents * (1 + assumptions.employerChargesPct / 100));
  const per = estimateMargin({
    clientRateCents: s.clientRateCents,
    chefRateCents: chefRateLoaded,
    hours: hoursPerChef,
    travelCents: 0,
  });
  const toEur = (c: number) => Math.round(c / 100);
  return {
    shift,
    priced: true as const,
    basis,
    tone: per.tone,
    perChef: {
      revenueEur: toEur(per.revenueCents),
      chefCostEur: toEur(per.chefCostCents),
      marginEur: toEur(per.marginCents),
    },
    total: {
      revenueEur: toEur(per.revenueCents * headcount),
      chefCostEur: toEur(per.chefCostCents * headcount),
      marginEur: toEur(per.marginCents * headcount),
    },
  };
}

/* ============================================================================
 * chefs.match_requirement — rank chefs against a REQUIREMENT, with no shift row.
 *
 * findMatchesForShift(shiftId) was the only scored entry point, so the assistant could
 * only rank chefs for work that already existed in the database. Somebody exploring
 * ("wie kan zaterdag in Rotterdam patisserie?") had no tool at all and fell back to a
 * rating-sorted substring list.
 *
 * Nothing is re-implemented here: scoreChefForShift(chef, shift) is already pure over a
 * ScorableShift literal, so this builds that literal from the requirement and reuses the
 * exact same weights, reasons and warnings the shift path produces.
 *
 * The other half is the near-miss tier. findMatchesForShift discards excluded candidates
 * inside its loop, so "geen passende chefs" dead-ends and a planner has to guess which
 * constraint to drop. Here every exclusion is recorded WITH its cause and returned, so the
 * answer can be "0 voldoen aan alles; 3 behalve beschikbaarheid".
 * ========================================================================== */

export type ChefRequirement = {
  /** vakniveau key — the one genuinely required field (it is the scorer's hard gate). */
  roleNeeded: string;
  /** ISO date (YYYY-MM-DD). Enables the availability-block and double-booking checks. */
  date?: string;
  city?: string;
  segment?: string;
  minExperience?: number;
  languageRequired?: string;
  maxRateCents?: number;
  skillTags?: string[];
  /** Applies this klant's favourite/blocked lists, what the office agreed about it and their venue coordinates. */
  clientId?: string;
  limit?: number;
};

export type RequirementMatch = ReturnType<typeof shapeMatch>;
export type NearMiss = { chefId: string; chefName: string; blockedBy: string };

const REASON_LABEL: Record<string, string> = {
  vakniveau: "verkeerd vakniveau",
  noLevel: "geen vakniveau ingevuld",
  city: "woont niet in de gevraagde plaats",
  skills: "mist de gevraagde vaardigheid",
  availability: "die dag geblokkeerd",
  doubleBooked: "al ingepland op een overlappende dienst",
  rate: "tarief boven het budget",
  language: "spreekt de gevraagde taal niet",
  experience: "te weinig jaren ervaring",
};

export async function matchChefsToRequirement(req: ChefRequirement): Promise<{
  matches: RequirementMatch[];
  nearMisses: NearMiss[];
  notes: string[];
}> {
  const notes: string[] = [];
  const limit = Math.min(Math.max(req.limit ?? 8, 1), 20);
  const tags = req.skillTags?.filter(Boolean) ?? [];

  // The klant's own signals, when the requirement is tied to one.
  let client: { favoriteChefIds: string[] | null; blockedChefIds: string[] | null } | null = null;
  // Coordinates live on SHIFTS (geocoded from the klant address), not on clients. With no
  // shift row we borrow the klant's most recent geocoded shift — same venue, so it is a fair
  // stand-in for the travel-radius check. Without it, radius simply does not apply.
  let venue: { latitude: string | null; longitude: string | null } = { latitude: null, longitude: null };
  if (req.clientId) {
    const [c] = await db
      .select({ favoriteChefIds: clients.favoriteChefIds, blockedChefIds: clients.blockedChefIds })
      .from(clients)
      .where(eq(clients.id, req.clientId))
      .limit(1);
    client = c ?? null;

    const [v] = await db
      .select({ latitude: shifts.latitude, longitude: shifts.longitude })
      .from(shifts)
      .where(and(eq(shifts.clientId, req.clientId), sql`${shifts.latitude} is not null`))
      .orderBy(desc(shifts.startsAt))
      .limit(1);
    if (v) venue = v;
  }

  // Only the universal predicates go into SQL. Every REQUIREMENT is applied in the loop
  // below, on purpose: a chef filtered out by SQL can never appear as a near-miss, and the
  // near-miss tier is the whole point of this tool — an empty result must be able to say
  // WHICH constraint emptied it. At a few hundred chefs the extra rows are free; if the
  // roster grows past a few thousand, push city/skillTags back into SQL and accept that
  // those two stop being reportable.
  const candidates = await db
    .select()
    .from(chefs)
    .where(and(isNull(chefs.deletedAt), sql`${chefs.status} in ('active', 'onboarding')`))
    .orderBy(chefs.fullName, chefs.id);
  if (candidates.length === 0) {
    return { matches: [], nearMisses: [], notes: ["Er zijn geen inzetbare chefs in het bestand."] };
  }

  // Availability + double-booking only mean anything once we know the day.
  const blockedSet = new Set<string>();
  const conflictSet = new Set<string>();
  const conceptSet = new Set<string>();
  const day = req.date?.slice(0, 10);
  if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const blocked = await db
      .select({ chefId: chefAvailability.chefId })
      .from(chefAvailability)
      .where(and(sql`${chefAvailability.date} = ${day}::date`, eq(chefAvailability.available, false)));
    for (const r of blocked) blockedSet.add(r.chefId);

    // Whole-day overlap: we have no clock times on a bare requirement, so any yes that day
    // counts as a conflict. Deliberately conservative. A concept is only something to know:
    // nobody promised that shift yet.
    const conflicts = await db
      .select({ chefId: placements.chefId, status: placements.status })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(
        and(
          inArray(placements.status, ["draft", "accepted", "confirmed"]),
          sql`(${shifts.startsAt} at time zone 'Europe/Amsterdam')::date = ${day}::date`,
        ),
      );
    for (const r of conflicts) (r.status === "draft" ? conceptSet : conflictSet).add(r.chefId);

    notes.push(
      "Beschikbaarheid sluit alleen chefs uit die die dag zélf geblokkeerd hebben — géén blokkade betekent 'niet bekend', niet 'zeker vrij'.",
    );
  } else if (req.date) {
    notes.push(`Kon niet op beschikbaarheid filteren: "${req.date}" is geen geldige datum.`);
  }

  // The literal the pure scorer already understands.
  const scorable = {
    roleNeeded: req.roleNeeded,
    segment: req.segment ?? null,
    city: req.city ?? null,
    minExperience: req.minExperience ?? null,
    languageRequired: req.languageRequired ?? null,
    latitude: venue.latitude,
    longitude: venue.longitude,
  };

  const favourite = new Set(client?.favoriteChefIds ?? []);
  const blockedByKlant = new Set(client?.blockedChefIds ?? []);
  const rules = req.clientId
    ? await rulesInWords(db, candidates.map((c) => c.id), [req.clientId], (day && parseDutchDateTime(day, "12:00")) || new Date())
    : [];
  const ruleByChef = new Map(rules.map((r) => [r.chefId, r]));

  const scored: { chef: (typeof candidates)[number]; score: number; reasons: string[]; warnings: string[] }[] = [];
  const nearMisses: NearMiss[] = [];
  /** Another trade or no level is not nearly right, so these come after the others. */
  const wrongLevel: NearMiss[] = [];

  for (const chef of candidates) {
    const miss = (blockedBy: string): NearMiss => ({ chefId: chef.id, chefName: chef.fullName, blockedBy });
    const drop = (why: keyof typeof REASON_LABEL) => {
      nearMisses.push(miss(REASON_LABEL[why]));
    };

    // The same gate as findMatchesForShift.
    if (!fitsLevel(chef.vakniveau, req.roleNeeded)) {
      wrongLevel.push(miss(chef.vakniveau ? REASON_LABEL.vakniveau : REASON_LABEL.noLevel));
      continue;
    }
    if (blockedByKlant.has(chef.id)) {
      nearMisses.push(miss("door deze klant geblokkeerd"));
      continue;
    }
    const rule = ruleByChef.get(chef.id);
    if (rule?.effect === "block") {
      nearMisses.push(miss(rule.named));
      continue;
    }
    if (blockedSet.has(chef.id)) { drop("availability"); continue; }
    if (conflictSet.has(chef.id)) { drop("doubleBooked"); continue; }

    if (req.city?.trim() && !(chef.city ?? "").toLowerCase().includes(req.city.trim().toLowerCase())) {
      drop("city"); continue;
    }
    if (tags.length && !(chef.skillTags ?? []).some((t) => tags.includes(t))) {
      drop("skills"); continue;
    }

    // Missing data must never read as "meets the requirement". If we cannot verify a hard
    // constraint we keep the chef but flag it, rather than silently passing them (the bug
    // in the shift path, where a chef with no languages recorded passes a language
    // requirement without even a warning).
    const unverified: string[] = [];

    if (typeof req.maxRateCents === "number") {
      if (chef.hourlyRateMinCents == null) unverified.push("tarief onbekend");
      else if (chef.hourlyRateMinCents > req.maxRateCents) { drop("rate"); continue; }
    }

    if (typeof req.minExperience === "number") {
      if (chef.yearsExperience == null) unverified.push("ervaring onbekend");
      else if (chef.yearsExperience < req.minExperience) { drop("experience"); continue; }
    }

    if (req.languageRequired?.trim()) {
      const want = req.languageRequired.trim().toLowerCase();
      const langs = (chef.languages ?? []).map((l) => l.toLowerCase());
      if (langs.length === 0) unverified.push("talen niet ingevuld");
      else if (!langs.some((l) => l.includes(want) || want.includes(l))) { drop("language"); continue; }
    }

    const { score, reasons, warnings } = scoreChefForShift(chef, scorable);
    scored.push({
      chef,
      score: factsAdjust(favourite.has(chef.id) ? Math.min(100, Math.round(score * 1.1)) : score, rule),
      reasons: rule?.effect === "boost" ? [rule.named, ...reasons] : reasons,
      warnings: [
        ...(rule?.effect === "penalty" ? [rule.named] : []),
        ...(conceptSet.has(chef.id) ? ["staat die dag als concept op een andere dienst"] : []),
        ...warnings,
        ...(unverified.length ? [`Niet te toetsen: ${unverified.join(', ')}`] : []),
      ],
    });
  }

  scored.sort((a, b) => b.score - a.score || (b.chef.ratingCount ?? 0) - (a.chef.ratingCount ?? 0) || a.chef.fullName.localeCompare(b.chef.fullName));

  if (typeof req.maxRateCents === "number") {
    notes.push("Chefs zonder tarief in het profiel zijn niet op budget getoetst — zie hun waarschuwing.");
  }

  return {
    // Without a shift there is nothing to check: what is known about the day stands above.
    matches: scored.slice(0, limit).map((m) => shapeMatch({ ...m, findings: [] })),
    nearMisses: [...nearMisses, ...wrongLevel].slice(0, 12),
    notes,
  };
}
