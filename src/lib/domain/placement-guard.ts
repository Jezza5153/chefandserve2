/**
 * May this chef work this shift? `checkPlacement` is the one answer, for every route: propose,
 * publish, draft, automatic planning, accept, claim, confirm (single, batch, assistant).
 *
 * It gives findings, each with a weight:
 *
 *   stop:    nobody gets past it, not with a reason either.
 *   reason:  the office may go on with a reason of ten letters or more, which is audited.
 *   warn:    shown, never in the way.
 *
 * A chef who asks for a shift never gets past a stop or a reason, and neither does a program that
 * picks a chef: see `standsInTheWay` and `programPassesOver`. A chef who says yes to an offer does
 * get past a reason, unless it is another shift or a full one: the office offered it, and it reads
 * the finding again when it confirms (`answerOffer`).
 *
 * A concept on another shift only warns, whatever would follow from it: nobody promised that shift yet.
 *
 * A check alone is not enough: two people can press at the same moment. So a route that
 * writes calls `lockForPlacement` first, inside its `withTx`, and checks after that.
 *
 * The old system still plans shifts this one does not know. So a chef without a finding may
 * still be busy, and the labels about working time say "volgens dit systeem".
 */
import { and, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";

import { aiFacts, chefAvailability, chefs, clients, placements, shifts, users } from "@/lib/db/schema";
import type { db } from "@/lib/db/client";
import type { TxConn } from "@/lib/db/tx";
import { assertChefsDeployable } from "@/lib/domain/chef-deployability-gate";
import { meetsLevel } from "@/lib/domain/chef-level";
import { officeRules, RULE_TEXT, ruleCountsOn, type OfficeRule } from "@/lib/domain/facts";
import { workingTimeFindings, type Slot, type WorkingTimeFinding } from "@/lib/domain/working-time";
import { amsterdamCalendarDayUTC, formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { formatChefRole } from "@/lib/labels";

type Conn = typeof db | TxConn;

export type FindingKind =
  /** The chef is on another shift at that time. */
  | "overlap"
  /** The shift has as many confirmed chefs as the client asked for. */
  | "full"
  /** The chef cannot work on the Dutch day the shift starts. */
  | "away"
  /** Below the level asked, another trade, or no level filled in. */
  | "level"
  /** Papers or status, behind COMPLIANCE_HARDGATE_ENABLED. */
  | "papers"
  /** On the block list of the client. Only a warning without KLANT_BLACKLIST_GATE_ENABLED. */
  | "client_blocked"
  /** What the office agreed about this chef at this client: not there any more, or rather not. */
  | "office_rule"
  | WorkingTimeFinding["kind"];

export type Finding = {
  kind: FindingKind;
  weight: "stop" | "reason" | "warn";
  /** For the office: may name another client. Never show this to a chef or a client. */
  label: string;
  /** The label with the name of the colleague who agreed it. For a screen, never for a log. */
  named?: string;
  /** Over a hard limit of the working time law, also when it only warns now. */
  overLimit?: true;
  /** Only there because of a concept on another shift. */
  concept?: true;
  /** With `concept`: in the way as soon as that concept is an offer. */
  onceOffered?: true;
};

export type PlacementBlock = {
  kind: "overlap" | "full";
  /** For the office: names the other client. Never show this to a chef or a client. */
  label: string;
  /** The other shift is a concept. */
  concept?: true;
};

export type CheckOptions = {
  /** Drafts or offers on other shifts count as well. Without this only a yes counts. */
  alsoCount?: ("draft" | "proposed")[];
};

/** This finding needs a person with a reason, or stops everybody. */
export const standsInTheWay = (f: Finding): boolean => f.weight !== "warn";

/** A program that picks a chef leaves this one out. Nobody looks at what it chose before it is there. */
export const programPassesOver = (f: Finding): boolean =>
  standsInTheWay(f) || f.overLimit === true || f.concept === true;

/** A finding on a screen of the office. */
export const onScreen = (f: Finding): string => f.named ?? f.label;

/** `final`: no reason gets past it. */
export type Verdict = { blockers: string[]; warnings: string[]; final: boolean };

/**
 * What the office may do with these findings, given the reason it wrote (`overrideReason`). With a
 * reason the words go into the log next to it, so then they name no colleague.
 */
export function officeVerdict(findings: Finding[], reason: string | null): Verdict & { refused: boolean } {
  const inWords = (f: Finding) => (reason ? f.label : onScreen(f));
  const blocking = findings.filter(standsInTheWay);
  const final = blocking.some((f) => f.weight === "stop");
  return {
    refused: final || (blocking.length > 0 && !reason),
    blockers: blocking.map(inWords),
    warnings: findings.filter((f) => !standsInTheWay(f)).map(inWords),
    final,
  };
}

const NO_REASON_HELPS = "Dit kan ook niet met een reden";

/** For a route that only gets the words back of an answer "blocked": would a reason have helped? */
export const reasonHelps = (blockers: string[]): boolean =>
  !blockers.some((b) => b.endsWith(NO_REASON_HELPS)) && !shiftIsOff(blockers);

/** Then another chef does not help either. */
export const shiftIsOff = (blockers: string[]): boolean => blockers.includes("dienst is geannuleerd");

/** The shortest reason that counts as one when the office goes against a check. */
const OVERRIDE_MIN_REASON = 10;

export function overrideReason(override: { reason: string } | undefined): string | null {
  const reason = override?.reason.trim() ?? "";
  return reason.length >= OVERRIDE_MIN_REASON ? reason : null;
}

/** Several chefs at once, always in the same order: another one that locks some of them waits instead of deadlocking. */
export async function lockChefs(tx: TxConn, chefIds: string[]): Promise<void> {
  for (const chefId of [...new Set(chefIds)].sort()) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chef:${chefId}`}, 0))`);
  }
}

/**
 * Let one change at a time through, per chef and per shift. Held until the transaction ends.
 * Always chef first, then shift, then the placement row: another order can deadlock.
 */
export async function lockForPlacement(
  tx: TxConn,
  on: { chefId: string; shiftId: string },
): Promise<void> {
  await lockChefs(tx, [on.chefId]);
  await tx.select({ id: shifts.id }).from(shifts).where(eq(shifts.id, on.shiftId)).for("update");
}

const shortWhen = (start: Date, end: Date) =>
  `${formatDutchDay(start)} ${formatDutchTime(start)}–${formatDutchTime(end)}`;

/* ----- what is read, once for all chefs and all shifts ----------------------- */

type AskedShift = Slot & {
  id: string;
  clientId: string;
  headcount: number;
  roleNeeded: string;
  blockedChefIds: string[] | null;
};
type OtherShift = Slot & { chefId: string; shiftId: string; status: string; company: string };

async function askedShifts(conn: Conn, shiftIds: string[]): Promise<AskedShift[]> {
  return conn
    .select({
      id: shifts.id,
      clientId: shifts.clientId,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      headcount: shifts.headcount,
      roleNeeded: shifts.roleNeeded,
      blockedChefIds: clients.blockedChefIds,
    })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(inArray(shifts.id, shiftIds));
}

/** What these chefs have on the days around these shifts. Cancelled shifts do not count. */
async function shiftsOfChefs(
  conn: Conn,
  chefIds: string[],
  around: Slot[],
  days: number,
  statuses: ("draft" | "proposed" | "accepted" | "confirmed" | "completed")[],
): Promise<OtherShift[]> {
  const margin = days * 86_400_000;
  const from = Math.min(...around.map((s) => s.startsAt.getTime())) - margin;
  const to = Math.max(...around.map((s) => s.endsAt.getTime())) + margin;
  return conn
    .select({
      chefId: placements.chefId,
      shiftId: placements.shiftId,
      status: placements.status,
      company: clients.companyName,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(
      and(
        inArray(placements.chefId, chefIds),
        inArray(placements.status, statuses),
        ne(shifts.status, "cancelled"),
        lt(shifts.startsAt, new Date(to)),
        gt(shifts.endsAt, new Date(from)),
      ),
    )
    .orderBy(shifts.startsAt);
}

async function confirmedOn(conn: Conn, shiftIds: string[]): Promise<{ shiftId: string; chefId: string }[]> {
  return conn
    .select({ shiftId: placements.shiftId, chefId: placements.chefId })
    .from(placements)
    .where(and(inArray(placements.shiftId, shiftIds), inArray(placements.status, ["confirmed", "completed"])));
}

/* ----- overlap and full ------------------------------------------------------- */

/** How the chef is tied to the other shift. Everything else is a yes. */
const NOT_A_YES: Record<string, string> = {
  draft: "staat als concept op een andere dienst",
  proposed: "heeft al een voorstel voor een andere dienst",
};

function blocksFor(
  chefId: string,
  shift: AskedShift,
  others: OtherShift[],
  confirmed: { shiftId: string; chefId: string }[],
): PlacementBlock[] {
  const blocks: PlacementBlock[] = others
    .filter(
      (o) =>
        o.chefId === chefId &&
        o.shiftId !== shift.id &&
        o.status !== "completed" &&
        o.startsAt < shift.endsAt &&
        o.endsAt > shift.startsAt,
    )
    .map((o) => ({
      kind: "overlap",
      label: `${NOT_A_YES[o.status] ?? "staat al op een andere dienst"}: ${o.company}, ${shortWhen(o.startsAt, o.endsAt)}`,
      ...(o.status === "draft" && { concept: true as const }),
    }));
  const taken = confirmed.filter((c) => c.shiftId === shift.id && c.chefId !== chefId).length;
  const asked = Math.max(1, shift.headcount);
  if (taken >= asked) {
    blocks.push({ kind: "full", label: `dienst is al vol: ${taken} van ${asked} chefs bevestigd` });
  }
  return blocks;
}

/** Overlap and full only, per chef. A chef without an entry has neither. For history that is being written. */
export async function placementBlocks(
  conn: Conn,
  shiftId: string,
  chefIds: string[],
): Promise<Map<string, PlacementBlock[]>> {
  const blocks = new Map<string, PlacementBlock[]>();
  if (chefIds.length === 0) return blocks;
  const [shift] = await askedShifts(conn, [shiftId]);
  if (!shift) return blocks;
  const others = await shiftsOfChefs(conn, chefIds, [shift], 0, ["accepted", "confirmed"]);
  const confirmed = await confirmedOn(conn, [shiftId]);
  for (const chefId of chefIds) {
    const found = blocksFor(chefId, shift, others, confirmed);
    if (found.length > 0) blocks.set(chefId, found);
  }
  return blocks;
}

/* ----- what the office agreed ------------------------------------------------- */

/** Never show either of the two to a chef or a client. `label` and `named`: see `Finding`. */
export type SaidRule = OfficeRule & { label: string; named: string };

/** As `officeRules`, with the words for the office: what was agreed, when, and by whom. */
export async function rulesInWords(conn: Conn, chefIds: string[], clientIds: string[], on: Date): Promise<SaidRule[]> {
  const rules = await officeRules(conn, chefIds, clientIds, on);
  if (rules.length === 0) return [];
  const decided = await conn
    .select({ id: aiFacts.id, name: users.name })
    .from(aiFacts)
    .innerJoin(users, eq(users.id, aiFacts.decidedBy))
    .where(inArray(aiFacts.id, rules.map((r) => r.id)));
  const who = new Map(decided.map((d) => [d.id, d.name?.trim()]));
  return rules.map((rule) => {
    const day = formatDutchDay(rule.decidedAt, { day: "numeric", month: "long", year: "numeric" });
    const says = (by: string) => `kantoor: ${RULE_TEXT[rule.effect].toLowerCase()} (afgesproken ${by}op ${day})`;
    const name = who.get(rule.id);
    return { ...rule, label: says(""), named: says(name ? `door ${name} ` : "") };
  });
}

/* ----- the check -------------------------------------------------------------- */

/** Per chef what there is to say about this shift, the heaviest first. No entry: nothing to say. */
export async function checkPlacement(
  conn: Conn,
  shiftId: string,
  chefIds: string[],
  opts: CheckOptions = {},
): Promise<Map<string, Finding[]>> {
  return (await checkPlacements(conn, [shiftId], chefIds, opts)).get(shiftId) ?? new Map();
}

/**
 * The same for many shifts at once, by shift and then by chef. The number of queries is the same
 * for one chef and one shift as for a hundred.
 */
export async function checkPlacements(
  conn: Conn,
  shiftIds: string[],
  chefIds: string[],
  opts: CheckOptions = {},
): Promise<Map<string, Map<string, Finding[]>>> {
  const answer = new Map<string, Map<string, Finding[]>>();
  if (shiftIds.length === 0 || chefIds.length === 0) return answer;
  const asked = await askedShifts(conn, shiftIds);
  if (asked.length === 0) return answer;

  // Side by side: outside a transaction every query is a trip of its own. Inside one they queue by themselves.
  const [people, others, confirmed, awayDays, rules, papers] = await Promise.all([
    conn
      .select({ id: chefs.id, level: chefs.vakniveau, employmentType: chefs.employmentType })
      .from(chefs)
      .where(inArray(chefs.id, chefIds)),
    shiftsOfChefs(conn, chefIds, asked, 8, ["accepted", "confirmed", "completed", ...(opts.alsoCount ?? [])]),
    confirmedOn(conn, shiftIds),
    conn
      .select({ chefId: chefAvailability.chefId, date: chefAvailability.date, source: chefAvailability.source })
      .from(chefAvailability)
      .where(
        and(
          inArray(chefAvailability.chefId, chefIds),
          eq(chefAvailability.available, false),
          inArray(chefAvailability.date, asked.map((s) => amsterdamCalendarDayUTC(s.startsAt))),
        ),
      ),
    rulesInWords(
      conn,
      chefIds,
      [...new Set(asked.map((s) => s.clientId))],
      new Date(Math.min(...asked.map((s) => s.startsAt.getTime()))),
    ),
    env.COMPLIANCE_HARDGATE_ENABLED === "true" ? assertChefsDeployable(chefIds, conn) : null,
  ]);
  const blockList = env.KLANT_BLACKLIST_GATE_ENABLED === "true";

  for (const shift of asked) {
    const day = amsterdamCalendarDayUTC(shift.startsAt).getTime();
    const perChef = new Map<string, Finding[]>();
    for (const chefId of new Set(chefIds)) {
      const chef = people.find((p) => p.id === chefId);
      const found: Finding[] = [];
      const inOrder = papers?.get(chefId);
      if (inOrder && !inOrder.deployable) {
        found.push({ kind: "papers", weight: "reason", label: papersLabel(inOrder.blockers) });
      }
      if (shift.blockedChefIds?.includes(chefId)) {
        found.push({ kind: "client_blocked", weight: blockList ? "reason" : "warn", label: CLIENT_BLOCKED });
      }
      const rule = rules.find((r) => r.chefId === chefId && r.clientId === shift.clientId && ruleCountsOn(r, shift.startsAt));
      if (rule && rule.effect !== "boost") {
        const { label, named } = rule;
        found.push({ kind: "office_rule", weight: rule.effect === "block" ? "reason" : "warn", label, named });
      }
      const away = awayDays.find((a) => a.chefId === chefId && a.date.getTime() === day);
      if (away) found.push({ kind: "away", weight: "reason", label: awayLabel(away.source, shift.startsAt) });
      for (const block of blocksFor(chefId, shift, others, confirmed)) {
        found.push({ ...block, weight: block.concept ? "warn" : "reason" });
      }
      if (chef && !meetsLevel(chef.level, shift.roleNeeded)) {
        found.push({ kind: "level", weight: "warn", label: levelLabel(chef.level, shift.roleNeeded) });
      }
      const mine = others.filter((o) => o.chefId === chefId && o.shiftId !== shift.id);
      const promised = workingTimeFindings(mine.filter((o) => o.status !== "draft"), shift);
      for (const f of workingTimeFindings(mine, shift)) {
        const weighed = weighWorkingTime(f, chef?.employmentType === "zzp");
        const byConcept = !promised.some((p) => p.kind === f.kind && p.overLimit === f.overLimit);
        found.push(
          byConcept && programPassesOver(weighed)
            ? {
                kind: f.kind,
                weight: "warn",
                concept: true,
                ...(standsInTheWay(weighed) && { onceOffered: true as const }),
                label: `${f.label}. Dat komt door een concept op een andere dienst`,
              }
            : weighed,
        );
      }
      const order = ["stop", "reason", "warn"];
      found.sort((a, b) => order.indexOf(a.weight) - order.indexOf(b.weight));
      if (found.length > 0) perChef.set(chefId, found);
    }
    answer.set(shift.id, perChef);
  }
  return answer;
}

/** The words for a chef on the block list of the client, on every screen. */
export const CLIENT_BLOCKED = "door deze klant geblokkeerd";

/** Everything about papers and status in one line: a new chef misses about ten things. */
function papersLabel(blockers: string[]): string {
  const missing = blockers.filter((b) => b.startsWith(MISSING)).map((b) => b.slice(MISSING.length));
  const parts = blockers
    .filter((b) => !b.startsWith(MISSING))
    .map((b) => (b.startsWith("ID") ? b : b.charAt(0).toLowerCase() + b.slice(1)));
  if (missing.length > 0) parts.push(`ontbreekt: ${missing.join(", ")}`);
  return `papieren of status niet in orde (${parts.join(", ")}): werk het chefprofiel bij of kies een andere chef`;
}

/** As `evaluateChefBlockers` writes it. */
const MISSING = "Ontbreekt: ";

function awayLabel(source: "chef" | "office" | "time_off", startsAt: Date): string {
  const day = formatDutchDay(startsAt);
  if (source === "time_off") return `heeft ${day} vrij gevraagd en gekregen: bel eerst of kies een andere chef`;
  if (source === "office") return `is door kantoor op ${day} op niet beschikbaar gezet: vraag na of het toch kan of kies een andere chef`;
  return `heeft ${day} geblokkeerd: bel eerst of kies een andere chef`;
}

function levelLabel(level: string | null, asked: string): string {
  if (!level) return "geen niveau ingevuld: vul het aan op het chefprofiel";
  // The shift asks for more than the chef has, on the same ladder.
  const what = meetsLevel(asked, level) ? "niveau lager dan gevraagd" : "ander vak dan gevraagd";
  return `${what}: ${formatChefRole(level)} (gevraagd: ${formatChefRole(asked)}), overleg met de klant of kies een andere chef`;
}

/**
 * The limits of the law stop only with WORKING_TIME_HARDGATE_ENABLED on. A self-employed chef is
 * never stopped by them; "both" counts as employed, because the shift does not say which it is.
 */
function weighWorkingTime(f: WorkingTimeFinding, selfEmployed: boolean): Finding {
  const { kind, overLimit, label } = f;
  if (selfEmployed) {
    return { kind, weight: "warn", label: `${label}. Werkt als zzp'er: regels voor werktijd gelden mogelijk niet` };
  }
  const gate = env.WORKING_TIME_HARDGATE_ENABLED === "true";
  if (gate && overLimit) {
    return { kind, weight: "stop", overLimit, label: `${label}. ${NO_REASON_HELPS}` };
  }
  const weight = gate && kind === "weekly_rest" ? "reason" : "warn";
  return overLimit ? { kind, weight, overLimit, label } : { kind, weight, label };
}
