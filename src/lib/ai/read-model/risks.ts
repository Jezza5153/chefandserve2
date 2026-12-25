/**
 * Risk scan — forward-looking "wat kan ons deze week bijten", for proactive intelligence:
 *   1. Onderbezetting — diensten binnen 7 dagen met nog open plekken, geteld als op de planning.
 *   2. Verlopende papieren bij INGEROOSTERDE chefs — een document dat verloopt terwijl de chef
 *      een bevestigde/geaccepteerde dienst in de toekomst heeft (dan kan die straks niet werken).
 *   3. Vastgelopen uren — ingediend > 5 dagen niet getekend, of concept > 3 dagen niet ingediend.
 *
 * Read-only, owner-scoped. Severity-sorted (hoog → middel).
 */
import { and, asc, eq, gte, inArray, isNotNull, lt, notInArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import { chefDocuments, chefs, clients, placements, shiftHours, shifts } from "@/lib/db/schema";
import { lastDayMatters } from "@/lib/domain/documents-to-check";
import { filledPlaces } from "@/lib/domain/report-definitions";
import {
  addDaysToKey,
  amsterdamDayKey,
  amsterdamMidnightUtc,
  formatDutchDateTime,
  formatDutchDay,
} from "@/lib/dutch-time";

const DOC_TYPE_NL: Record<string, string> = {
  cv: "CV", photo: "foto", certificate: "certificaat", id_document: "ID-bewijs",
  id_copy_front: "ID (voor)", id_copy_back: "ID (achter)", bsn_registration: "BSN-registratie",
  bank_card: "bankpas", other: "document",
};
const dayNl = (d: Date | string) => formatDutchDay(d, { day: "numeric", month: "long" });
const names = (xs: (string | null)[], max = 3) => {
  const u = [...new Set(xs.filter((x): x is string => !!x))];
  return u.length <= max ? u.join(", ") : `${u.slice(0, max).join(", ")} +${u.length - max}`;
};

export type Risk = {
  ernst: "hoog" | "middel";
  soort: string;
  melding: string;
  /** The first few it is about, to go on with. */
  diensten?: { shiftId: string; clientId: string; klant: string | null; wanneer: string }[];
  chefs?: { chefId: string; chef: string }[];
  uren?: { hoursId: string; clientId: string; klant: string; chefId: string; chef: string; wachtOp: "klant" | "chef"; sinds: string }[];
};
const LISTED = 10;

/**
 * A paper that runs out within 30 days, or did, of a chef who is on a shift to come. Per paper the first
 * shift, and the first one after its last day.
 */
export async function papersOfBookedChefs(now: Date) {
  const in30d = amsterdamMidnightUtc(addDaysToKey(amsterdamDayKey(now), 31)); // through the 30th day
  const rows = await db
    .select({ chefId: chefs.id, chef: chefs.fullName, docType: chefDocuments.type, expiresAt: chefDocuments.expiresAt, shiftAt: shifts.startsAt })
    .from(chefDocuments)
    .innerJoin(chefs, eq(chefs.id, chefDocuments.chefId))
    .innerJoin(placements, eq(placements.chefId, chefs.id))
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .where(
      and(
        lastDayMatters,
        isNotNull(chefDocuments.expiresAt),
        lt(chefDocuments.expiresAt, in30d),
        inArray(placements.status, ["confirmed", "accepted"]),
        gte(shifts.startsAt, now),
      ),
    )
    .orderBy(asc(shifts.startsAt), asc(chefDocuments.id));
  type Paper = Omit<(typeof rows)[number], "expiresAt"> & { expiresAt: Date; notValidAt: Date | null };
  const papers = new Map<string, Paper>();
  for (const r of rows) {
    const key = `${r.chefId}|${r.docType}`;
    const paper: Paper = papers.get(key) ?? { ...r, expiresAt: r.expiresAt!, notValidAt: null };
    // On its last day it still counts.
    if (amsterdamDayKey(r.shiftAt) > amsterdamDayKey(paper.expiresAt)) paper.notValidAt ??= r.shiftAt;
    papers.set(key, paper);
  }
  return [...papers.values()];
}

/** Hours that hang: the client did not sign for 5 days, or the chef did not send them in for 3. Longest first. */
export async function hoursThatHang(now: Date, { chefAfterDays = 3 } = {}) {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const rows = await db
    .select({
      hoursId: shiftHours.id,
      status: shiftHours.status,
      clientId: clients.id,
      client: clients.companyName,
      chefId: chefs.id,
      chef: chefs.fullName,
      submittedAt: shiftHours.submittedAt,
      createdAt: shiftHours.createdAt,
    })
    .from(shiftHours)
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .where(
      or(
        and(eq(shiftHours.status, "submitted"), lt(shiftHours.submittedAt, daysAgo(5))),
        and(eq(shiftHours.status, "draft"), lt(shiftHours.createdAt, daysAgo(chefAfterDays))),
      ),
    )
    .orderBy(asc(shiftHours.id));
  return rows
    .map(({ status, submittedAt, createdAt, ...r }) =>
      status === "submitted"
        ? { ...r, waitsFor: "client" as const, since: submittedAt! }
        : { ...r, waitsFor: "chef" as const, since: createdAt },
    )
    .sort((a, b) => a.since.getTime() - b.since.getTime());
}

export async function scanRisksForAi(now: Date): Promise<{ risks: Risk[]; count: number }> {
  const in2d = new Date(now.getTime() + 2 * 86_400_000);
  const today = amsterdamDayKey(now);
  const in7d = amsterdamMidnightUtc(addDaysToKey(today, 7));

  const s = alias(shifts, "s"); // the name report-definitions expects

  const [understaffed, expiringScheduled, stuckHours] = await Promise.all([
    db
      .select({ shiftId: s.id, clientId: s.clientId, client: clients.companyName, at: s.startsAt })
      .from(s)
      .leftJoin(clients, eq(clients.id, s.clientId))
      .where(
        and(
          notInArray(s.status, ["cancelled", "completed"]),
          gte(s.startsAt, now),
          lt(s.startsAt, in7d),
          sql`${filledPlaces} < s.headcount`,
        ),
      )
      .orderBy(asc(s.startsAt)),
    papersOfBookedChefs(now),
    hoursThatHang(now),
  ]);

  const risks: Risk[] = [];

  if (understaffed.length > 0) {
    const urgent = understaffed.some((u) => new Date(u.at) < in2d);
    risks.push({
      ernst: urgent ? "hoog" : "middel",
      soort: "onderbezetting",
      melding: `${understaffed.length} dienst(en) binnen 7 dagen met nog open plekken (${names(understaffed.map((u) => u.client))}) — eerstvolgende ${dayNl(understaffed[0].at)}.`,
      diensten: understaffed
        .slice(0, LISTED)
        .map((u) => ({ shiftId: u.shiftId, clientId: u.clientId, klant: u.client, wanneer: formatDutchDateTime(u.at) })),
    });
  }

  if (expiringScheduled.length > 0) {
    const items = expiringScheduled.map(
      (r) => `${r.chef} (${DOC_TYPE_NL[r.docType] ?? r.docType} verloopt ${dayNl(r.expiresAt)}, dienst ${dayNl(r.shiftAt)})`,
    );
    risks.push({
      ernst: "hoog",
      soort: "verlopend document bij ingeroosterde chef",
      melding: `${items.length} ingeroosterde chef(s) met een verlopend document: ${items.slice(0, 4).join("; ")}${items.length > 4 ? " …" : ""}.`,
      chefs: [...new Map(expiringScheduled.map((r) => [r.chefId, { chefId: r.chefId, chef: r.chef }])).values()].slice(0, LISTED),
    });
  }

  const submitted = stuckHours.filter((h) => h.waitsFor === "client").length;
  const draft = stuckHours.length - submitted;
  if (submitted > 0 || draft > 0) {
    const parts = [
      submitted > 0 ? `${submitted} > 5 dagen niet getekend door de klant` : "",
      draft > 0 ? `${draft} > 3 dagen niet ingediend door de chef` : "",
    ].filter(Boolean);
    risks.push({
      ernst: "middel",
      soort: "vastgelopen uren",
      melding: `Urenregels blijven hangen: ${parts.join(", ")}.`,
      uren: stuckHours.slice(0, LISTED).map((h) => ({
        hoursId: h.hoursId,
        clientId: h.clientId,
        klant: h.client,
        chefId: h.chefId,
        chef: h.chef,
        wachtOp: h.waitsFor === "client" ? "klant" : "chef",
        sinds: dayNl(h.since),
      })),
    });
  }

  risks.sort((a, b) => (a.ernst === b.ernst ? 0 : a.ernst === "hoog" ? -1 : 1));
  return { risks, count: risks.length };
}
