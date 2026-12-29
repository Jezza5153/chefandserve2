/**
 * The papers and payment details of a chef, filled in or corrected by the office. Also after the chef
 * sent in the onboarding form, which is read-only from then on.
 *
 * Apart from `chef-edit.ts` on purpose: the assistant writes with that list, and never with this one.
 * BSN, IBAN and the number of the ID are stored encrypted and shown with only their last characters.
 * The log says which fields changed and why, never what stood in them. So the reason is picked from a list.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { decryptPii, encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import { betaalbatches, betaalbatchRegels, chefs } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { findChefRow } from "@/lib/domain/chef-edit";
import { CHANGED_MEANWHILE, stillAs } from "@/lib/domain/edit-record";
import { tellClientsAboutLending } from "@/lib/domain/lending-news";
import { NO_NAME, type Rights } from "@/lib/domain/new-people";
import { idIsChecked } from "@/lib/domain/onboarding";
import { settleDataRequests } from "@/lib/domain/profile-data-requests";
import { toColumnValue } from "@/lib/forms/serialization";
import type { FieldDTO, FieldOption, FieldType, FieldValidation } from "@/lib/forms/types";
import { validateField } from "@/lib/forms/validation";
import { typedFields } from "@/lib/typed-fields";

type ChefRow = typeof chefs.$inferSelect;

/** What a chef is paid with is for who does the payroll. The rest is for everybody who may change a chef. */
export const PAYMENT_RIGHT = "payroll.write";

type Paper = {
  label: string;
  type: FieldType;
  column: "firstName" | "infix" | "surname" | "dateOfBirth" | "employmentType" | "applyingAs" | "idType" | "idNumberEncrypted" | "idExpiresAt" | "bsnEncrypted" | "ibanEncrypted" | "bankAccountHolderName";
  options?: FieldOption[];
  validation?: FieldValidation;
  /** Encrypted. The number is how many characters at the end may be shown. */
  secret?: number;
  /** Only with `PAYMENT_RIGHT`. */
  payment?: true;
};

const NAME = { type: "text", validation: { maxLen: 100 } } as const;

export const PAPERS = {
  firstName: { label: "Voornaam", column: "firstName", ...NAME },
  infix: { label: "Tussenvoegsel", column: "infix", ...NAME },
  surname: { label: "Achternaam", column: "surname", ...NAME },
  dateOfBirth: { label: "Geboortedatum", column: "dateOfBirth", type: "date", validation: { notFuture: true } },
  employmentType: {
    label: "Payroll of zzp",
    column: "employmentType",
    type: "select",
    options: [
      { value: "payroll", label: "Payroll" },
      { value: "zzp", label: "ZZP" },
      { value: "both", label: "Allebei" },
    ],
  },
  applyingAs: {
    label: "Keuken of bediening",
    column: "applyingAs",
    type: "select",
    options: [
      { value: "chef", label: "Chef / keuken" },
      { value: "front_of_house", label: "Bediening / front of house" },
    ],
  },
  idType: {
    label: "Soort ID-bewijs",
    column: "idType",
    type: "select",
    options: [
      { value: "passport", label: "Paspoort" },
      { value: "id_card", label: "ID-kaart" },
      { value: "residence_permit", label: "Verblijfsvergunning" },
    ],
  },
  idNumber: { label: "Nummer ID-bewijs", column: "idNumberEncrypted", type: "text", validation: { maxLen: 40 }, secret: 3 },
  idExpiresAt: { label: "Vervaldatum ID-bewijs", column: "idExpiresAt", type: "date", validation: { notPast: true } },
  bsn: { label: "BSN", column: "bsnEncrypted", type: "bsn", secret: 3, payment: true },
  iban: { label: "IBAN", column: "ibanEncrypted", type: "iban", secret: 4, payment: true },
  bankAccountHolderName: { label: "Naam rekeninghouder", column: "bankAccountHolderName", payment: true, ...NAME },
} as const satisfies Record<string, Paper>;

export type PaperField = keyof typeof PAPERS;
const paper = (field: PaperField): Paper => PAPERS[field];
const FIELDS = Object.keys(PAPERS) as PaperField[];
const NAME_PARTS = ["firstName", "infix", "surname"] as const;

/** The box that takes a number away: an empty field keeps it, because the form never shows it. */
export const clearBox = (field: PaperField) => `${field}Clear`;
export const REASON_FIELD = "reason";
/** Why something that was filled in changes. The key is what the log keeps. */
export const REASONS = {
  new_details: "Nieuw document of nieuwe rekening",
  mistake: "Het was verkeerd ingevuld",
  told_by_chef: "De chef gaf het anders door",
  other_agreement: "Er is iets anders afgesproken over het werk",
  not_this_chef: "Het hoort niet bij deze chef",
  other: "Iets anders",
} as const;

const plain = (value: string | null | undefined) => value?.trim() || null;

/** What is stored, readable. Undefined: something is there and it cannot be read. */
async function readSecret(stored: string | null): Promise<string | null | undefined> {
  if (!stored) return null;
  return decryptPii(stored).catch(() => undefined);
}

/**
 * How a field stands, to see later whether somebody else changed it. Of an encrypted one only its start:
 * that is different after every save, and says nothing about the number.
 */
const standing = (chef: ChefRow, field: PaperField): string | null => {
  const stored = plain(chef[paper(field).column]);
  return paper(field).secret ? (stored?.slice(0, 16) ?? null) : stored;
};

/** What the form opens with. Without the right to payment details, nothing of those. */
export type OpenedPapers = { [F in PaperField]?: string | null } & { fullName: string };
export const openedPapers = (chef: ChefRow, rights: Rights): OpenedPapers => ({
  fullName: chef.fullName,
  ...Object.fromEntries(FIELDS.filter((f) => !paper(f).payment || rights.has(PAYMENT_RIGHT)).map((f) => [f, standing(chef, f)])),
});

export type PaperOnScreen = {
  filled: boolean;
  /** Empty for a number, and for what this reader may not see. */
  value: string;
  /** The end of a number: "•••• 123". */
  masked: string | null;
};

/** What this reader sees of every field. */
export async function papersOnScreen(chef: ChefRow, rights: Rights): Promise<Record<PaperField, PaperOnScreen>> {
  const shown = async (field: PaperField): Promise<PaperOnScreen> => {
    const { column, secret, payment } = paper(field);
    const stored = plain(chef[column]);
    const hidden = !stored || (payment && !rights.has(PAYMENT_RIGHT));
    if (hidden) return { filled: !!stored, value: "", masked: null };
    if (!secret) return { filled: true, value: stored, masked: null };
    const number = await readSecret(stored);
    // Of a short number the end would be half of it.
    return { filled: true, value: "", masked: number && number.length > secret * 2 ? `•••• ${number.slice(-secret)}` : "••••" };
  };
  return Object.fromEntries(await Promise.all(FIELDS.map(async (f) => [f, await shown(f)]))) as Record<PaperField, PaperOnScreen>;
}

export const DATE_FROM_COPY =
  "De vervaldatum komt van het goedgekeurde ID-bewijs. Klopt die niet? Kies bij Documenten 'Opnieuw controleren' en keur het goed met de juiste datum.";

/** The sentence why this cannot be stored, or null. The checks are those of the form of the chef. */
function wrongWith(field: PaperField, typed: string): string | null {
  const { type, options = null, validation = null } = paper(field);
  const wrong = validateField({ type, options, validation, required: false } as FieldDTO, typed);
  // Somebody who types 27 in a date field gets the year 27.
  return wrong ?? (type === "date" && typed < "1900" ? "Vul het jaar in met vier cijfers." : null);
}

export type SavePapersResult =
  /** `oldAccount`: a payment that was prepared before goes to another account than the one stored now. */
  | { ok: true; changed: PaperField[]; oldAccount?: true }
  | { ok: false; error: string };

/**
 * Saves the form "Papieren en betaalgegevens". Every field is checked first: one mistake and nothing is
 * saved. Only what differs from `opened` is written, and never over what a colleague saved meanwhile.
 * Something that was filled in already changes only with a reason.
 */
export async function saveChefPapers(args: {
  chefId: string;
  form: FormData;
  opened: OpenedPapers;
  editorUserId: string;
  rights: Rights;
}): Promise<SavePapersResult> {
  const { chefId, form, opened, editorUserId, rights } = args;
  const no = (error: string) => ({ ok: false as const, error });
  const asked = FIELDS.filter((field) => form.has(field) || form.has(clearBox(field)));
  if (asked.some((field) => paper(field).payment) && !rights.has(PAYMENT_RIGHT)) {
    return no("BSN, IBAN en rekeninghouder kun je niet wijzigen: daarvoor heb je het recht op payroll nodig.");
  }
  const chef = await findChefRow(chefId);
  if (!chef) return no("Deze chef bestaat niet (meer).");

  const typed = typedFields(form);
  const now: { [F in PaperField]?: string | null } = {};
  for (const field of asked) {
    const { label, type, column, secret } = paper(field);
    const text = typed.text(field);
    const clear = form.has(clearBox(field));
    if (secret && !text && !clear) continue;
    if (text && clear) {
      typed.refuse(label, "Vul een nieuw nummer in of vink 'Weghalen' aan, niet allebei.");
      continue;
    }
    const value = plain(String(toColumnValue(type, text) ?? ""));
    if (!secret && value === (opened[field] ?? null)) continue;
    // Text of which nothing is left ("volgt" as a BSN) is a mistake, not an empty field.
    const same = value === (secret ? await readSecret(chef[column]) : plain(chef[column]));
    if (same && (value !== null || !text)) continue;
    const wrong = text ? wrongWith(field, text) : null;
    if (wrong) typed.refuse(label, wrong);
    else now[field] = value;
  }
  const changed = FIELDS.filter((field) => field in now);

  const renamed = NAME_PARTS.some((part) => part in now);
  const { firstName, infix, surname } = { ...chef, ...now };
  if (renamed && (!firstName !== !surname || (infix && !surname))) {
    typed.refuse("Voornaam en achternaam", "Vul ze allebei in.");
  }
  // The same rule as in the form of the chef: the name on every screen is made of these three.
  const fullName = renamed && surname ? [firstName, infix, surname].filter(Boolean).join(" ") : chef.fullName;
  const newName = fullName !== chef.fullName;
  const replaced = changed.filter((field) => standing(chef, field) !== null).map((field) => paper(field).label);
  if (newName && chef.fullName !== NO_NAME) replaced.push(`de naam ${chef.fullName}`);
  const reason = typed.text(REASON_FIELD);
  if (replaced.length > 0 && !Object.hasOwn(REASONS, reason)) {
    typed.refuse("Reden", `Kies waarom je dit wijzigt. Dit was al ingevuld: ${replaced.join(", ")}.`);
  }
  const problem = typed.problem();
  if (problem) return no(problem);

  if (changed.length === 0) return { ok: true, changed };
  if (changed.some((field) => standing(chef, field) !== (opened[field] ?? null))) return no(CHANGED_MEANWHILE);

  const columns: Partial<Record<Paper["column"] | "fullName", string | null>> = {};
  try {
    for (const field of changed) {
      const value = now[field]!;
      columns[paper(field).column] = value && paper(field).secret ? await encryptPii(value) : value;
    }
  } catch (e) {
    console.error("[chef-papers] encrypting failed:", e instanceof Error ? e.message : "unknown");
    return no("Er is niets opgeslagen: deze nummers versleuteld bewaren kan nu niet. Laat het de beheerder weten.");
  }
  if (newName) {
    if (chef.fullName !== opened.fullName) return no(CHANGED_MEANWHILE);
    columns.fullName = fullName;
  }
  const read = new Set([...Object.keys(columns), ...(renamed ? NAME_PARTS : [])] as (keyof ChefRow)[]);

  const stamp = await stampFromRequest({
    userId: editorUserId,
    action: "chefs.papers_updated",
    resource: "chefs",
    resourceId: chefId,
    after: { changed: newName ? [...changed, "fullName"] : changed, ...(replaced.length > 0 && { reason }) },
  });
  const refused = await withTx(async (tx): Promise<string | null> => {
    // In turn with a colleague who approves the ID at this moment.
    await tx.select({ id: chefs.id }).from(chefs).where(eq(chefs.id, chefId)).for("update");
    if ("idExpiresAt" in now && (await idIsChecked(chefId, tx))) return DATE_FROM_COPY;
    const saved = await tx
      .update(chefs)
      .set({ ...(columns as Partial<ChefRow>), updatedAt: new Date() })
      .where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt), ...stillAs<ChefRow>(chefs, chef, read)))
      .returning({ id: chefs.id });
    if (saved.length === 0) return CHANGED_MEANWHILE;
    await recordAuditCore(stamp, tx);
    return null;
  });
  if (refused) return no(refused);

  if ("employmentType" in now) await tellClientsAboutLending(chefId, chef.employmentType);
  await settleDataRequests(chefId);
  const oldAccount = "iban" in now && (await isPaidElsewhere(chefId, now.iban ?? null));
  return { ok: true, changed, ...(oldAccount && { oldAccount }) };
}

/** A payment batch keeps the account it was made with. Is there an open one with another account than this? */
async function isPaidElsewhere(chefId: string, iban: string | null): Promise<boolean> {
  const open = await db
    .select({ iban: betaalbatchRegels.ibanEncrypted })
    .from(betaalbatchRegels)
    .innerJoin(betaalbatches, eq(betaalbatches.id, betaalbatchRegels.batchId))
    .where(and(eq(betaalbatchRegels.chefId, chefId), inArray(betaalbatches.status, ["concept", "generated"])));
  const accounts = await Promise.all(open.map((line) => readSecret(line.iban)));
  // Older numbers were stored with spaces.
  return accounts.some((account) => !account || !iban || toColumnValue("iban", account) !== iban);
}
