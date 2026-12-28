/** The cards about whole shifts and emergencies, for the tools in `acting/shifts.ts`. */
import { and, asc, eq, ne } from "drizzle-orm";

import {
  AFTER_READING,
  chefHears,
  clientHears,
  type Draft,
  FINAL,
  findClient,
  findShift,
  NoCard,
  NOTHING_SENT,
  noUndo,
  UNDO,
  when,
} from "@/lib/ai/runtime/cards/find";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { planningCards } from "@/lib/ai/runtime/cards/planning";
import { NOT_CANCELLED, plannedDays, type NewShiftsInput, whyNotForRequest } from "@/lib/ai/tools/acting/shifts";
import { db } from "@/lib/db/client";
import { chefs, escalations, placements, shiftHours } from "@/lib/db/schema";
import { cancelCostsShown, cancellationCostForShift, shownCostText } from "@/lib/domain/cancellation-cost";
import { getNormVoor } from "@/lib/domain/rate-card";
import { requestForShift } from "@/lib/domain/request-to-shift";
import type { ShiftRole } from "@/lib/domain/shifts";
import { formatEuro } from "@/lib/hours-labels";
import { formatPlacementStatus } from "@/lib/labels";

const LIVE = ["proposed", "accepted", "confirmed"];

async function rateCard(role: ShiftRole): Promise<string> {
  const norm = await getNormVoor(role);
  const cents = (n: number | null | undefined) => (n == null ? "niet ingevuld" : formatEuro(n));
  return norm ? `klant ${cents(norm.klantCents)}, chef ${cents(norm.chefCents)}` : "geen tarief voor deze functie";
}

export const shiftCards = {
  "shifts.cancel": async ({ shiftId, reason }: { shiftId: string; reason?: string }): Promise<Draft> => {
    const { shift, client, clientUserId, lines } = await findShift(shiftId);
    if (shift.status === "cancelled") throw new NoCard(NOT_CANCELLED["already-cancelled"]);
    if (shift.status === "completed") throw new NoCard(NOT_CANCELLED.completed);
    if (await db.$count(shiftHours, and(eq(shiftHours.shiftId, shiftId), ne(shiftHours.status, "void")))) throw new NoCard(NOT_CANCELLED["has-hours"]);
    const all = await db
      .select({ name: chefs.fullName, email: chefs.email, userId: chefs.userId, status: placements.status })
      .from(placements)
      .innerJoin(chefs, eq(chefs.id, placements.chefId))
      .where(eq(placements.shiftId, shiftId))
      .orderBy(asc(chefs.fullName));
    const onIt = all.filter(({ status }) => LIVE.includes(status)).map((chef) => ({ ...chef, hears: chefHears("shift_cancelled", chef.status, chef, shift) }));
    const toClient = await clientHears("shift_cancelled", client, clientUserId, shift);
    const cost = cancelCostsShown() ? await cancellationCostForShift(shiftId, shift.clientId, new Date()) : null;
    const call = [...onIt.filter(({ hears }) => hears.length === 0).map(({ name }) => name), ...(toClient.length === 0 ? [client] : [])];
    return {
      title: "Dienst annuleren",
      undo: noUndo("maak een nieuwe dienst aan"),
      lines: [
        ...lines,
        ["Chefs", onIt.map(({ name, status }) => `${name} (${formatPlacementStatus(status).toLowerCase()})`).join(", ") || "niemand"],
        ["Volgens de voorwaarden", cost && shownCostText(cost)],
      ],
      recipients: [...onIt.flatMap(({ hears }) => hears), ...toClient],
      text: reason?.trim() || undefined,
      warning: [
        FINAL,
        reason?.trim() && "Chefs die ja zeiden lezen deze reden, de klant niet.",
        call.length > 0 && `Geen bericht voor ${call.join(" en ")}: bel zelf.`,
      ]
        .filter(Boolean)
        .join(" "),
    };
  },
  "shifts.add": async (i: NewShiftsInput, userId: string): Promise<Draft> => {
    const { effectivePerms } = await resolveAiActor(userId);
    const refused = i.requestId && whyNotForRequest(effectivePerms, i.dates);
    if (refused) throw new NoCard(refused);
    const asked = i.requestId ? await requestForShift(i.requestId) : null;
    if (asked && !asked.ok) throw new NoCard(asked.error);
    if (asked && asked.clientId !== i.clientId) throw new NoCard("Deze aanvraag is van een andere klant.");
    const card = await planningCards["shifts.create"](i);
    const ownRate = i.clientRateCents || i.chefRateCents;
    const lines = [
      ...card.lines!.filter(([label]) => !i.dates || label !== "Wanneer"),
      ["Spoed", i.isEmergency ? "ja, chefs kunnen de dienst zelf claimen" : null],
      ["De klant vroeg", asked?.words.map(({ label, value }) => `${label}: ${value}`).join("; ")],
      ["Niet gezegd door de klant", asked?.unknown.join(", ")],
      ["Tariefkaart", ownRate ? await rateCard(i.roleNeeded) : null],
    ] satisfies Draft["lines"];
    if (asked) {
      const { name, userId: login } = await findClient(i.clientId);
      return {
        ...card,
        undo: noUndo("annuleer de dienst"),
        lines,
        recipients: login ? [`${name} (melding in het portaal)`] : [],
        warning: login ? "De aanvraag is daarmee verwerkt." : `De aanvraag is daarmee verwerkt. ${name} kan niet inloggen en krijgt geen bericht: bel zelf.`,
      };
    }
    if (!i.dates) return { ...card, undo: UNDO, lines };
    const days = plannedDays(i);
    return {
      ...card,
      title: card.title.replace("Nieuwe dienst", "Nieuwe diensten"),
      undo: UNDO,
      lines,
      list: {
        field: "dates",
        values: days.map(({ date }) => date),
        items: days.map((day) => ("why" in day ? { label: day.date, leftOut: day.why } : { label: when(day.startsAt, day.endsAt) })),
      },
    };
  },
  "escalations.close": async ({ escalationId, outcome, note }: { escalationId: string; outcome: string; note?: string }): Promise<Draft> => {
    const [found] = await db.select().from(escalations).where(eq(escalations.id, escalationId));
    if (!found || !["open", "in_progress"].includes(found.status)) throw new NoCard("Dit spoedgeval staat niet (meer) open.");
    return {
      title: outcome === "solved" ? "Spoedgeval afsluiten: opgelost" : "Spoedgeval afsluiten: loos alarm",
      undo: UNDO,
      lines: [["Spoed", found.reason], ...(await findShift(found.shiftId)).lines],
      ...(note?.trim() && { text: note }),
      warning: `${NOTHING_SENT} ${AFTER_READING}`,
    };
  },
};
