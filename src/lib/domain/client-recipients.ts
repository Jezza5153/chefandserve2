/**
 * Client email-recipient routing — PR-KLANT-0 (correction round 3, #3).
 *
 * THE single path for resolving who at the klant receives a given email.
 * Every klant transactional email in PR-KLANT-1..5 calls this — no call
 * site hard-codes `client.email`. This is the seam that prevents future
 * email-routing drift when hotels have planning/finance/onsite contacts.
 *
 * A contact with the right role wins; without one the main klant email gets it, or
 * billingEmail for finance events. The client page shows the same answer, with the
 * reason, through `resolveRecipients`. `workers/hours-reminders.ts` holds the
 * rule for its one mail itself, because workers are deployed without `src/`: change both.
 */

import { and, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clientContacts, clients } from "@/lib/db/schema";
import { isValidEmail } from "@/lib/forms/validation";
import { shouldSendToUser } from "@/lib/integrations/prefs";

/** Event keys that map to klant contact roles. */
export type ClientEmailEvent =
  | "chef_proposed"
  | "shift_confirmed"
  | "hours_ready_to_sign"
  | "hours_approved"
  | "hours_admin_rejected"
  | "billing_email_changed"
  | "invoice_sent"
  | "client_shift_change_requested"
  | "rating_pending"
  | "generic";

export type ClientContactRole = typeof clientContacts.$inferSelect.role;

/** Which client_contacts role(s) an event prefers. */
export const EVENT_ROLE_MAP: Record<ClientEmailEvent, ClientContactRole[]> = {
  chef_proposed: ["planning", "onsite"],
  shift_confirmed: ["planning", "onsite"],
  hours_ready_to_sign: ["hours_approval"],
  // Hours-approved ("uren afgerond") + admin-rejected ("uren-correctie") are
  // transactional financial confirmations tied to money owed — like billing mail, they
  // route by role but are NOT in CLIENT_NOTIFICATION_PREFS (intentionally always-on).
  hours_approved: ["hours_approval", "finance"],
  hours_admin_rejected: ["hours_approval"],
  billing_email_changed: ["finance"],
  invoice_sent: ["finance"],
  client_shift_change_requested: ["planning", "emergency"],
  rating_pending: ["planning"],
  generic: [],
};

/**
 * Klant-mutable email categories (PR-K2-7). These appear as toggles in
 * /client/notifications and the klant can opt out. Everything NOT listed here
 * (billing_email_changed = anti-takeover/security, generic) always sends.
 */
export const CLIENT_NOTIFICATION_PREFS: ReadonlyArray<{
  event: ClientEmailEvent;
  label: string;
  description: string;
}> = [
  {
    event: "chef_proposed",
    label: "Voorgestelde chef",
    description: "Mail wanneer we een chef voor je shift voorstellen.",
  },
  {
    event: "shift_confirmed",
    label: "Chef bevestigd",
    description: "Mail wanneer een chef definitief voor je shift is bevestigd.",
  },
  {
    event: "hours_ready_to_sign",
    label: "Uren te tekenen",
    description: "Mail wanneer een chef uren indient die jij moet aftekenen.",
  },
  {
    event: "client_shift_change_requested",
    label: "Wijzigingsverzoeken",
    description: "Mail-updates over je wijzigings- of annuleringsverzoeken.",
  },
  {
    event: "rating_pending",
    label: "Feedback-herinnering",
    description: "Mail-herinnering om feedback te geven na een shift.",
  },
];

const MUTABLE_EVENTS: ReadonlySet<ClientEmailEvent> = new Set(
  CLIENT_NOTIFICATION_PREFS.map((p) => p.event),
);

export type Recipients = {
  /** Without doubles, in small letters. Empty: nobody gets this mail. */
  to: string[];
  /** Why these addresses, or why nobody. */
  because: "contact" | "billing_address" | "main_address" | "switched_off" | "no_address";
  /** With "contact": the roles that have an address for it. */
  roles: ClientContactRole[];
};

/**
 * The addresses in a field, as they are mailed. An imported field can hold two, or a name in front:
 * sent as one address the mail service refuses it. A note such as "onbekend" holds none.
 */
export function addresses(typed: string | null | undefined): string[] {
  const found = (typed ?? "").toLowerCase().split(/[\s,;<>]+/).filter(isValidEmail);
  return [...new Set(found)];
}

/**
 * Who at the client gets this mail, and why. Everything that sends and everything that
 * shows asks here, so the two cannot differ.
 *
 * Resolution order:
 *   1. client_contacts rows matching the event's roles AND receivesNotifications=true.
 *   2. billingEmail for finance events, else the main client.email; each stands in for
 *      the other. So a client with any address at all gets the mail.
 */
export async function resolveRecipients(clientId: string, event: ClientEmailEvent): Promise<Recipients> {
  const nobody = (because: Recipients["because"]): Recipients => ({ to: [], because, roles: [] });
  const [client] = await db
    .select({
      email: clients.email,
      billingEmail: clients.billingEmail,
      userId: clients.userId,
    })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  if (!client) return nobody("no_address");

  // Respect the klant's opt-out for mutable categories (PR-K2-7). Critical mail
  // (billing/security, generic) is never mutable and always sends.
  if (MUTABLE_EVENTS.has(event) && client.userId) {
    if (!(await shouldSendToUser(client.userId, event))) return nobody("switched_off");
  }

  const roles = EVENT_ROLE_MAP[event];
  if (roles.length > 0) {
    const contacts = await db
      .select({ email: clientContacts.email, role: clientContacts.role })
      .from(clientContacts)
      .where(
        and(
          eq(clientContacts.clientId, clientId),
          inArray(clientContacts.role, roles),
          eq(clientContacts.receivesNotifications, true),
        ),
      )
      .orderBy(clientContacts.role);
    const reached = contacts.filter((c) => addresses(c.email).length > 0);
    if (reached.length > 0) {
      return {
        to: [...new Set(reached.flatMap((c) => addresses(c.email)))],
        because: "contact",
        roles: reached.map((c) => c.role),
      };
    }
  }

  // Finance-flavored mail (billing change, invoices) prefers the billing inbox.
  const financeEvent = event === "billing_email_changed" || event === "invoice_sent";
  const main = { to: addresses(client.email), because: "main_address" as const };
  const billing = { to: addresses(client.billingEmail), because: "billing_address" as const };
  const found = (financeEvent ? [billing, main] : [main, billing]).find((option) => option.to.length > 0);
  return found ? { ...found, roles: [] } : nobody("no_address");
}

/** Resolve recipient email(s) for a client + event. Empty: skip the send. */
export async function recipientsForClient(clientId: string, event: ClientEmailEvent): Promise<string[]> {
  return (await resolveRecipients(clientId, event)).to;
}
