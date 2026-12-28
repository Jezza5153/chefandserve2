/**
 * Who at the office hears about what: the only way to look that up.
 *
 *   recipientsFor(event)  mail addresses
 *   officeUserIds(event)  the same people as accounts, for the bell
 *   whoWants(event, ids)  for a list that comes from somewhere else
 *   firstOwner()          one person, for work done in somebody's name
 *   morningReaders(ids)   who gets the morning overview
 *
 * Admin sets the people per event on /admin/system/notifications. Nobody set: every active owner
 * (technical events: every active super admin). Only when no such account exists the addresses
 * from the settings are used. Never look an owner up by MAARTEN_EMAIL: the login address can be
 * changed in the app, and the setting does not change with it.
 *
 * Everybody can switch an event off for themselves on /admin/account/instellingen. `whoHears` says
 * what that does. Only admin can switch an event off for everybody.
 *
 * The workers have the same rule in SQL: officeRecipients() in workers/_lib.ts. Change both.
 */

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { errorLog, notificationPrefs, notificationRoutes, roles, userRoles, users } from "@/lib/db/schema";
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

/** Nobody can switch these off for themselves. The settings page gives the reason. */
export const CANNOT_BE_OFF: Partial<Record<NotificationEvent, string>> = {
  privacy_request: "Dit kun je niet uitzetten: een privacyverzoek moet volgens de wet binnen een maand beantwoord zijn.",
  error_critical: "Dit kun je niet uitzetten: door een storing kunnen ook andere berichten wegblijven.",
};

type Way = "mail" | "bell";

/** How the office hears it. Follows the code that sends: change it along with that. */
const WAYS: Record<NotificationEvent, Way[]> = {
  chef_submission_received: ["mail"],
  client_submission_received: ["mail"],
  client_portal_request: ["mail", "bell"],
  weekly_digest: ["mail"],
  error_critical: ["mail", "bell"],
  hours_signed: ["mail"],
  hours_admin_force_approve_needed: ["mail"],
  privacy_request: ["mail", "bell"],
  chef_request: ["bell"],
  shift_alert: ["bell"],
  client_signal: ["bell"],
  inbound_message: ["bell"],
  assistant_alert: ["bell"],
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

/** Who gets the morning overview: the people somebody chose who still work here, or else the first owner. */
export async function morningReaders(chosen: string[]): Promise<{ id: string; email: string }[]> {
  const people =
    chosen.length === 0
      ? []
      : await db
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(and(inArray(users.id, chosen), eq(users.kind, "internal"), eq(users.status, "active")))
          .orderBy(asc(users.createdAt), asc(users.id));
  if (people.length > 0) return people;
  const owner = await firstOwner();
  return owner ? [owner] : [];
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

/** Everybody an event can go to, before their own switches count: addresses for a mail, account ids for the bell. */
type Audience = {
  /** False: admin switched it off for everybody. */
  enabled: boolean;
  /** The people somebody chose. Empty: it goes to the owners. */
  list: string[];
  /** The owners, or the super admins for a technical event. */
  owners: string[];
};

/**
 * Who of them hears it: who has it on, and otherwise the owners, who has it on first. A switch never
 * leaves a message without a reader.
 */
function whoHears({ list, owners }: Omit<Audience, "enabled">, off: Set<string>): string[] {
  const on = (people: string[]) => people.filter((person) => !off.has(person));
  return [on(list), on(owners), owners, list].find((people) => people.length > 0) ?? [];
}

/** The ids and addresses of everybody who switched this event off. */
async function switchedOff(event: NotificationEvent): Promise<Set<string>> {
  if (CANNOT_BE_OFF[event]) return new Set();
  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(notificationPrefs)
    .innerJoin(users, eq(users.id, notificationPrefs.userId))
    .where(sql`${notificationPrefs.prefs} @> ${JSON.stringify({ [event]: false })}::jsonb`);
  return new Set(rows.flatMap((user) => [user.id, user.email.toLowerCase()]));
}

/** What admin saved for an event, from memory for a minute. */
async function savedRoute(event: NotificationEvent): Promise<Route | null> {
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
  return known.row;
}

/** A chosen address without an active account at the office cannot have a bell. */
async function accountIds(addresses: string[]): Promise<string[]> {
  if (addresses.length === 0) return [];
  const accounts = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.status, "active"), eq(users.kind, "internal"), inArray(sql`lower(${users.email})`, addresses)))
    .orderBy(asc(users.createdAt), asc(users.id));
  return accounts.map((user) => user.id);
}

async function audience(event: NotificationEvent, way: Way): Promise<Audience> {
  const [route, people] = await Promise.all([savedRoute(event), fallbackPeople(event)]);
  const enabled = route?.enabled ?? true;
  const chosen = await chosenAddresses(route?.recipients ?? []);
  const owners = cleanAddresses(people.map((p) => p.email));
  const list = chosen.length > 0 || owners.length > 0 ? chosen : settingsFallback(event);
  return way === "mail"
    ? { enabled, list, owners }
    : { enabled, list: await accountIds(list), owners: people.map((p) => p.id) };
}

/** Who gets the mail about an event right now, and whether admin has it switched on. */
export async function routeFor(event: NotificationEvent): Promise<Route> {
  const [to, off] = await Promise.all([audience(event, "mail"), switchedOff(event)]);
  return { recipients: whoHears(to, off), enabled: to.enabled };
}

/** Invalidate the cache for a specific event (or all). Used by the admin UI. */
export function invalidateCache(event?: NotificationEvent): void {
  if (event) cache.delete(event);
  else cache.clear();
}

/** Nobody when admin switched it off: then the caller sends nothing. */
async function peopleOf(event: NotificationEvent, to: Audience): Promise<string[]> {
  if (!to.enabled) return [];
  const people = whoHears(to, await switchedOff(event));
  if (people.length === 0) await logNobody(event);
  return people;
}

/** Mail addresses for an event. Empty when admin switched it off: then the caller sends nothing. */
export async function recipientsFor(event: NotificationEvent): Promise<string[]> {
  return peopleOf(event, await audience(event, "mail"));
}

/**
 * The same people as accounts, for a message in the app. A chosen address without an active
 * account cannot have a bell: when that leaves nobody, the owners get it.
 */
export async function officeUserIds(event: NotificationEvent): Promise<string[]> {
  return peopleOf(event, await audience(event, "bell"));
}

/**
 * For accounts that are not chosen per event, such as everybody who may plan or the members of a
 * mailbox: who of them has the event on. Nobody: the owners.
 */
export async function whoWants(event: NotificationEvent, userIds: string[]): Promise<string[]> {
  const [people, off] = await Promise.all([fallbackPeople(event), switchedOff(event)]);
  return whoHears({ list: userIds, owners: people.map((p) => p.id) }, off);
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

async function formAudience(slug: string, fallbackEvent: NotificationEvent): Promise<Audience> {
  const [row] = await db
    .select({
      recipients: notificationRoutes.recipients,
      enabled: notificationRoutes.enabled,
    })
    .from(notificationRoutes)
    .where(eq(notificationRoutes.event, `form:${slug}`))
    .limit(1);
  const general = await audience(fallbackEvent, "mail");
  if (!row) return general;
  if (!row.enabled) return { ...general, enabled: false }; // explicitly muted for this form
  const chosen = await chosenAddresses(row.recipients);
  // enabled but empty → no real override; use the generic route.
  return chosen.length > 0 ? { ...general, enabled: true, list: chosen } : general;
}

/**
 * Recipients for a specific form's submissions. A `form:<slug>` route row wins
 * (respecting its enabled flag); otherwise fall back to the generic event. The
 * switch somebody has for that event counts for the form too.
 */
export async function recipientsForForm(
  slug: string,
  fallbackEvent: NotificationEvent,
): Promise<string[]> {
  return peopleOf(fallbackEvent, await formAudience(slug, fallbackEvent));
}

export type OwnEvent = {
  event: NotificationEvent;
  /** On the list of the event itself: everything about it goes to them as long as they leave it on. */
  listed: boolean;
  /** Not on that list, but chosen for these forms: only those go to them. */
  forms: string[];
  /** Their own switch. */
  on: boolean;
  /** Goes to them with the switch off too: nobody else has it on. */
  evenWhenOff: boolean;
};

/**
 * What one person hears, for the page with their own switches. The answer comes from the lists that
 * are used for sending. What reaches somebody through `whoWants` is not in it.
 */
export async function eventsOf(userId: string): Promise<OwnEvent[]> {
  const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  const me = [userId, ...(user ? [user.email.toLowerCase()] : [])];
  return Promise.all(
    ALL_EVENTS.map(async (event) => {
      const off = await switchedOff(event);
      const [lists, forms] = await Promise.all([
        Promise.all(WAYS[event].map((way) => audience(event, way))),
        Promise.all(
          FORM_ROUTES.filter((form) => form.fallback === event).map(async ({ slug, label }) => ({
            label,
            to: await formAudience(slug, event),
          })),
        ),
      ]);
      const reaches = (to: Audience, whoIsOff: Set<string>) =>
        to.enabled && whoHears(to, whoIsOff).some((person) => me.includes(person));
      const withMeOn = new Set([...off].filter((person) => !me.includes(person)));
      const withMeOff = new Set([...off, ...me]);
      const listed = lists.some((to) => reaches(to, withMeOn));
      return {
        event,
        listed,
        forms: listed ? [] : forms.filter(({ to }) => reaches(to, withMeOn)).map(({ label }) => label),
        on: !off.has(userId),
        evenWhenOff: [...lists, ...forms.map(({ to }) => to)].some((to) => reaches(to, withMeOff)),
      };
    }),
  );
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
  shift_alert: "In de app: vraag, interesse of melding van een chef bij een dienst, verlopen voorstel, dienst blijft open of chef lang stil",
  client_signal: "In de app: gegevens van klant of chef klaar of onvolledig, lage beoordeling, opvallende uren, onbetaalde factuur waarover je zelf moet bellen, en de nachtcontrole van het geld (alleen voor wie facturen mag zien)",
  inbound_message: "In de app: mail van een chef of klant, als niemand de inbox beheert",
  assistant_alert: "In de app: assistent gepauzeerd of budget bijna op",
};
