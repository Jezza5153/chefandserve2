/**
 * Reads over the legacy operational archive (`legacy_ops_months`, `legacy_client_totals`).
 *
 * The new system's own KPI numbers are honest but empty: no shifts have run in it yet, so
 * fill rate, seasonality and demand all read 0. The agency itself has been running 30–40
 * diensten a day since 2022. These reads let a surface say "vorig jaar deze maand deden we
 * X" instead of showing a zero that looks like a dead business.
 *
 * Everything here is explicitly LABELLED legacy. It must never be summed together with our
 * own placements — different systems, different definitions of "filled". Surfaces show them
 * side by side ("nieuw systeem / oude systeem"), never added up.
 *
 * The archive is a copy: it stops on the day it was made (`bijgewerkt`), while the old system
 * went on. A month that had not ended by then is not a full month. It carries `opmerking` and
 * stays out of every total and average here. A surface that shows a figure shows the date too.
 */
import { and, desc, eq, gte, isNull, lt, lte, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, legacyClientTotals, legacyOpsMonths } from "@/lib/db/schema";
import { besteMatch, isOpvolgerVan } from "@/lib/domain/legacy-match";
import { formatDutchDay, shiftMonthKey } from "@/lib/dutch-time";

export type LegacySeason = {
  /** "2025-07" */
  month: string;
  diensten: number;
  urenGewerkt: number;
  /** 0..100, or null when that month has no slots at all. */
  bezettingPct: number | null;
  /**
   * True when the whole month had passed on the day of the copy. The agenda held bookings for
   * later, so the newest rows are part of a month: anything that averages or compares months,
   * or names a best one, leaves these out.
   */
  afgerond: boolean;
  /** To show next to a month that is not complete; null for a complete one. */
  opmerking: string | null;
};

type Kopie = {
  /**
   * Dutch day the newest month was first stored, "2026-08-14". Importing again keeps the date
   * of the months already there, so the copy can be newer than this, never older.
   */
  dag: string;
  /**
   * First month that is not complete: the one of the copy. When the archive stops before it,
   * the last month there is, because nothing shows that it was copied to its end.
   */
  onvolledigVanaf: string;
};

/** Null for an empty archive. */
async function getKopie(): Promise<Kopie | null> {
  const [r] = (await db
    .select({
      dag: sql<string | null>`to_char(max(${legacyOpsMonths.createdAt}) AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM-DD')`,
      laatste: sql<string | null>`to_char(max(${legacyOpsMonths.month}), 'YYYY-MM')`,
    })
    .from(legacyOpsMonths)) as { dag: string | null; laatste: string | null }[];
  if (!r?.dag || !r.laatste) return null;
  const maand = r.dag.slice(0, 7);
  return { dag: r.dag, onvolledigVanaf: r.laatste < maand ? r.laatste : maand };
}

type MaandRij = { month: string; diensten: number; uren: number; slotsF: number; slotsT: number };

function naarSeizoen(r: MaandRij, kopie: Kopie | null): LegacySeason {
  const afgerond = kopie != null && r.month < kopie.onvolledigVanaf;
  const op = kopie && formatDutchDay(kopie.dag, { day: "numeric", month: "long", year: "numeric" });
  return {
    month: r.month,
    diensten: r.diensten,
    urenGewerkt: r.uren,
    bezettingPct: r.slotsT > 0 ? Math.round((r.slotsF / r.slotsT) * 100) : null,
    afgerond,
    opmerking: afgerond ? null : `niet volledig: de kopie is van ${op}`,
  };
}

/** Month-by-month totals from the archive, newest first. */
export async function getLegacyMonths(limit = 24): Promise<LegacySeason[]> {
  const rows = (await db
    .select({
      month: sql<string>`to_char(${legacyOpsMonths.month}, 'YYYY-MM')`,
      diensten: sql<number>`sum(${legacyOpsMonths.orders})::int`,
      uren: sql<number>`sum(${legacyOpsMonths.hoursFilled})::int`,
      slotsF: sql<number>`sum(${legacyOpsMonths.slotsFilled})::int`,
      slotsT: sql<number>`sum(${legacyOpsMonths.slotsTotal})::int`,
    })
    .from(legacyOpsMonths)
    .groupBy(sql`to_char(${legacyOpsMonths.month}, 'YYYY-MM')`)
    .orderBy(desc(sql`to_char(${legacyOpsMonths.month}, 'YYYY-MM')`))
    .limit(limit)) as MaandRij[];

  const kopie = await getKopie();
  return rows.map((r) => naarSeizoen(r, kopie));
}

/**
 * What the SAME month looked like in earlier years — the honest way to answer "is dit
 * normaal voor juli?" while our own system has no history to compare against.
 */
export async function getLegacySameMonth(month: number): Promise<LegacySeason[]> {
  const rows = (await db
    .select({
      month: sql<string>`to_char(${legacyOpsMonths.month}, 'YYYY-MM')`,
      diensten: sql<number>`sum(${legacyOpsMonths.orders})::int`,
      uren: sql<number>`sum(${legacyOpsMonths.hoursFilled})::int`,
      slotsF: sql<number>`sum(${legacyOpsMonths.slotsFilled})::int`,
      slotsT: sql<number>`sum(${legacyOpsMonths.slotsTotal})::int`,
    })
    .from(legacyOpsMonths)
    .where(sql`extract(month from ${legacyOpsMonths.month}) = ${month}`)
    .groupBy(sql`to_char(${legacyOpsMonths.month}, 'YYYY-MM')`)
    .orderBy(desc(sql`to_char(${legacyOpsMonths.month}, 'YYYY-MM')`))) as MaandRij[];

  const kopie = await getKopie();
  return rows.map((r) => naarSeizoen(r, kopie));
}

/**
 * Where a klant from the archive stood on the day of the copy. What they booked after that
 * day is unknown here, so nothing in this file says that a klant has left.
 *
 * The old system was not switched off — it is still taking bookings. So "not in this
 * system" does not mean "lost": it can just as well mean "still booking over there and
 * never migrated", which is an account to move, not an account to mourn. Distinguishing
 * the two is the whole point of this field; collapsing them once produced the false
 * headline "we lost Holland Casino, Hilton, Amstel, Sheraton and Okura".
 */
export type LegacyClientStatus =
  /** Exists here as an active klant. */
  | "in_dit_systeem"
  /** Was still booking when the copy was made, but has no klant record here yet. */
  | "nog_niet_overgezet"
  /** The name stopped, but the same venue continues under a newer entry. */
  | "opgevolgd"
  /** Had not booked for months when the copy was made, and is not here either. */
  | "weggevallen";

export type LegacyClientDemand = {
  klant: string;
  clientId: string | null;
  diensten: number;
  eersteMaand: string;
  laatsteMaand: string;
  status: LegacyClientStatus;
  /** For status "opgevolgd": the entry that carries this venue now. */
  voortgezetAls?: string;
};

/** How recent a klant's last month must be to still count as booking. */
const ACTIEF_MARGE_MAANDEN = 3;

export type LegacyClientOverzicht = {
  /** The biggest `limit` klanten, for display. */
  klanten: LegacyClientDemand[];
  /** Counts over the WHOLE archive, never over the slice above. */
  totalen: Record<LegacyClientStatus, number>;
  /** Every klant still booking there without a record here — the actionable list. */
  teMigreren: LegacyClientDemand[];
  /** Day of the copy that all of this speaks about. */
  bijgewerkt: string | null;
};

/**
 * Demand per klant across the whole archive — with where each klant stands now.
 *
 * The counts and the migrate-list are computed over every row and returned separately from
 * the display slice on purpose. When they were derived from the top-N, the four klanten
 * worth acting on ranked 19th and lower, so the default call reported none of them and
 * ended on the loss count — the correction was invisible at exactly the size the assistant
 * actually asks for.
 */
export async function getLegacyClientDemand(limit = 25): Promise<LegacyClientOverzicht> {
  const kopie = await getKopie();
  const grens = kopie ? maandMin(kopie.onvolledigVanaf, ACTIEF_MARGE_MAANDEN) : null;

  const [rows, huidigeKlanten] = await Promise.all([
    db
      .select({
        klant: legacyClientTotals.clientName,
        clientId: legacyClientTotals.clientId,
        diensten: legacyClientTotals.shifts,
        eerste: legacyClientTotals.firstMonth,
        laatste: legacyClientTotals.lastMonth,
      })
      .from(legacyClientTotals)
      .orderBy(desc(legacyClientTotals.shifts)) as Promise<
      { klant: string; clientId: string | null; diensten: number; eerste: string; laatste: string }[]
    >,
    db
      .select({ id: clients.id, naam: clients.companyName })
      .from(clients)
      .where(isNull(clients.deletedAt)) as Promise<{ id: string; naam: string }[]>,
  ]);

  // Re-match here as well as in the importer. The stored clientId is only as good as the
  // last import run, and telling the owner "go migrate this account" about a klant they
  // already have is the same class of error as calling them lost.
  const kandidaten = huidigeKlanten.map((c) => ({ waarde: c.id, naam: c.naam }));
  const basis = rows.map((r) => {
    const clientId = r.clientId ?? besteMatch(r.klant, kandidaten);
    return {
      klant: r.klant,
      clientId,
      diensten: r.diensten,
      eersteMaand: r.eerste,
      laatsteMaand: r.laatste,
      status: (clientId != null
        ? "in_dit_systeem"
        : grens && r.laatste >= grens
          ? "nog_niet_overgezet"
          : "weggevallen") as LegacyClientStatus,
    };
  });

  // An entry only counts as succeeded by one that is itself still alive.
  const levend = basis.filter((r) => r.status !== "weggevallen");
  const beoordeeld: LegacyClientDemand[] = basis.map((r) => {
    if (r.status !== "weggevallen") return r;
    const opvolger = levend.find((l) =>
      isOpvolgerVan(
        { naam: r.klant, eerste: r.eersteMaand, laatste: r.laatsteMaand },
        { naam: l.klant, eerste: l.eersteMaand, laatste: l.laatsteMaand },
      ),
    );
    return opvolger ? { ...r, status: "opgevolgd", voortgezetAls: opvolger.klant } : r;
  });

  const totalen: Record<LegacyClientStatus, number> = {
    in_dit_systeem: 0,
    nog_niet_overgezet: 0,
    opgevolgd: 0,
    weggevallen: 0,
  };
  for (const r of beoordeeld) totalen[r.status]++;

  return {
    klanten: beoordeeld.slice(0, limit),
    totalen,
    teMigreren: beoordeeld.filter((r) => r.status === "nog_niet_overgezet").sort((a, b) => b.diensten - a.diensten),
    bijgewerkt: kopie?.dag ?? null,
  };
}

/** "2026-08" minus n months, as "YYYY-MM". */
function maandMin(maand: string, n: number): string {
  return shiftMonthKey(maand, -n).slice(0, 7);
}

const SOMMEN = {
  diensten: sql<number>`coalesce(sum(${legacyOpsMonths.orders}), 0)::int`,
  uren: sql<number>`coalesce(sum(${legacyOpsMonths.hoursFilled}), 0)::int`,
  slotsF: sql<number>`coalesce(sum(${legacyOpsMonths.slotsFilled}), 0)::int`,
  slotsT: sql<number>`coalesce(sum(${legacyOpsMonths.slotsTotal}), 0)::int`,
};

function naarTotaal(r?: { diensten: number; uren: number; slotsF: number; slotsT: number }) {
  return {
    diensten: r?.diensten ?? 0,
    uren: r?.uren ?? 0,
    bezettingPct: r && r.slotsT > 0 ? Math.round((r.slotsF / r.slotsT) * 100) : null,
  };
}

/**
 * One-line archive summary for a surface that wants context, not a table. Totals, `van` and
 * `tot` are about complete months; `onvolledig` names the ones left out.
 *
 * `bijgewerkt` belongs next to every one of these figures. Without a date, a year-old copy
 * still sounds like today.
 */
export async function getLegacySummary(): Promise<{
  maanden: number; diensten: number; uren: number; bezettingPct: number | null; van: string | null; tot: string | null; bijgewerkt: string | null; onvolledig: string[];
} | null> {
  const kopie = await getKopie();
  if (!kopie) return null;
  const grens = `${kopie.onvolledigVanaf}-01`;
  const [[r], onvolledig] = await Promise.all([
    db
      .select({
        maanden: sql<number>`count(*)::int`,
        van: sql<string | null>`to_char(min(${legacyOpsMonths.month}), 'YYYY-MM-DD')`,
        tot: sql<string | null>`to_char(max(${legacyOpsMonths.month}), 'YYYY-MM-DD')`,
        ...SOMMEN,
      })
      .from(legacyOpsMonths)
      .where(lt(legacyOpsMonths.month, grens)),
    db
      .select({ month: sql<string>`to_char(${legacyOpsMonths.month}, 'YYYY-MM')` })
      .from(legacyOpsMonths)
      .where(gte(legacyOpsMonths.month, grens))
      .orderBy(legacyOpsMonths.month),
  ]);
  return {
    maanden: r?.maanden ?? 0,
    ...naarTotaal(r),
    van: r?.van ?? null,
    tot: r?.tot ?? null,
    bijgewerkt: kopie.dag,
    onvolledig: onvolledig.map((m) => m.month),
  };
}

/**
 * This klant's archive line (for the klant page + the AI), or null when unknown there.
 *
 * Summed across rows on purpose: the old system re-registered a venue under a new debiteur
 * instead of renaming it, so one klant here can carry several archive rows. Taking only the
 * biggest would quietly drop the years booked under the earlier name.
 *
 * `laatsteMaand` is the last one in the copy. With `boekteNog` the klant went on after that,
 * and the copy is where it stops, not the klant.
 */
export async function getLegacyForClient(clientId: string): Promise<{
  diensten: number; eersteMaand: string; laatsteMaand: string; bijgewerkt: string | null; boekteNog: boolean;
} | null> {
  const [r] = (await db
    .select({
      diensten: sql<number>`sum(${legacyClientTotals.shifts})::int`,
      eerste: sql<string | null>`min(${legacyClientTotals.firstMonth})`,
      laatste: sql<string | null>`max(${legacyClientTotals.lastMonth})`,
    })
    .from(legacyClientTotals)
    .where(eq(legacyClientTotals.clientId, clientId))) as { diensten: number | null; eerste: string | null; laatste: string | null }[];
  if (!r?.diensten || !r.eerste || !r.laatste) return null;
  const kopie = await getKopie();
  return {
    diensten: r.diensten,
    eersteMaand: r.eerste,
    laatsteMaand: r.laatste,
    bijgewerkt: kopie?.dag ?? null,
    boekteNog: kopie != null && r.laatste >= maandMin(kopie.onvolledigVanaf, ACTIEF_MARGE_MAANDEN),
  };
}

/** The complete months of the archive inside an explicit window, and the day of the copy. */
export async function getLegacyRange(fromDay: string, toDay: string) {
  const kopie = await getKopie();
  const [r] = await db
    .select(SOMMEN)
    .from(legacyOpsMonths)
    .where(
      and(
        gte(legacyOpsMonths.month, fromDay),
        lte(legacyOpsMonths.month, toDay),
        kopie ? lt(legacyOpsMonths.month, `${kopie.onvolledigVanaf}-01`) : undefined,
      ),
    );
  return { ...naarTotaal(r), bijgewerkt: kopie?.dag ?? null };
}
