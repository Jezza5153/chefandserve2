/** A chef or client takes back the agreement on the use of personal data. */
import { recordAuditFromRequest } from "@/lib/audit";
import { withdrawConsent, type ConsentKind } from "@/lib/consent";

import { createPrivacyRequest } from "./privacy";

export type Portal = "chef" | "client";

/** The agreement of the portal itself, and the one that went with the onboarding form. */
const AGREEMENTS: Record<Portal, [ConsentKind, ConsentKind]> = {
  chef: ["chef", "chef_onboarding"],
  client: ["client", "client_onboarding"],
};

/**
 * Only for the person who is logged in, see `withdrawConsent`. `false`: nothing was taken back. The
 * office gets it as a privacy request: what it means for shifts and files is for a person to decide.
 */
export async function takeBackAgreement(args: {
  userId: string;
  portal: Portal;
  ip?: string;
  userAgent?: string;
}): Promise<boolean> {
  const { portal, ...who } = args;
  const [own, onboarding] = AGREEMENTS[portal];
  if (!(await withdrawConsent({ ...who, kind: own }))) return false;
  await withdrawConsent({ ...who, kind: onboarding });

  await recordAuditFromRequest({
    userId: args.userId,
    action: "privacy.consent_withdrawn",
    resource: "users",
    resourceId: args.userId,
    after: { portal },
  });
  try {
    await createPrivacyRequest({
      userId: args.userId,
      type: "other",
      reason: "Heeft in het portaal het akkoord op het gebruik van gegevens ingetrokken.",
      requesterKind: portal === "chef" ? "chef" : "klant",
      originalChannel: "portal",
      identityStatus: "verified",
      actorId: args.userId,
    });
  } catch (e) {
    console.error("[consent] office not told about a withdrawal:", e instanceof Error ? e.message : "unknown");
  }
  return true;
}
