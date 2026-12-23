/**
 * Consent module — PR-CHEF-10.
 *
 * Current document versions per kind. Bump these to force re-consent
 * (the modal re-renders for users without a matching row).
 *
 * V1 = placeholder copy. The lawyer fills in /privacy-chef + /privacy-klant
 * MDX with the real text before AVG_CONSENT_ENFORCED is flipped on.
 */

import { and, desc, eq, inArray } from "drizzle-orm";

import { auth } from "@/lib/auth";
import { db } from "@/lib/db/client";
import { consentLog } from "@/lib/db/schema";

import type { Session } from "next-auth";

export const CURRENT_VERSIONS = {
  chef: "gegevensgebruik_chef_v1",
  client: "gegevensgebruik_klant_v1",
  // PR-FB: consent for processing special-category onboarding PII (BSN/IBAN/ID).
  // Recorded at Stage-2 onboarding submit; not gated by the ConsentGate.
  chef_onboarding: "verwerking_bijzondere_gegevens_chef_v1",
  // PR-CLIENT-ONBOARDING: consent for the company-data onboarding submit (BEDRIJFSGEGEVENS).
  client_onboarding: "verwerking_bedrijfsgegevens_klant_v1",
} as const;

export type ConsentKind = keyof typeof CURRENT_VERSIONS;

export function currentDocumentKey(kind: ConsentKind): string {
  return CURRENT_VERSIONS[kind];
}

/** Taking back is a row of its own, under the key of the text it takes back. */
const takenBack = (key: string) => `${key}:ingetrokken`;

/** What this person last said about the current version for their kind, and when. Null: nothing yet. */
export async function latestConsent(args: {
  userId: string;
  kind: ConsentKind;
}): Promise<{ agreed: boolean; at: Date } | null> {
  const key = currentDocumentKey(args.kind);
  const [row] = await db
    .select({ key: consentLog.documentKey, at: consentLog.acceptedAt })
    .from(consentLog)
    .where(and(eq(consentLog.userId, args.userId), inArray(consentLog.documentKey, [key, takenBack(key)])))
    .orderBy(desc(consentLog.acceptedAt))
    .limit(1);
  return row ? { agreed: row.key === key, at: row.at } : null;
}

/**
 * Has the user accepted the current version for their kind, and not taken it back since?
 */
export async function hasCurrentConsent(args: {
  userId: string;
  kind: ConsentKind;
}): Promise<boolean> {
  return (await latestConsent(args))?.agreed ?? false;
}

type Said = { userId: string; kind: ConsentKind; ip?: string; userAgent?: string };

/**
 * Append a consent row. Never updates — every accept is a new row, so
 * we have a complete history of who agreed to what version when.
 *
 * Only for the person who is really logged in. Under "Bekijk als" the caller passes
 * the other person's id: then nothing is stored and the answer is `false`.
 */
export async function recordConsent(args: Said): Promise<boolean> {
  return say(args, currentDocumentKey(args.kind));
}

/** Take the agreement back. For the same person only, and `false` when there is none to take back. */
export async function withdrawConsent(args: Said): Promise<boolean> {
  if (!(await hasCurrentConsent(args))) return false;
  return say(args, takenBack(currentDocumentKey(args.kind)));
}

async function say({ userId, ip, userAgent }: Said, documentKey: string): Promise<boolean> {
  const real = await auth();
  if (real?.user?.id !== userId) return false;
  await db.insert(consentLog).values({ userId, documentKey, ip, userAgent });
  return true;
}

/**
 * Must this user be stopped because the agreement is missing? `requireAuth` asks this
 * for every portal page and action; a route that calls `auth()` has to ask it itself.
 * A super admin in "Bekijk als" is not stopped: they cannot agree for somebody else.
 */
export async function consentMissing(user: Session["user"]): Promise<boolean> {
  if (!isConsentEnforced() || user.kind === "internal" || user.impersonator) return false;
  return !(await hasCurrentConsent({ userId: user.id, kind: user.kind }));
}

/**
 * Feature flag — when true, the server stops users without consent, see
 * `consentMissing`. Default false in V1 so we can ship the modal as a soft hint
 * before the lawyer finalizes the legal text.
 */
export function isConsentEnforced(): boolean {
  return process.env.AVG_CONSENT_ENFORCED === "true";
}
