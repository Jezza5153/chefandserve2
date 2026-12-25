/**
 * Owner-initiated freeform email — the action behind the `email.send` tool.
 *
 * Confirm-gated upstream: the executor mints a confirm token and the owner approves with a
 * recipient + subject + body preview before this runs, so the content is owner-approved.
 * Replies route to the owner, not the noreply sender.
 */
import { OwnerMessageEmail } from "@/emails/OwnerMessageEmail";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { recordEmailMessage } from "@/lib/integrations";
import { firstOwner } from "@/lib/notifications";

export type SendOwnerEmailResult = { ok: true; id: string } | { ok: false; error: string };

/** The owner these mails are from: gets the answers and a copy. The setting only counts without an account. */
export async function ownerAddress(): Promise<string> {
  return (await firstOwner())?.email ?? env.MAARTEN_EMAIL;
}

export async function sendOwnerEmail(args: {
  to: string;
  subject: string;
  body: string;
  /** The chef or client it goes to, when it is one from the system. */
  about?: { entityType: "chefs" | "clients"; entityId: string };
}): Promise<SendOwnerEmailResult> {
  // The owner keeps a copy of every mail the assistant sends for them (their stated
  // preference). Skip the CC when the owner IS the recipient, so Resend doesn't get a dup address.
  const owner = await ownerAddress();
  const send = await sendEmail({
    to: args.to,
    subject: args.subject,
    react: OwnerMessageEmail({ title: args.subject, body: args.body }),
    replyTo: owner,
    cc: owner.toLowerCase() === args.to.toLowerCase() ? undefined : owner,
  });
  if (!send.ok) {
    // The words of the mail service can hold the address, and this answer goes to the assistant.
    console.error("[owner-email] mail refused:", send.error);
    return { ok: false, error: "de mail is niet verstuurd: de maildienst nam hem niet aan" };
  }
  await recordEmailMessage({ providerMessageId: send.id, toEmail: args.to, template: "OwnerMessageEmail", ...args.about });
  return { ok: true, id: send.id };
}
