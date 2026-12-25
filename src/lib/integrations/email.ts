/**
 * Email delivery tracking — PR-CHEF-0 (insert) + PR-CHEF-8 (webhook update).
 *
 * Goal: know if every email arrived. Resend's webhook posts delivery events
 * (sent, delivered, bounced, complained, …) — we record them so:
 *   - the owner sees "Daniel got the mail" on a shift detail
 *   - Bouncing addresses surface on /admin/business/integrations
 *   - The product never silently misses a comms failure
 *
 * One row per person. sendEmail() writes the rows, with what became of the mail for each of them
 * (recordRecipients). recordEmailMessage() runs right after every sendEmail() call site and adds
 * what the mail was about. The webhook handler later looks the rows up by Resend's id.
 */

import { and, desc, eq, gt, inArray, or, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { emailEvents, emailMessages } from "@/lib/db/schema";
import type { MailResult } from "@/lib/mailer";

/**
 * One mail to several people has one id at Resend, and that column is unique. The first person
 * has the id itself, the others the id with a number behind it. When everybody got a mail of
 * their own (`parts` of MailResult), they have the id of that mail.
 */
const keyOf = (id: string, place: number) => (place === 0 ? id : `${id}#${place + 1}`);
/** More people than Resend takes in one mail, so this finds them all. */
const ofMail = (id: string) =>
  inArray(emailMessages.providerMessageId, [
    ...id.split(","),
    ...Array.from({ length: 100 }, (_, place) => keyOf(id, place)),
  ]);

/** The name of a mail whose sender did not say what it was about (yet). */
const UNNAMED = "Overig";

const clean = (address: string) => address.trim().toLowerCase();

/** What a mail was about, for the overview of a shift, a chef or a client. */
export type MailSubject = {
  /** Template name as a string ('HoursApprovedChefEmail' etc.) */
  template: string;
  /** Optional: NotificationEvent key when send was routable. */
  eventKey?: string;
  entityType?: string;
  entityId?: string;
};

/** Write down for everybody a mail was for what became of it. Never throws. */
export async function recordRecipients(
  addresses: string[],
  result: MailResult,
  about: MailSubject = { template: UNNAMED },
): Promise<void> {
  if (addresses.length === 0) return;
  // Refused as a whole: then everybody missed it.
  const missed = new Map(
    result.ok
      ? (result.missed ?? []).map((m) => [clean(m.address), m.error])
      : addresses.map((address) => [clean(address), result.error]),
  );
  const own = new Map((result.ok ? (result.parts ?? []) : []).map((part) => [clean(part.address), part.id]));
  // The id belongs to the mail of somebody who did get it.
  const people = [...new Set(addresses.map(clean))].sort((a, b) => Number(missed.has(a)) - Number(missed.has(b)));
  await db
    .insert(emailMessages)
    .values(
      people.map((toEmail, place) => ({
        providerMessageId: result.ok ? (own.get(toEmail) ?? keyOf(result.id, place)) : null,
        toEmail,
        ...about,
        status: result.diverted ? ("suppressed" as const) : missed.has(toEmail) ? ("failed" as const) : ("sent" as const),
        error: result.diverted ?? missed.get(toEmail),
      })),
    )
    .catch((err) => console.error("[email] recordRecipients failed:", err instanceof Error ? err.message : "unknown"));
}

export type RecordEmailMessageArgs = MailSubject & {
  providerMessageId: string;
  toEmail: string;
  /** Optional: user the email is addressed to (lets us join to users). */
  userId?: string;
};

/**
 * Say what a mail was about, right after sendEmail(). Call it for one of the people or for each of
 * them: whoever is not named yet gets the same subject. The status stays what sendEmail() saw.
 */
export async function recordEmailMessage(
  args: RecordEmailMessageArgs,
): Promise<{ ok: boolean; messageId?: string }> {
  const toEmail = clean(args.toEmail);
  const about = {
    template: args.template,
    eventKey: args.eventKey,
    entityType: args.entityType,
    entityId: args.entityId,
  };
  try {
    const named = await db
      .update(emailMessages)
      .set({
        ...about,
        userId: args.userId
          ? sql`CASE WHEN ${emailMessages.toEmail} = ${toEmail} THEN ${args.userId} ELSE ${emailMessages.userId} END`
          : undefined,
      })
      .where(
        and(
          ofMail(args.providerMessageId),
          or(eq(emailMessages.toEmail, toEmail), eq(emailMessages.template, UNNAMED)),
        ),
      )
      .returning({ id: emailMessages.id, toEmail: emailMessages.toEmail });
    const own = named.find((row) => row.toEmail === toEmail);
    if (own) return { ok: true, messageId: own.id };

    // The row was not written when the mail left.
    const [row] = await db
      .insert(emailMessages)
      .values({
        ...about,
        providerMessageId: args.providerMessageId,
        toEmail,
        userId: args.userId,
        status: "sent", // Resend accepted; webhook will upgrade to delivered.
      })
      .returning({ id: emailMessages.id });
    return { ok: true, messageId: row.id };
  } catch (err) {
    console.error(
      "[email] recordEmailMessage failed:",
      err instanceof Error ? err.message : "unknown",
      args.providerMessageId,
    );
    return { ok: false };
  }
}

/**
 * Map a Resend webhook event type to our internal status enum. Returns
 * null when the event is informational only (opened/clicked don't change
 * the canonical "did it arrive?" status).
 */
export function emailStatusFromProviderEvent(
  providerEventType: string,
):
  | "sent"
  | "delivered"
  | "bounced"
  | "failed"
  | "complained"
  | "suppressed"
  | null {
  switch (providerEventType) {
    case "email.sent":
      return "sent";
    case "email.delivered":
      return "delivered";
    case "email.bounced":
      return "bounced";
    case "email.complained":
      return "complained";
    case "email.delivery_delayed":
      return null; // keep current status; record event only
    case "email.failed":
      return "failed";
    case "email.opened":
    case "email.clicked":
      return null; // informational
    default:
      return null;
  }
}

/**
 * Called by /api/webhooks/resend after signature verification. Records the
 * raw event AND updates email_messages.status (only when the mapping yields
 * a non-null status). Idempotent — same provider event arriving twice just
 * appends another email_events row with the same payload.
 */
export async function recordEmailEventFromWebhook(payload: {
  type: string;
  data: { email_id?: string; [k: string]: unknown };
  [k: string]: unknown;
}): Promise<{ ok: boolean; messageId?: string }> {
  const providerMessageId = String(payload.data?.email_id ?? "");
  if (!providerMessageId) {
    console.error(
      "[email] webhook missing email_id — payload:",
      JSON.stringify(payload).slice(0, 200),
    );
    return { ok: false };
  }

  const rows = await db
    .select({ id: emailMessages.id, toEmail: emailMessages.toEmail })
    .from(emailMessages)
    .where(ofMail(providerMessageId))
    .orderBy(emailMessages.providerMessageId);
  const [msg] = rows;

  if (!msg) {
    // Not one of ours to update: the workers send without a row here.
    return { ok: false };
  }

  // The report is about the people it names. When it names nobody we know: the first.
  const named = [payload.data.to ?? []].flat().map((address) => clean(String(address)));
  const about = rows.filter((row) => named.includes(row.toEmail));
  const ids = (about.length > 0 ? about : [msg]).map((row) => row.id);

  // Always append the raw event for audit/debug.
  await db.insert(emailEvents).values({
    messageId: ids[0]!,
    providerEventType: payload.type,
    payloadJson: payload as unknown as Record<string, unknown>,
  });

  const newStatus = emailStatusFromProviderEvent(payload.type);
  if (newStatus) {
    await db
      .update(emailMessages)
      .set({ status: newStatus, lastEventAt: new Date() })
      .where(inArray(emailMessages.id, ids));
  } else {
    await db
      .update(emailMessages)
      .set({ lastEventAt: new Date() })
      .where(inArray(emailMessages.id, ids));
  }

  return { ok: true, messageId: ids[0] };
}

/** Bounces in the last N days (admin home + integrations control room). */
export async function recentBounces(days: number = 7): Promise<{
  count: number;
  rows: typeof emailMessages.$inferSelect[];
}> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await db
    .select()
    .from(emailMessages)
    .where(
      and(eq(emailMessages.status, "bounced"), gt(emailMessages.createdAt, since)),
    )
    .orderBy(desc(emailMessages.createdAt))
    .limit(50);
  return { count: rows.length, rows };
}

/** Per-entity email history (renders on shift/hours/chef detail pages). */
export async function listForEntity(args: {
  entityType: string;
  entityId: string;
}): Promise<typeof emailMessages.$inferSelect[]> {
  return db
    .select()
    .from(emailMessages)
    .where(
      and(
        eq(emailMessages.entityType, args.entityType),
        eq(emailMessages.entityId, args.entityId),
      ),
    )
    .orderBy(desc(emailMessages.createdAt));
}

/** Counts for the integration health card. */
export async function counts(days: number = 7): Promise<{
  sent: number;
  delivered: number;
  bounced: number;
  failed: number;
}> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await db.execute(sql`
    SELECT status, count(*)::int AS n
    FROM email_messages
    WHERE created_at > ${since.toISOString()}
    GROUP BY status
  `);
  const out = { sent: 0, delivered: 0, bounced: 0, failed: 0 };
  const list = Array.isArray(rows)
    ? rows
    : ((rows as unknown as { rows?: unknown[] }).rows ?? []);
  for (const r of list as Array<{ status: string; n: number }>) {
    if (r.status === "sent") out.sent += r.n;
    if (r.status === "delivered") out.delivered += r.n;
    if (r.status === "bounced") out.bounced += r.n;
    if (r.status === "failed") out.failed += r.n;
  }
  return out;
}
