/**
 * PR-AVG-2: who a privacy request is about + tombstone hashing.
 *
 * Shared foundation for export (privacy-export.ts) and erasure (privacy-erasure.ts). What we hold
 * about that person, table by table, is in privacy-register.ts.
 *
 * A privacy_request points at a person who may be:
 *   - a portal user (request.userId) linked to a chefs/clients row, OR
 *   - an off-portal person (request.requesterEmail) with no account.
 * `resolveSubject` fans out from BOTH the userId AND the email so a DSAR gathers
 * everything regardless of how the person reached us (pii-inventory.md "Identity
 * of the subject note").
 */

import { createHmac } from "node:crypto";

import { and, eq, is, or, sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { env } from "@/lib/env";

const { chefs, chefSubmissions, clientContacts, clients, clientSubmissions, privacyErasureTombstones, users } = schema;

/* ----- data subject -------------------------------------------------------- */

export type SubjectKind = "chef" | "klant" | "unknown";

/** One person can have several of each: a second chef profile, two hotels, a private and a work address. */
export type DataSubject = {
  userId: string | null;
  chefId: string | null;
  clientId: string | null;
  email: string | null;
  displayName: string | null;
  kind: SubjectKind;
  userIds: string[];
  chefIds: string[];
  clientIds: string[];
  emails: string[];
  /** Digits only, without the 0, +31 or 0031 in front. */
  phones: string[];
  /** Full names, to find this person in free text. */
  names: string[];
  /** Names that are also (part of) the name of somebody else or of a company: those stay in free text. */
  sharedNames: string[];
  /** Ids of everything that hangs on this chef or account (placements, hours, documents …) and of the forms they sent. */
  entityIds: string[];
};

/** What an erased row is called. Never a name to search for. */
export const ERASED_CHEF = "Verwijderde chef";
export const ERASED_USER = "Verwijderde gebruiker";
export const isErasedMail = (email: string) => email.endsWith("@erased.invalid");

/** `column` is one of these values. No values: no row, so it is safe inside `and`. */
export function oneOf(column: PgColumn | SQL, values: string[]): SQL {
  if (values.length === 0) return sql`false`;
  return sql`${column}::text in (select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;
}
export const mailIs = (column: PgColumn, p: Pick<DataSubject, "emails">) => oneOf(sql`lower(${column})`, p.emails);

/** Text for use in a pattern of the database. */
export const literally = (text: string, json = false) =>
  (json ? JSON.stringify(text).slice(1, -1) : text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A name as it stands in a text: whole words, whatever is between them. */
export function namePattern(name: string, json = false): string {
  // In stored JSON a line break is the two characters \n, and that n is not part of the word after it.
  const start = json ? String.raw`(?:\m|(?<=\\[nrt]))` : String.raw`\m`;
  const gap = json ? String.raw`(?:\s|\\[nrt])+` : String.raw`\s+`;
  return start + name.split(" ").map((word) => literally(word, json)).join(gap) + String.raw`(?!\w)`;
}

/**
 * Resolve the person behind a privacy request into the master records we hold: by linked account,
 * by email, and once erased by the ids on the tombstones of this request.
 */
export async function resolveSubject(req: {
  id?: string;
  userId: string | null;
  requesterEmail: string | null;
  requesterName?: string | null;
  requesterPhone?: string | null;
}): Promise<DataSubject> {
  const userIds = new Set<string>();
  const chefIds = new Set<string>();
  const clientIds = new Set<string>();
  const emails = new Set<string>();
  const phones = new Set<string>();
  const names = new Set<string>();
  const learn = (who: { email?: string | null; phone?: string | null; name?: string | null }) => {
    const email = who.email?.trim().toLowerCase();
    if (email && !isErasedMail(email)) emails.add(email);
    const digits = (who.phone ?? "").replace(/\D/g, "").replace(/^(00)?31/, "").replace(/^0+/, "");
    if (digits.length >= 8) phones.add(digits);
    const name = who.name?.trim().replace(/\s+/g, " ");
    const known = [...names, ERASED_CHEF, ERASED_USER].some((n) => n.toLowerCase() === name?.toLowerCase());
    if (name && !known) names.add(name);
  };

  if (req.userId) userIds.add(req.userId);
  learn({ email: req.requesterEmail, name: req.requesterName, phone: req.requesterPhone });
  if (req.id) {
    const erased = await db
      .select()
      .from(privacyErasureTombstones)
      .where(eq(privacyErasureTombstones.privacyRequestId, req.id));
    for (const t of erased) {
      if (t.originalUserId) userIds.add(t.originalUserId);
      if (t.originalChefId) chefIds.add(t.originalChefId);
      if (t.originalClientId) clientIds.add(t.originalClientId);
    }
  }

  // Twice: the first round can find an account with another address, and that address another profile.
  const companyNames = new Map<string, string>();
  // An account without a contact person carries the name of the company: that is nobody's name.
  const ownNames = () => [...names].filter((n) => !companyNames.has(n.toLowerCase()));
  const sameName = (column: PgColumn) => oneOf(sql`lower(${column})`, ownNames().map((n) => n.toLowerCase()));
  const formIds = new Set<string>();
  const companyFormIds = new Set<string>();
  let isContact = false;
  for (let round = 0; round < 2; round++) {
    const p = { emails: [...emails] };
    const account = or(oneOf(users.id, [...userIds]), mailIs(users.email, p));
    const accounts = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(account);
    for (const u of accounts) {
      userIds.add(u.id);
      learn(u);
    }
    const chef = or(oneOf(chefs.id, [...chefIds]), oneOf(chefs.userId, [...userIds]), mailIs(chefs.email, p));
    const profiles = await db
      .select({
        id: chefs.id,
        userId: chefs.userId,
        email: chefs.email,
        phone: chefs.phone,
        name: chefs.fullName,
        firstName: chefs.firstName,
        infix: chefs.infix,
        surname: chefs.surname,
        formId: chefs.sourceSubmissionId,
      })
      .from(chefs)
      .where(chef);
    for (const c of profiles) {
      chefIds.add(c.id);
      if (c.userId) userIds.add(c.userId);
      if (c.formId) formIds.add(c.formId);
      learn(c);
      // Only a surname would also hit the whole family.
      if (c.firstName && c.surname) learn({ name: [c.firstName, c.infix, c.surname].filter(Boolean).join(" ") });
    }
    const client = or(oneOf(clients.id, [...clientIds]), oneOf(clients.userId, [...userIds]), mailIs(clients.email, p));
    const companies = await db
      .select({
        id: clients.id,
        email: clients.email,
        phone: clients.phone,
        name: clients.contactName,
        companyName: clients.companyName,
        formId: clients.sourceSubmissionId,
      })
      .from(clients)
      .where(client);
    for (const c of companies) {
      clientIds.add(c.id);
      if (c.formId) companyFormIds.add(c.formId);
      companyNames.set(c.companyName.trim().replace(/\s+/g, " ").toLowerCase(), c.companyName);
      learn(c);
    }
    // At their own company also under another address.
    const contact = or(
      mailIs(clientContacts.email, { emails: [...emails] }),
      and(oneOf(clientContacts.clientId, [...clientIds]), sameName(clientContacts.name)),
    );
    const contacts = await db
      .select({ email: clientContacts.email, phone: clientContacts.phone, name: clientContacts.name })
      .from(clientContacts)
      .where(contact);
    contacts.forEach(learn);
    isContact ||= contacts.length > 0;
    // The form behind a profile can hold an older address. At a company somebody else may have sent it.
    const chefForm = or(
      mailIs(chefSubmissions.email, { emails: [...emails] }),
      oneOf(chefSubmissions.id, [...formIds]),
      oneOf(chefSubmissions.convertedToChefId, [...chefIds]),
    );
    const clientForm = or(
      mailIs(clientSubmissions.email, { emails: [...emails] }),
      and(
        or(
          oneOf(clientSubmissions.id, [...companyFormIds]),
          oneOf(clientSubmissions.clientId, [...clientIds]),
          oneOf(clientSubmissions.convertedToClientId, [...clientIds]),
        ),
        sameName(clientSubmissions.contactName),
      ),
    );
    const forms = await Promise.all([
      db
        .select({ id: chefSubmissions.id, email: chefSubmissions.email, phone: chefSubmissions.phone, name: chefSubmissions.fullName })
        .from(chefSubmissions)
        .where(chefForm),
      db
        .select({ id: clientSubmissions.id, email: clientSubmissions.email, phone: clientSubmissions.phone, name: clientSubmissions.contactName })
        .from(clientSubmissions)
        .where(clientForm),
    ]);
    for (const f of forms.flat()) {
      formIds.add(f.id);
      learn(f);
    }
  }

  // One word is a first name: that would hit half the company.
  const full = [...names].filter((n) => n.includes(" "));
  const sharedNames = await namesInUse(full, {
    userIds: [...userIds],
    chefIds: [...chefIds],
    clientIds: [...clientIds],
    emails: [...emails],
  });
  return {
    userId: req.userId ?? [...userIds][0] ?? null,
    chefId: [...chefIds][0] ?? null,
    clientId: [...clientIds][0] ?? null,
    email: [...emails][0] ?? null,
    displayName: ownNames()[0] ?? [...companyNames.values()][0] ?? null,
    kind: chefIds.size > 0 ? "chef" : clientIds.size > 0 || isContact ? "klant" : "unknown",
    userIds: [...userIds],
    chefIds: [...chefIds],
    clientIds: [...clientIds],
    emails: [...emails],
    phones: [...phones],
    names: full.filter((n) => !sharedNames.includes(n)),
    sharedNames,
    entityIds: [...chefIds, ...userIds, ...formIds, ...(await idsUnder([...chefIds]))],
  };
}

/** Which of these names is also (part of) the name of somebody else, or of a company. */
async function namesInUse(
  names: string[],
  self: { userIds: string[]; chefIds: string[]; clientIds: string[]; emails: string[] },
): Promise<string[]> {
  if (names.length === 0) return [];
  const patterns = JSON.stringify(names.map((name) => ({ name, pattern: namePattern(name) })));
  const usedIn = (table: PgTable, column: PgColumn, own: SQL | undefined = sql`false`) =>
    sql`exists (select 1 from ${table} where ${column} ~* n.pattern and (${own}) is not true)`;
  const { rows } = await db.execute(sql`
    select n.name from jsonb_to_recordset(${patterns}::jsonb) as n(name text, pattern text)
    where ${usedIn(chefs, chefs.fullName, oneOf(chefs.id, self.chefIds))}
      or ${usedIn(users, users.name, oneOf(users.id, self.userIds))}
      or ${usedIn(clients, clients.contactName, oneOf(clients.id, self.clientIds))}
      or ${usedIn(clientContacts, clientContacts.name, or(mailIs(clientContacts.email, self), oneOf(clientContacts.clientId, self.clientIds)))}
      or ${usedIn(clients, clients.companyName)}
      or ${usedIn(clients, clients.handelsnaam)}
      or ${usedIn(clients, clients.holdingName)}`);
  const taken = new Set(rows.map((r) => r.name));
  return names.filter((n) => taken.has(n));
}

/** The id of every row that points to these chefs, whatever the table. */
async function idsUnder(chefIds: string[]): Promise<string[]> {
  if (chefIds.length === 0) return [];
  const parts: SQL[] = [];
  for (const table of Object.values(schema)) {
    if (!is(table, PgTable)) continue;
    const { columns, foreignKeys } = getTableConfig(table);
    const id = columns.find((c) => c.name === "id");
    const chef = foreignKeys.find((k) => k.reference().foreignTable === chefs)?.reference().columns[0];
    if (id && chef) parts.push(sql`select ${id}::text as id from ${table} where ${oneOf(chef, chefIds)}`);
  }
  const { rows } = await db.execute(sql.join(parts, sql` union all `));
  return rows.map((r) => String(r.id));
}

/* ----- tombstone hashing --------------------------------------------------- */

/**
 * One-way HMAC of an email for the erasure tombstone. Reuses the rate-limit
 * HMAC secret (already required in prod). Returns null if no secret/email so
 * callers degrade gracefully (the tombstone simply stores a null hash).
 */
export function tombstoneHash(email: string | null | undefined): string | null {
  const secret = env.RATE_LIMIT_HASH_SECRET;
  if (!secret || !email) return null;
  return createHmac("sha256", secret)
    .update(`privacy_tombstone:${email.trim().toLowerCase()}`)
    .digest("hex");
}

/**
 * Has this email already been erased? Used to flag re-imports (Jotform re-submit)
 * and by the backup-replay script. Returns the matching tombstone or null.
 */
export async function findTombstoneByEmail(email: string | null | undefined) {
  const hash = tombstoneHash(email);
  if (!hash) return null;
  const [row] = await db
    .select()
    .from(privacyErasureTombstones)
    .where(eq(privacyErasureTombstones.hashedEmail, hash))
    .limit(1);
  return row ?? null;
}

/* ----- erased-subject re-import quarantine ---------------------------------- */

/**
 * Marker written to a submission's `rejectedReason` when an intake arrives from
 * an email that was already erased (art. 17). The submission is quarantined —
 * NOT auto-materialised into a master record — and the inbox surfaces it as
 * "needs review" so a human decides whether this is a genuine new relationship
 * (which warrants fresh, consented data) or noise to discard.
 *
 * A plain text marker (not an enum value) so no migration is needed; the inbox
 * detects it via `isErasedResubmission`.
 */
export const ERASED_RESUBMISSION_MARKER =
  "AVG: gewiste persoon heeft opnieuw ingediend — handmatige review vereist";

/** Quarantined re-import? Detect the marker on a submission's rejectedReason. */
export function isErasedResubmission(
  rejectedReason: string | null | undefined,
): boolean {
  return rejectedReason === ERASED_RESUBMISSION_MARKER;
}
