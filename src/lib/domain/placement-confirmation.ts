/**
 * A chef is confirmed for a shift: what is written down about the agreement with the client, and
 * what the client and the chef hear. The client never gets the rate of the chef or a note of the
 * office from here, the chef never the rate of the client.
 */
import { and, eq, gt, ne, sql } from "drizzle-orm";

import { ShiftConfirmedChefEmail } from "@/emails/ShiftConfirmedChefEmail";
import { ShiftConfirmedClientEmail } from "@/emails/ShiftConfirmedClientEmail";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { clientAddress, shiftAddress } from "@/lib/domain/chef-today";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { onsiteContact } from "@/lib/domain/onsite-contact";
import { formatShiftWhen, sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { createNotification, recordEmailMessage } from "@/lib/integrations";
import { formatChefRole, formatShiftRole } from "@/lib/labels";
import { lendingNotice } from "@/lib/lending-notice";
import { RATE_FOLLOWS, rateText, TERMS } from "@/lib/terms";

/** No rate at all is sometimes stored as 0. */
const rateOfShift = sql`nullif(${shifts.clientRateCents}, 0)`;
const versionThatCounts = () => (env.CLIENT_TERMS_ENABLED === "true" ? TERMS.version : null);

/**
 * Write down what the client agrees to: the rate of the shift at this moment, and the version of the
 * terms when the client is told which one counts. Call it in the transaction that confirms, after
 * the lock on the shift. A chef who is booked again on a shift keeps the same row, so everything is
 * written anew and the mails of the earlier booking no longer count.
 *
 * Gives what was written down, for the audit row; null when the shift has no rate and no version counts.
 */
export async function recordAgreement(tx: TxConn, placementId: string) {
  const [agreed] = await tx
    .update(placements)
    .set({
      agreedClientRateCents: rateOfShift,
      termsVersion: versionThatCounts(),
      clientConfirmationSentAt: null,
      lendingNoticeSentAt: null,
    })
    .from(shifts)
    .where(and(eq(placements.id, placementId), eq(shifts.id, placements.shiftId)))
    .returning({
      agreedClientRateCents: placements.agreedClientRateCents,
      termsVersion: placements.termsVersion,
    });
  return agreed?.agreedClientRateCents || agreed?.termsVersion ? agreed : null;
}

/** The mail service can take seconds: a booking that is cancelled meanwhile is not confirmed to anybody. */
const stillConfirmed = (placementId: string) =>
  and(eq(placements.id, placementId), eq(placements.status, "confirmed"));

/** Mail and bell to the client. `mailed` is true only when the mail really went to them. */
export async function sendClientConfirmation(placementId: string): Promise<{ mailed: boolean }> {
  const [booking] = await db
    .select({
      shiftId: shifts.id,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      location: shifts.location,
      city: shifts.city,
      role: shifts.roleNeeded,
      clientId: clients.id,
      clientUserId: clients.userId,
      companyName: clients.companyName,
      contactName: clients.contactName,
      chefName: chefs.fullName,
      vakniveau: chefs.vakniveau,
      yearsExperience: chefs.yearsExperience,
      employmentType: chefs.employmentType,
      rateCents: placements.agreedClientRateCents,
      termsVersion: placements.termsVersion,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(stillConfirmed(placementId))
    .limit(1);
  if (!booking) return { mailed: false };
  const role = formatShiftRole(booking.role);
  let mailed = false;

  const to = await recipientsForClient(booking.clientId, "shift_confirmed");
  if (to.length > 0) {
    const notice = lendingNotice(booking);
    const send = await sendEmail({
      to,
      subject: `Chef bevestigd voor ${booking.companyName} — ${role}`,
      react: ShiftConfirmedClientEmail({
        clientContactName: booking.contactName,
        companyName: booking.companyName,
        chefName: booking.chefName,
        chefVakniveau: booking.vakniveau && formatChefRole(booking.vakniveau),
        chefYears: booking.yearsExperience,
        shiftWhen: formatShiftWhen(booking.startsAt, booking.endsAt),
        shiftLocation: booking.location ?? booking.city,
        shiftRole: role,
        hubUrl: `${env.NEXT_PUBLIC_APP_URL}/client/shifts/${booking.shiftId}`,
        lendingNotice: notice,
        ...(env.CLIENT_TERMS_ENABLED === "true"
          ? {
              rateText: booking.rateCents ? rateText(booking.rateCents) : RATE_FOLLOWS,
              termsVersion: booking.termsVersion,
              // The address of the app: the public site can still show other terms. The page has the
              // text of the current version only.
              termsUrl: booking.termsVersion === TERMS.version ? `${env.NEXT_PUBLIC_APP_URL}${TERMS.path}` : undefined,
            }
          : {}),
      }),
    });
    if (send.ok) {
      for (const address of to) {
        await recordEmailMessage({
          providerMessageId: send.id,
          toEmail: address,
          template: "ShiftConfirmedClientEmail",
          eventKey: "shift_confirmed",
          entityType: "placement",
          entityId: placementId,
          userId: booking.clientUserId ?? undefined,
        });
      }
      // A mail that went to the test mailbox never reached the client.
      mailed = !send.diverted;
    }
    if (mailed) {
      const now = new Date();
      await db
        .update(placements)
        .set({ clientConfirmationSentAt: now, ...(notice ? { lendingNoticeSentAt: now } : {}) })
        .where(stillConfirmed(placementId));
    }
  }

  // The bell always rings, also for a client who switched the mail off.
  if (booking.clientUserId) {
    await createNotification({
      userId: booking.clientUserId,
      type: "shift_confirmed",
      title: `Chef bevestigd voor ${role}`,
      body: `${booking.chefName} is bevestigd voor je shift.`,
      actionUrl: `/client/shifts/${booking.shiftId}`,
      entityType: "placement",
      entityId: placementId,
    });
  }
  return { mailed };
}

/**
 * The office sends the confirmation of a booked chef once more, until the shift starts. What was
 * agreed stays as it is: only a rate or a version that is missing, on an older booking, is filled in.
 */
export async function resendClientConfirmation(
  placementId: string,
  actorUserId: string,
): Promise<{ ok: true; mailed: boolean } | { ok: false }> {
  const audit = await stampFromRequest({
    userId: actorUserId,
    action: "placements.client_confirmation_resent",
    resource: "placements",
    resourceId: placementId,
    after: {},
  });
  const booked = await withTx(async (tx) => {
    const [agreed] = await tx
      .update(placements)
      .set({
        agreedClientRateCents: sql`coalesce(${placements.agreedClientRateCents}, ${rateOfShift})`,
        termsVersion: sql`coalesce(${placements.termsVersion}, ${versionThatCounts()})`,
      })
      .from(shifts)
      .where(
        and(
          stillConfirmed(placementId),
          eq(shifts.id, placements.shiftId),
          ne(shifts.status, "cancelled"),
          gt(shifts.startsAt, new Date()),
        ),
      )
      .returning({
        agreedClientRateCents: placements.agreedClientRateCents,
        termsVersion: placements.termsVersion,
      });
    if (agreed) await recordAuditCore({ ...audit, after: { ...(audit.after as object), ...agreed } }, tx);
    return Boolean(agreed);
  });
  if (!booked) return { ok: false };
  return { ok: true, ...(await sendClientConfirmation(placementId)) };
}

/** Mail and bell to the chef: where to be, and who to ask for there. */
export async function sendChefConfirmation(placementId: string): Promise<void> {
  const [booking] = await db
    .select({
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      location: shifts.location,
      city: shifts.city,
      role: shifts.roleNeeded,
      companyName: clients.companyName,
      clientPlace: clientAddress,
      chefName: chefs.fullName,
      chefEmail: chefs.email,
      chefUserId: chefs.userId,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(stillConfirmed(placementId))
    .limit(1);
  if (!booking) return;
  const shiftWhen = formatShiftWhen(booking.startsAt, booking.endsAt);

  if (booking.chefEmail) {
    const role = formatShiftRole(booking.role);
    // Without it the mail is less complete, but the chef still hears that it is confirmed.
    const contact = await onsiteContact(placementId).catch((e) => {
      console.error("[placement-confirmation] no contact for the chef:", e instanceof Error ? e.message : e);
      return null;
    });
    const send = await sendEmail({
      to: booking.chefEmail,
      subject: `Shift bevestigd: ${role} bij ${booking.companyName}`,
      react: ShiftConfirmedChefEmail({
        chefName: booking.chefName,
        clientName: booking.companyName,
        shiftWhen,
        shiftLocation: shiftAddress(booking, booking.clientPlace),
        shiftRole: role,
        clientContactName: contact?.name,
        clientContactPhone: contact?.phone,
        // The text itself can hold the code of a gate: that is not for a mailbox.
        arrivalInPortal: Boolean(contact?.arrival),
        placementUrl: `${env.NEXT_PUBLIC_APP_URL}/chef/shifts/${placementId}`,
      }),
    });
    if (send.ok) {
      await recordEmailMessage({
        providerMessageId: send.id,
        toEmail: booking.chefEmail,
        template: "ShiftConfirmedChefEmail",
        eventKey: "shift_confirmed",
        entityType: "placement",
        entityId: placementId,
        userId: booking.chefUserId ?? undefined,
      });
    }
  }

  if (booking.chefUserId) {
    await createNotification({
      userId: booking.chefUserId,
      type: "shift_confirmed",
      title: `Shift bevestigd bij ${booking.companyName}`,
      body: shiftWhen,
      actionUrl: `/chef/shifts/${placementId}`,
      entityType: "placement",
      entityId: placementId,
    });
  }
}
