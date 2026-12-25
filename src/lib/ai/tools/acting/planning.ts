/** What the assistant can do about shifts, who works on them, and the roster, once "planning" is in AI_ACTS. */
import { and, asc, eq, gte, lt } from "drizzle-orm";
import { z } from "zod";

import { MAX_LINES, runLines } from "@/lib/ai/runtime/lines";
import { conceptPutStep, conceptTakenStep } from "@/lib/ai/runtime/undo/planning";
import type { ActingTools } from "@/lib/ai/tools/acting/area";
import { escalationsClose, shiftsAdd, shiftsCancel } from "@/lib/ai/tools/acting/shifts";
import { placementIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { inTheWay, letOp, placementsPropose } from "@/lib/ai/tools/placements";
import { periodRange } from "@/lib/ai/tools/roster";
import type { ToolRunResult } from "@/lib/ai/types";
import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { chefDropsOut, type DropOutReason } from "@/lib/domain/chef-drops-out";
import { draftPlacement } from "@/lib/domain/matching";
import { officeVerdict } from "@/lib/domain/placement-guard";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { autofillWeek, copyLastWeek } from "@/lib/domain/roster-autofill";
import { clearDraftsForPeriod, removeDraftPlacement } from "@/lib/domain/roster-publish";
import { newsInWords, type ShiftNewsReport } from "@/lib/domain/shift-news";
import { emptyPlacesText, passedOverText, shiftInWords, twoConcepts } from "@/lib/publish-skip-label";

type Period = "this_week" | "next_week" | "this_month";
export type ConceptInput = {
  action: "fill" | "copy_last_week" | "put" | "remove" | "clear";
  period?: Period;
  shiftId?: string;
  chefId?: string;
};

export const BY_WEEK = "Een week eerder overnemen kan alleen voor deze of volgende week.";
export function conceptPeriod({ action, period = "this_week" }: ConceptInput) {
  if (action === "copy_last_week" && period === "this_month") throw new Error(BY_WEEK);
  return periodRange(period, new Date());
}

/** The chef and the shift that one concept is about, with the row that is there now. */
export async function conceptAt({ shiftId, chefId }: ConceptInput) {
  if (!shiftId || !chefId) throw new Error("Zoek eerst de dienst (shifts.find) en de chef (chefs.find) op en geef beide ids mee.");
  const [[chef], [shift], [row]] = await Promise.all([
    db.select({ name: chefs.fullName }).from(chefs).where(eq(chefs.id, chefId)),
    db
      .select({ client: clients.companyName, startsAt: shifts.startsAt })
      .from(shifts)
      .innerJoin(clients, eq(clients.id, shifts.clientId))
      .where(eq(shifts.id, shiftId)),
    db
      .select({ id: placements.id })
      .from(placements)
      .where(and(eq(placements.shiftId, shiftId), eq(placements.chefId, chefId), eq(placements.status, "draft"))),
  ]);
  if (!chef) throw new Error("Deze chef bestaat niet (meer).");
  if (!shift) throw new Error("Deze dienst bestaat niet (meer).");
  return { shiftId, chefId, chef: chef.name, place: shiftInWords(shift), over: shift.startsAt <= new Date(), conceptId: row?.id ?? null };
}
export const NO_CONCEPT = "Deze chef staat niet als concept op deze dienst.";
export const SHIFT_OVER = "Deze dienst is al begonnen.";

async function put(input: ConceptInput, actorUserId: string): Promise<ToolRunResult> {
  const { shiftId, chefId, chef, place, over } = await conceptAt(input);
  if (over) throw new Error(SHIFT_OVER);
  const res = await draftPlacement(shiftId, chefId, { proposedBy: actorUserId, onlyIfFree: true });
  switch (res.status) {
    case "already_active":
      throw new Error(`${chef} staat al op deze dienst.`);
    case "no_place":
      throw new Error("Op deze dienst is geen plek vrij.");
    case "shift_cancelled":
      throw new Error("Deze dienst is geannuleerd.");
    case "refused":
      throw new Error(`Dit kan niet: ${officeVerdict(res.findings, null).blockers.join(", ")}.`);
  }
  const { blockers, warnings } = officeVerdict(res.findings, null);
  const known = [...blockers, ...warnings, ...twoConcepts(res.findings)];
  return {
    data: { placementId: res.placementId, shiftId, chefId, letOp: known },
    summary: `${chef} staat als concept op ${place}.${known.length ? ` Let op bij publiceren: ${known.join("; ")}.` : ""}`,
    undo: [conceptPutStep({ placementId: res.placementId, name: `${chef} op ${place}` })],
  };
}

async function remove(input: ConceptInput, actorUserId: string): Promise<ToolRunResult> {
  const { shiftId, chefId, chef, place, conceptId } = await conceptAt(input);
  const [taken] = conceptId ? await removeDraftPlacement({ placementId: conceptId, actorUserId }) : [];
  if (!taken) throw new Error(NO_CONCEPT);
  const name = `${chef} op ${place}`;
  return { data: { shiftId, chefId }, summary: `Concept weggehaald: ${name}.`, undo: [conceptTakenStep(taken, name)] };
}

async function clear(input: ConceptInput, actorUserId: string): Promise<ToolRunResult> {
  const { startUtc, endUtc, label } = conceptPeriod(input);
  // Their names first: afterwards some of the rows are gone.
  const names = new Map((await conceptsIn({ startUtc, endUtc })).map((c) => [c.placementId, `${c.chef} op ${shiftInWords(c)}`]));
  const taken = await clearDraftsForPeriod({ startUtc, endUtc, actorUserId });
  return {
    data: { weggehaald: taken.length },
    summary: taken.length === 0 ? `Er stonden ${label} geen concepten.` : `${counted(taken.length)} van ${label} weggehaald.`,
    undo: taken.map((row) => conceptTakenStep(row, names.get(row.placementId) ?? "een concept")),
  };
}
const counted = (n: number) => (n === 1 ? "1 concept" : `${n} concepten`);

export const conceptsIn = ({ startUtc, endUtc }: { startUtc: Date; endUtc: Date }) =>
  db
    .select({ placementId: placements.id, chef: chefs.fullName, client: clients.companyName, startsAt: shifts.startsAt })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(and(eq(placements.status, "draft"), gte(shifts.startsAt, startUtc), lt(shifts.startsAt, endUtc)))
    .orderBy(asc(shifts.startsAt), asc(chefs.fullName));

async function fill(input: ConceptInput, actorUserId: string): Promise<ToolRunResult> {
  const { startUtc, endUtc, label } = conceptPeriod(input);
  const plan = input.action === "fill" ? autofillWeek : copyLastWeek;
  const { filled, openSlotsBefore: open, passedOver, picks, empty } = await plan({ startUtc, endUtc, actorUserId });
  const places = open === 1 ? "plek" : "plekken";
  return {
    data: {
      gevuld: filled,
      open,
      concepten: picks.map(({ placementId, shiftId, chefId, chefName, why, ...place }) => ({ placementId, shiftId, chefId, chef: chefName, waar: shiftInWords(place), waarom: why })),
      leeg: empty.map(({ shiftId, open: n, closest, ...place }) => ({ shiftId, waar: shiftInWords(place), plekken: n, dichtstbij: closest.map((c) => ({ chef: c.chefName, waarom: c.why })) })),
    },
    lists: [
      { field: "concepten", total: picks.length },
      { field: "leeg", total: empty.length },
    ],
    summary:
      open === 0
        ? `Er zijn ${label} geen open plekken.`
        : `${filled} van ${open} open ${places} van ${label} gevuld met ${filled === 1 ? "een concept" : "concepten"}.` + emptyPlacesText(empty) + passedOverText(passedOver),
    undo: picks.map((pick) => conceptPutStep({ placementId: pick.placementId, name: `${pick.chefName} op ${shiftInWords(pick)}` })),
  };
}

export const rosterConcept = defineTool({
  name: "roster.concept",
  title: "Concepten op het planbord",
  description:
    "Zet concepten op het planbord of haalt ze eraf. Een concept ziet alleen kantoor: niemand krijgt bericht, en de gebruiker kan het met één klik terugdraaien. action: fill = open plekken van de periode vullen met de best passende vrije chefs ('vul volgende week'); copy_last_week = dezelfde chefs als een week eerder ('zelfde chefs als vorige week'); put = één chef op één dienst; remove = één concept weghalen; clear = alle concepten van de periode weghalen, dat wacht op een akkoord. Het antwoord noemt welke plekken leeg bleven en wie er het dichtst bij kwam. Niet om chefs uit te nodigen (placements.propose voor één chef, roster.publish voor alle concepten) of een chef die al gevraagd is van de dienst te halen (placements.cancel).",
  risk: "self",
  raise: ({ action }) => (action === "clear" ? "outbound" : null),
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    action: z.enum(["fill", "copy_last_week", "put", "remove", "clear"]).describe("Wat er moet gebeuren, zie de uitleg"),
    period: z
      .enum(["this_week", "next_week", "this_month"])
      .optional()
      .describe("Bij fill, copy_last_week en clear: this_week = deze week, next_week = volgende week, this_month = deze maand (niet bij copy_last_week). Standaard this_week"),
    shiftId: z.string().optional().describe("Bij put en remove: id van de dienst, uit shifts.find"),
    chefId: z.string().optional().describe("Bij put en remove: id van de chef, uit chefs.find"),
  }),
  describeAction: ({ action }) => (action === "clear" ? "Alle concepten van de periode weghalen." : "Concepten op het planbord wijzigen."),
  run: (input, { actor: { requestedByUserId: me } }) => {
    switch (input.action) {
      case "put":
        return put(input, me);
      case "remove":
        return remove(input, me);
      case "clear":
        return clear(input, me);
      default:
        return fill(input, me);
    }
  },
});

/* ----- who works on a shift -------------------------------------------------- */

/** Confirming takes a yes of the chef first. In words, for one that cannot be confirmed. */
export const NO_YES_YET: Partial<Record<string, string>> = {
  draft: "is nog een concept",
  proposed: "heeft nog geen ja gezegd",
  confirmed: "is al bevestigd",
};
export const noYes = (status: string) => NO_YES_YET[status] ?? "staat niet meer op deze dienst";

/** Everybody who said yes in this period, the first shift first. */
export const acceptedIn = async (period: Period) => {
  const { startUtc, endUtc } = periodRange(period, new Date());
  const rows = await db
    .select({ id: placements.id })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .where(and(eq(placements.status, "accepted"), gte(shifts.startsAt, startUtc), lt(shifts.startsAt, endUtc)))
    .orderBy(asc(shifts.startsAt), asc(placements.id));
  return rows.map(({ id }) => id);
};

export const placementsConfirmAccepted = defineTool({
  name: "placements.confirm_accepted",
  title: "Chefs bevestigen die ja zeiden",
  description:
    "Bevestigt chefs die ja hebben gezegd: één, een paar, of iedereen van een periode ('bevestig alles voor volgende week'). Chef en klant krijgen een mail. De gebruiker ziet per chef een regel en kan er een paar uithalen. Geef placementIds, of alleen period voor iedereen die in die periode ja zei. Heeft de chef alleen aan de telefoon ja gezegd, leg dat dan eerst vast (placements.answer).",
  risk: "financial",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    placementIds: z.array(z.string()).max(MAX_LINES).optional().describe("Ids van plaatsingen, uit shifts.detail of planner.cockpit"),
    period: z.enum(["this_week", "next_week", "this_month"]).optional().describe("Zonder placementIds: iedereen die in deze periode ja zei"),
  }),
  describeAction: () => "Chefs bevestigen die ja zeiden (chef en klant krijgen bericht).",
  run: async ({ placementIds }, { actor }) => {
    if (!placementIds?.length) throw new Error("Er is niemand om te bevestigen.");
    const letOp: { placementId: string; letOp: string[] }[] = [];
    const ran = await runLines(placementIds, async (placementId) => {
      const res = await transitionPlacement({ placementId, newStatus: "confirmed", actorUserId: actor.requestedByUserId, expectedStatus: "accepted" });
      if (!res.ok) return { ok: false, why: (res.blockers ?? [res.reason]).join(", ") };
      if (!res.changed) return { ok: false, why: "is daarna veranderd" };
      if (res.warnings) letOp.push({ placementId, letOp: res.warnings });
      return { ok: true, ids: [placementId] };
    });
    const done = ran.ids.length;
    return { ...ran, data: { bevestigd: ran.ids, letOp }, summary: `${done} van ${placementIds.length} bevestigd.` };
  },
});

export const placementsAnswer = defineTool({
  name: "placements.answer",
  title: "Antwoord van een chef vastleggen",
  description:
    "Legt vast wat een chef aan de telefoon of in een berichtje antwoordde op een voorstel: 'Sofie zegt ja voor vrijdag', 'Amir kan niet'. Alleen als de chef gevraagd is en nog niet antwoordde. Bevestigen is daarna een aparte stap (placements.confirm_accepted). Zegt een chef af die eerder ja zei, dan is het placements.take_off.",
  risk: "outbound",
  permission: { resource: "shifts", action: "write" },
  input: z.object({ placementId: placementIdField, answer: z.enum(["yes", "no"]).describe("yes = de chef komt, no = de chef kan of wil niet") }),
  describeAction: ({ answer }) => `Vastleggen dat de chef ${answer === "yes" ? "ja" : "nee"} zei.`,
  run: async ({ placementId, answer }, { actor }) => {
    const res = await transitionPlacement({
      placementId,
      newStatus: answer === "yes" ? "accepted" : "rejected",
      actorUserId: actor.requestedByUserId,
      expectedStatus: "proposed",
    });
    if (!res.ok) return { data: { status: "blocked", blockers: res.blockers }, summary: `Niet vastgelegd, ${inTheWay(res.blockers ?? [])}` };
    if (!res.changed) throw new Error("Niet vastgelegd: deze chef wacht niet (meer) op een antwoord.");
    const said = answer === "yes" ? "Vastgelegd: de chef komt. Bevestigen moet nog." : `Vastgelegd: de chef komt niet. ${res.news ? newsInWords(res.news) : ""}`;
    return { data: { id: placementId, status: answer === "yes" ? "accepted" : "rejected" }, summary: `${said}${letOp(res.warnings)}`.trim() };
  },
});

export type TakeOffInput = { placementId: string; reason: DropOutReason; note?: string; proposeInstead?: string[] };

export const placementsTakeOff = defineTool({
  name: "placements.take_off",
  title: "Chef van een dienst halen",
  description:
    "Haalt één chef van een dienst, bijvoorbeeld omdat de chef ziek is, en stelt in dezelfde stap vervangers voor: 'Daniel is ziek, los het op'. Zoek eerst wie er kan (shifts.suggest_chefs) en geef hoogstens drie chefs mee. De plek komt weer open, de dienst blijft. Ziek en niet gekomen tellen mee voor hoe betrouwbaar de chef is, 'anders' niet; weet je de reden niet, vraag die dan. Niet voor een klant die een dienst wil afzeggen (clients.decide_shift_request) en niet voor een concept (roster.concept).",
  risk: "financial",
  permission: { resource: "shifts", action: "write" },
  input: z.object({
    placementId: placementIdField,
    reason: z
      .enum(["ziek", "no_show", "anders"])
      .describe("ziek = de chef is ziek; no_show = de chef kwam niet opdagen; anders = iets anders, zoals een klant die schuift of een fout van ons"),
    note: z.string().max(300).optional().describe("Korte toelichting voor kantoor"),
    proposeInstead: z.array(z.string()).max(3).optional().describe("Ids van chefs die daarna een voorstel krijgen, uit shifts.suggest_chefs"),
  }),
  describeAction: () => "Een chef van een dienst halen.",
  run: async ({ placementId, reason, note, proposeInstead = [] }, ctx) => {
    const actorUserId = ctx.actor.requestedByUserId;
    const [row] = await db.select({ status: placements.status, shiftId: placements.shiftId }).from(placements).where(eq(placements.id, placementId));
    const gone = new Error("Er is niets veranderd: deze chef staat niet meer zo op de dienst. Kijk eerst hoe het nu staat.");
    if (!row) throw gone;
    let news: ShiftNewsReport | undefined;
    if (row.status === "proposed") {
      const res = await transitionPlacement({ placementId, newStatus: "cancelled", actorUserId, expectedStatus: "proposed" });
      if (!res.ok || !res.changed) throw gone;
      news = res.news;
    } else {
      const res = await chefDropsOut({ placementId, reason, note, actorUserId });
      if (!res.ok) throw gone;
      news = res.news;
    }
    // From here on the chef is off. Somebody who cannot be asked is told, and stops nothing.
    const asked: { chefId: string; answer: string }[] = [];
    for (const chefId of proposeInstead) {
      const answer = await placementsPropose.run({ shiftId: row.shiftId, chefId }, ctx).then(
        (res) => res.summary,
        (err) => {
          console.error("[ai] replacement not proposed:", err instanceof Error ? err.message : err);
          return "Niet zeker of het voorstel weg is: kijk op de dienst.";
        },
      );
      const [chef] = await db.select({ name: chefs.fullName }).from(chefs).where(eq(chefs.id, chefId));
      asked.push({ chefId, answer: `${chef?.name ?? "Deze chef"}: ${answer}` });
    }
    return {
      data: { id: placementId, shiftId: row.shiftId, voorgesteld: asked },
      summary: ["De chef is van de dienst.", news && newsInWords(news), ...asked.map(({ answer }) => answer)].filter(Boolean).join(" "),
      ids: [placementId],
    };
  },
});

export const planningTools: ActingTools = {
  tools: [rosterConcept, placementsConfirmAccepted, placementsAnswer, placementsTakeOff, shiftsAdd, shiftsCancel, escalationsClose],
  replaces: {
    "roster.autofill": "roster.concept",
    "roster.copy_last_week": "roster.concept",
    "placements.confirm": "placements.confirm_accepted",
    "placements.cancel": "placements.take_off",
    "shifts.create": "shifts.add",
  },
};
