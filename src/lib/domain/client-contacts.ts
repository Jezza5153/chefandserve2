/**
 * The contacts of a client, one per role, and who at the client gets which mail.
 *
 * A contact takes over the mails of its role from the address on the client page, invoices with
 * prices included. So the office sees both on one screen: the people, and where every mail goes.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { clientContactRoleEnum, clientContacts, clients, type ClientContact } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import {
  EVENT_ROLE_MAP,
  resolveRecipients,
  type ClientContactRole,
  type ClientEmailEvent,
  type Recipients,
} from "@/lib/domain/client-recipients";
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
    (Object.keys(MAILS) as (keyof typeof MAILS)[]).map(async (event) => {
      const found = await resolveRecipients(clientId, event);
      const withRate = event === "shift_confirmed" && env.CLIENT_TERMS_ENABLED === "true";
      return {
        event,
        what: withRate ? `${MAILS[event]}, met tarief` : MAILS[event],
        to: found.to,
        because: found.because,
        why: whyText(found),
      };
    }),
  );
}

/** What a change of the contact with this role came down to: where each of its mails goes now. */
export function goesNowTo(routes: MailRoute[], role: string): string | null {
  const mine = routes.filter((route) => EVENT_ROLE_MAP[route.event].some((known) => known === role));
  const lines = mine.map((r) => `${r.what}: gaat nu naar ${r.to.join(" en ") || "niemand"} (${r.why}).`);
  return lines.join(" ") || null;
}

/* ----- the contacts ------------------------------------------------------- */

export async function listContacts(clientId: string): Promise<ClientContact[]> {
  return db.select().from(clientContacts).where(eq(clientContacts.clientId, clientId)).orderBy(asc(clientContacts.role));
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

/** Adds the contact for a role, or changes the one that is there. */
export async function saveContact(args: { clientId: string; form: FormData; editorUserId: string }): Promise<ContactSaved> {
  const typed = typedFields(args.form);
  const contact = {
    name: typed.required("name", "Naam"),
    email: typed.email("email", "E-mail") ?? "",
    phone: typed.text("phone") || null,
    title: typed.text("title") || null,
    receivesNotifications: args.form.get("mail") === "on",
  };
  if (!typed.text("email")) typed.refuse("E-mail", "vul dit veld in.");
  const problem = typed.problem();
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
