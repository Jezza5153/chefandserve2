/**
 * Onboarding-completeness read-model — "wie mist nog verplichte AVG/onboarding-gegevens om
 * ingezet + uitbetaald te worden?". Wraps the tested getOnboardingReadiness, which takes only
 * BOOLEANS (filled?) and returns the MISSING FIELD LABELS — never the sensitive values. So the
 * assistant can chase completeness without ever touching BSN/IBAN/ID data (AVG-safe by design).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefDocuments, chefs } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { countingTypes, idWithOffice, type DocumentType, type Paper } from "@/lib/domain/chef-papers";
import { getOnboardingReadiness } from "@/lib/domain/profile-completeness";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { env } from "@/lib/env";

/** Exported so the deployability gate (P3a) reuses the EXACT readiness inputs. */
export const CHEF_COLS = {
  id: chefs.id,
  fullName: chefs.fullName,
  firstName: chefs.firstName,
  surname: chefs.surname,
  dateOfBirth: chefs.dateOfBirth,
  bsnEncrypted: chefs.bsnEncrypted,
  ibanEncrypted: chefs.ibanEncrypted,
  bankAccountHolderName: chefs.bankAccountHolderName,
  idType: chefs.idType,
  idNumberEncrypted: chefs.idNumberEncrypted,
  idExpiresAt: chefs.idExpiresAt,
  street: chefs.street,
  houseNumber: chefs.houseNumber,
  postcode: chefs.postcode,
  applyingAs: chefs.applyingAs,
  employmentType: chefs.employmentType,
};

export type ChefRow = { [K in keyof typeof CHEF_COLS]: unknown } & { id: string; fullName: string };

/** Exported so the deployability gate (P3a) maps a chef row → readiness identically. */
export function readinessFor(c: ChefRow, docTypes: ReadonlySet<string>) {
  return getOnboardingReadiness({
    firstName: c.firstName as string | null,
    surname: c.surname as string | null,
    dateOfBirth: c.dateOfBirth,
    bsnFilled: !!c.bsnEncrypted,
    ibanFilled: !!c.ibanEncrypted,
    bankAccountHolderName: c.bankAccountHolderName as string | null,
    idType: c.idType as string | null,
    idNumberFilled: !!c.idNumberEncrypted,
    idExpiresAt: c.idExpiresAt as Date | string | null,
    street: c.street as string | null,
    houseNumber: c.houseNumber as string | null,
    postcode: c.postcode as string | null,
    applyingAs: c.applyingAs as string | null,
    employmentType: c.employmentType as string | null,
    hasIdFront: docTypes.has("id_copy_front"),
    hasIdBack: docTypes.has("id_copy_back"),
  });
}

export type ChefPapers = {
  /** The kinds that count today. */
  counting: ReadonlySet<DocumentType>;
  /** A copy of an ID is there, but the office has to look at it before it counts. */
  idWithOffice: boolean;
};

const NO_PAPERS: ChefPapers = { counting: new Set(), idWithOffice: false };

/** The papers of each chef, as they count today. Every chef that was asked for is in the answer. */
export async function chefPapers(
  chefIds: string[],
  conn: typeof db | TxConn = db,
): Promise<Map<string, ChefPapers>> {
  const out = new Map<string, ChefPapers>(chefIds.map((id) => [id, NO_PAPERS]));
  if (out.size === 0) return out;
  const docs = await conn
    .select({
      chefId: chefDocuments.chefId,
      type: chefDocuments.type,
      status: chefDocuments.status,
      expiresAt: chefDocuments.expiresAt,
    })
    .from(chefDocuments)
    .where(and(inArray(chefDocuments.chefId, [...out.keys()]), isNull(chefDocuments.deletedAt)))
    .orderBy(chefDocuments.createdAt, chefDocuments.id);
  const byChef = new Map<string, Paper[]>();
  for (const { chefId, ...paper } of docs) byChef.set(chefId, [...(byChef.get(chefId) ?? []), paper]);

  const today = amsterdamDayKey(new Date());
  for (const [chefId, papers] of byChef) {
    const counting = countingTypes(papers, today, { onlyChecked: env.DOCUMENT_REVIEW_REQUIRED === "true" });
    out.set(chefId, { counting, idWithOffice: idWithOffice(papers, counting, today) });
  }
  return out;
}

export type ChefOnboardingStatus = {
  chefId: string;
  chef: string;
  missing: string[];
  score: number;
  ready: boolean;
  idExpired: boolean;
  idExpiringSoon: boolean;
  /** `missing` still names the copy of the ID, but the chef has nothing left to send. */
  idWithOffice: boolean;
};

function statusOf(c: ChefRow, papers: ChefPapers): ChefOnboardingStatus {
  const { missingCritical, ...r } = readinessFor(c, papers.counting);
  return { chefId: c.id, chef: c.fullName, missing: missingCritical, ...r, idWithOffice: papers.idWithOffice };
}

/** What to ask the chef for: not what already waits for the office. */
export const missingFromChef = (status: Pick<ChefOnboardingStatus, "missing" | "idWithOffice">): string[] =>
  status.missing.filter((field) => !(field === "ID-kopie" && status.idWithOffice));

/** All ACTIVE chefs that are not yet onboarding-complete, least-complete first. Labels only. */
export async function sweepChefOnboarding(): Promise<ChefOnboardingStatus[]> {
  const rows = (await db
    .select(CHEF_COLS)
    .from(chefs)
    .where(and(isNull(chefs.deletedAt), eq(chefs.status, "active")))) as ChefRow[];
  if (rows.length === 0) return [];

  const papers = await chefPapers(rows.map((r) => r.id));
  return rows
    .map((c) => statusOf(c, papers.get(c.id)!))
    .filter((x) => !x.ready)
    .sort((a, b) => a.score - b.score);
}

/** One chef's onboarding status (missing field labels only). */
export async function chefOnboardingStatus(chefId: string): Promise<ChefOnboardingStatus | null> {
  const [c] = (await db.select(CHEF_COLS).from(chefs).where(eq(chefs.id, chefId)).limit(1)) as ChefRow[];
  return c ? statusOf(c, (await chefPapers([chefId])).get(chefId)!) : null;
}
