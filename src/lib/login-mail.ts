/**
 * The mail with the login link: for most chefs and clients the only way in.
 *
 * It never throws and the screen always says "check your mail": an error only for real accounts
 * would tell which ones exist. So nobody in front of the screen can see that a mail did not
 * arrive. The error log has to say it, also when the mail went to a test mailbox.
 */
import { MagicLinkEmail } from "@/emails/MagicLinkEmail";
import { db } from "@/lib/db/client";
import { errorLog } from "@/lib/db/schema";
import { sendEmail } from "@/lib/email";
import { recordEmailMessage } from "@/lib/integrations/email";

export async function sendLoginMail({ identifier, url }: { identifier: string; url: string }): Promise<void> {
  const sent = await sendEmail({
    to: identifier,
    subject: "Je inloglink voor Chef & Serve",
    react: MagicLinkEmail({ url, recipientEmail: identifier }),
  });
  if (sent.ok) {
    await recordEmailMessage({
      providerMessageId: sent.id,
      toEmail: identifier,
      template: "MagicLinkEmail",
      eventKey: "login_link",
    });
  }
  if (sent.ok && !sent.diverted) return;
  const problem = sent.diverted
    ? `${sent.diverted} Is dit wel de echte site? Zet dan APP_ENV=production, anders kan niemand inloggen met een link.`
    : !sent.ok && sent.error.replace(/\S+@\S+/g, "(adres)");
  console.error("[auth] login mail did not reach the person:", problem);
  await db
    .insert(errorLog)
    .values({
      message: `Inloglink niet aangekomen: ${problem}`,
      severity: sent.diverted ? "critical" : "error",
      url: "/login",
    })
    .catch(() => {});
}
