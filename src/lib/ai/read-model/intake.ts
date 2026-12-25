/**
 * Intake inbox read-model — the new/awaiting-triage applications the owner clears: chef
 * applications (who applied, what role, experience, where) and klant requests (which company,
 * what they need, when, headcount). Closes the assistant's biggest blind spot: it knew the
 * intake COUNT but couldn't see WHO. Read-only; owner-gated (inbox.read).
 */
import { desc, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefSubmissions, clientSubmissions } from "@/lib/db/schema";
import { countAll } from "@/lib/domain/part-of-list";
import { readRequestDetails, requestTimes } from "@/lib/domain/portal-request-details";
import { requestRoleLabel } from "@/lib/domain/request-role";
import { formatShiftDay } from "@/lib/hours-labels";
import { formatSegment } from "@/lib/labels";

const SUB_STATUS_NL: Record<string, string> = {
  new: "nieuw", triaged: "bekeken", converted: "omgezet", rejected: "afgewezen",
  duplicate: "duplicaat", cancelled_by_client: "ingetrokken",
};
const OPEN = ["new", "triaged"] as const;

export async function intakeInboxForAi(args: { limit: number }) {
  const [chefSubs, clientSubs] = await Promise.all([
    db
      .select({
        submissionId: chefSubmissions.id,
        fullName: chefSubmissions.fullName,
        roles: chefSubmissions.rolesRequested,
        years: chefSubmissions.yearsExperience,
        place: chefSubmissions.locationPreference,
        status: chefSubmissions.status,
        notes: chefSubmissions.notes,
        at: chefSubmissions.createdAt,
        total: countAll,
      })
      .from(chefSubmissions)
      .where(inArray(chefSubmissions.status, [...OPEN]))
      .orderBy(desc(chefSubmissions.createdAt), chefSubmissions.id)
      .limit(args.limit),
    db
      .select({
        submissionId: clientSubmissions.id,
        clientId: clientSubmissions.clientId,
        company: clientSubmissions.companyName,
        contact: clientSubmissions.contactName,
        role: clientSubmissions.roleRequested,
        segment: clientSubmissions.segment,
        place: clientSubmissions.location,
        when: clientSubmissions.dateNeeded,
        payload: clientSubmissions.rawPayload,
        headcount: clientSubmissions.headcount,
        status: clientSubmissions.status,
        notes: clientSubmissions.notes,
        at: clientSubmissions.createdAt,
        total: countAll,
      })
      .from(clientSubmissions)
      .where(inArray(clientSubmissions.status, [...OPEN]))
      .orderBy(desc(clientSubmissions.createdAt), clientSubmissions.id)
      .limit(args.limit),
  ]);

  const aantalChefs = chefSubs[0]?.total ?? 0;
  const aantalKlanten = clientSubs[0]?.total ?? 0;
  // `kind` and `submissionId` are what intake.convert asks for.
  return {
    chefs: chefSubs.map((s) => ({
      submissionId: s.submissionId,
      kind: "chef" as const,
      naam: s.fullName ?? "onbekend",
      wil: s.roles ?? "—",
      ervaring: s.years != null ? `${s.years} jr` : null,
      plaats: s.place ?? null,
      status: SUB_STATUS_NL[s.status] ?? s.status,
      aangevraagd: formatShiftDay(s.at),
      notitie: s.notes ?? null,
    })),
    klanten: clientSubs.map((s) => ({
      submissionId: s.submissionId,
      kind: "client" as const,
      bedrijf: s.company ?? "onbekend",
      contact: s.contact ?? null,
      // One we have already: the office makes a shift for it, intake.convert refuses.
      vanBestaandeKlant: s.clientId !== null,
      clientId: s.clientId,
      rol: s.role ? requestRoleLabel(s.role) : null,
      segment: formatSegment(s.segment) || null,
      plaats: s.place ?? null,
      wanneer: s.when ?? null,
      tijden: requestTimes(readRequestDetails(s.payload)) || null,
      aantal: s.headcount ?? null,
      status: SUB_STATUS_NL[s.status] ?? s.status,
      aangevraagd: formatShiftDay(s.at),
      notitie: s.notes ?? null,
    })),
    aantalChefs,
    aantalKlanten,
    totaal: aantalChefs + aantalKlanten,
  };
}
