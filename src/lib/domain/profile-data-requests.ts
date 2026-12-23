/**
 * "Vraag ontbrekende gegevens": the office asks a chef to complete their own page, and we keep WHO was
 * asked for WHICH kinds of data and whether it is done.
 *
 * Each request writes a `profile_data_requests` row + a `contact_logs` row (so the contact history stays
 * unified). The mail names kinds of data only and points to the page of the chef behind the login: nothing
 * is asked for by mail. A request closes by itself once nothing it asked for is missing any more
 * (`settleDataRequests`).
 */

import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";

import { chefOnboardingStatus, missingFromChef } from "@/lib/ai/read-model/onboarding";
import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import { chefs, contactLogs, profileDataRequests, users } from "@/lib/db/schema";
import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { recordEmailMessage } from "@/lib/integrations";
import { ProfileDataRequestEmail } from "@/emails/ProfileDataRequestEmail";

export type RequestChannel = "email" | "whatsapp" | "phone";

/** Everything a chef can be asked for: the keys of `getProfileCompleteness` and `getOnboardingReadiness`. */
const FIELDS = {
  vakniveau: "Vakniveau",
  stad: "Woonplaats",
  postcode: "Postcode",
  tarief: "Uurtarief",
  contact: "Telefoon/e-mail",
  vervoer: "Vervoer",
  voorkeuren: "Voorkeuren",
  segmenten: "Segmenten",
  ervaring: "Ervaring",
  specialiteiten: "Specialiteiten",
  talen: "Talen",
  naam: "Voor- en achternaam",
  geboortedatum: "Geboortedatum",
  adres: "Adres",
  BSN: "BSN",
  IBAN: "IBAN",
  rekeninghouder: "Naam rekeninghouder",
  "ID-type": "Soort ID-bewijs",
  "ID-nummer": "Nummer ID-bewijs",
  "ID-vervaldatum": "Vervaldatum ID-bewijs",
  "ID-kopie": "Kopie ID-bewijs",
  rol: "Keuken of bediening",
  dienstverband: "Payroll of zzp",
} as const;

export type DataField = keyof typeof FIELDS;
export const DATA_FIELDS = Object.keys(FIELDS) as [DataField, ...DataField[]];
const isDataField = (field: string): field is DataField => Object.hasOwn(FIELDS, field);

/** Dutch labels for the fields we ask a chef to complete. */
export const FIELD_LABELS: Record<string, string> = FIELDS;

const PAYOUT = "Gegevens voor de uitbetaling";
const IDENTITY = "Identiteitsbewijs";
/** A mail is read by others too: these get one general name in it. */
const IN_MAIL: Partial<Record<DataField, string>> = {
  BSN: PAYOUT,
  IBAN: PAYOUT,
  rekeninghouder: PAYOUT,
  "ID-type": IDENTITY,
  "ID-nummer": IDENTITY,
  "ID-vervaldatum": IDENTITY,
  "ID-kopie": IDENTITY,
};

/** Which of these chefs can open their own page. */
export async function chefsWhoCanLogIn(chefIds: string[]): Promise<Set<string>> {
  if (chefIds.length === 0) return new Set();
  const rows = await db
    .select({ id: chefs.id })
    .from(chefs)
    .innerJoin(users, eq(users.id, chefs.userId))
    .where(and(inArray(chefs.id, chefIds), isNull(chefs.deletedAt), eq(users.status, "active")));
  return new Set(rows.map((r) => r.id));
}

/** What this chef can still be asked for: what is not there, and an ID that ran out. Null without that chef. */
export async function stillNeeded(chefId: string): Promise<Set<string> | null> {
  const [chef] = await db.select().from(chefs).where(eq(chefs.id, chefId)).limit(1);
  const onboarding = await chefOnboardingStatus(chefId);
  if (!chef || !onboarding) return null;
  const { missingCritical, missingNiceToHave } = getProfileCompleteness(chef);
  const needed = new Set([...missingFromChef(onboarding), ...missingCritical, ...missingNiceToHave]);
  if (onboarding.idExpired && !onboarding.idWithOffice) needed.add("ID-vervaldatum").add("ID-kopie");
  return needed;
}

export type DataRequestResult =
  /** `fields`: what was asked for, without what is there already. */
  | { ok: true; id: string; fields: DataField[] }
  | { ok: false; reason: "gone" | "nothing_asked" | "no_login" | "not_sent"; error: string };

export async function createProfileDataRequest(args: {
  chefId: string;
  /** Out of `DATA_FIELDS`. Anything else is left out, and so is what the chef filled in meanwhile. */
  requestedFields: string[];
  channel?: RequestChannel;
  requestType?: string;
  createdBy: string;
}): Promise<DataRequestResult> {
  const [chef] = await db
    .select({ email: chefs.email, fullName: chefs.fullName, phone: chefs.phone })
    .from(chefs)
    .where(and(eq(chefs.id, args.chefId), isNull(chefs.deletedAt)))
    .limit(1);
  if (!chef) return { ok: false, reason: "gone", error: "Deze chef bestaat niet (meer)." };

  const channel = args.channel ?? "email";
  const asked = [...new Set(args.requestedFields.filter(isDataField))];
  if (asked.length === 0) {
    return { ok: false, reason: "nothing_asked", error: "Er is niets gevraagd: kies wat de chef moet aanvullen." };
  }
  // The mail points to a page behind the login.
  if (channel === "email" && !(await chefsWhoCanLogIn([args.chefId])).has(args.chefId)) {
    return { ok: false, reason: "no_login", error: "Deze chef kan nog niet inloggen. Nodig hem eerst uit." };
  }
  const needed = await stillNeeded(args.chefId);
  const fields = asked.filter((f) => needed?.has(f));
  if (fields.length === 0) {
    return { ok: false, reason: "nothing_asked", error: "Er is niets te vragen: deze gegevens zijn er al." };
  }
  // Two presses on the button are one question.
  const [last] = await db
    .select({ id: profileDataRequests.id, fields: profileDataRequests.requestedFields })
    .from(profileDataRequests)
    .where(
      and(
        eq(profileDataRequests.chefId, args.chefId),
        eq(profileDataRequests.channel, channel),
        eq(profileDataRequests.status, "sent"),
        gt(profileDataRequests.createdAt, new Date(Date.now() - 2 * 60_000)),
      ),
    )
    .orderBy(desc(profileDataRequests.createdAt))
    .limit(1);
  if (last && [...(last.fields ?? [])].sort().join() === [...fields].sort().join()) return { ok: true, id: last.id, fields };

  const labels = fields.map((f) => FIELDS[f]);
  const sentTo = channel === "email" ? chef.email : chef.phone;

  // Unified contact history.
  const [cl] = await db
    .insert(contactLogs)
    .values({
      actorUserId: args.createdBy,
      targetType: "chef",
      targetId: args.chefId,
      channel,
      entityType: "profile_data_request",
      outcome: "note_only",
      note: `Profielverzoek: ${labels.join(", ")}`,
    })
    .returning({ id: contactLogs.id });

  let status = "sent";
  if (channel === "email") {
    if (!chef.email) {
      status = "failed";
    } else {
      const send = await sendEmail({
        to: chef.email,
        subject: "Vul je gegevens aan — Chef & Serve",
        react: ProfileDataRequestEmail({
          chefName: chef.fullName,
          missingLabels: [...new Set(fields.map((f) => IN_MAIL[f] ?? FIELDS[f]))],
          pageUrl: `${env.NEXT_PUBLIC_APP_URL}/chef/profile/compleet`,
        }),
      });
      if (send.ok) {
        await recordEmailMessage({
          providerMessageId: send.id,
          toEmail: chef.email,
          template: "ProfileDataRequestEmail",
          eventKey: "profile_data_request",
          entityType: "chefs",
          entityId: args.chefId,
        });
      } else {
        status = "failed";
      }
    }
  }
  // whatsapp/phone: the admin sends out-of-band (UI offers a wa.me link); we
  // record the request as "sent" so the pipeline shows it was actioned.

  const [row] = await db
    .insert(profileDataRequests)
    .values({
      chefId: args.chefId,
      requestType: args.requestType ?? "profile_update",
      requestedFields: fields,
      channel,
      status,
      sentTo,
      sentAt: status === "sent" ? new Date() : null,
      createdBy: args.createdBy,
      messageTemplateKey: channel === "email" ? "ProfileDataRequestEmail" : null,
      contactLogId: cl?.id ?? null,
    })
    .returning({ id: profileDataRequests.id });

  await recordAuditFromRequest({
    userId: args.createdBy,
    action: "profile_data_request.created",
    resource: "profile_data_requests",
    resourceId: row.id,
    after: { chefId: args.chefId, channel, status, fields },
  });

  return status === "failed"
    ? { ok: false, reason: "not_sent", error: "De mail is niet verstuurd. Controleer het e-mailadres en probeer het opnieuw." }
    : { ok: true, id: row.id, fields };
}

export async function listProfileDataRequests(chefId: string) {
  return db
    .select()
    .from(profileDataRequests)
    .where(eq(profileDataRequests.chefId, chefId))
    .orderBy(desc(profileDataRequests.createdAt))
    .limit(10);
}

/**
 * Close the open requests of this chef that ask for nothing that is still missing. Call it after
 * anything that can complete a profile. It never breaks the action it follows.
 */
export async function settleDataRequests(chefId: string): Promise<number> {
  try {
    const open = await db
      .select({ id: profileDataRequests.id, fields: profileDataRequests.requestedFields })
      .from(profileDataRequests)
      .where(and(eq(profileDataRequests.chefId, chefId), inArray(profileDataRequests.status, ["draft", "sent"])))
      .orderBy(profileDataRequests.createdAt);
    if (open.length === 0) return 0;

    const needed = await stillNeeded(chefId);
    if (!needed) return 0;

    const done = open.filter(({ fields }) => {
      const asked = (fields ?? []).filter(isDataField);
      return asked.length > 0 && !asked.some((field) => needed.has(field));
    });
    if (done.length === 0) return 0;
    const closed = await db
      .update(profileDataRequests)
      .set({ status: "completed", completedAt: new Date() })
      .where(
        and(
          inArray(profileDataRequests.id, done.map((r) => r.id)),
          inArray(profileDataRequests.status, ["draft", "sent"]),
        ),
      )
      .returning({ id: profileDataRequests.id });
    return closed.length;
  } catch (e) {
    console.error("[profile-data-requests] settle failed:", e instanceof Error ? e.message : "unknown");
    return 0;
  }
}
