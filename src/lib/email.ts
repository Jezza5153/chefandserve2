/**
 * Mail from the app: renders a React template and hands it to `mailer.ts`, which decides where it
 * goes. Never call the mail service from anywhere else.
 *
 * Everybody the mail was for, copies too, gets a row in `email_messages` with what became of it,
 * also when the mail service refused it. The caller's recordEmailMessage() adds what the mail was
 * about. It needs the id of a mail that left, so for a refused one only `about` can say it.
 */

import { render } from "@react-email/components";

import { db } from "@/lib/db/client";
import { errorLog } from "@/lib/db/schema";
import { formatDutchRange } from "@/lib/dutch-time";
import { recordRecipients, type MailSubject } from "@/lib/integrations/email";
import { deliver, type MailAttachment } from "@/lib/mailer";
import { officePhone, site } from "@/lib/site";

export type SendEmailArgs = {
  to: string | string[];
  subject: string;
  react: React.ReactElement;
  /** Who gets the answer (e.g. the owner). Left out: the office. */
  replyTo?: string;
  /** Optional CC (e.g. the owner, so the owner keeps a copy of assistant-sent mail). */
  cc?: string | string[];
  /** Optional attachments (e.g. a week .ics so recipients add it to their calendar). */
  attachments?: MailAttachment[];
  /** The mail service sends the same key with the same mail only once a day. At most 256 characters. */
  idempotencyKey?: string;
  /** What the mail is about, for the record. */
  about?: MailSubject;
};

export type SendEmailResult = ({ ok: true; id: string } | { ok: false; error: string }) & {
  /** Set when the mail did not go to the person: what happened to it instead. */
  diverted?: string;
};

/** How a reader reaches the office: the number from the settings, or else the published one. */
export function officeContact(): { email: string; phone: string | null } {
  const phone = officePhone();
  return { email: site.email, phone: phone === site.phone ? site.phoneDisplay : phone };
}

export async function sendEmail(args: SendEmailArgs): Promise<SendEmailResult> {
  try {
    const { react, about, ...mail } = args;
    const result = await deliver({ ...mail, html: await render(react), office: officeContact() });
    await recordRecipients([args.to, args.cc ?? []].flat(), result, about);
    const diverted = result.diverted ? { diverted: result.diverted } : {};
    if (!result.ok) {
      console.error("[email] not sent:", result.error);
      return { ok: false, error: result.error, ...diverted };
    }
    if (result.missed?.length) await logMissed(result.missed.length);
    return { ok: true, id: result.id, ...diverted };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unknown send error";
    console.error("[email] send threw:", msg);
    return { ok: false, error: msg };
  }
}

/** Without the addresses: the error log is read by more people than the recipient lists. */
async function logMissed(count: number): Promise<void> {
  await db
    .insert(errorLog)
    .values({
      message: `Mail geweigerd voor ${count} van de ontvangers, de anderen hebben hem wel gekregen`,
      severity: "warning",
    })
    .catch(() => {});
}

/** When a shift is, as every shift mail says it: "maandag 15 juni 2026, 18:00–23:00". */
export function formatShiftWhen(startsAt: Date, endsAt: Date): string {
  const day = { weekday: "long", day: "numeric", month: "long", year: "numeric" } as const;
  return formatDutchRange(startsAt, endsAt, day).replace(" · ", ", ");
}
