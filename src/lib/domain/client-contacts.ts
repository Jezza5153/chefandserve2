/**
 * The contacts of a client, one per role, and who at the client gets which mail.
 *
 * A contact takes over the mails of its role from the address on the client page, invoices with
 * prices included. So the office sees both on one screen: the people, and where every mail goes.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { clientContactRoleEnum, clientContacts, clients, notificationPrefs, type ClientContact } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import {
  CLIENT_NOTIFICATION_PREFS,
  EVENT_ROLE_MAP,
  addresses,
  resolveRecipients,
  type ClientContactRole,
  type ClientEmailEvent,
  type Recipients,
} from "@/lib/domain/client-recipients";
import { findSame, matchText, type Rights } from "@/lib/domain/new-people";
import { env } from "@/lib/env";
import { changedFields, typedFields } from "@/lib/typed-fields";

/* ----- who gets which mail ------------------------------------------------ */

/** A role in words, for in a list and for in a sentence. */
export const CONTACT_ROLES: Record<ClientContactRole, { label: string; as: string }> = {
  planning: { label: "Voor de planning", as: "de planning" },
  onsite: { label: "Op de werkvloer", as: "de werkvloer" },
  hours_approval: { label: "Uren tekenen", as: "uren" },
  finance: { label: "Facturen", as: "facturen" },
  emergency: { label: "Noodgeval", as: "noodgevallen" },
  general_contact: { label: "Algemeen", as: "algemene vragen" },
  signing_authority: { label: "Tekenbevoegd", as: "tekenen" },
};

/**
 * What the client reads under each event. Not here: the message that the invoice address changed.
 * That one goes to the address that was replaced, whatever this list says.
 */
const MAILS: Record<Exclude<ClientEmailEvent, "billing_email_changed">, string> = {
  chef_proposed: "Voorstel van een chef, en de weekplanning",
  shift_confirmed: "Bevestiging van een chef",
  client_shift_change_requested: "Wijziging of annulering van een dienst",
  hours_ready_to_sign: "Uren om te tekenen, met het bedrag",
  hours_admin_rejected: "Uren die kantoor terugstuurt",
  hours_approved: "Uren die klaar zijn, met het bedrag",
  invoice_sent: "Facturen en betalingsherinneringen",
  rating_pending: "Vraag om een beoordeling",
  generic: "Overige berichten, zoals een chef die uitvalt",
};

type ShownEvent = keyof typeof MAILS;
const SHOWN = Object.keys(MAILS) as ShownEvent[];
const mailInWords = (event: ShownEvent): string =>
  event === "shift_confirmed" && env.CLIENT_TERMS_ENABLED === "true" ? `${MAILS[event]}, met tarief` : MAILS[event];

/** Whether a contact with this role gets mail by itself. */
export const getsMail = (role: ClientContactRole): boolean =>
  Object.values(EVENT_ROLE_MAP).some((roles) => roles.includes(role));

export type MailRoute = {
  event: ClientEmailEvent;
  /** The mail in words. */
  what: string;
  /** Empty: nobody gets it. */
  to: string[];
  because: Recipients["because"];
  /** Why these addresses, or why nobody, in words. */
  why: string;
};

function whyText({ because, roles }: Recipients): string {
  if (because === "contact") return `contactpersoon voor ${roles.map((role) => CONTACT_ROLES[role].as).join(" en ")}`;
  return {
    billing_address: "factuur-e-mail",
    main_address: "hoofdadres",
    switched_off: "de klant heeft deze mail zelf uitgezet",
    no_address: "er is geen e-mailadres",
  }[because];
}

/** Where every kind of mail to this client goes now, as the code that sends it decides. */
export async function mailRoutes(clientId: string): Promise<MailRoute[]> {
  return Promise.all(
    SHOWN.map(async (event) => {
      const found = await resolveRecipients(clientId, event);
      return { event, what: mailInWords(event), to: found.to, because: found.because, why: whyText(found) };
    }),
  );
}

/** The mails of a role, out of all mails of a client. */
export const routesOf = (routes: MailRoute[], role: string): MailRoute[] =>
  routes.filter((route) => EVENT_ROLE_MAP[route.event].some((known) => known === role));

/** What a change of the contact with this role came down to: where each of its mails goes now. */
export function goesNowTo(routes: MailRoute[], role: string): string | null {
  const mine = routesOf(routes, role);
  const lines = mine.map((r) => `${r.what}: gaat nu naar ${r.to.join(" en ") || "niemand"} (${r.why}).`);
  return lines.join(" ") || null;
}

/* ----- the contacts ------------------------------------------------------- */

export async function listContacts(clientId: string): Promise<ClientContact[]> {
  return db.select().from(clientContacts).where(eq(clientContacts.clientId, clientId)).orderBy(asc(clientContacts.role));
}

/**
 * Which other clients have the address of this contact, or null. Hotels of one group can share an address
 * and a typing mistake looks the same, so it is said and never refused.
 */
export async function alsoElsewhere(contact: ClientContact | undefined, rights: Rights): Promise<string | null> {
  if (!contact) return null;
  const same = await findSame("client", { email: contact.email }, rights);
  const others = same.filter((match) => match.record && match.id !== contact.clientId);
  if (others.length === 0) return null;
  const names = others.map((match) => matchText("client", match)).join(" en ");
  return `Let op: dit e-mailadres staat ook bij ${names}. Klopt dat, dan hoef je niets te doen.`;
}

export type ContactInList = {
  clientId: string;
  client: string;
  role: ClientContactRole;
  name: string;
  title: string | null;
  email: string;
  mailOn: boolean;
  /** No mail can be sent to what is filled in as address. */
  badAddress: boolean;
  /** The mails that go to this contact, in words. */
  gets: string[];
  /** The invoices go to this contact, and what stands on the client page for them is not the same: this. */
  takesInvoicesFrom: string | null;
  changedAt: Date;
};

/**
 * The contacts of every client, or of one, with what `resolveRecipients` sends them. In one query:
 * asking that function for all mails of every client would be thousands of them.
 */
export async function allContacts(clientId?: string): Promise<ContactInList[]> {
  const rows = await db
    .select({
      contact: clientContacts,
      client: clients.companyName,
      email: clients.email,
      billingEmail: clients.billingEmail,
      prefs: notificationPrefs.prefs,
    })
    .from(clientContacts)
    .innerJoin(clients, eq(clients.id, clientContacts.clientId))
    .leftJoin(notificationPrefs, eq(notificationPrefs.userId, clients.userId))
    .where(and(isNull(clients.deletedAt), clientId ? eq(clients.id, clientId) : undefined))
    .orderBy(asc(clients.companyName), asc(clients.id), asc(clientContacts.role));
  return rows.map(({ contact, client, email, billingEmail, prefs }) => {
    const mine = addresses(contact.email);
    const reached = contact.receivesNotifications && mine.length > 0;
    const off = (event: ShownEvent) =>
      CLIENT_NOTIFICATION_PREFS.some((pref) => pref.event === event) && (prefs as Record<string, boolean> | null)?.[event] === false;
    const usual = [billingEmail, email].map(addresses).find((found) => found.length > 0) ?? [];
    const takesInvoices = reached && EVENT_ROLE_MAP.invoice_sent.includes(contact.role);
    // One address too many counts as well: somebody reads the invoices who is not on the client page.
    const differs = usual.length > 0 && [...usual, ...mine].some((address) => !usual.includes(address) || !mine.includes(address));
    return {
      clientId: contact.clientId,
      client,
      role: contact.role,
      name: contact.name,
      title: contact.title,
      email: contact.email,
      mailOn: contact.receivesNotifications,
      badAddress: mine.length === 0,
      gets: reached ? SHOWN.filter((event) => EVENT_ROLE_MAP[event].includes(contact.role) && !off(event)).map(mailInWords) : [],
      takesInvoicesFrom: takesInvoices && differs ? usual.join(" en ") : null,
      changedAt: contact.updatedAt,
    };
  });
}

export type ContactSaved = { ok: true } | { ok: false; error: string };

/** Which version of a contact was on the screen, for the hidden field `seen`. Empty: there was nobody. */
export const versionOf = (contact: ClientContact | null | undefined): string => contact?.updatedAt.toISOString() ?? "";

const CHANGED = "Een collega heeft deze contactpersoon net veranderd. Er is niets opgeslagen. Open de pagina opnieuw en kijk eerst.";
const GONE = "Deze klant bestaat niet (meer).";

/**
 * Runs with the client locked, so two colleagues take turns, and hands over the contact with this
 * role only when it is still the one that was on the screen.
 */
async function onContact(
  args: { clientId: string; form: FormData; editorUserId: string; action: string },
  change: (tx: TxConn, role: ClientContactRole, now: ClientContact | undefined) => Promise<{ changed: string[] } | string>,
): Promise<ContactSaved> {
  const { clientId, form, editorUserId, action } = args;
  const role = clientContactRoleEnum.enumValues.find((known) => known === form.get("role"));
  if (!role) return { ok: false, error: "Kies eerst waar deze contactpersoon voor is." };
  // The role and the names of the fields. Never the person: the log is kept longer than the contact.
  const audit = await stampFromRequest({ userId: editorUserId, action, resource: "clients", resourceId: clientId, after: { role } });

  return withTx(async (tx): Promise<ContactSaved> => {
    const [client] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))
      .for("update");
    if (!client) return { ok: false, error: GONE };
    const [now] = await tx
      .select()
      .from(clientContacts)
      .where(and(eq(clientContacts.clientId, clientId), eq(clientContacts.role, role)));
    if (versionOf(now) !== String(form.get("seen") ?? "")) return { ok: false, error: CHANGED };

    const done = await change(tx, role, now);
    if (typeof done === "string") return { ok: false, error: done };
    await recordAuditCore({ ...audit, after: { ...(audit.after as object), changed: done.changed } }, tx);
    return { ok: true };
  });
}

/** The contact as it will be saved, and what is wrong with it. */
export function typedContact(form: FormData) {
  const typed = typedFields(form);
  const contact = {
    name: typed.required("name", "Naam"),
    email: typed.email("email", "E-mail") ?? "",
    phone: typed.text("phone") || null,
    title: typed.text("title") || null,
    receivesNotifications: form.get("mail") === "on",
  };
  if (!typed.text("email")) typed.refuse("E-mail", "vul dit veld in.");
  return { contact, problem: typed.problem() };
}

/** Adds the contact for a role, or changes the one that is there. */
export async function saveContact(args: { clientId: string; form: FormData; editorUserId: string }): Promise<ContactSaved> {
  const { contact, problem } = typedContact(args.form);
  if (problem) return { ok: false, error: problem };

  return onContact({ ...args, action: "clients.contact_saved" }, async (tx, role, now) => {
    // The switch is only on the screen for a role that gets mail.
    if (!getsMail(role)) contact.receivesNotifications = now?.receivesNotifications ?? true;
    await tx
      .insert(clientContacts)
      .values({ clientId: args.clientId, role, ...contact })
      .onConflictDoUpdate({
        target: [clientContacts.clientId, clientContacts.role],
        // The version is the time, so a second change always gets another one.
        set: { ...contact, updatedAt: sql`greatest(clock_timestamp(), ${clientContacts.updatedAt} + interval '1 millisecond')` },
      });
    return { changed: now ? Object.keys(changedFields(contact, now)) : ["new"] };
  });
}

/** Takes the contact of a role away. Its mails then go to the next address, as `mailRoutes` shows. */
export async function removeContact(args: { clientId: string; form: FormData; editorUserId: string }): Promise<ContactSaved> {
  return onContact({ ...args, action: "clients.contact_removed" }, async (tx, role, now) => {
    if (!now) return "Deze contactpersoon was al verwijderd.";
    await tx.delete(clientContacts).where(and(eq(clientContacts.clientId, args.clientId), eq(clientContacts.role, role)));
    return { changed: ["removed"] };
  });
}
