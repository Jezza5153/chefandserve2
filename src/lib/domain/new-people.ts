/**
 * A new chef or client: the one place that makes one, and that looks whether we already know them.
 *
 * Looking alike is never proof. Two branches of one hotel can share an address or a phone number,
 * so a likely double is a question for a person: is it the same one, or somebody else? What that
 * person saw comes back in `seen`. Anybody who is not in there is asked about again, also when a
 * colleague added them a moment ago.
 *
 * Adding sends no mail, gives no login and rings no bell. Inviting is a step of its own.
 */
import { asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest, type AuditValues } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefs, clientContacts, clients, privacyErasureTombstones, users } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { addresses } from "@/lib/domain/client-recipients";
import { kenmerkendeWoorden } from "@/lib/domain/legacy-match";
import { tombstoneHash } from "@/lib/domain/privacy-subject";
import { isValidEmail } from "@/lib/forms/validation";
import { internationalNumber } from "@/lib/phone";

type Conn = typeof db | TxConn;
export type PersonKind = "chef" | "client";
/** The rights of the one who is looking, as "clients.read". */
export type Rights = ReadonlySet<string>;

/* ----- do we know them already -------------------------------------------- */

export type Match = {
  /** Goes back in `seen` after a person looked at it. */
  id: string;
  /** False for a login without a profile and for an erased person: there is nothing to open or link. */
  record: boolean;
  /** Null when there is no profile, or when this reader may not know who it is. */
  name: string | null;
  /** What is the same, in Dutch. Without a profile: a whole sentence. */
  why: string;
  /** The page of this chef or client, for who may open it. */
  href: string | null;
  /** On the last one that is shown for its name alone: how many more names look like it. */
  more?: number;
};

type Who = { name?: string | null; email?: string | null; phone?: string | null };

/** The form for a new shift names every client, so who plans may know the name here too. */
const NAME_RIGHTS: Record<PersonKind, string[]> = { chef: ["chefs.read"], client: ["clients.read", "shifts.write"] };
const PAGE_RIGHT: Record<PersonKind, string> = { chef: "chefs.write", client: "clients.write" };
export const mayOpen = (kind: PersonKind, rights: Rights) => rights.has(PAGE_RIGHT[kind]);
export const mayKnow = (kind: PersonKind, rights: Rights) => NAME_RIGHTS[kind].some((right) => rights.has(right));
export const pageOf = (kind: PersonKind, id: string) => `/admin/business/${kind}s/${id}`;

/** What a profile is called when the form gave no name. Never a name to look for. */
export const NO_NAME = "(naam ontbreekt)";
/** The most that is shown on a name alone: "Amsterdam" stands in the name of half the hotels. */
const MAX_ON_NAME = 5;
const LOGIN_OF = { internal: "iemand van kantoor", chef: "een chef", client: "een klant" };

/** "N.H. Hotel" and "N H Hotel" are "NH Hotel". */
const joinInitials = (name: string) =>
  name.replace(/(?<![\p{L}\p{N}])\p{L}(?:[. ]+\p{L})+(?![\p{L}\p{N}])/gu, (letters) => letters.replace(/[. ]/g, ""));

const plainEmail = (email: string | null | undefined) => email?.trim().toLowerCase() || null;
/** All words of a name in one order, without capitals, accents and commas: "Li, Bó" is "bo", "li". */
const allWords = (name: string) =>
  name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort();

/**
 * How many words two names share when all telling words of the shorter one stand in the longer one,
 * else 0. "Hotel Noord" is "Noord Hotel BV". Never how much they look alike.
 */
function wordsInCommon(kind: PersonKind, nameA: string, nameB: string): number {
  const [a, b] = [joinInitials(nameA), joinInitials(nameB)];
  const [mine, theirs] = [allWords(a), allWords(b)];
  // Short words are not telling, so "Hotel W" is only found when all of it is the same.
  if (mine.length > 0 && mine.join(" ") === theirs.join(" ")) return Infinity;
  const [one, other] = [kenmerkendeWoorden(a), kenmerkendeWoorden(b)];
  const shorter = Math.min(one.size, other.size);
  // Only a first name says nothing about who it is.
  if (shorter < (kind === "chef" ? 2 : 1)) return 0;
  if ([...one].filter((word) => other.has(word)).length < shorter) return 0;
  // They do count for the order: "NH Amsterdam" puts NH above the other names with "Amsterdam".
  return mine.filter((word) => theirs.includes(word)).length;
}

type Known = {
  id: string;
  userId: string | null;
  names: (string | null)[];
  emails: (string | null)[];
  phones: (string | null)[];
};

/** Whether a login has a profile of this kind, also a removed one. Without it an invitation can use it. */
async function hasProfile(kind: PersonKind, userId: string, conn: Conn): Promise<boolean> {
  const rows =
    kind === "chef"
      ? await conn.select({ id: chefs.id }).from(chefs).where(eq(chefs.userId, userId)).limit(1)
      : await conn.select({ id: clients.id }).from(clients).where(eq(clients.userId, userId)).limit(1);
  return rows.length > 0;
}

/** Everybody we have. Removed ones do not count. */
async function everybody(kind: PersonKind, conn: Conn): Promise<Known[]> {
  if (kind === "chef") {
    const rows = await conn
      .select({ id: chefs.id, userId: chefs.userId, name: chefs.fullName, email: chefs.email, phone: chefs.phone })
      .from(chefs)
      .where(isNull(chefs.deletedAt))
      .orderBy(chefs.fullName, chefs.id);
    return rows.map((r) => ({ id: r.id, userId: r.userId, names: [r.name], emails: [r.email], phones: [r.phone] }));
  }
  const rows = await conn
    .select({
      id: clients.id,
      userId: clients.userId,
      name: clients.companyName,
      tradeName: clients.handelsnaam,
      email: clients.email,
      billingEmail: clients.billingEmail,
      phone: clients.phone,
    })
    .from(clients)
    .where(isNull(clients.deletedAt))
    .orderBy(clients.companyName, clients.id);
  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    names: [r.name, r.tradeName],
    emails: [r.email, r.billingEmail],
    phones: [r.phone],
  }));
}

/**
 * Who we have that could be this person or company, the surest first. Every match is a question,
 * never an answer. `rights` are those of the reader: without them a name or a link stays away.
 */
export async function findSame(kind: PersonKind, who: Who, rights: Rights, conn: Conn = db): Promise<Match[]> {
  // One field can hold two addresses.
  const mine = [...new Set([plainEmail(who.email), ...addresses(who.email)].filter((one): one is string => one !== null))];
  const phone = who.phone ? internationalNumber(who.phone) : null;
  const name = who.name === NO_NAME ? "" : (who.name?.trim() ?? "");
  const isPhone = (other: string | null) => phone !== null && other !== null && internationalNumber(other) === phone;
  const isEmail = (other: string | null) => [plainEmail(other), ...addresses(other)].some((one) => one !== null && mine.includes(one));

  const known = await everybody(kind, conn);
  const contacts =
    kind === "client"
      ? await conn
          .select({ clientId: clientContacts.clientId, email: clientContacts.email, phone: clientContacts.phone })
          .from(clientContacts)
      : [];
  const [login] = mine.length
    ? await conn.select({ id: users.id, kind: users.kind }).from(users).where(inArray(users.email, mine)).orderBy(asc(users.email)).limit(1)
    : [];

  const sure: Match[] = [];
  const onName: { shared: number; match: Match }[] = [];
  for (const one of known) {
    const theirs = contacts.filter((c) => c.clientId === one.id);
    const why = [
      one.emails.some(isEmail) && "zelfde e-mailadres",
      one.phones.some(isPhone) && "zelfde telefoonnummer",
      theirs.some((c) => isEmail(c.email)) && "een contactpersoon heeft dit e-mailadres",
      theirs.some((c) => isPhone(c.phone)) && "een contactpersoon heeft dit telefoonnummer",
      login && login.id === one.userId && !one.emails.some(isEmail) && "logt in met dit e-mailadres",
    ].filter((reason): reason is string => Boolean(reason));
    const shared = name ? Math.max(...one.names.map((n) => (n ? wordsInCommon(kind, name, n) : 0))) : 0;
    if (shared > 0) why.push("de naam lijkt erop");
    if (why.length === 0) continue;
    const match: Match = {
      id: one.id,
      record: true,
      name: mayKnow(kind, rights) ? one.names[0] : null,
      why: why.join(", "),
      href: mayOpen(kind, rights) ? pageOf(kind, one.id) : null,
    };
    if (shared > 0 && why.length === 1) onName.push({ shared, match });
    else sure.push(match);
  }
  onName.sort((a, b) => (a.shared === b.shared ? 0 : b.shared > a.shared ? 1 : -1));

  const others: Match[] = [];
  const loginShown = login && known.some((one) => one.userId === login.id);
  if (login && !loginShown && (login.kind !== kind || (await hasProfile(kind, login.id, conn)))) {
    const why = `Dit e-mailadres is al de login van ${LOGIN_OF[login.kind]}. Uitnodigen voor het portaal kan er niet mee.`;
    others.push({ id: login.id, record: false, name: null, why, href: null });
  }
  const hashes = mine.map(tombstoneHash).filter((hash): hash is string => hash !== null);
  const [erased] = hashes.length
    ? await conn
        .select({ id: privacyErasureTombstones.id })
        .from(privacyErasureTombstones)
        .where(inArray(privacyErasureTombstones.hashedEmail, hashes))
        .limit(1)
    : [];
  if (erased) {
    const why = "Deze persoon vroeg eerder om verwijdering. Voeg alleen toe als die persoon zelf opnieuw contact zocht.";
    others.push({ id: "erased", record: false, name: null, why, href: null });
  }
  const shown = onName.slice(0, MAX_ON_NAME).map((o) => o.match);
  if (onName.length > shown.length) shown.at(-1)!.more = onName.length - shown.length;
  return [...sure, ...shown, ...others];
}

/** Somebody who may not know who it is, cannot say that it is somebody else. */
export const canJudge = (same: Match[]) => same.every((match) => !match.record || match.name !== null);

const settled = (same: Match[], seen: string[]) => canJudge(same) && same.every((match) => seen.includes(match.id));

/** The matches as text: "Hotel Noord (zelfde e-mailadres)". */
export function matchText(kind: PersonKind, match: Match): string {
  if (!match.record) return match.why.replace(/\.$/, "");
  return `${match.name ?? (kind === "chef" ? "een chef" : "een klant")} (${match.why})`;
}

/* ----- adding ------------------------------------------------------------- */

/** Who adds, from where, and which matches they looked at and found to be somebody else. */
export type By = { userId: string; rights: Rights; via: "office" | "assistant"; seen?: string[] };

export type Added = { ok: true; id: string } | { ok: false; error: string; same?: Match[] };

type ChefRow = Omit<typeof chefs.$inferInsert, "id" | "userId" | "status" | "createdBy">;
type ClientRow = Omit<typeof clients.$inferInsert, "id" | "userId" | "status" | "createdBy">;
export type NewPerson = { kind: "chef"; values: ChefRow } | { kind: "client"; values: ClientRow };

/** What the form of the office fills in for a chef. */
export type ChefFields = Pick<
  ChefRow,
  "fullName" | "email" | "phone" | "city" | "vakniveau" | "segments" | "hourlyRateMinCents" | "hourlyRateMaxCents" | "origin"
>;
export type ClientFields = Pick<
  ClientRow,
  "companyName" | "contactName" | "email" | "phone" | "address" | "city" | "origin"
>;

const MAYBE_KNOWN: Record<PersonKind, string> = {
  chef: "Deze chef staat er misschien al. Kijk eerst wie het is. Er is nog niets toegevoegd.",
  client: "Deze klant staat er misschien al. Kijk eerst wie het is. Er is nog niets toegevoegd.",
};
const ASK_SOMEBODY: Record<PersonKind, string> = {
  chef: "Er staat al een chef die hierop lijkt, maar jij mag geen chefs bekijken. Vraag iemand die dat wel mag.",
  client: "Er staat al een klant die hierop lijkt, maar jij mag geen klanten bekijken. Vraag iemand die dat wel mag.",
};
/** Why nothing was added, for on the screen. A login or an erased person is no profile to look for. */
export function whyNotAdded(kind: PersonKind, same: Match[]): string {
  if (!canJudge(same)) return ASK_SOMEBODY[kind];
  if (!same.some((match) => match.record)) return "Er is iets met dit e-mailadres. Lees het eerst. Er is nog niets toegevoegd.";
  const more = same.find((match) => match.more)?.more;
  if (!more) return MAYBE_KNOWN[kind];
  const names = more === 1 ? "lijkt nog 1 naam" : `lijken nog ${more} namen`;
  return `${MAYBE_KNOWN[kind]} Er ${names} op die hier niet ${more === 1 ? "staat" : "staan"}: zoek ook in de lijst met ${kind === "chef" ? "chefs" : "klanten"}.`;
}

export const whoIs = ({ kind, values }: NewPerson): Who => ({
  name: kind === "chef" ? values.fullName : values.companyName,
  email: values.email,
  phone: values.phone,
});

/**
 * Adds one, unless there is a match that the person did not see yet. Call it inside a transaction,
 * with an audit row that still misses the id.
 *
 * One new chef (or client) at a time, until the transaction ends. Two people who add the same one
 * would otherwise not see each other, also when they spell the name or number differently.
 */
export async function addPerson(tx: TxConn, person: NewPerson, by: By, audit: AuditValues): Promise<Added> {
  const { kind } = person;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`new:${kind}`}, 0))`);
  const same = await findSame(kind, whoIs(person), by.rights, tx);
  if (!settled(same, by.seen ?? [])) return { ok: false, error: whyNotAdded(kind, same), same };

  const contact = { email: plainEmail(person.values.email), phone: person.values.phone?.trim() || null };
  const [row] =
    person.kind === "chef"
      ? await tx
          .insert(chefs)
          .values({ ...person.values, ...contact, status: "onboarding", createdBy: by.userId })
          .returning({ id: chefs.id })
      : await tx
          .insert(clients)
          .values({ ...person.values, ...contact, status: "prospect", createdBy: by.userId })
          .returning({ id: clients.id });
  const after = {
    ...(audit.after as object | undefined),
    via: by.via,
    ...(same.length ? { notTheSameAs: same.map((match) => match.id) } : {}),
  };
  await recordAuditCore({ ...audit, resourceId: row.id, after }, tx);
  return { ok: true, id: row.id };
}

async function create(person: NewPerson, by: By): Promise<Added> {
  const name = whoIs(person).name;
  const after = person.kind === "chef" ? { fullName: name } : { companyName: name };
  const audit = await stampFromRequest({ userId: by.userId, action: `${person.kind}s.create`, resource: `${person.kind}s`, after });
  return withTx((tx) => addPerson(tx, person, by, audit));
}

/** What is typed wrong about an address or number, or null. A wrong one is never found again. */
function contactProblem({ email, phone }: Who): string | null {
  if (email?.trim() && !isValidEmail(email.trim())) return "Dit e-mailadres klopt niet. Kijk het na.";
  if (phone?.trim() && !internationalNumber(phone)) return "Dit telefoonnummer klopt niet. Kijk het na.";
  return null;
}

/** The new chef as it will be saved, or what is wrong with it. */
function newChef(fields: ChefFields): NewPerson | string {
  const values = { ...fields, fullName: fields.fullName.trim(), city: fields.city?.trim() || null };
  if (!values.fullName) return "Vul de naam van de chef in.";
  if (!values.email?.trim() && !values.phone?.trim()) return "Vul een e-mailadres of een telefoonnummer in.";
  if ((values.hourlyRateMinCents ?? 0) > (values.hourlyRateMaxCents ?? Infinity)) {
    return "Het laagste uurtarief is hoger dan het hoogste.";
  }
  return contactProblem(values) ?? { kind: "chef", values };
}

/** The new client as it will be saved, or what is wrong with it. */
function newClient(fields: ClientFields): NewPerson | string {
  const values = {
    ...fields,
    companyName: fields.companyName.trim(),
    contactName: fields.contactName?.trim() || null,
    address: fields.address?.trim() || null,
    city: fields.city?.trim() || null,
  };
  if (!values.companyName) return "Vul de naam van het bedrijf in.";
  return contactProblem(values) ?? { kind: "client", values };
}

const add = async (person: NewPerson | string, by: By): Promise<Added> =>
  typeof person === "string" ? { ok: false, error: person } : create(person, by);

/** A chef who called or walked in. Starts at "onboarding", as after an application. */
export const createChef = ({ fields, ...by }: By & { fields: ChefFields }): Promise<Added> => add(newChef(fields), by);

/** A client who called. Starts at "prospect", as after a request. */
export const createClient = ({ fields, ...by }: By & { fields: ClientFields }): Promise<Added> => add(newClient(fields), by);

export type NewFields = { kind: "chef"; fields: ChefFields } | { kind: "client"; fields: ClientFields };

/** Why these fields would add nobody, before somebody is asked to say yes to them. Null: nothing in the way. */
export async function whyNotNew(asked: NewFields, rights: Rights): Promise<Extract<Added, { ok: false }> | null> {
  const person = asked.kind === "chef" ? newChef(asked.fields) : newClient(asked.fields);
  if (typeof person === "string") return { ok: false, error: person };
  const same = await findSame(person.kind, whoIs(person), rights);
  return same.length > 0 ? { ok: false, error: whyNotAdded(person.kind, same), same } : null;
}
