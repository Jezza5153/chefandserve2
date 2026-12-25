/**
 * Intel read-models for the owner assistant — PR-INTEL-P4. Wrap the hardened
 * domain intel (src/lib/domain/intel.ts) into AI-consumable shapes: roles
 * humanised, cents → whole euros, the notes of the office + AI pair-summary
 * passed straight through. No fabrication — every field is observed, captured, or
 * written by the office. Tools call THESE, not the domain directly.
 */
import { chefsOfClient, clientsOfChef } from "@/lib/ai/read-model/ids";
import {
  getChefIntelSnapshot,
  getClientIntelSnapshot,
  getMatchIntel,
} from "@/lib/domain/intel";
import { formatChefRole } from "@/lib/labels";

/** Full intel on one chef — judgment + patterns + decline signals + reactivation. */
export async function chefIntelForAi(chefId: string) {
  const [s, clientIds] = await Promise.all([getChefIntelSnapshot(chefId), clientsOfChef(chefId)]);
  if (!s) return null;
  return {
    brein: s.brein, // best ingezet voor / risico / volgende actie … (human text already)
    busiestDay: s.patterns.busiestDayLabel,
    topDaypart: s.patterns.topDaypart,
    topRoles: s.patterns.roleMix.map((r) => ({ rol: formatChefRole(r.role), aantal: r.count })),
    earningsPerClient: s.patterns.clientEarnings.map((c) => ({
      klant: c.name,
      clientId: clientIds.get(c.name),
      verdiendEur: Math.round(c.cents / 100),
      diensten: c.shifts,
    })),
    totalEarnedEur: Math.round(s.patterns.totalEarnedCents / 100),
    earned30dEur: Math.round(s.patterns.earned30dCents / 100),
    declineSignals: s.declineSignals.map((d) => ({ reden: d.label, aantal: d.count })),
    daysSinceLastWorked: s.daysSinceLastWorked,
  };
}
export type ChefIntelForAi = NonNullable<Awaited<ReturnType<typeof chefIntelForAi>>>;

/** Full intel on one klant — judgment + booking patterns + repeat chefs. */
export async function clientIntelForAi(clientId: string) {
  const [s, chefIds] = await Promise.all([getClientIntelSnapshot(clientId), chefsOfClient(clientId)]);
  if (!s) return null;
  return {
    brein: s.brein, // beste chef-type / waar ze om geven / risico / volgende actie
    busiestBookingDay: s.patterns.busiestDayLabel,
    topRoles: s.patterns.roleMix.map((r) => ({ rol: formatChefRole(r.role), aantal: r.count })),
    repeatChefs: s.patterns.repeatChefs.map((c) => ({ chef: c.name, chefId: chefIds.get(c.name), diensten: c.count })),
  };
}
export type ClientIntelForAi = NonNullable<Awaited<ReturnType<typeof clientIntelForAi>>>;

/**
 * The chef×klant fit — derived history + post-shift thumbs + pair-memory + AI why,
 * PLUS the chef's and klant's judgment layers (PR-INTEL-P9). One call returns the
 * complete evidence the brain needs to weigh a pairing — and the exact input an
 * enrichment step would summarise into `aiWhyWorks`/`aiWhyFails`. No fabrication:
 * every field is observed, captured, or written by the office.
 */
export async function matchIntelForAi(chefId: string, clientId: string) {
  const [m, chef, klant] = await Promise.all([
    getMatchIntel(chefId, clientId),
    chefIntelForAi(chefId),
    clientIntelForAi(clientId),
  ]);
  return {
    samengewerkt: m.history.completedShifts,
    laatstGewerkt: m.history.lastWorkedAt,
    klantBeoordeling: m.history.ratingForClient,
    favoriet: m.history.isFavorite,
    geblokkeerd: m.history.isBlocked,
    afspraakKantoor: m.history.officeRule?.named ?? null,
    postShiftDuimen: m.thumbs, // { up, down }
    note: m.pair?.note ?? null,
    wouldRehire: m.pair?.wouldRehire ?? null,
    wouldReturn: m.pair?.wouldReturn ?? null,
    aiWhyWorks: m.pair?.aiWhyWorks ?? null,
    aiWhyFails: m.pair?.aiWhyFails ?? null,
    // Judgment + fit signals — the evidence behind a verdict.
    chefBrein: chef?.brein ?? null,
    chefDagdeel: chef?.topDaypart ?? null,
    chefTopRollen: chef?.topRoles ?? [],
    chefWijstVaakAf: chef?.declineSignals ?? [],
    klantBrein: klant?.brein ?? null,
    klantTopRollen: klant?.topRoles ?? [],
  };
}
export type MatchIntelForAi = Awaited<ReturnType<typeof matchIntelForAi>>;
