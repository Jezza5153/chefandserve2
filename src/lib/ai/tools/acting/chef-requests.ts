/** One tool for what waits for the office about a chef: a change they asked for, a proposal from the cv, or days off. */
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { chefValueInWords } from "@/lib/ai/tools/acting/chef-update";
import { defineTool } from "@/lib/ai/tools/registry";
import { MAX_LINES, runLines } from "@/lib/ai/runtime/lines";
import { chefChangeFieldLabel, formatChefChangeValue } from "@/lib/chef-profile-change-labels";
import { db } from "@/lib/db/client";
import { chefs, chefVacationRequests, profileChangeRequests, profileSuggestions } from "@/lib/db/schema";
import { bookedShifts, PERIOD_PROBLEMS, periodInWords, periodProblem } from "@/lib/domain/chef-availability";
import { isChefField } from "@/lib/domain/chef-edit";
import { decideChefProfileChange, profileChangeErrorNl } from "@/lib/domain/chef-profile-changes";
import { decideVacationRequest } from "@/lib/domain/chef-requests";
import { settleDataRequests } from "@/lib/domain/profile-data-requests";
import { acceptSuggestion, dismissSuggestion, SUGGESTION_FIELD_LABEL } from "@/lib/domain/profile-suggestions";
import { formatDutchRange } from "@/lib/dutch-time";

const decideRequest = z.object({
  kind: z
    .enum(["profile_change", "time_off", "cv_proposal"])
    .describe("profile_change en time_off komen uit chefs.list_profile_changes, cv_proposal uit chefs.pending_cv_suggestions"),
  requestIds: z.array(z.string()).min(1).max(MAX_LINES).describe("Het requestId of suggestionId van elk verzoek, allemaal van dezelfde soort"),
  decision: z.enum(["approve", "refuse"]).describe("approve = goedkeuren, refuse = afwijzen"),
  note: z.string().max(1000).optional().describe("Toelichting die de chef leest. Verplicht bij afwijzen, behalve bij cv_proposal: daar leest niemand die"),
});
export type RequestDecision = z.infer<typeof decideRequest>;

const DECIDED = "hierover is al beslist";

/** What each request asks, looked up now, or an error that says why nothing can be decided. */
export async function readRequests({ kind, requestIds, decision, note }: RequestDecision) {
  const ids = [...new Set(requestIds)];
  if (decision === "refuse" && kind !== "cv_proposal" && !note?.trim()) throw new Error("Vraag waarom het wordt afgewezen: de chef leest de reden.");
  const chef = { chefId: chefs.id, name: chefs.fullName, email: chefs.email, userId: chefs.userId };
  type Asked = { id: string; chefId: string; name: string; email: string | null; userId: string | null; what: string; why?: string | null; stands?: string; leftOut?: string };
  let found: Asked[];

  if (kind === "time_off") {
    const rows = await db
      .select({ ...chef, request: chefVacationRequests })
      .from(chefVacationRequests)
      .innerJoin(chefs, eq(chefs.id, chefVacationRequests.chefId))
      .where(inArray(chefVacationRequests.id, ids));
    found = await Promise.all(
      rows
        .filter(({ request }) => request.kind === "time_off")
        .map(async ({ request, ...of }) => {
          const [from, to] = [request.startDate ?? "", request.endDate ?? request.startDate ?? ""];
          const problem = periodProblem(from, to);
          const booked = problem ? [] : await bookedShifts([of.chefId], from, to);
          return {
            ...of,
            id: request.id,
            what: problem ? "vrij, zonder goede dagen" : `vrij ${periodInWords(from, to)}`,
            why: request.note,
            stands: booked.map((shift) => `${shift.client}, ${formatDutchRange(shift.startsAt, shift.endsAt)}`).join("; "),
            leftOut: request.status !== "pending" ? DECIDED : problem && decision === "approve" ? `${PERIOD_PROBLEMS[problem]} Wijs het af en vraag de chef om een nieuw verzoek` : undefined,
          };
        }),
    );
  } else if (kind === "profile_change") {
    const rows = await db
      .select({ ...chef, request: profileChangeRequests })
      .from(profileChangeRequests)
      .innerJoin(chefs, eq(chefs.id, profileChangeRequests.chefId))
      .where(inArray(profileChangeRequests.id, ids));
    found = rows.map(({ request: { id, field, currentValue, proposedValue, reason, status }, ...of }) => ({
      ...of,
      id,
      what: `${chefChangeFieldLabel(field)} van ${formatChefChangeValue(field, currentValue)} naar ${formatChefChangeValue(field, proposedValue)}`,
      why: reason,
      leftOut: status === "pending" ? undefined : DECIDED,
    }));
  } else {
    const rows = await db
      .select({ ...chef, proposal: profileSuggestions })
      .from(profileSuggestions)
      .innerJoin(chefs, eq(chefs.id, profileSuggestions.chefId))
      .where(inArray(profileSuggestions.id, ids));
    found = rows.map(({ proposal: { id, field, currentValue, proposedValue, status }, ...of }) => {
      const words = (value: unknown) => (isChefField(field) ? chefValueInWords(field, value) : String(value));
      return {
        ...of,
        id,
        what: `${SUGGESTION_FIELD_LABEL[field] ?? field} van ${words(currentValue)} naar ${words(proposedValue)}`,
        leftOut: status === "pending" ? undefined : DECIDED,
      };
    });
  }
  const asked = ids.flatMap((id) => found.find((one) => one.id === id) ?? []);
  if (asked.length < ids.length) throw new Error("Een van deze verzoeken bestaat niet (meer). Zoek eerst opnieuw op wat er wacht.");
  return asked;
}

const NOT_SAVED: Record<string, string> = { "not-pending": DECIDED, ...PERIOD_PROBLEMS };

export const chefsDecideRequest = defineTool({
  name: "chefs.decide_request",
  title: "Beslissen over verzoeken van chefs",
  description:
    "Keurt goed of wijst af wat over een chef op kantoor wacht: een wijziging die de chef aanvroeg (naam, e-mail, vakniveau, uurtarief), vrije dagen, of een voorstel uit het cv. Meer tegelijk kan, van één soort. Een wijziging staat meteen in het profiel, vrije dagen meteen als niet beschikbaar. Een dienst die al staat blijft staan: de kaart noemt hem. Niet voor geld dat een chef vraagt (payouts.decide), een wijziging van kantoor zelf (chefs.update) of een verzoek van een klant (clients.decide_shift_request).",
  risk: "outbound",
  permission: { resource: "chefs", action: "write" },
  input: decideRequest,
  describeAction: ({ requestIds, decision }) => `${requestIds.length} verzoek(en) van chefs ${decision === "approve" ? "goedkeuren" : "afwijzen"}.`,
  run: async (input, { actor }) => {
    const asked = await readRequests(input);
    const decidedBy = actor.requestedByUserId;
    const [approve, note] = [input.decision === "approve", input.note?.trim() || null];
    const decision = approve ? "approved" : "rejected";

    const one = async ({ id, chefId, leftOut }: (typeof asked)[number]): Promise<{ ok: true; ids: string[] } | { ok: false; why: string }> => {
      if (leftOut) return { ok: false, why: leftOut };
      if (input.kind === "profile_change") {
        const res = await decideChefProfileChange({ requestId: id, decidedBy, decision, decisionNotes: note });
        if (!res.ok) return { ok: false, why: profileChangeErrorNl(res.reason) };
      } else if (input.kind === "time_off") {
        const res = await decideVacationRequest({ id, decidedBy, decision, decisionNote: note, mayDecidePayout: false });
        if (!res.ok) return { ok: false, why: NOT_SAVED[res.reason ?? ""] ?? DECIDED };
      } else {
        const { ok } = approve
          ? await acceptSuggestion({ suggestionId: id, decidedBy, actorKind: "owner" })
          : await dismissSuggestion({ suggestionId: id, decidedBy });
        if (!ok) return { ok: false, why: DECIDED };
      }
      if (approve) await settleDataRequests(chefId);
      return { ok: true, ids: [id, chefId] };
    };
    const { lines, ids } = await runLines(asked, one);
    const done = lines.filter((line) => line.ended === "done").length;
    return { data: { decision: input.decision, done }, lines, ids, summary: `${done} van ${asked.length} ${approve ? "goedgekeurd" : "afgewezen"}.` };
  },
});
