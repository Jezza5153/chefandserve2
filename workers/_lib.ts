/**
 * Tiny shared lib for workers — no Next.js dependencies.
 * Workers run as standalone Node processes on Railway.
 */
import { config } from "dotenv";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";

import { deliver, heldBack, type MailResult } from "./_mailer";

config({ path: ".env.local" });

if (!process.env.DATABASE_URL_UNPOOLED) {
  throw new Error("DATABASE_URL_UNPOOLED required");
}

export const sql: NeonQueryFunction<false, false> = neon(
  process.env.DATABASE_URL_UNPOOLED,
);

export function fmtDate(d: Date | string): string {
  return new Date(d).toLocaleDateString("nl-NL", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "Europe/Amsterdam",
  });
}

export async function audit(
  action: string,
  resource: string,
  resourceId: string | null,
  details: Record<string, unknown> = {},
): Promise<void> {
  await sql`
    INSERT INTO audit_log (action, resource, resource_id, after, created_at)
    VALUES (${action}, ${resource}, ${resourceId}, ${JSON.stringify(details)}, now())
  `;
}

/**
 * Write a row to error_log — the app's minimal Sentry replacement that
 * workers/error-digest.ts reads. Without this, a crashed worker produces ZERO
 * operator signal. Standalone (raw SQL, no src/lib) — same convention as
 * audit() above. There is no `source` column on error_log, so the source/job
 * goes into the `context` jsonb. `severity` is an enum (info|warning|error|
 * critical) defaulting to 'error'.
 */
export async function logError(args: {
  message: string;
  severity?: "info" | "warning" | "error" | "critical";
  context?: Record<string, unknown>;
  stack?: string | null;
}): Promise<void> {
  const severity = args.severity ?? "error";
  await sql`
    INSERT INTO error_log (message, severity, context, stack, created_at)
    VALUES (
      ${args.message},
      ${severity},
      ${JSON.stringify(args.context ?? {})},
      ${args.stack ?? null},
      now()
    )
  `;
}

/** Nobody can switch these off for themselves. */
const CANNOT_BE_OFF = ["privacy_request", "error_critical"];

/**
 * Who at the office gets the mail about an event: recipientsFor() of src/lib/notifications.ts in
 * SQL, for the events that workers mail about. Change both. Empty: switched off on
 * /admin/system/notifications, or nobody to send it to, and that last one is in the error log.
 */
export async function officeRecipients(event: string): Promise<string[]> {
  const [route] = await sql`SELECT recipients, enabled FROM notification_routes WHERE event = ${event}`;
  if (route?.enabled === false) return [];

  const chosen = cleanAddresses(route?.recipients ?? []);
  const left = await sql`SELECT lower(email) AS email FROM users WHERE status = 'disabled' AND lower(email) = ANY(${chosen})`;
  const list = chosen.filter((address) => !left.some((user) => user.email === address));

  const technical = event === "error_critical";
  const legal = event === "privacy_request";
  let owners = await activeWithRole(technical ? ["super_admin"] : legal ? ["owner", "super_admin"] : ["owner"]);
  if (owners.length === 0) owners = await activeWithRole(["owner"]);

  // Who has it on, and otherwise the owners, who has it on first: somebody always gets it.
  const off = CANNOT_BE_OFF.includes(event)
    ? []
    : await sql`
        SELECT lower(u.email) AS email FROM notification_prefs p JOIN users u ON u.id = p.user_id
        WHERE p.prefs @> jsonb_build_object(${event}::text, false)
      `;
  const on = (people: string[]) => people.filter((address) => !off.some((user) => user.email === address));
  const people = [on(list), on(owners), owners, list].find((some) => some.length > 0);
  if (people) return people;

  const { MAARTEN_EMAIL, JEZZA_EMAIL } = process.env;
  const fromSettings = cleanAddresses(technical ? [JEZZA_EMAIL] : legal ? [MAARTEN_EMAIL, JEZZA_EMAIL] : [MAARTEN_EMAIL]);
  if (fromSettings.length === 0) {
    await logError({ message: `Niemand op kantoor krijgt de mail "${event}": er is geen ontvanger en geen actieve eigenaar` });
  }
  return fromSettings;
}

/** Addresses of the active accounts with one of these roles, longest known first. */
async function activeWithRole(roles: string[]): Promise<string[]> {
  const people = await sql`
    SELECT email FROM users u
    WHERE status = 'active' AND EXISTS (
      SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.key = ANY(${roles})
    )
    ORDER BY created_at, id
  `;
  return cleanAddresses(people.map((person) => person.email));
}

function cleanAddresses(addresses: (string | undefined)[]): string[] {
  const clean = addresses.map((address) => address?.trim().toLowerCase() ?? "");
  return [...new Set(clean.filter((address) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(address)))];
}

/** As in src/lib/site.ts, which this deploy cannot read. */
const OFFICE = { email: "info@chefandserve.nl", phone: "+31 6 25 18 23 59" };

const setAppEnv = (error: string) =>
  `MailError: ${error} Is dit de echte omgeving? Zet dan APP_ENV=production op Railway.`;

/** For a job that writes down who it reminds before it sends: throws when no mail can leave. */
export function mustBeAbleToMail(addresses: string[]): void {
  if (addresses.length === 0) return;
  for (const name of ["RESEND_API_KEY", "RESEND_FROM_EMAIL"]) {
    if (!process.env[name]) throw new Error(`MailError: ${name} ontbreekt op Railway.`);
  }
  const reason = heldBack(addresses);
  if (reason) throw new Error(setAppEnv(reason));
}

/**
 * Held back means that this deploy does not know it is production. Then the job stops with an
 * error, so the health page says why, and nobody is written down as reminded.
 */
export async function sendPlainEmail(to: string | string[], subject: string, html: string): Promise<MailResult> {
  const result = await deliver({ to, subject, html, office: OFFICE });
  if (!result.ok && result.diverted) {
    console.error(setAppEnv(result.error));
    process.exit(1);
  }
  if (result.diverted) log(result.diverted);
  if (result.ok && result.missed?.length) log(`mail geweigerd voor ${result.missed.length} van de ontvangers`);
  return result;
}

export function log(...args: unknown[]) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}
