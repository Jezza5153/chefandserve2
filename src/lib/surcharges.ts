/**
 * The surcharge calculation — pure, no database.
 *
 * Kept free of imports from `@/lib/db` so it can be unit-smoked in isolation, and kept out
 * of `src/lib/ai/**` on purpose: the CI eval only triggers on that path and the OpenAI
 * account is out of quota, so a pure helper living there would burn a run for nothing.
 *
 * WHY THE TIMEZONE WORK. A surcharge window like "00:00–06:00" is a LOCAL clock window,
 * but shifts are stored as instants. Doing the arithmetic in UTC quietly shifts every
 * window by an hour for half the year, and on the two DST nights a day is 23 or 25 hours
 * long — the October night has two 02:00–03:00 hours and both of them are worked. So the
 * shift is split into Dutch days, and each minute is held against what the clock showed.
 *
 * V1 DOES NOT STACK. Per minute the highest-priority matching rule wins. Cao surcharges are
 * normally alternatives — a Sunday night is paid at the Sunday rate, not Sunday plus night —
 * and a stacking engine nobody asked for is a lot of surface to get wrong.
 */

import { addDaysToKey, getDutchDayRange, weekdayOfKey, type DutchPeriod } from "@/lib/dutch-time";

/** "2026-07-28" for an instant, in Amsterdam. */
export { amsterdamDayKey as amsterdamDagSleutel } from "@/lib/dutch-time";

export type ToeslagRegel = {
  id: string;
  code: string;
  label: string;
  kind: "time_window" | "weekday" | "holiday" | "spoed";
  startMinuteOfDay: number | null;
  endMinuteOfDay: number | null;
  weekdays: number[] | null;
  leadTimeHours: number | null;
  clientPctBps: number;
  chefPctBps: number;
  priority: number;
};

export type ToeslagUitkomst = {
  regelId: string;
  code: string;
  label: string;
  minuten: number;
  clientPctBps: number;
  chefPctBps: number;
  clientAmountCents: number;
  chefAmountCents: number;
};

/** Easter Sunday of a year, as a "YYYY-MM-DD" key (anonymous Gregorian algorithm). */
export function eerstePaasdag(jaar: number): string {
  const a = jaar % 19, b = Math.floor(jaar / 100), c = jaar % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const maand = Math.floor((h + l - 7 * m + 114) / 31);
  const dag = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(jaar, maand - 1, dag)).toISOString().slice(0, 10);
}

/**
 * Dutch public holidays for a year, as "YYYY-MM-DD" keys.
 *
 * Easter drives three of them, so it is computed rather than hard-coded: a table would
 * silently go stale and start under-paying.
 */
export function nlFeestdagen(jaar: number): Set<string> {
  const pasen = eerstePaasdag(jaar);
  const dagen = new Set<string>([
    `${jaar}-01-01`,                    // Nieuwjaarsdag
    addDaysToKey(pasen, 1),             // Tweede Paasdag
    addDaysToKey(pasen, 39),            // Hemelvaartsdag
    addDaysToKey(pasen, 50),            // Tweede Pinksterdag
    `${jaar}-12-25`,
    `${jaar}-12-26`,
  ]);

  // Koningsdag: 27 april, maar op zaterdag 26 april als de 27e een zondag is.
  const kon = new Date(Date.UTC(jaar, 3, 27));
  dagen.add(kon.getUTCDay() === 0 ? `${jaar}-04-26` : `${jaar}-04-27`);
  // Bevrijdingsdag is alleen in lustrumjaren een vrije dag; laat finance dat zelf bepalen.
  return dagen;
}

type Segment = { vanMs: number; totMs: number; dag: DutchPeriod; dagSleutel: string; isoWeekdag: number };

/** Split a worked span into segments that each sit inside one Dutch day, of 23, 24 or 25 hours. */
export function lokaleSegmenten(van: Date, tot: Date): Segment[] {
  const uit: Segment[] = [];
  let cursor = van.getTime();
  const eind = tot.getTime();
  while (cursor < eind) {
    const dag = getDutchDayRange(new Date(cursor));
    const segEind = Math.min(dag.endUtc.getTime(), eind);
    uit.push({
      vanMs: cursor,
      totMs: segEind,
      dag,
      dagSleutel: dag.startKey,
      isoWeekdag: weekdayOfKey(dag.startKey) || 7,
    });
    cursor = segEind;
  }
  return uit;
}

/**
 * What the clock shows at this moment of the day, in minutes since 00:00. In the two nights it
 * changes, that happens at 01:00 UTC; after that it is an hour ahead of, or behind, the time
 * that has passed since midnight.
 */
function minuutOpDeKlok(ms: number, dag: DutchPeriod): number {
  const verstreken = Math.floor((ms - dag.startUtc.getTime()) / 60_000);
  const verzet = 1440 - (dag.endUtc.getTime() - dag.startUtc.getTime()) / 60_000;
  return ms < Date.parse(`${dag.startKey}T01:00:00Z`) ? verstreken : verstreken + verzet;
}

/** Does this rule cover the given local minute of the given local day? */
function regelDektMinuut(regel: ToeslagRegel, seg: Segment, minuutVanDag: number, feestdagen: Set<string>, spoed: boolean): boolean {
  switch (regel.kind) {
    case "time_window": {
      const s = regel.startMinuteOfDay, e = regel.endMinuteOfDay;
      if (s == null || e == null) return false;
      // e <= s means the window wraps past midnight (22:00-06:00).
      return e > s ? minuutVanDag >= s && minuutVanDag < e : minuutVanDag >= s || minuutVanDag < e;
    }
    case "weekday":
      return (regel.weekdays ?? []).includes(seg.isoWeekdag);
    case "holiday":
      return feestdagen.has(seg.dagSleutel);
    case "spoed":
      return spoed;
  }
}

export type BerekenInvoer = {
  van: Date;
  tot: Date;
  /** Unpaid break, deducted proportionally across the segments — see the note below. */
  pauzeMinuten: number;
  baseClientRateCents: number;
  baseChefRateCents: number;
  /** Hours between booking and start; drives the `spoed` rule. Null = unknown, no spoed. */
  leadTimeHours: number | null;
  regels: ToeslagRegel[];
};

/** 1250 is "12,5%". */
export const percentTekst = (bps: number) => `${String(bps / 100).replace(".", ",")}%`;

/**
 * Which rule wins each minute, and what that is worth.
 *
 * The break is spread PROPORTIONALLY over the segments rather than taken off one end.
 * Taking it off the front would hand the whole break to the evening and pay the full night
 * at the night rate; taking it off the back does the reverse. Proportional is the only
 * split that does not quietly pick a side, and if the cao says otherwise this is the one
 * place to change it.
 *
 * Whole minutes first, then the price, so minutes × rate × percentage gives the stored amount.
 * The rules together never hold more minutes than were paid: the last one gets what is left.
 */
export function berekenToeslagen(inv: BerekenInvoer): ToeslagUitkomst[] {
  const actief = inv.regels.filter((r) => r.clientPctBps > 0 || r.chefPctBps > 0);
  if (actief.length === 0) return [];

  const segmenten = lokaleSegmenten(inv.van, inv.tot);
  if (segmenten.length === 0) return [];

  const jaren = new Set(segmenten.map((s) => Number(s.dagSleutel.slice(0, 4))));
  const feestdagen = new Set<string>();
  for (const j of jaren) for (const d of nlFeestdagen(j)) feestdagen.add(d);

  const spoed = inv.leadTimeHours != null;
  const perCode = new Map<string, { regel: ToeslagRegel; minuten: number }>();
  let totaalMinuten = 0;

  for (const seg of segmenten) {
    const lengte = Math.round((seg.totMs - seg.vanMs) / 60_000);
    for (let i = 0; i < lengte; i++) {
      const minuutVanDag = minuutOpDeKlok(seg.vanMs + i * 60_000, seg.dag);
      let winnaar: ToeslagRegel | null = null;
      for (const r of actief) {
        const spoedMatch = r.kind !== "spoed" || (spoed && inv.leadTimeHours! < (r.leadTimeHours ?? 0));
        if (!spoedMatch) continue;
        if (!regelDektMinuut(r, seg, minuutVanDag, feestdagen, spoed)) continue;
        if (!winnaar || r.priority > winnaar.priority) winnaar = r;
      }
      totaalMinuten++;
      if (!winnaar) continue;
      const bestaand = perCode.get(winnaar.code);
      if (bestaand) bestaand.minuten++;
      else perCode.set(winnaar.code, { regel: winnaar, minuten: 1 });
    }
  }

  const betaald = Math.max(0, totaalMinuten - Math.max(0, inv.pauzeMinuten));
  let over = betaald;

  return [...perCode.values()]
    .map(({ regel, minuten: gewerkt }) => {
      const minuten = Math.min(Math.round((gewerkt * betaald) / totaalMinuten), over);
      over -= minuten;
      // One division, at the end: half a cent stays exactly half a cent and rounds up.
      const bedrag = (tarief: number, pctBps: number) => Math.round((minuten * tarief * pctBps) / 600_000);
      return {
        regelId: regel.id,
        code: regel.code,
        label: regel.label,
        minuten,
        clientPctBps: regel.clientPctBps,
        chefPctBps: regel.chefPctBps,
        clientAmountCents: bedrag(inv.baseClientRateCents, regel.clientPctBps),
        chefAmountCents: bedrag(inv.baseChefRateCents, regel.chefPctBps),
      };
    })
    .filter((u) => u.clientAmountCents !== 0 || u.chefAmountCents !== 0)
    .sort((a, b) => b.clientAmountCents - a.clientAmountCents);
}
