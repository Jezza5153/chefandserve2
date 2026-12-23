/**
 * Somebody whose data was erased on request sends something new. The request is kept apart
 * (`ERASED_RESUBMISSION_MARKER`) until a person has looked at it, and whoever handles privacy hears it.
 */
import { createElement } from "react";

import { ERASED_RESUBMISSION_MARKER, findTombstoneByEmail } from "@/lib/domain/privacy-subject";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { recordEmailMessage } from "@/lib/integrations";
import { recipientsFor, tellOffice } from "@/lib/notifications";

/** What the new request gets when the data behind this address was erased before. Null for everybody else. */
export async function keptApart(email: string | null) {
  if (!(await findTombstoneByEmail(email))) return null;
  return { status: "triaged" as const, rejectedReason: ERASED_RESUBMISSION_MARKER };
}

type Return = {
  kind: "chef" | "client";
  submissionId: string;
  /** Page it came in through. */
  source: string;
};

/**
 * By mail, and in the app when that mail does not leave: nobody else hears of it. Neither holds a
 * name or address, only where to look. It never throws, the request is already stored.
 */
export async function tellPrivacyAboutReturn(args: Return): Promise<void> {
  if (await mailPrivacy(args)) return;
  await tellOffice("privacy_request", {
    type: "privacy_request",
    title: "Een gewiste persoon meldt zich opnieuw",
    body: "Het staat apart in de inbox. Kijk eerst of dit mag, voordat iemand gegevens vastlegt. Hierover ging geen mail.",
    actionUrl: `/admin/business/inbox/${args.kind}/${args.submissionId}`,
    entityType: `${args.kind}_submission`,
    entityId: args.submissionId,
  }).catch((e) => console.error("[erased-resubmission] bell failed:", e instanceof Error ? e.message : "unknown"));
}

/** True when the mail service took it. */
async function mailPrivacy({ kind, submissionId, source }: Return): Promise<boolean> {
  let left = false;
  try {
    const to = await recipientsFor("privacy_request");
    if (to.length === 0) return false;
    const sent = await sendEmail({
      to,
      subject: "AVG: gewiste persoon heeft zich opnieuw aangemeld",
      react: createElement(
        "div",
        null,
        ...[
          `Er kwam iets nieuws binnen via ${source} van een e-mailadres dat eerder is gewist (art. 17).`,
          "Het staat apart in de inbox. Kijk eerst of dit een nieuwe klant of chef mag zijn, voordat iemand gegevens vastlegt.",
          `Bekijk: ${env.NEXT_PUBLIC_APP_URL}/admin/business/inbox/${kind}/${submissionId}`,
        ].map((line) => createElement("p", null, line)),
      ),
    });
    if (!sent.ok) {
      console.error("[erased-resubmission] mail refused:", sent.error);
      return false;
    }
    left = true;
    await recordEmailMessage({
      providerMessageId: sent.id,
      toEmail: to[0]!, // the others are on record through sendEmail()
      template: "ErasedResubmissionAdminNotice",
      eventKey: "privacy_request",
      entityType: `${kind}_submission`,
      entityId: submissionId,
    });
  } catch (e) {
    console.error("[erased-resubmission] mail failed:", e instanceof Error ? e.message : "unknown");
  }
  return left;
}
