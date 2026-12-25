/**
 * Surcharges: reading the rules, and freezing the computed amounts onto an hours row.
 *
 * The split with `src/lib/surcharges.ts` is deliberate — that file is the pure arithmetic
 * (which minute belongs to which rule, in Amsterdam local time, DST included) and this one
 * is everything that touches the database.
 *
 * The amounts are computed ONCE, in the transaction that approves the hours, and stored. They are
 * never recomputed from the live rules afterwards: an approved hour gets paid out, and a rule
 * edited in March must not silently restate what was paid in January. An amount is hours × rate
 * plus what is stored.
 *
 * A correction of approved hours is the one time they are worked out again, with the rules of that
 * day. The outcome stands on the correction (`hours-corrections.ts`), not in this table.
 *
 * Who adds it: the payroll batch, its file and its weekly mail, the invoice, the hours screens of
 * the office, of the chef and of the client, the payout pages of the chef and both mails about
 * approved hours. Not yet: the reports, except what still has to be invoiced, and the estimate of the
 * holiday pay. The page Toeslagen tells the office the same; change both.
 *
 * With no enabled rules — which is how this ships — every function here is a no-op and
 * every amount in the system stays exactly what it is today.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { externalRefs, shiftHourSurcharges, shifts, surchargeRules, type ShiftHours } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { OLD_SYSTEM } from "@/lib/domain/old-system-match";
import { berekenToeslagen, type ToeslagRegel, type ToeslagUitkomst } from "@/lib/surcharges";

type Conn = typeof db | TxConn;

/**
 * What was stored for one hours row, in cents; 0 without a surcharge. For a query that selects from
 * `shiftHours`. Only add it to an amount of the same side: what the chef gets never goes to a client.
 */
export const chefSurchargeCents = storedCents("chef_amount_cents");
export const clientSurchargeCents = storedCents("client_amount_cents");

function storedCents(column: "chef_amount_cents" | "client_amount_cents") {
  return sql<number>`(
    select coalesce(sum(${sql.identifier(column)}), 0)::int from ${shiftHourSurcharges}
    where shift_hours_id = "shift_hours"."id"
  )`.mapWith(Number);
}

export type ToeslagRegelRij = ToeslagRegel & {
  enabled: boolean;
  updatedAt: Date;
};

export async function listSurchargeRules(alleenActief = false, conn: Conn = db): Promise<ToeslagRegelRij[]> {
  const rows = (await conn
    .select()
    .from(surchargeRules)
    .where(alleenActief ? eq(surchargeRules.enabled, true) : undefined)
    .orderBy(asc(surchargeRules.priority), asc(surchargeRules.code))) as (typeof surchargeRules.$inferSelect)[];

  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    label: r.label,
    kind: r.kind,
    startMinuteOfDay: r.startMinuteOfDay,
    endMinuteOfDay: r.endMinuteOfDay,
    weekdays: r.weekdays,
    leadTimeHours: r.leadTimeHours,
    clientPctBps: r.clientPctBps,
    chefPctBps: r.chefPctBps,
    priority: r.priority,
    enabled: r.enabled,
    updatedAt: r.updatedAt,
  }));
}

/** Is anything actually switched on? Surfaces use this to stay quiet until finance fills it in. */
export async function heeftActieveToeslagen(): Promise<boolean> {
  const regels = await listSurchargeRules(true);
  return regels.some((r) => r.clientPctBps > 0 || r.chefPctBps > 0);
}

export type BewaardeToeslag = {
  code: string;
  label: string;
  minuten: number;
  clientAmountCents: number;
  chefAmountCents: number;
  clientPctBps: number;
  chefPctBps: number;
};

/** What was frozen onto these hours, per hours row. Hours without a surcharge are not in the map. */
export async function getToeslagenVoorUren(hoursIds: string[], conn: Conn = db): Promise<Map<string, BewaardeToeslag[]>> {
  const perUur = new Map<string, BewaardeToeslag[]>();
  if (hoursIds.length === 0) return perUur;
  const rows = await conn
    .select({
      hoursId: shiftHourSurcharges.shiftHoursId,
      code: shiftHourSurcharges.ruleCode,
      label: shiftHourSurcharges.label,
      minuten: shiftHourSurcharges.minutes,
      clientAmountCents: shiftHourSurcharges.clientAmountCents,
      chefAmountCents: shiftHourSurcharges.chefAmountCents,
      clientPctBps: shiftHourSurcharges.clientPctBps,
      chefPctBps: shiftHourSurcharges.chefPctBps,
    })
    .from(shiftHourSurcharges)
    .where(inArray(shiftHourSurcharges.shiftHoursId, hoursIds))
    .orderBy(asc(shiftHourSurcharges.ruleCode));
  for (const { hoursId, ...toeslag } of rows) perUur.set(hoursId, [...(perUur.get(hoursId) ?? []), toeslag]);
  return perUur;
}

/** Is there any stored surcharge at all? Until then a screen has nothing to explain. */
export async function erZijnToeslagen(): Promise<boolean> {
  return (await db.select({ id: shiftHourSurcharges.id }).from(shiftHourSurcharges).limit(1)).length > 0;
}

type UrenVoorToeslag = Pick<
  ShiftHours,
  "shiftId" | "startedAt" | "endedAt" | "breakMinutes" | "clientRateCents" | "chefRateCents"
>;

/** What the rules of today give for these hours. Stores nothing. */
export async function berekenToeslagenVoorUren(uren: UrenVoorToeslag, conn: Conn = db): Promise<ToeslagUitkomst[]> {
  const regels = await listSurchargeRules(true, conn);
  if (regels.length === 0) return [];
  return berekenToeslagen({
    van: uren.startedAt,
    tot: uren.endedAt,
    pauzeMinuten: uren.breakMinutes,
    baseClientRateCents: uren.clientRateCents,
    baseChefRateCents: uren.chefRateCents,
    leadTimeHours: await urenVooraf(conn, uren.shiftId),
    regels,
  });
}

/**
 * Compute and store the surcharges of hours that are being approved, and return what is stored.
 *
 * Runs in the transaction of the approval and throws when it fails: no approval without its
 * surcharges. The unique index on (shift_hours_id, rule_code) keeps one amount per rule.
 */
export async function berekenEnBewaarToeslagen(
  tx: TxConn,
  uren: UrenVoorToeslag & Pick<ShiftHours, "id">,
): Promise<BewaardeToeslag[]> {
  const uitkomsten = await berekenToeslagenVoorUren(uren, tx);
  if (uitkomsten.length === 0) return [];

  await tx
    .insert(shiftHourSurcharges)
    .values(
      uitkomsten.map((u) => ({
        shiftHoursId: uren.id,
        ruleId: u.regelId,
        ruleCode: u.code,
        label: u.label,
        minutes: u.minuten,
        clientPctBps: u.clientPctBps,
        chefPctBps: u.chefPctBps,
        baseClientRateCents: uren.clientRateCents,
        baseChefRateCents: uren.chefRateCents,
        clientAmountCents: u.clientAmountCents,
        chefAmountCents: u.chefAmountCents,
      })),
    )
    .onConflictDoNothing({ target: [shiftHourSurcharges.shiftHoursId, shiftHourSurcharges.ruleCode] });
  return (await getToeslagenVoorUren([uren.id], tx)).get(uren.id) ?? [];
}

/**
 * How long before its start a shift was booked. Not rounded: 23:40 is less than 24 hours. Null, so
 * never "spoed", for a shift from the old system: when that was booked is not known here.
 */
async function urenVooraf(conn: Conn, shiftId: string): Promise<number | null> {
  const [dienst] = await conn
    .select({ start: shifts.startsAt, geboekt: shifts.createdAt, overgenomen: externalRefs.id })
    .from(shifts)
    .leftJoin(
      externalRefs,
      and(
        eq(externalRefs.provider, OLD_SYSTEM),
        eq(externalRefs.entityType, "shift"),
        eq(externalRefs.entityId, shifts.id),
      ),
    )
    .where(eq(shifts.id, shiftId))
    .limit(1);
  if (!dienst || dienst.overgenomen) return null;
  return Math.max(0, dienst.start.getTime() - dienst.geboekt.getTime()) / 3_600_000;
}

export type RegelInvoer = {
  code: string;
  label: string;
  kind: ToeslagRegel["kind"];
  startMinuteOfDay: number | null;
  endMinuteOfDay: number | null;
  weekdays: number[] | null;
  leadTimeHours: number | null;
  clientPctBps: number;
  chefPctBps: number;
  priority: number;
  enabled: boolean;
};

export type RegelResultaat = { ok: true } | { ok: false; error: string };

/** Validate what finance typed. Refuses a rule that would silently never match. */
export function valideerRegel(r: RegelInvoer): RegelResultaat {
  if (!r.code.trim()) return { ok: false, error: "Geef de regel een code." };
  if (!r.label.trim()) return { ok: false, error: "Geef de regel een naam. De chef en de klant lezen hem." };
  if (r.clientPctBps < 0 || r.chefPctBps < 0) return { ok: false, error: "Een toeslag kan niet negatief zijn." };
  if (r.clientPctBps > 20_000 || r.chefPctBps > 20_000) {
    return { ok: false, error: "Meer dan 200% toeslag is vrijwel zeker een typefout." };
  }
  switch (r.kind) {
    case "time_window":
      if (r.startMinuteOfDay == null || r.endMinuteOfDay == null) {
        return { ok: false, error: "Vul een begin- en eindtijd in." };
      }
      if (r.startMinuteOfDay === r.endMinuteOfDay) {
        return { ok: false, error: "Begin- en eindtijd zijn gelijk — dan geldt de regel nooit." };
      }
      break;
    case "weekday":
      if (!r.weekdays || r.weekdays.length === 0) return { ok: false, error: "Kies minstens één dag." };
      if (r.weekdays.some((d) => d < 1 || d > 7)) return { ok: false, error: "Ongeldige weekdag." };
      break;
    case "spoed":
      if (!r.leadTimeHours || r.leadTimeHours <= 0) {
        return { ok: false, error: "Vul in binnen hoeveel uur voor aanvang een dienst als spoed telt." };
      }
      break;
    case "holiday":
      break;
  }
  return { ok: true };
}

export async function upsertSurchargeRule(r: RegelInvoer, userId: string): Promise<RegelResultaat> {
  const geldig = valideerRegel(r);
  if (!geldig.ok) return geldig;

  await db
    .insert(surchargeRules)
    .values({ ...r, code: r.code.trim(), label: r.label.trim(), updatedBy: userId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: surchargeRules.code,
      set: {
        label: r.label.trim(),
        kind: r.kind,
        startMinuteOfDay: r.startMinuteOfDay,
        endMinuteOfDay: r.endMinuteOfDay,
        weekdays: r.weekdays,
        leadTimeHours: r.leadTimeHours,
        clientPctBps: r.clientPctBps,
        chefPctBps: r.chefPctBps,
        priority: r.priority,
        enabled: r.enabled,
        updatedBy: userId,
        updatedAt: new Date(),
      },
    });
  return { ok: true };
}

export async function deleteSurchargeRule(code: string): Promise<void> {
  // The snapshots keep their own copy of code, label and percentages, so removing a rule
  // never disturbs an amount that was already booked.
  await db.delete(surchargeRules).where(and(eq(surchargeRules.code, code)));
}
