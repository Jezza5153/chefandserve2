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
import { countingTypes, idWithOffice, paperState, type DocumentType, type Paper } from "@/lib/domain/chef-papers";
import { getOnboardingReadiness } from "@/lib/domain/profile-completeness";
import { addDaysToKey, amsterdamDayKey } from "@/lib/dutch-time";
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
  /** The chef sent the next ID, which the office did not look at yet, also when older copies still count. */
  newId: boolean;
};

/** So long before the last day of an ID the chef reads that a new one is needed (`idExpiringSoon`). A copy from before that is of the old one. */
const NEXT_ID_DAYS = 60;

const NO_PAPERS: ChefPapers = { counting: new Set(), idWithOffice: false, newId: false };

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
      createdAt: chefDocuments.createdAt,
      idLastDay: chefs.idExpiresAt,
    })
    .from(chefDocuments)
    .innerJoin(chefs, eq(chefs.id, chefDocuments.chefId))
    .where(and(inArray(chefDocuments.chefId, [...out.keys()]), isNull(chefDocuments.deletedAt)))
    .orderBy(chefDocuments.createdAt, chefDocuments.id);
  const byChef = new Map<string, (Paper & { createdAt: Date; idLastDay: string | null })[]>();
  for (const { chefId, ...paper } of docs) byChef.set(chefId, [...(byChef.get(chefId) ?? []), paper]);

  const today = amsterdamDayKey(new Date());
  for (const [chefId, papers] of byChef) {
    const counting = countingTypes(papers, today, { onlyChecked: env.DOCUMENT_REVIEW_REQUIRED === "true" });
    const next = papers.filter(
      ({ idLastDay, createdAt, ...p }) =>
        idLastDay && amsterdamDayKey(createdAt) >= addDaysToKey(idLastDay, -NEXT_ID_DAYS) && paperState(p, today) === "open",
    );
    out.set(chefId, {
      counting,
      idWithOffice: idWithOffice(papers, counting, today),
      newId: idWithOffice(next, NO_PAPERS.counting, today),
    });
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

/** An ID that ran out has to come again, so its date and copy are missing. A new one that was sent waits for the office. */
function withExpiredId(status: ChefOnboardingStatus, newId: boolean): ChefOnboardingStatus {
  if (!status.idExpired) return status;
  const idWithOffice = status.idWithOffice || newId;
  const again = idWithOffice ? ["ID-kopie"] : ["ID-vervaldatum", "ID-kopie"];
  return { ...status, idWithOffice, ready: false, missing: [...new Set([...status.missing, ...again])] };
}

/** These chefs as `sweepChefOnboarding` counts them. */
async function counted(rows: ChefRow[]): Promise<ChefOnboardingStatus[]> {
  const papers = await chefPapers(rows.map((r) => r.id));
  return rows.map((c) => withExpiredId(statusOf(c, papers.get(c.id)!), papers.get(c.id)!.newId));
}

/** What to ask the chef for: not what already waits for the office. */
export const missingFromChef = (status: Pick<ChefOnboardingStatus, "missing" | "idWithOffice">): string[] =>
  status.missing.filter((field) => !(field === "ID-kopie" && status.idWithOffice));

/** All ACTIVE chefs who miss something or whose ID ran out, least-complete first. Labels only. */
export async function sweepChefOnboarding(): Promise<ChefOnboardingStatus[]> {
  const rows = (await db
    .select(CHEF_COLS)
    .from(chefs)
    .where(and(isNull(chefs.deletedAt), eq(chefs.status, "active")))) as ChefRow[];
  return (await counted(rows)).filter((x) => !x.ready).sort((a, b) => a.score - b.score || a.chefId.localeCompare(b.chefId));
}

/** What `sweepChefOnboarding` says about this one chef, also when nothing is missing. Null without that chef, or when it was removed. */
export async function chefInSweep(chefId: string): Promise<ChefOnboardingStatus | null> {
  const rows = (await db
    .select(CHEF_COLS)
    .from(chefs)
    .where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt)))) as ChefRow[];
  return (await counted(rows))[0] ?? null;
}

/** One chef's onboarding status (missing field labels only). An ID that ran out is `idExpired`, and not `missing`. */
export async function chefOnboardingStatus(chefId: string): Promise<ChefOnboardingStatus | null> {
  const [c] = (await db.select(CHEF_COLS).from(chefs).where(eq(chefs.id, chefId)).limit(1)) as ChefRow[];
  return c ? statusOf(c, (await chefPapers([chefId])).get(chefId)!) : null;
}
