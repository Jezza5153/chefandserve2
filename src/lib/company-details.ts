/**
 * Our own company details: what stands on an invoice as the seller, and the account we pay from.
 *
 * The office fills them in on /admin/business/bedrijfsgegevens. Nothing here is guessed or taken
 * from the website: what is not filled in is empty, and an invoice then says what is missing.
 */
import { and, eq } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { businessSettings, roles, userRoles, users, type InvoiceSeller } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { createNotification } from "@/lib/integrations/notifications";
import { isGeldigIban, normaliseerIban } from "@/lib/sepa";
import { changedFields, typedFields } from "@/lib/typed-fields";

const KEY = "company_details";

/** Every field, with its name on the screen. */
export const COMPANY_FIELDS = {
  legalName: "Naam van het bedrijf",
  street: "Straat en huisnummer",
  postcode: "Postcode",
  city: "Plaats",
  kvk: "KvK-nummer",
  btw: "Btw-nummer",
  iban: "IBAN",
  bic: "BIC",
  accountName: "Naam bij de rekening",
} as const;
type Field = keyof typeof COMPANY_FIELDS;
const ALL = Object.keys(COMPANY_FIELDS) as Field[];
/** What an invoice cannot do without. Dutch banks do not ask for a BIC. */
const NEEDED = ALL.filter((field) => field !== "bic");

/** A field nobody has filled in is "". */
export type CompanyDetails = Record<Field, string>;

function readDetails(value: Record<string, unknown> | undefined): CompanyDetails {
  const text = (field: Field) => (typeof value?.[field] === "string" ? (value[field] as string) : "");
  return Object.fromEntries(ALL.map((field) => [field, text(field)])) as CompanyDetails;
}

/** Always read from the table. `getSetting` remembers a value for a minute, and an invoice could get the old account. */
export async function getCompanyDetails(conn: typeof db | TxConn = db): Promise<CompanyDetails> {
  const [row] = await conn
    .select({ value: businessSettings.value })
    .from(businessSettings)
    .where(eq(businessSettings.key, KEY))
    .limit(1);
  return readDetails(row?.value as Record<string, unknown> | undefined);
}

/** The names of what is not filled in, of everything an invoice needs or of the `needed` fields. */
export function missingCompanyDetails(details: CompanyDetails, needed: Field[] = NEEDED): string[] {
  return needed.filter((field) => !details[field]).map((field) => COMPANY_FIELDS[field]);
}

/** As they go on an invoice. Only for details that miss nothing. */
export function sellerFrom({ bic, ...details }: CompanyDetails): InvoiceSeller {
  return bic ? { ...details, bic } : details;
}

const lastFour = (iban: string) => (iban ? `•••• ${iban.slice(-4)}` : "");

/**
 * Saves what somebody changed on the form. Empty is allowed: what is not known yet can come later.
 * Only what differs from `opened` is written, so what a colleague saved in the meantime stays.
 */
export async function saveCompanyDetails(args: {
  form: FormData;
  opened: CompanyDetails;
  actorUserId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { form, opened, actorUserId } = args;
  const typed = typedFields(form);
  /** Empty, or something `as` can turn into the way we write it. */
  const read = (field: Field, as: (text: string) => string | null, why: string) => {
    const text = typed.text(field);
    if (!text) return "";
    return as(text) ?? typed.refuse(COMPANY_FIELDS[field], why) ?? "";
  };
  const short = (field: Field) =>
    read(field, (text) => (text.length <= 100 ? text.replace(/\s+/g, " ") : null), "dit is te lang. Het mag hooguit 100 tekens zijn.");
  const matching = (pattern: RegExp) => (text: string) => {
    const plain = text.replace(/[\s.]/g, "").toUpperCase();
    return pattern.test(plain) ? plain : null;
  };

  const details: CompanyDetails = {
    legalName: short("legalName"),
    street: short("street"),
    postcode: read(
      "postcode",
      (text) => matching(/^[1-9]\d{3}[A-Z]{2}$/)(text)?.replace(/^(\d{4})/, "$1 ") ?? null,
      "dit is geen postcode. Schrijf het zo: 1234 AB.",
    ),
    city: short("city"),
    kvk: read("kvk", matching(/^\d{8}$/), "een KvK-nummer heeft acht cijfers."),
    btw: read("btw", matching(/^NL\d{9}B\d{2}$/), "dit is geen btw-nummer. Schrijf het zo: NL123456789B01."),
    iban: read(
      "iban",
      (text) => (isGeldigIban(text) ? normaliseerIban(text) : null),
      "dit is geen goed rekeningnummer. Kijk het cijfer voor cijfer na.",
    ),
    bic: read("bic", matching(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/), "een BIC heeft acht of elf tekens. Je mag dit veld leeg laten."),
    accountName: short("accountName"),
  };
  const changed = changedFields(details, opened);
  if (changed.iban && normaliseerIban(typed.text("ibanAgain")) !== changed.iban) {
    typed.refuse("IBAN nog een keer", "typ het nieuwe rekeningnummer hier nog eens. De twee moeten gelijk zijn.");
  }
  const problem = typed.problem();
  if (problem) return { ok: false, error: problem };

  const stamp = await stampFromRequest({
    userId: actorUserId,
    action: "business_settings.company_details_updated",
    resource: "business_settings",
    resourceId: KEY,
    after: {},
  });
  const moved = await withTx(async (tx) => {
    await tx.insert(businessSettings).values({ key: KEY, value: {} }).onConflictDoNothing();
    const [row] = await tx.select().from(businessSettings).where(eq(businessSettings.key, KEY)).for("update");
    const before = readDetails(row!.value as Record<string, unknown>);
    const after = { ...before, ...changed };
    const fields = ALL.filter((field) => after[field] !== before[field]);
    if (fields.length === 0) return null;

    await tx
      .update(businessSettings)
      .set({ value: after, updatedBy: actorUserId, updatedAt: new Date() })
      .where(eq(businessSettings.key, KEY));
    const forLog = (from: CompanyDetails) =>
      Object.fromEntries(fields.map((field) => [field, field === "iban" ? lastFour(from.iban) : from[field]]));
    await recordAuditCore({ ...stamp, before: forLog(before), after: { ...(stamp.after as object), ...forLog(after) } }, tx);
    return fields.includes("iban") ? { from: before.iban, to: after.iban } : null;
  });
  if (moved) await tellOwners(actorUserId, moved);
  return { ok: true };
}

/**
 * Clients pay to this account, so every owner hears that it changed, the one who did it too: that
 * login may be in the wrong hands. Not through a route for messages: those can be switched off.
 */
async function tellOwners(actorUserId: string, moved: { from: string; to: string }): Promise<void> {
  const [actor] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, actorUserId));
  const owners = await db
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(roles.key, "owner"), eq(users.status, "active")));
  const now = moved.to ? `Het eindigt nu op ${moved.to.slice(-4)}` : "Er staat nu geen rekeningnummer";
  const was = moved.from ? ` (het was ${moved.from.slice(-4)})` : "";
  await Promise.all(
    owners.map(({ id }) =>
      createNotification({
        userId: id,
        type: "company_account_changed",
        title: "Ons rekeningnummer is gewijzigd",
        body: `${actor?.name ?? actor?.email ?? "Iemand"} heeft het rekeningnummer voor onze facturen gewijzigd. ${now}${was}. Klopt dit niet? Zet het meteen terug en wijzig je wachtwoord.`,
        actionUrl: "/admin/business/bedrijfsgegevens",
        entityType: "business_settings",
        entityId: KEY,
      }),
    ),
  );
}
