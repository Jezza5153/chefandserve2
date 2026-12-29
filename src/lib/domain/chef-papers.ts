/**
 * Which papers of a chef count today. The gate before a shift, the nightly list, the status, the
 * office page, the page of the chef and the assistant all ask it through `chefPapers` in
 * `@/lib/ai/read-model/onboarding`, which reads the documents and the switch.
 *
 * No database and no settings: safe in a client component.
 */
import { amsterdamDayKey } from "@/lib/dutch-time";

/** Every kind of document of a chef, with what the office calls it. */
export const DOCUMENT_LABELS = {
  cv: "CV",
  photo: "Foto",
  certificate: "Certificaat",
  id_document: "ID-bewijs",
  id_copy_front: "Kopie ID voorkant",
  id_copy_back: "Kopie ID achterkant",
  bsn_registration: "Uittreksel gemeente",
  bank_card: "Kopie bankpas",
  other: "Overig",
} as const;

export type DocumentType = keyof typeof DOCUMENT_LABELS;
export type DocumentStatus = "uploaded" | "needs_review" | "verified" | "expired" | "rejected";

/** Copies of an ID. They always have a last day. */
export const ID_COPIES: readonly DocumentType[] = ["id_document", "id_copy_front", "id_copy_back"];

const IDENTITY_PAPERS: readonly string[] = [...ID_COPIES, "bsn_registration", "bank_card"];
/** Papers about who somebody is. In a list, mail or message only their kind and date, never the name of the file. */
export const isIdentityPaper = (type: string): boolean => IDENTITY_PAPERS.includes(type);

/** The office approves or refuses it. A CV and a photo prove nothing, so there is nothing to approve. */
export const needsCheck = (type: string): boolean => type !== "cv" && type !== "photo";

export type Paper = { type: DocumentType; status: DocumentStatus; expiresAt: Date | null };

/** `today` is a Dutch day key. A paper still counts on its last day. */
export function paperState(
  paper: Pick<Paper, "status" | "expiresAt">,
  today: string,
): "open" | "approved" | "refused" | "expired" {
  if (paper.status === "rejected") return "refused";
  if (paper.status === "expired" || (paper.expiresAt && amsterdamDayKey(paper.expiresAt) < today)) return "expired";
  return paper.status === "verified" ? "approved" : "open";
}

/** The kinds that count: not deleted (leave those out), not refused, not run out. */
export function countingTypes(papers: Paper[], today: string, opts: { onlyChecked: boolean }): Set<DocumentType> {
  const types = new Set<DocumentType>();
  for (const paper of papers) {
    const state = paperState(paper, today);
    if (state !== "approved" && (state !== "open" || opts.onlyChecked)) continue;
    types.add(paper.type);
    // The page of a passport says it all, but only somebody who looked knows that this is one.
    if (paper.type === "id_document" && state === "approved") types.add("id_copy_front").add("id_copy_back");
  }
  return types;
}

export const hasIdCopy = (counting: ReadonlySet<DocumentType>): boolean =>
  counting.has("id_copy_front") && counting.has("id_copy_back");

/** The chef sent a copy of an ID that does not count yet: it is up to the office now. */
export function idWithOffice(papers: Paper[], counting: ReadonlySet<DocumentType>, today: string): boolean {
  const sent = countingTypes(papers, today, { onlyChecked: false });
  return !hasIdCopy(counting) && (sent.has("id_document") || hasIdCopy(sent));
}

/** Why a document is refused, in the words the chef can read. */
export const REFUSALS = {
  unreadable: "Niet goed leesbaar",
  incomplete: "Staat er niet helemaal op",
  expired: "Verlopen",
  wrong: "Dit is een ander document",
  other: "Anders",
} as const;

/** The office read the last day from an ID that is still valid. */
export const hasCheckedId = (papers: Paper[], today: string): boolean =>
  papers.some((paper) => ID_COPIES.includes(paper.type) && paper.expiresAt && paperState(paper, today) === "approved");

const TYPED_DATE = /\b(?:[0-3]?\d([-./])[01]?\d\1(?:\d{4}|\d\d)|\d{4}-\d\d-\d\d)\b(?![-./]?\d)/g;
/** The number of a document, a BSN, an account or a phone number. A date is none of these. */
export function looksLikeNumber(text: string): boolean {
  const rest = text.replace(TYPED_DATE, " ");
  return /\d{8}/.test(rest.replace(/[\s./-]/g, "")) || /\b(?=(?:[a-z]*\d){3})(?=\d*[a-z])[a-z0-9]{8,}\b/i.test(rest);
}
