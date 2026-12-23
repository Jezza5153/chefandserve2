/**
 * From an application or request in the inbox to a chef or client.
 *
 * A new profile, or a link to one we already have: a person decides, see `new-people.ts`. The row
 * from the inbox is locked first, so two clicks, or two colleagues, give one profile. Nobody gets
 * a message and nobody gets a login.
 */
import { and, eq, gte, inArray, isNull, ne } from "drizzle-orm";

import { recordAuditCore, stampFromRequest, type AuditValues } from "@/lib/audit";
import { db } from "@/lib/db/client";
import {
  chefs,
  chefSubmissions,
  clients,
  clientSubmissions,
  type ChefSubmission,
  type ClientSubmission,
  type Origin,
} from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import {
  addPerson,
  canJudge,
  findSame,
  matchText,
  NO_NAME,
  whoIs,
  whyNotAdded,
  type By,
  type Match,
  type NewPerson,
  type PersonKind,
} from "@/lib/domain/new-people";
import { internationalNumber } from "@/lib/phone";

/** `linkTo`: this is the same one as that chef or client. Only one of the matches can be linked. */
export type Decision = By & { linkTo?: string };

export type Converted =
  | { ok: true; id: string; how: "created" | "linked" | "already" }
  /** `changed`: the one to link no longer looks like it, or is gone. */
  | { ok: false; reason: "gone" | "handled" | "known_client" | "changed" }
  | { ok: false; reason: "same"; same: Match[] };
type Refused = Extract<Converted, { ok: false }>;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Nobody decided about it yet. */
export const OPEN: ("new" | "triaged")[] = ["new", "triaged"];
export const isOpen = (submission: { status: string }) => (OPEN as string[]).includes(submission.status);

/** Asked in the portal by a client we have, and still waiting for the office. */
export const openPortalRequest = and(eq(clientSubmissions.source, "client_portal"), inArray(clientSubmissions.status, OPEN));

/**
 * What waits in the inbox, for every screen that counts it. `since` leaves out older new ones; a
 * client we have counts however long ago they asked, because they still wait for an answer.
 */
export async function countInbox(since?: Date): Promise<{ chefs: number; newClients: number; portalRequests: number }> {
  const [chefCount, newClients, portalRequests] = await Promise.all([
    db.$count(chefSubmissions, and(eq(chefSubmissions.status, "new"), since && gte(chefSubmissions.createdAt, since))),
    db.$count(
      clientSubmissions,
      and(
        eq(clientSubmissions.status, "new"),
        ne(clientSubmissions.source, "client_portal"),
        since && gte(clientSubmissions.createdAt, since),
      ),
    ),
    db.$count(clientSubmissions, openPortalRequest),
  ]);
  return { chefs: chefCount, newClients, portalRequests };
}

export const REFUSED = {
  gone: "Deze aanmelding bestaat niet (meer).",
  handled: "Dit is intussen door iemand anders verwerkt. Er is niets veranderd.",
  known_client:
    "Deze aanvraag komt van een klant die we al hebben. Een tweede klant is niet nodig: maak er een dienst voor.",
  changed: "Er is niets gekoppeld: het profiel dat je koos is intussen veranderd of verwijderd. Kijk opnieuw.",
};

/** The reason with the names of who was found, for where there is no list to look at. */
export function refusalText(kind: PersonKind, refused: Refused): string {
  if (refused.reason === "handled") return "Deze aanmelding is al verwerkt. Er is niets veranderd.";
  if (refused.reason !== "same") return REFUSED[refused.reason];
  const next = canJudge(refused.same)
    ? " Open de aanmelding in de inbox en kies daar: koppelen of toch als nieuw toevoegen."
    : "";
  return `${whyNotAdded(kind, refused.same)} Gevonden: ${refused.same.map((m) => matchText(kind, m)).join("; ")}.${next}`;
}

function chefFrom(s: ChefSubmission): NewPerson {
  return {
    kind: "chef",
    values: {
      sourceSubmissionId: s.id,
      fullName: s.fullName?.trim() || NO_NAME,
      email: s.email,
      phone: s.phone,
      city: s.locationPreference,
      yearsExperience: s.yearsExperience,
      notes: s.notes,
      street: s.street,
      houseNumber: s.houseNumber,
      postcode: s.postcode,
      transportMode: s.transportMode,
      preferences: s.preferences,
      employmentType: s.employmentType,
      applyingAs: s.applyingAs,
      origin: s.origin,
    },
  };
}

function clientFrom(s: ClientSubmission): NewPerson {
  // The form asks for a town, and some people type their whole address.
  const place = s.location?.trim() || null;
  const isAddress = place !== null && /\d/.test(place);
  return {
    kind: "client",
    values: {
      sourceSubmissionId: s.id,
      companyName: s.companyName?.trim() || s.contactName?.trim() || NO_NAME,
      contactName: s.contactName,
      email: s.email,
      phone: s.phone,
      ...(isAddress ? { address: place } : { city: place }),
      notes: s.notes,
      origin: s.origin,
    },
  };
}

export type Submission = { kind: "chef"; row: ChefSubmission } | { kind: "client"; row: ClientSubmission };
const personFrom = (s: Submission) => (s.kind === "chef" ? chefFrom(s.row) : clientFrom(s.row));
/** The name the profile would get. */
export const submissionName = (submission: Submission) => whoIs(personFrom(submission)).name;

export async function loadSubmission(kind: PersonKind, id: string): Promise<Submission | null> {
  if (!UUID.test(id)) return null;
  if (kind === "chef") {
    const [row] = await db.select().from(chefSubmissions).where(eq(chefSubmissions.id, id)).limit(1);
    return row ? { kind, row } : null;
  }
  const [row] = await db.select().from(clientSubmissions).where(eq(clientSubmissions.id, id)).limit(1);
  return row ? { kind, row } : null;
}

/** Why this one can not be turned into a profile, whoever asks. */
function closed({ kind, row }: Submission): Refused | null {
  if (!isOpen(row)) return { ok: false, reason: "handled" };
  return kind === "client" && row.clientId ? { ok: false, reason: "known_client" } : null;
}

/** Who this could already be. Empty when there is nothing left to decide. */
export async function matchesFor(submission: Submission, rights: By["rights"]): Promise<Match[]> {
  return closed(submission) ? [] : findSame(submission.kind, whoIs(personFrom(submission)), rights);
}

/** What stands in the way of a new profile, before somebody presses. Null: nothing. */
export async function convertProblem(submission: Submission, rights: By["rights"]): Promise<Refused | null> {
  const stop = closed(submission);
  if (stop) return stop;
  const same = await matchesFor(submission, rights);
  return same.length > 0 ? { ok: false, reason: "same", same } : null;
}

/** The first contact counts: where somebody came from is kept only when nothing is known yet. */
async function keepOrigin(tx: TxConn, kind: PersonKind, id: string, origin: Origin | null): Promise<void> {
  if (!origin) return;
  if (kind === "chef") await tx.update(chefs).set({ origin }).where(and(eq(chefs.id, id), isNull(chefs.origin)));
  else await tx.update(clients).set({ origin }).where(and(eq(clients.id, id), isNull(clients.origin)));
}

async function decide(
  tx: TxConn,
  submission: Submission,
  by: Decision,
  audit: { created: AuditValues; linked: AuditValues },
): Promise<Converted> {
  const person = personFrom(submission);
  const { kind } = submission;
  if (!by.linkTo) {
    const added = await addPerson(tx, person, by, audit.created);
    return added.ok ? { ...added, how: "created" } : { ok: false, reason: "same", same: added.same ?? [] };
  }
  const same = await findSame(kind, whoIs(person), by.rights, tx);
  const match = same.find((m) => m.id === by.linkTo && m.record && m.name !== null);
  if (!match) return { ok: false, reason: "changed" };
  await keepOrigin(tx, kind, match.id, submission.row.origin);
  await recordAuditCore({ ...audit.linked, after: { ...(audit.linked.after as object), [`${kind}Id`]: match.id } }, tx);
  return { ok: true, id: match.id, how: "linked" };
}

/**
 * Turns one submission into a new profile, or links it to an existing one. Linking writes the link
 * and the status, and changes nothing on the profile: `differences` says what is not the same.
 */
async function convert(kind: PersonKind, submissionId: string, by: Decision): Promise<Converted> {
  if (!UUID.test(submissionId)) return { ok: false, reason: "gone" };
  const stamp = (action: string, resource: string) =>
    stampFromRequest({ userId: by.userId, action, resource, after: { sourceSubmissionId: submissionId } });
  const audit = {
    created: await stamp(`${kind}s.create`, `${kind}s`),
    linked: { ...(await stamp("intake.linked", `${kind}_submission`)), resourceId: submissionId },
  };
  const handled = {
    status: "converted" as const,
    triagedAt: new Date(),
    triagedBy: by.userId,
    updatedAt: new Date(),
  };
  return withTx(async (tx): Promise<Converted> => {
    if (kind === "chef") {
      const [row] = await tx.select().from(chefSubmissions).where(eq(chefSubmissions.id, submissionId)).for("update");
      if (!row) return { ok: false, reason: "gone" };
      if (row.convertedToChefId) return { ok: true, id: row.convertedToChefId, how: "already" };
      const done = closed({ kind, row }) ?? (await decide(tx, { kind, row }, by, audit));
      if (done.ok) {
        await tx.update(chefSubmissions).set({ ...handled, convertedToChefId: done.id }).where(eq(chefSubmissions.id, row.id));
      }
      return done;
    }
    const [row] = await tx.select().from(clientSubmissions).where(eq(clientSubmissions.id, submissionId)).for("update");
    if (!row) return { ok: false, reason: "gone" };
    if (row.convertedToClientId) return { ok: true, id: row.convertedToClientId, how: "already" };
    const done = closed({ kind, row }) ?? (await decide(tx, { kind, row }, by, audit));
    if (done.ok) {
      await tx.update(clientSubmissions).set({ ...handled, convertedToClientId: done.id }).where(eq(clientSubmissions.id, row.id));
    }
    return done;
  });
}

export const convertChefSubmission = (submissionId: string, by: Decision) => convert("chef", submissionId, by);
export const convertClientSubmission = (submissionId: string, by: Decision) => convert("client", submissionId, by);

/* ----- what is not the same ----------------------------------------------- */

/** `here` is null when the profile has nothing there. */
export type Difference = { label: string; form: string; here: string | null };

const plain = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
const asNumber = (text: string) => internationalNumber(text) ?? plain(text);

/**
 * What the form says and the profile does not, per profile. Only for who may open that profile.
 * Somebody changes it there by hand: a form never overwrites what we have.
 */
export async function differences(submission: Submission, ids: string[]): Promise<Map<string, Difference[]>> {
  if (ids.length === 0) return new Map();
  type Line = [label: string, form: string | null, here: (string | null)[], read?: (text: string) => string];
  const compare = (lines: Line[]): Difference[] =>
    lines.flatMap(([label, form, here, read = plain]) => {
      const known = here.filter((text): text is string => Boolean(text?.trim()));
      if (!form?.trim() || known.some((text) => read(text) === read(form))) return [];
      return [{ label, form: form.trim(), here: known.join(", ") || null }];
    });
  if (submission.kind === "chef") {
    const { row } = submission;
    const rows = await db.select().from(chefs).where(inArray(chefs.id, ids));
    return new Map(
      rows.map((c) => [
        c.id,
        compare([
          ["Naam", row.fullName, [c.fullName]],
          ["E-mail", row.email, [c.email]],
          ["Telefoon", row.phone, [c.phone], asNumber],
          ["Plaats", row.locationPreference, [c.city]],
        ]),
      ]),
    );
  }
  const { row } = submission;
  const rows = await db.select().from(clients).where(inArray(clients.id, ids));
  return new Map(
    rows.map((c) => [
      c.id,
      compare([
        ["Bedrijf", row.companyName, [c.companyName]],
        ["Contactpersoon", row.contactName, [c.contactName]],
        ["E-mail", row.email, [c.email]],
        ["Telefoon", row.phone, [c.phone], asNumber],
        ["Plaats", row.location, [c.address, c.city]],
      ]),
    ]),
  );
}
