/** What the assistant can do about shifts, who works on them, and the roster, once "planning" is in AI_ACTS. */
import { and, asc, eq, gte, lt } from "drizzle-orm";
import { z } from "zod";

import { conceptPutStep, conceptTakenStep } from "@/lib/ai/runtime/undo/planning";
import type { ActingTools } from "@/lib/ai/tools/acting/area";
import { defineTool } from "@/lib/ai/tools/registry";
import { periodRange } from "@/lib/ai/tools/roster";
import type { ToolRunResult } from "@/lib/ai/types";
import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { draftPlacement } from "@/lib/domain/matching";
import { officeVerdict } from "@/lib/domain/placement-guard";
import { autofillWeek, copyLastWeek } from "@/lib/domain/roster-autofill";
import { clearDraftsForPeriod, removeDraftPlacement } from "@/lib/domain/roster-publish";
import { emptyPlacesText, passedOverText, placeInWords, twoConcepts } from "@/lib/publish-skip-label";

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
  return { shiftId, chefId, chef: chef.name, place: placeInWords(shift), over: shift.startsAt <= new Date(), conceptId: row?.id ?? null };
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
  const names = new Map((await conceptsIn({ startUtc, endUtc })).map((c) => [c.placementId, `${c.chef} op ${placeInWords(c)}`]));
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
      concepten: picks.map(({ placementId, shiftId, chefId, chefName, why, ...place }) => ({ placementId, shiftId, chefId, chef: chefName, waar: placeInWords(place), waarom: why })),
      leeg: empty.map(({ shiftId, open: n, closest, ...place }) => ({ shiftId, waar: placeInWords(place), plekken: n, dichtstbij: closest.map((c) => ({ chef: c.chefName, waarom: c.why })) })),
    },
    lists: [
      { field: "concepten", total: picks.length },
      { field: "leeg", total: empty.length },
    ],
    summary:
      open === 0
        ? `Er zijn ${label} geen open plekken.`
        : `${filled} van ${open} open ${places} van ${label} gevuld met ${filled === 1 ? "een concept" : "concepten"}.` + emptyPlacesText(empty) + passedOverText(passedOver),
    undo: picks.map((pick) => conceptPutStep({ placementId: pick.placementId, name: `${pick.chefName} op ${placeInWords(pick)}` })),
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
    shiftId: z.string().optional().describe("Bij put en remove: id van de dienst (uuid), uit shifts.find"),
    chefId: z.string().optional().describe("Bij put en remove: id van de chef (uuid), uit chefs.find"),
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

export const planningTools: ActingTools = { tools: [rosterConcept], replaces: ["roster.autofill", "roster.copy_last_week"] };
