/**
 * Who at the office hears about what: the only way to look that up.
 *
 *   recipientsFor(event)  mail addresses
 *   officeUserIds(event)  the same people as accounts, for the bell
 *   firstOwner()          one person, for work done in somebody's name
 *
 * Admin sets the people per event on /admin/system/notifications. Nobody set: every active owner
 * (technical events: every active super admin). Only when no such account exists the addresses
 * from the settings are used. Never look an owner up by MAARTEN_EMAIL: the login address can be
 * changed in the app, and the setting does not change with it.
 *
 * The workers have the same rule in SQL: officeRecipients() in workers/_lib.ts. Change both.
 */

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { errorLog, notificationRoutes, roles, userRoles, users } from "@/lib/db/schema";
import { isValidEmail } from "@/lib/forms/validation";
import { createNotification, type CreateNotificationArgs } from "@/lib/integrations/notifications";

export type NotificationEvent =
  | "chef_submission_received"
  | "client_submission_received"
  | "client_portal_request"
  | "weekly_digest"
  | "error_critical"
  // PR-CHEF-1 — hours chain
  | "hours_signed"
  | "hours_admin_force_approve_needed"
  // PR-AVG-1 — privacy request received (portal or off-portal intake)
  | "privacy_request"
  // Bell only
  | "chef_request"
  | "shift_alert"
  | "client_signal"
  | "inbound_message"
  | "assistant_alert";

type Route = {
  recipients: string[];
  enabled: boolean;
};

const CACHE_TTL_MS = 60 * 1000;
/** What admin saved per event, or null when nothing was saved. */
const cache = new Map<NotificationEvent, { row: Route | null; cachedAt: number }>();

/** Whose work this is when nobody is set. A privacy request is legal work: owner and super admin. */
function fallbackRoles(event: NotificationEvent): string[] {
  if (event === "error_critical") return ["super_admin"];
  return event === "privacy_request" ? ["owner", "super_admin"] : ["owner"];
}

/** The same in words, for the page where admin sets this. */
export function whoByDefault(event: NotificationEvent): string {
  if (event === "error_critical") return "alle actieve super admins";
  return event === "privacy_request" ? "alle actieve eigenaren en super admins" : "alle actieve eigenaren";
}

/** Last resort, for a database without these accounts. */
function settingsFallback(event: NotificationEvent): string[] {
  const { MAARTEN_EMAIL, JEZZA_EMAIL } = process.env;
  if (event === "error_critical") return cleanAddresses([JEZZA_EMAIL]);
  return cleanAddresses(event === "privacy_request" ? [MAARTEN_EMAIL, JEZZA_EMAIL] : [MAARTEN_EMAIL]);
}

/** Usable addresses, each once. One wrong address can make the mail fail for everybody. */
function cleanAddresses(addresses: (string | null | undefined)[]): string[] {
  const clean = addresses.map((a) => a?.trim().toLowerCase() ?? "");
  return [...new Set(clean.filter((a) => isValidEmail(a)))];
}

/** The people somebody chose, without those whose account was closed: they no longer work here. */
async function chosenAddresses(saved: string[]): Promise<string[]> {
  const chosen = cleanAddresses(saved);
  if (chosen.length === 0) return [];
  const left = await db
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.status, "disabled"), inArray(sql`lower(${users.email})`, chosen)));
  return chosen.filter((address) => !left.some((user) => user.email.toLowerCase() === address));
}

/** Active accounts with one of these roles, longest known first. */
async function activeWithRole(keys: string[]): Promise<{ id: string; email: string }[]> {
  return db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(
      and(
        eq(users.status, "active"),
        inArray(
          users.id,
          db
            .select({ id: userRoles.userId })
            .from(userRoles)
            .innerJoin(roles, eq(roles.id, userRoles.roleId))
            .where(inArray(roles.key, keys)),
        ),
      ),
    )
    .orderBy(asc(users.createdAt), asc(users.id));
}

async function fallbackPeople(event: NotificationEvent): Promise<{ id: string; email: string }[]> {
  const people = await activeWithRole(fallbackRoles(event));
  return people.length > 0 ? people : activeWithRole(["owner"]);
}

/** For work done in one person's name: the owner with the oldest account, so always the same one. */
export async function firstOwner(): Promise<{ id: string; email: string } | null> {
  return (await activeWithRole(["owner"]))[0] ?? null;
}

/** Nobody hears about this. That may never pass unseen. */
async function logNobody(event: NotificationEvent): Promise<void> {
  const message = `Niemand op kantoor krijgt bericht over "${EVENT_LABELS[event]}": er is geen ontvanger en geen actieve eigenaar`;
  console.error(`[notifications] nobody to tell about ${event}`);
  await db
    .insert(errorLog)
    .values({ message, severity: "error", context: { event } })
    .catch(() => {});
}

/** Who gets the mail about an event right now, and whether admin has it switched on. */
export async function routeFor(event: NotificationEvent): Promise<Route> {
  let known = cache.get(event);
  if (!known || Date.now() - known.cachedAt >= CACHE_TTL_MS) {
    const [row] = await db
      .select({
        recipients: notificationRoutes.recipients,
        enabled: notificationRoutes.enabled,
      })
      .from(notificationRoutes)
      .where(eq(notificationRoutes.event, event))
      .limit(1);
    known = { row: row ?? null, cachedAt: Date.now() };
    cache.set(event, known);
  }
  const enabled = known.row?.enabled ?? true;
  const chosen = await chosenAddresses(known.row?.recipients ?? []);
  if (chosen.length > 0) return { recipients: chosen, enabled };
  const people = cleanAddresses((await fallbackPeople(event)).map((p) => p.email));
  return { recipients: people.length > 0 ? people : settingsFallback(event), enabled };
}

/** Invalidate the cache for a specific event (or all). Used by the admin UI. */
export function invalidateCache(event?: NotificationEvent): void {
  if (event) cache.delete(event);
  else cache.clear();
}

/** Mail addresses for an event. Empty when admin switched it off: then the caller sends nothing. */
export async function recipientsFor(event: NotificationEvent): Promise<string[]> {
  const { enabled, recipients } = await routeFor(event);
  if (!enabled) return [];
  if (recipients.length === 0) await logNobody(event);
  return recipients;
}

/**
 * The same people as accounts, for a message in the app. A chosen address without an active
 * account cannot have a bell: when that leaves nobody, the owners get it.
 */
export async function officeUserIds(event: NotificationEvent): Promise<string[]> {
  const { enabled, recipients } = await routeFor(event);
  if (!enabled) return [];
  const chosen =
    recipients.length > 0
      ? await db
          .select({ id: users.id })
          .from(users)
          .where(
            and(eq(users.status, "active"), eq(users.kind, "internal"), inArray(sql`lower(${users.email})`, recipients)),
          )
          .orderBy(asc(users.createdAt), asc(users.id))
      : [];
  const people = chosen.length > 0 ? chosen : await fallbackPeople(event);
  if (people.length === 0) await logNobody(event);
  return people.map((p) => p.id);
}

/** A message in the app for everybody on the route. True when at least one person has it. */
export async function tellOffice(
  event: NotificationEvent,
  message: Omit<CreateNotificationArgs, "userId">,
): Promise<boolean> {
  const people = await officeUserIds(event);
  const told = await Promise.all(people.map((userId) => createNotification({ ...message, userId })));
  return told.some((t) => t.ok);
}

/**
 * Per-form notification routes (PR-K2-8). Lets admin override recipients for a
 * SINGLE form; falls back to the generic submission event when no route row
 * exists. Stored in the same notification_routes table under key `form:<slug>`.
 */
export const FORM_ROUTES: ReadonlyArray<{
  key: string;
  slug: string;
  label: string;
  fallback: NotificationEvent;
}> = [
  {
    key: "form:client-request",
    slug: "client-request",
    label: "Formulier: Horecapersoneel aanvragen",
    fallback: "client_submission_received",
  },
  {
    key: "form:contact",
    slug: "contact",
    label: "Formulier: Contact",
    fallback: "client_submission_received",
  },
  {
    key: "form:chef-apply",
    slug: "chef-apply",
    label: "Formulier: Chef-aanmelding (/sollicitatie)",
    fallback: "chef_submission_received",
  },
];

/**
 * Recipients for a specific form's submissions. A `form:<slug>` route row wins
 * (respecting its enabled flag); otherwise fall back to the generic event.
 */
export async function recipientsForForm(
  slug: string,
  fallbackEvent: NotificationEvent,
): Promise<string[]> {
  const [row] = await db
    .select({
      recipients: notificationRoutes.recipients,
      enabled: notificationRoutes.enabled,
    })
    .from(notificationRoutes)
    .where(eq(notificationRoutes.event, `form:${slug}`))
    .limit(1);
  if (row) {
    if (!row.enabled) return []; // explicitly muted for this form
    const chosen = await chosenAddresses(row.recipients);
    if (chosen.length > 0) return chosen; // per-form override
    // enabled but empty → no real override; use the generic route below.
  }
  return recipientsFor(fallbackEvent);
}

export const ALL_EVENTS: NotificationEvent[] = [
  "chef_submission_received",
  "client_submission_received",
  "client_portal_request",
  "weekly_digest",
  "error_critical",
  "hours_signed",
  "hours_admin_force_approve_needed",
  "privacy_request",
  "chef_request",
  "shift_alert",
  "client_signal",
  "inbound_message",
  "assistant_alert",
];

export const EVENT_LABELS: Record<NotificationEvent, string> = {
  chef_submission_received: "Nieuwe chef-aanmelding, chef zegt een dienst af of vraagt een wijziging",
  client_submission_received: "Nieuwe aanvraag of bericht via de website",
  client_portal_request: "Klant dient verzoek in via portaal",
  weekly_digest: "Weekoverzicht (maandag 08:00) en uren die op uitbetaling wachten (vrijdag 17:00)",
  error_critical: "Storing in het systeem en het dagelijkse foutenoverzicht (07:00)",
  hours_signed: "Klant heeft uren ondertekend — keuren?",
  hours_admin_force_approve_needed: "Klant 10 dagen overtijd — admin actie nodig",
  privacy_request: "Privacyverzoek ontvangen (AVG)",
  chef_request: "In de app: chef vraagt vrij, declareert of stuurt een factuur",
  shift_alert: "In de app: bericht van een chef rond een dienst, verlopen voorstel, dienst blijft open of chef lang stil",
  client_signal: "In de app: gegevens van klant of chef klaar of onvolledig, lage beoordeling, opvallende uren",
  inbound_message: "In de app: mail van een chef of klant, als niemand de inbox beheert",
  assistant_alert: "In de app: assistent gepauzeerd of budget bijna op",
};
