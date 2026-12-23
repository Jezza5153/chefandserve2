/** The cards about the chefs themselves. */
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";

import { chefInSweep, missingFromChef, sweepChefOnboarding } from "@/lib/ai/read-model/onboarding";
import {
  AFTER_READING,
  type Draft,
  findChef,
  INVITE_LATER,
  type Lines,
  listed,
  mailTo,
  mayAdd,
  NOBODY_LIKE_IT,
  NoCard,
  NOTHING_SENT,
  noUndo,
  perHour,
  UNDO,
  when,
} from "@/lib/ai/runtime/cards/find";
import { chefFields } from "@/lib/ai/tools/add-people";
import { daysFromToday, daysProblem, timeOffIn } from "@/lib/ai/tools/availability";
import { chefChangeFieldLabel, formatChefChangeValue } from "@/lib/chef-profile-change-labels";
import { db } from "@/lib/db/client";
import { chefs, profileChangeRequests } from "@/lib/db/schema";
import { lastAskedForData, splitByLastAsked } from "@/lib/domain/chasing";
import { bookedShifts, periodInWords } from "@/lib/domain/chef-availability";
import { FOUND_US } from "@/lib/domain/origin-label";
import { chefsWhoCanLogIn, FIELD_LABELS } from "@/lib/domain/profile-data-requests";
import { formatDutchDay } from "@/lib/dutch-time";
import { formatChefRole, formatSegment } from "@/lib/labels";

async function profileChange(requestId: string, approve: boolean, notes?: string): Promise<Draft> {
  const [request] = await db.select().from(profileChangeRequests).where(eq(profileChangeRequests.id, requestId)).limit(1);
  if (!request) throw new NoCard("Dit wijzigingsverzoek bestaat niet (meer).");
  if (request.status !== "pending") throw new NoCard("Over dit wijzigingsverzoek is al beslist.");
  const chef = await findChef(request.chefId);
  return {
    title: approve ? "Wijziging in het profiel goedkeuren" : "Wijziging in het profiel afwijzen",
    undo: noUndo("wijzig het profiel zelf"),
    lines: [
      ["Chef", chef.name],
      ["Wat", chefChangeFieldLabel(request.field)],
      ["Nu", formatChefChangeValue(request.field, request.currentValue)],
      ["Gevraagd", formatChefChangeValue(request.field, request.proposedValue)],
      ["Reden van de chef", request.reason],
    ],
    recipients: mailTo(chef.name, chef.email),
    text: notes,
  };
}

/** When this chef was last asked to complete their data, so nobody gets the same mail twice in a week by accident. */
async function lastAsked(chefId: string): Promise<Lines> {
  const last = (await lastAskedForData([chefId])).get(chefId);
  return last ? [["Laatst gevraagd", formatDutchDay(last, { weekday: "long", day: "numeric", month: "long" })]] : [];
}

export const chefsCards = {
  "chefs.create": async (i: Parameters<typeof chefFields>[0], userId: string): Promise<Draft> => {
    const fields = chefFields(i);
    if (typeof fields === "string") throw new NoCard(fields);
    await mayAdd({ kind: "chef", fields }, userId);
    const { hourlyRateMinCents: from, hourlyRateMaxCents: to } = fields;
    return {
      title: `${fields.fullName} toevoegen als chef`,
      undo: noUndo("pas het profiel aan"),
      lines: [
        ["Naam", fields.fullName],
        ["E-mailadres", fields.email],
        ["Telefoon", fields.phone],
        ["Woonplaats", fields.city],
        ["Vakniveau", fields.vakniveau && formatChefRole(fields.vakniveau)],
        ["Werkt in", fields.segments?.map(formatSegment).join(", ")],
        ["Tarief van", from != null ? perHour(from) : null],
        ["Tarief tot", to != null ? perHour(to) : null],
        ["Kwam binnen via", fields.origin?.how && FOUND_US[fields.origin.how]],
      ],
      warning: `${NOBODY_LIKE_IT} ${INVITE_LATER}`,
    };
  },
  "chefs.update_contact": async (i: { chefId: string; phone?: string; fullName?: string; city?: string }): Promise<Draft> => ({
    title: `Gegevens van ${(await findChef(i.chefId)).name} wijzigen`,
    undo: UNDO,
    lines: [
      ["Telefoon wordt", i.phone],
      ["Naam wordt", i.fullName],
      ["Woonplaats wordt", i.city],
    ],
    warning: AFTER_READING,
  }),
  "chefs.set_availability": async (i: { chefId: string; from: string; to: string; state: "blocked" | "free" }): Promise<Draft> => {
    const chef = await findChef(i.chefId);
    const problem = daysProblem(i.from, i.to);
    if (problem) throw new NoCard(problem);
    const { from, to } = daysFromToday(i.from, i.to);
    const booked = i.state === "blocked" ? await bookedShifts([i.chefId], from, to) : [];
    return {
      title: `${chef.name} op ${i.state === "blocked" ? "niet beschikbaar" : "weer beschikbaar"} zetten`,
      undo: noUndo("zet de dagen opnieuw"),
      lines: [
        ["Chef", chef.name],
        ["Dagen", periodInWords(from, to)],
        ["Nu goedgekeurd vrij", i.state === "free" ? await timeOffIn(i.chefId, from, to) : ""],
        ["Blijft ingepland", booked.map((shift) => `${shift.client}, ${when(shift.startsAt, shift.endsAt)}`).join("; ")],
      ],
      warning: `${AFTER_READING} ${NOTHING_SENT}`,
    };
  },
  "chefs.enrich_from_cv": async (i: { chefId: string }): Promise<Draft> => ({
    title: `Voorstellen maken uit het cv van ${(await findChef(i.chefId)).name}`,
    undo: noUndo("wijs de voorstellen af op de chefpagina"),
    lines: [["Daarna", "Kantoor kijkt ze na op de chefpagina. Er verandert niets vanzelf."]],
    warning: AFTER_READING,
  }),
  "chefs.approve_profile_change": (i: { requestId: string; notes?: string }) => profileChange(i.requestId, true, i.notes),
  "chefs.reject_profile_change": (i: { requestId: string; notes?: string }) => profileChange(i.requestId, false, i.notes),
  "chefs.request_profile_data": async (i: { chefId: string; fields: string[]; channel?: string }): Promise<Draft> => {
    const chef = await findChef(i.chefId);
    const byMail = i.channel !== "whatsapp";
    if (byMail && !chef.email) throw new NoCard(`Van ${chef.name} is geen e-mailadres bekend.`);
    return {
      title: `Gegevens opvragen bij ${chef.name}`,
      undo: noUndo(),
      lines: [["Gevraagd", i.fields.map((field) => FIELD_LABELS[field] ?? field).join(", ")], ...(await lastAsked(i.chefId))],
      recipients: byMail ? mailTo(chef.name, chef.email) : [],
      warning: byMail ? undefined : `Er gaat vanzelf niets naar ${chef.name}: het WhatsApp-bericht stuur je zelf.`,
    };
  },
  "chefs.send_availability_reminder": async (i: { chefId?: string }): Promise<Draft> => {
    const targets = i.chefId
      ? [await findChef(i.chefId)]
      : await db
          .select({ name: chefs.fullName, email: chefs.email })
          .from(chefs)
          .where(and(eq(chefs.status, "active"), isNotNull(chefs.email), isNotNull(chefs.userId), isNull(chefs.deletedAt)));
    const recipients = targets.flatMap((chef) => mailTo(chef.name, chef.email));
    if (recipients.length === 0) throw new NoCard("Er is geen chef met een e-mailadres om te herinneren.");
    return {
      title: "Vragen om beschikbaarheid voor volgende week",
      undo: noUndo(),
      lines: [["Aantal chefs", String(recipients.length)]],
      recipients,
    };
  },
  "onboarding.request_missing": async (i: { chefId?: string }): Promise<Draft> => {
    const one = i.chefId ? await chefInSweep(i.chefId) : null;
    if (i.chefId && !one) throw new NoCard("Deze chef bestaat niet (meer).");
    const targets = one ? (one.ready ? [] : [one]) : await sweepChefOnboarding();
    if (targets.length === 0) throw new NoCard("Er ontbreken geen gegevens.");
    const missing = targets.map((t) => ({ ...t, fields: missingFromChef(t) })).filter((t) => t.fields.length > 0);
    if (missing.length === 0) throw new NoCard("Er is niets te vragen: de kopieën van het ID-bewijs zijn binnen en wachten op controle door kantoor.");
    const { due: asked, justAsked } = one ? { due: missing, justAsked: [] } : await splitByLastAsked(missing);
    const again = `De afgelopen week al gevraagd, nu niet opnieuw: ${listed(justAsked.map((t) => t.chef))}.`;
    if (asked.length === 0) throw new NoCard(again);

    const canLogIn = await chefsWhoCanLogIn(asked.map((t) => t.chefId));
    const [reached, skipped] = [asked.filter((t) => canLogIn.has(t.chefId)), asked.filter((t) => !canLogIn.has(t.chefId))];
    if (one && skipped.length > 0) throw new NoCard(`${one.chef} kan nog niet inloggen. Nodig deze chef eerst uit.`);
    const notYet = `${skipped.length === 1 ? "Kan" : "Kunnen"} nog niet inloggen en ${skipped.length === 1 ? "krijgt" : "krijgen"} niets: ${listed(skipped.map((t) => t.chef))}.`;
    if (reached.length === 0) throw new NoCard(`${notYet} Nodig hen eerst uit.`);
    const addresses = new Map(
      (
        await db
          .select({ id: chefs.id, email: chefs.email })
          .from(chefs)
          .where(inArray(chefs.id, reached.map((t) => t.chefId)))
      ).map((chef) => [chef.id, chef.email]),
    );
    return {
      title: "Ontbrekende gegevens opvragen",
      undo: noUndo(),
      lines: [...reached.map((t): Lines[number] => [t.chef, t.fields.map((field) => FIELD_LABELS[field] ?? field).join(", ")]), ...(one ? await lastAsked(one.chefId) : [])],
      recipients: reached.flatMap((t) => mailTo(t.chef, addresses.get(t.chefId) ?? null)),
      warning: [skipped.length > 0 && notYet, justAsked.length > 0 && again].filter(Boolean).join(" ") || undefined,
    };
  },
};
