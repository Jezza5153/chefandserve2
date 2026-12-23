/**
 * Making a shift and changing one. The pages, the change request of a client and the assistant all
 * come through `createShift` and `updateShift`.
 */
import { and, asc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";

import { recordAuditCore, recordAuditFromRequest, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { auditLog, chefs, clients, placements, shiftHours, shifts, users, vakniveauEnum } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { clientAddress } from "@/lib/domain/chef-today";
import { offerExpiresAt } from "@/lib/domain/offer-deadline";
import { sendClientConfirmation } from "@/lib/domain/placement-confirmation";
import { checkPlacement, officeVerdict, overrideReason, type Finding } from "@/lib/domain/placement-guard";
import { getNormVoor, type Vakniveau } from "@/lib/domain/rate-card";
import { approveByChanging } from "@/lib/domain/shift-change-requests";
import {
  changedTerms,
  changesForClient,
  changesForLog,
  changesFromLog,
  changesInWords,
  SHIFT_FIELD_LABELS,
  shiftChanges,
  termsFor,
  type ShiftChange,
  type ShiftField,
  type ShiftFields,
} from "@/lib/domain/shift-changes";
import { mergeNews, tellShiftNews, type ShiftNewsReport } from "@/lib/domain/shift-news";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";
import { env } from "@/lib/env";
import { lendingNotice } from "@/lib/lending-notice";

export const SHIFT_ROLE_VALUES = vakniveauEnum.enumValues;
export type ShiftRole = (typeof SHIFT_ROLE_VALUES)[number];

export type CreateShiftArgs = {
  clientId: string;
  startsAt: Date;
  endsAt: Date;
  roleNeeded: ShiftRole;
  segment?: string | null;
  headcount?: number;
  city?: string | null;
  location?: string | null;
  /** Order number of the client, for on the invoice. */
  clientReference?: string | null;
  clientRateCents?: number | null;
  chefRateCents?: number | null;
  /** For the office only. */
  notes?: string | null;
  /** The chef reads this in the offer mail and on the shift page. */
  chefVisibleNotes?: string | null;
  /**
   * Shift requirements — the other half of the matching brain.
   *
   * These nine columns existed from the start and had ZERO writers: no form, no template,
   * no tool set a single one, so every shift carried NULL and the two chef screens that
   * render them always showed nothing. A klant who needs a French-speaking fine-dining
   * chef had no way to say so.
   */
  dressCode?: string | null;
  languageRequired?: string | null;
  minExperience?: number | null;
  kitchenType?: string | null;
  soloOrTeam?: string | null;
  serviceStyle?: string | null;
  parkingAvailable?: boolean | null;
  mealIncluded?: boolean | null;
  startFlexible?: boolean | null;
  /** SPOED: eligible for emergency claim + flagged in the roster. Default false. */
  isEmergency?: boolean;
  createdBy: string;
};

export type CreateShiftResult =
  | { ok: true; shiftId: string; client: string }
  | { ok: false; error: string };

/** Create an OPEN shift. Validates the klant + times; audits under shifts.create. */
export async function createShift(args: CreateShiftArgs): Promise<CreateShiftResult> {
  if (!(args.startsAt instanceof Date) || isNaN(args.startsAt.getTime())) {
    return { ok: false, error: "Ongeldige starttijd." };
  }
  if (!(args.endsAt instanceof Date) || isNaN(args.endsAt.getTime()) || args.endsAt <= args.startsAt) {
    return { ok: false, error: "Eindtijd moet na de starttijd liggen." };
  }
  if (!SHIFT_ROLE_VALUES.includes(args.roleNeeded)) {
    return { ok: false, error: `Onbekende rol "${args.roleNeeded}".` };
  }
  const [client] = await db
    .select({ id: clients.id, companyName: clients.companyName, dressCodeDefault: clients.dressCodeDefault })
    .from(clients)
    .where(and(eq(clients.id, args.clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (!client) return { ok: false, error: "Deze klant bestaat niet (meer)." };

  // Rate card fallback. This sits in createShift and not in the form, because the admin
  // form, the shift templates and the assistant's shifts.create all come through here —
  // filling it in three places would guarantee they drift apart. A rate that WAS given is
  // never touched: the norm fills a blank, it does not correct a decision.
  const norm = args.clientRateCents == null || args.chefRateCents == null
    ? await getNormVoor(args.roleNeeded as Vakniveau)
    : null;
  const clientRateCents = args.clientRateCents ?? norm?.klantCents ?? null;
  const chefRateCents = args.chefRateCents ?? norm?.chefCents ?? null;

  const [shift] = await db
    .insert(shifts)
    .values({
      clientId: args.clientId,
      startsAt: args.startsAt,
      endsAt: args.endsAt,
      roleNeeded: args.roleNeeded,
      segment: (args.segment ?? null) as never,
      headcount: Math.max(1, args.headcount ?? 1),
      city: args.city ?? null,
      location: args.location ?? null,
      clientReference: args.clientReference ?? null,
      clientRateCents,
      chefRateCents,
      notes: args.notes ?? null,
      chefVisibleNotes: args.chefVisibleNotes ?? null,
      // Valt terug op de klantstandaard: bij een hotel dat altijd een witte koksbuis wil
      // hoef je dat niet bij elke dienst opnieuw in te typen. Per dienst overschrijven kan.
      dressCode: args.dressCode ?? client.dressCodeDefault ?? null,
      languageRequired: args.languageRequired ?? null,
      minExperience: args.minExperience ?? null,
      kitchenType: args.kitchenType ?? null,
      soloOrTeam: args.soloOrTeam ?? null,
      serviceStyle: args.serviceStyle ?? null,
      parkingAvailable: args.parkingAvailable ?? null,
      mealIncluded: args.mealIncluded ?? null,
      startFlexible: args.startFlexible ?? null,
      isEmergency: args.isEmergency ?? false,
      status: "open",
      createdBy: args.createdBy,
    })
    .returning({ id: shifts.id });

  await recordAuditFromRequest({
    userId: args.createdBy,
    action: "shifts.create",
    resource: "shifts",
    resourceId: shift.id,
    after: {
      clientId: args.clientId,
      roleNeeded: args.roleNeeded,
      headcount: args.headcount ?? 1,
      clientRateCents,
      chefRateCents,
      // Worth knowing later whether a rate was a decision or a default.
      tariefUitNorm: norm != null && (args.clientRateCents == null || args.chefRateCents == null),
    },
  });

  return { ok: true, shiftId: shift.id, client: client.companyName };
}

/* ----- changing one ------------------------------------------------------------------ */

/** For a chef who said yes to the old shift: ask again, or spoken to and fine with the new one. */
export type ChefChoice = "ask_again" | "agreed";

export type UpdateShiftArgs = {
  shiftId: string;
  actorUserId: string;
  /** `shifts.updatedAt` as the person saw it. When it changed since then nothing is saved, and the answer says what changed. */
  seenAt: Date;
  /** A key that is not here stays as it is. `null` empties a field; what a shift needs cannot be emptied. */
  set: Partial<ShiftFields>;
  /**
   * By placement, for every chef who said yes to something that changes now. Without a choice nothing
   * is saved, so nobody is moved silently, also not a chef who said yes after the page was opened.
   */
  chefs?: Record<string, ChefChoice>;
  /** To go on although something stands in the way of a chef at the new time (`overrideReason`). */
  reason?: string | null;
  /**
   * The change request of the client that this approves, and what the client reads with it. When
   * nothing changes that the client gets to read, it takes an explanation: a yes alone would say
   * that something happened.
   */
  requestId?: string | null;
  decisionNotes?: string | null;
};
export type UpdateShiftResult =
  | {
      ok: true;
      shiftId: string;
      /** Empty: everything was like that already. */
      changed: ShiftChange[];
      /** Names of the chefs who have to answer again. */
      askedAgain: string[];
      news: ShiftNewsReport;
    }
  | {
      ok: false;
      /** For on the screen: why nothing was saved and what to do. */
      error: string;
      /** Names of the chefs who said yes and for whom nobody made a choice. */
      choiceFor?: string[];
      findings?: Finding[];
    };

/** What a chef says yes to and what goes on the invoice: fixed as soon as the work has begun. */
const FIXED_AT_START: ShiftField[] = [
  "startsAt",
  "endsAt",
  "location",
  "city",
  "roleNeeded",
  "clientRateCents",
  "chefRateCents",
];
const NEVER_EMPTY: ShiftField[] = ["startsAt", "endsAt", "roleNeeded", "headcount", "clientRateCents", "chefRateCents"];
const LIVE: (typeof placements.$inferSelect)["status"][] = ["draft", "proposed", "accepted", "confirmed"];

/** Without what was known since the chef came on the shift, whatever changes about it now. */
export const aboutTheChange = (findings: Finding[]): Finding[] =>
  findings.filter((f) => !["full", "papers", "client_blocked"].includes(f.kind));

const NOTHING_FOR_CLIENT =
  "Er is niets opgeslagen: de klant zou alleen lezen dat het akkoord is, en niet wat er is geregeld. Wijzig de tijd, het adres, de rol of het aantal personen, of schrijf het in de toelichting voor de klant.";

/** Thrown inside the transaction, so that nothing of the change stays. */
class Refused extends Error {
  constructor(
    message: string,
    readonly more: { choiceFor?: string[]; findings?: Finding[] } = {},
  ) {
    super(message);
  }
}
class SomebodyWasFirst extends Error {}

/** Names in a sentence: "A, B en C". */
const listed = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} en ${names.at(-1)}`;

/** Why a chef cannot be asked again: it takes a message that reaches them, and time to answer. Null: it can. */
export function whyNotAskAgain(startsAt: Date, now = new Date()): string | null {
  if (env.SHIFT_NEWS_CHEF_ENABLED !== "true") return "berichten aan chefs over een gewijzigde dienst staan uit";
  return startsAt.getTime() - now.getTime() < 24 * 3_600_000 ? "de dienst begint binnen 24 uur" : null;
}

/**
 * Change a shift. One change at a time, and everybody locks in the same order: the request of the
 * client, the chefs by id, the shift, the placements.
 *
 * What a chef says yes to is the time, the address, the role and the rate. When that changes, or the
 * rate goes down, a chef who was only asked gets the offer anew, with a new `proposedAt`: an answer
 * on the old one does not count. For a chef who said yes the office chooses. Everything else is saved
 * at once. A chef with an own rate keeps it. What the client agreed to stays written down, but the
 * hours take the rate that stands on the shift when it is done.
 */
export async function updateShift(args: UpdateShiftArgs): Promise<UpdateShiftResult> {
  const { shiftId, actorUserId, seenAt, requestId } = args;
  const notes = args.decisionNotes?.trim() || null;
  const request = requestId ? await approveByChanging({ requestId, shiftId, decidedBy: actorUserId, notes }) : null;
  const stamp = await stampFromRequest({
    userId: actorUserId,
    action: "shifts.updated",
    resource: "shifts",
    resourceId: shiftId,
    after: {},
  });

  let done: Done;
  try {
    done = await withTx(async (tx): Promise<Done> => {
      if (request && !(await request.lock(tx))) {
        throw new Refused("Er is niets opgeslagen: dit verzoek van de klant is al behandeld of bestaat niet meer.");
      }
      const { shift, client, onShift } = await lockWithChefs(tx, shiftId);
      if (shift.updatedAt.getTime() !== seenAt.getTime()) throw new SomebodyWasFirst();
      if (shift.status === "completed" || shift.status === "cancelled") {
        throw new Refused("Een afgeronde of geannuleerde dienst kun je niet meer wijzigen.");
      }
      const changed = shiftChanges(shift, args.set);
      if (changed.length === 0) {
        if (request && !notes) throw new Refused(NOTHING_FOR_CLIENT);
        await request?.approve(tx);
        return { changed, before: shift, after: shift, client, asked: [], saidYes: [] };
      }
      const now = new Date();
      const set = Object.fromEntries(changed.map((c) => [c.field, c.now])) as Partial<ShiftFields>;
      const after = { ...shift, ...set };
      refuseWrongValues(shift, after, changed, now);
      await refuseWhatIsFixed(tx, shift, after, changed, onShift, now);
      if (request && !notes && changesForClient(shift, after, client).length === 0) throw new Refused(NOTHING_FOR_CLIENT);

      const touched = onShift
        .map((p) => ({ ...p, differs: whatDiffers(shift, after, p.ownRate, client) }))
        .filter((p) => p.differs);
      // An offer past its deadline stays closed: the office can make a new one.
      const asked = touched.filter((p) => p.status === "proposed" && !(p.expiresAt && p.expiresAt <= now));
      const saidYes = touched
        .filter((p) => p.status === "accepted" || p.status === "confirmed")
        .map((p) => ({ ...p, choice: args.chefs?.[p.id] }));
      refuseWithoutChoice(saidYes, shift.startsAt < after.startsAt ? shift.startsAt : after.startsAt, now);

      // The point on the map belongs to the old address.
      const offTheMap = "location" in set || "city" in set ? { latitude: null, longitude: null } : {};
      await tx.update(shifts).set({ ...set, ...offTheMap, updatedAt: now }).where(eq(shifts.id, shiftId));
      const newOffer = { status: "proposed" as const, proposedAt: now, seenAt: null, updatedAt: now };
      for (const p of asked) {
        await tx
          .update(placements)
          .set({
            ...newOffer,
            expiresAt: p.expiresAt && offerExpiresAt(now),
            // Changed twice before an answer: it still differs from what the chef read first.
            changedFrom: p.changedFrom ?? termsFor(shift, p.ownRate),
          })
          .where(eq(placements.id, p.id));
      }
      for (const p of saidYes) {
        const again = p.choice === "ask_again";
        await tx
          .update(placements)
          .set(
            again
              ? {
                  ...newOffer,
                  proposedBy: actorUserId,
                  expiresAt: offerExpiresAt(now),
                  respondedAt: null,
                  confirmedAt: null,
                  changedFrom: termsFor(shift, p.ownRate),
                }
              : // The mail that confirmed this chef to the client is about the old time, place or role.
                { updatedAt: now, ...(p.differs === "work" ? { clientConfirmationSentAt: null } : {}) },
          )
          .where(eq(placements.id, p.id));
        await recordAuditCore(
          {
            ...stamp,
            action: again ? "placements.asked_again" : "placements.agreed_to_change",
            resource: "placements",
            resourceId: p.id,
            after: { ...(stamp.after as object), shiftId, was: p.status },
          },
          tx,
        );
      }
      // A shift that nobody has started on stays a request of the client.
      if (shift.status !== "request") await recomputeShiftStatus(shiftId, tx);

      // On the row of the chef: when somebody is erased the log of the shift stays as it is.
      for (const { placementId, blockers } of await refuseWhatStandsInTheWay(tx, shiftId, changed, onShift, args.reason)) {
        await recordAuditCore(
          {
            ...stamp,
            action: "placements.compliance_override",
            resource: "placements",
            resourceId: placementId,
            after: { ...(stamp.after as object), shiftId, reason: args.reason?.trim(), blockers, phase: "change" },
          },
          tx,
        );
      }
      const [saved] = await tx.select({ updatedAt: shifts.updatedAt }).from(shifts).where(eq(shifts.id, shiftId));
      await recordAuditCore(
        {
          ...stamp,
          before: changesForLog(changed, "was"),
          after: {
            ...(stamp.after as object),
            ...changesForLog(changed, "now"),
            updatedAt: saved!.updatedAt,
            ...(requestId ? { requestId } : {}),
          },
        },
        tx,
      );
      await request?.approve(tx);
      return { changed, before: shift, after, client, asked, saidYes };
    });
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.message, ...e.more };
    if (e instanceof SomebodyWasFirst) return { ok: false, error: await changedMeanwhile(shiftId, seenAt) };
    throw e;
  }
  return {
    ok: true,
    shiftId,
    changed: done.changed,
    askedAgain: done.saidYes.filter((p) => p.choice === "ask_again").map((p) => p.name),
    news: await tellAboutChange(done, request),
  };
}

type ShiftRow = typeof shifts.$inferSelect;
type OnShift = Awaited<ReturnType<typeof lockWithChefs>>["onShift"][number];
type Done = {
  changed: ShiftChange[];
  before: ShiftRow;
  after: ShiftRow;
  client: Parameters<typeof changesForClient>[2];
  asked: OnShift[];
  saidYes: (OnShift & { choice?: ChefChoice })[];
};

/** The shift with everybody on it, locked. The chefs first: see `lockForPlacement`, which takes one. */
async function lockWithChefs(tx: TxConn, shiftId: string) {
  const live = and(eq(placements.shiftId, shiftId), inArray(placements.status, LIVE));
  const known = await tx.select({ chefId: placements.chefId }).from(placements).where(live);
  const locked = [...new Set(known.map((p) => p.chefId))].sort();
  for (const chefId of locked) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chef:${chefId}`}, 0))`);
  }
  const [shift] = await tx.select().from(shifts).where(eq(shifts.id, shiftId)).for("update");
  if (!shift) throw new Refused("Deze dienst bestaat niet (meer).");

  const rows = await tx
    .select({
      id: placements.id,
      chefId: placements.chefId,
      status: placements.status,
      ownRate: placements.chefRateCents,
      expiresAt: placements.expiresAt,
      changedFrom: placements.changedFrom,
      noticeSentAt: placements.lendingNoticeSentAt,
    })
    .from(placements)
    .where(and(eq(placements.shiftId, shiftId), inArray(placements.status, [...LIVE, "completed"])))
    .orderBy(asc(placements.id))
    .for("update");
  // Somebody came on the shift after the first reading, so without a lock on that chef.
  if (rows.some((p) => LIVE.includes(p.status) && !locked.includes(p.chefId))) throw new SomebodyWasFirst();

  const [client] = await tx.select(clientAddress).from(clients).where(eq(clients.id, shift.clientId));
  const people = await tx
    .select({ id: chefs.id, name: chefs.fullName, employmentType: chefs.employmentType })
    .from(chefs)
    .where(inArray(chefs.id, rows.map((p) => p.chefId)));
  const onShift = rows.flatMap((p) => {
    const chef = people.find((c) => c.id === p.chefId);
    return chef ? [{ ...p, name: chef.name, employmentType: chef.employmentType }] : [];
  });
  return { shift, client: client!, onShift };
}

/** Does this chef say yes to something else now? "rate": only to a lower rate. */
function whatDiffers(was: ShiftRow, now: ShiftRow, ownRate: number | null, client: Done["client"]): "work" | "rate" | null {
  const terms = changedTerms(termsFor(was, ownRate), termsFor(now, ownRate), client);
  if (terms.some((term) => term.what !== "rate")) return "work";
  return ownRate === null && was.chefRateCents && now.chefRateCents && now.chefRateCents < was.chefRateCents ? "rate" : null;
}

function refuseWrongValues(was: ShiftRow, now: ShiftRow, changed: ShiftChange[], at: Date): void {
  const emptied = changed.find((c) => NEVER_EMPTY.includes(c.field) && (c.now === null || (typeof c.now === "number" && c.now < 1)));
  if (emptied) throw new Refused(`Het veld "${SHIFT_FIELD_LABELS[emptied.field]}" kan niet leeg worden.`);
  if (isNaN(now.startsAt.getTime()) || isNaN(now.endsAt.getTime())) throw new Refused("Vul een datum en een tijd in die bestaan.");
  if (now.endsAt <= now.startsAt) throw new Refused("Eindtijd moet na de starttijd liggen.");
  if (+was.startsAt !== +now.startsAt && was.startsAt > at && now.startsAt <= at) {
    throw new Refused("De nieuwe starttijd is al voorbij. Kies een tijd die nog komt.");
  }
  if (!SHIFT_ROLE_VALUES.includes(now.roleNeeded)) throw new Refused(`Onbekende rol "${now.roleNeeded}".`);
}

/** Hours copy the rate when a chef is marked as done: a change after that would count for none of them. */
async function refuseWhatIsFixed(
  tx: TxConn,
  was: ShiftRow,
  now: ShiftRow,
  changed: ShiftChange[],
  onShift: OnShift[],
  at: Date,
): Promise<void> {
  if (changed.some((c) => FIXED_AT_START.includes(c.field))) {
    const hours = await tx.$count(shiftHours, and(eq(shiftHours.shiftId, was.id), ne(shiftHours.status, "void")));
    if (hours > 0 || onShift.some((p) => p.status === "completed")) {
      throw new Refused("Er staan al uren op deze dienst, dus tijd, adres, rol en tarief staan vast. Klopt er iets niet? Pas dan de uren zelf aan bij Uren.");
    }
    if (was.startsAt <= at) {
      throw new Refused("Deze dienst is al begonnen, dus tijd, adres, rol en tarief staan vast.");
    }
  }
  const booked = onShift.filter((p) => p.status === "confirmed" || p.status === "completed").length;
  if (now.headcount < booked && now.headcount !== was.headcount) {
    throw new Refused(
      `Er ${booked === 1 ? "is al 1 chef" : `zijn al ${booked} chefs`} bevestigd. Haal eerst een chef van de dienst, of vul minstens ${booked} in.`,
    );
  }
}

function refuseWithoutChoice(saidYes: Done["saidYes"], firstStart: Date, now: Date): void {
  const open = saidYes.filter((p) => p.choice !== "ask_again" && p.choice !== "agreed").map((p) => p.name);
  if (open.length > 0) {
    throw new Refused(
      `${listed(open)} ${open.length === 1 ? "heeft" : "hebben"} ja gezegd op de dienst zoals die was. Kies per chef: opnieuw vragen, of akkoord omdat je de chef hebt gesproken.`,
      { choiceFor: open },
    );
  }
  const again = saidYes.filter((p) => p.choice === "ask_again").map((p) => p.name);
  const why = again.length > 0 ? whyNotAskAgain(firstStart, now) : null;
  if (why) throw new Refused(`Opnieuw vragen kan niet: ${why}. Bel ${listed(again)}, en kies daarna "akkoord".`, { choiceFor: again });
}

/**
 * Can everybody who said yes work at the new time? Call it after the write: the check reads the
 * shift as it is in this transaction. Gives what the office went on against, per chef.
 */
async function refuseWhatStandsInTheWay(
  tx: TxConn,
  shiftId: string,
  changed: ShiftChange[],
  onShift: OnShift[],
  typedReason: string | null | undefined,
): Promise<{ placementId: string; blockers: string[] }[]> {
  if (!changed.some((c) => c.field === "startsAt" || c.field === "endsAt" || c.field === "roleNeeded")) return [];
  const saidYes = onShift.filter((p) => p.status === "accepted" || p.status === "confirmed");
  const found = await checkPlacement(tx, shiftId, saidYes.map((p) => p.chefId));
  const reason = overrideReason({ reason: typedReason ?? "" });
  const passed: { placementId: string; blockers: string[] }[] = [];
  const refused: string[] = [];
  const findings: Finding[] = [];
  let final = false;
  for (const chef of saidYes) {
    const mine = aboutTheChange(found.get(chef.chefId) ?? []);
    const verdict = officeVerdict(mine, reason);
    if (verdict.blockers.length === 0) continue;
    if (verdict.refused) {
      refused.push(`${chef.name}: ${verdict.blockers.join("; ")}.`);
      findings.push(...mine);
      final ||= verdict.final;
    } else {
      passed.push({ placementId: chef.id, blockers: verdict.blockers });
    }
  }
  if (refused.length > 0) {
    const how = final ? "" : " Wil je toch door? Vul dan een reden in van minstens 10 letters.";
    throw new Refused(`Niet opgeslagen. ${refused.join(" ")}${how}`, { findings });
  }
  return passed;
}

/** After the commit. The chefs first; the client hears it once, by the answer to the request when there is one. */
async function tellAboutChange(
  { changed, before, after, client, asked, saidYes }: Done,
  request: Awaited<ReturnType<typeof approveByChanging>> | null,
): Promise<ShiftNewsReport> {
  const shiftId = before.id;
  const reports: ShiftNewsReport[] = [];
  const people = (list: OnShift[]) => list.map((p) => ({ id: p.id, was: p.status }));
  const again = saidYes.filter((p) => p.choice === "ask_again");
  const agreed = saidYes.filter((p) => p.choice === "agreed");
  if (again.length > 0) {
    reports.push(await tellShiftNews("chef_asked_again", { shiftId, before, placements: people(again) }));
  }
  if (asked.length + agreed.length > 0) {
    const { told, notTold } = await tellShiftNews("shift_changed", {
      shiftId,
      before,
      placements: people([...asked, ...agreed]),
    });
    // Somebody has just spoken to a chef who agreed: without a message there is nobody left to call.
    const spokenTo = (id: string) => agreed.some((p) => p.id === id);
    reports.push({ told, notTold: notTold.filter((p) => !(p.why === "off" && spokenTo(p.id))) });
  }

  const askedAgain = again.length > 0;
  const changes = changesForClient(before, after, client);
  if (request) reports.push(await request.tell({ changes, askedAgain }));
  else if (changes.length > 0) reports.push(await tellShiftNews("shift_changed_client", { shiftId, before, askedAgain }));

  // The client has to read before the start that a chef is lent out. A chef who is asked again gets a
  // new confirmation anyway.
  if (changed.some((c) => c.field === "startsAt")) {
    for (const p of agreed) {
      if (p.status !== "confirmed" || p.noticeSentAt || !lendingNotice({ startsAt: after.startsAt, employmentType: p.employmentType })) continue;
      await sendClientConfirmation(p.id).catch((e) => console.error("[shifts] client not told about the lending:", e));
    }
  }
  return mergeNews(...reports);
}

/** What changed since somebody opened the page, and who did that, for on their screen. */
async function changedMeanwhile(shiftId: string, seenAt: Date): Promise<string> {
  const rows = await db
    .select({ action: auditLog.action, before: auditLog.before, after: auditLog.after, at: auditLog.createdAt, who: users.name })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.userId))
    .where(
      and(
        eq(auditLog.resource, "shifts"),
        eq(auditLog.resourceId, shiftId),
        inArray(auditLog.action, ["shifts.updated", "shifts.update_notes"]),
        // The clock of the database and that of the server are not the same.
        gte(auditLog.createdAt, new Date(seenAt.getTime() - 60_000)),
      ),
    )
    .orderBy(asc(auditLog.createdAt));
  const by = rows
    .filter((r) => new Date((r.after as { updatedAt?: string } | null)?.updatedAt ?? r.at) > seenAt)
    .map((r) => {
      const what = r.action === "shifts.update_notes" ? "notities" : changesInWords(changesFromLog(r)).join(", ");
      return `${r.who ?? "een collega"} (${what || "gegevens"})`;
    });
  const what =
    by.length > 0
      ? `deze dienst is net gewijzigd door ${listed(by)}`
      : "deze dienst is net veranderd, of er is een chef bij gekomen of af gegaan";
  return `Er is niets opgeslagen: ${what}. Open deze pagina opnieuw en kijk of jouw wijziging nog nodig is.`;
}
