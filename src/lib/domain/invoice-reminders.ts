/**
 * Chasing overdue invoices.
 *
 * Deliberately the LAST thing built in the money chain. Chasing a klant for an amount that
 * does not yet include the surcharges, the fees and the passed-on costs is worse than not
 * chasing: you send a number, they pay it, and the rest has to be argued for afterwards.
 * So this waited for free invoice lines, surcharges and declarations to land first.
 *
 * Four properties hold it together:
 *
 *  - ONLY WHAT IS OWED. Never for an invoice that is paid, credited or not issued, nor for one the
 *    klant does not agree with or promised to pay later (`invoice-followup.ts`). The selection, the
 *    claim and the last look before the mail leaves all ask the same question.
 *  - IDEMPOTENT. `lastReminderAt` is written in the same statement that selects the invoice
 *    for chasing, so a retried cron, a manual trigger and a double-fire all collapse into
 *    one reminder. Nobody gets chased twice in a week because a worker restarted.
 *  - ESCALATING, NOT REPEATING. The wording changes with `reminderCount`: a friendly note
 *    the first time, plainer the second, and after that it stops sending and puts it in
 *    front of a human. A machine that keeps mailing a klant is how a relationship ends.
 *  - RECIPIENTS COME FROM `recipientsForClient`. Never `client.email` — that is a hard rule
 *    here, and billing mail in particular has its own address.
 *
 * Switched on with INVOICE_REMINDERS_ENABLED; sends only with INVOICE_REMINDERS_SEND as well
 * (`./reminder-run`).
 */
import { and, asc, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, invoices, notifications } from "@/lib/db/schema";
import { dagenTeLaat } from "@/lib/domain/invoice-aging";
import { balance, isOutstanding } from "@/lib/domain/invoice-balance";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc } from "@/lib/dutch-time";
import { createNotificationsFanOut } from "@/lib/integrations/notifications";
import { officeUserIds } from "@/lib/notifications";

/** Days past the due date before the first reminder. Not the same day — that reads as distrust. */
export const EERSTE_AANMANING_NA_DAGEN = 3;
/** Minimum gap between two reminders for the same invoice, in calendar days. */
export const HERHAAL_NA_DAGEN = 7;
/** After this many reminders a person takes over. */
export const MAX_AANMANINGEN = 3;
/** Later than this, an automatic first reminder is odd: a person looks at it. */
export const AANMANEN_TOT_DAGEN = 60;
/** The office hears once that an invoice needs a person, and not again before this many days. */
const OPNIEUW_MELDEN_NA_DAGEN = 30;

export type AanmaningKandidaat = {
  invoiceId: string;
  nummer: string;
  clientId: string;
  klant: string;
  /** What is still open, and what the invoice was for. */
  openCents: number;
  totalCents: number;
  vervaldatum: Date;
  dagenTeLaat: number;
  eerdereAanmaningen: number;
  /** True when the ceiling is reached: do not mail, escalate to a human. */
  handmatig: boolean;
  /** Longer overdue than `AANMANEN_TOT_DAGEN`. */
  teOud: boolean;
};

export function remindersEnabled(): boolean {
  return process.env.INVOICE_REMINDERS_ENABLED === "true";
}

/** Never chased, or last chased on a day long enough ago. */
function magWeer(nu: Date) {
  const eersteTeRecenteDag = addDaysToKey(amsterdamDayKey(nu), 1 - HERHAAL_NA_DAGEN);
  return or(isNull(invoices.lastReminderAt), lt(invoices.lastReminderAt, amsterdamMidnightUtc(eersteTeRecenteDag)));
}

/** Something is open, the klant agrees with it, and nobody promised to wait. */
const teInnen = (nu: Date) =>
  and(
    isOutstanding,
    isNull(invoices.disputedAt),
    or(isNull(invoices.remindersPausedUntil), lt(invoices.remindersPausedUntil, amsterdamDayKey(nu))),
  );

/**
 * Which invoices are due a reminder right now.
 *
 * Read-only, so a surface can show "these five would be chased today" without sending
 * anything — the same preview-before-act shape as the group message.
 */
export async function getAanmaningKandidaten(nu: Date = new Date()): Promise<AanmaningKandidaat[]> {
  // A due date is a calendar day, held as midnight UTC.
  const vervallenTot = new Date(addDaysToKey(amsterdamDayKey(nu), -EERSTE_AANMANING_NA_DAGEN));

  const rows = await db
    .select({
      invoiceId: invoices.id,
      nummer: invoices.number,
      clientId: invoices.clientId,
      klant: clients.companyName,
      openCents: balance.openCents,
      totalCents: invoices.totalCents,
      vervaldatum: invoices.dueDate,
      eerdereAanmaningen: invoices.reminderCount,
    })
    .from(invoices)
    .innerJoin(clients, eq(clients.id, invoices.clientId))
    .where(and(teInnen(nu), lte(invoices.dueDate, vervallenTot), magWeer(nu)))
    .orderBy(asc(invoices.dueDate), asc(invoices.number));

  return rows.map((r) => {
    const dagen = dagenTeLaat(r.vervaldatum, nu);
    return { ...r, dagenTeLaat: dagen, handmatig: r.eerdereAanmaningen >= MAX_AANMANINGEN, teOud: dagen > AANMANEN_TOT_DAGEN };
  });
}

/**
 * Claim an invoice for chasing.
 *
 * Returns false when someone (or another run) got there first. The UPDATE carries the same
 * conditions as the selection, so the claim and the check are one statement — a read then a
 * write would let two runs both decide to send.
 */
export async function claimAanmaning(invoiceId: string, nu: Date = new Date()): Promise<boolean> {
  const geclaimd = await db
    .update(invoices)
    .set({
      lastReminderAt: nu,
      reminderCount: sql`${invoices.reminderCount} + 1`,
      updatedAt: nu,
    })
    .where(
      and(
        eq(invoices.id, invoiceId),
        teInnen(nu),
        magWeer(nu),
        lt(invoices.reminderCount, MAX_AANMANINGEN),
      ),
    )
    .returning({ id: invoices.id });
  return geclaimd.length > 0;
}

/**
 * The last look, right before the mail leaves: making its PDF takes time, and somebody can enter a
 * payment meanwhile. What is open now, or null when this reminder should not go any more.
 */
export async function nogOpen(invoiceId: string, nu: Date = new Date()): Promise<{ openCents: number; totalCents: number } | null> {
  const [row] = await db
    .select({ openCents: balance.openCents, totalCents: invoices.totalCents })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), teInnen(nu)));
  return row ?? null;
}

/** No mail got out: this one does not count as a reminder. The next try is after the usual gap. */
export async function telAanmaningNiet(invoiceId: string): Promise<void> {
  await db
    .update(invoices)
    .set({ reminderCount: sql`greatest(${invoices.reminderCount} - 1, 0)` })
    .where(eq(invoices.id, invoiceId));
}

/**
 * Tells the office which invoices are now for a person: one message per invoice, at most `max` at a
 * time. Without amounts, because who hears this may not be allowed to see invoices.
 */
export async function meldAanKantoor(kandidaten: AanmaningKandidaat[], max: number, nu: Date = new Date()): Promise<number> {
  const type = "invoice.needs_person";
  const voorMens = kandidaten.filter((k) => k.handmatig || k.teOud);
  if (voorMens.length === 0) return 0;
  const gemeld = await db
    .select({ id: notifications.entityId })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, type),
        inArray(notifications.entityId, voorMens.map((k) => k.invoiceId)),
        gt(notifications.createdAt, amsterdamMidnightUtc(addDaysToKey(amsterdamDayKey(nu), -OPNIEUW_MELDEN_NA_DAGEN))),
      ),
    );
  const bekend = new Set(gemeld.map((m) => m.id));
  const nieuw = voorMens.filter((k) => !bekend.has(k.invoiceId)).slice(0, max);
  if (nieuw.length === 0) return 0;
  const kantoor = await officeUserIds("client_signal");
  for (const k of nieuw) {
    await createNotificationsFanOut(kantoor, {
      type,
      title: `Factuur ${k.nummer} van ${k.klant}: neem zelf contact op`,
      body: k.handmatig
        ? `Na ${MAX_AANMANINGEN} herinneringen staat hij nog open. Er gaat er vanzelf geen meer uit.`
        : `Hij is ${k.dagenTeLaat} dagen te laat. Zo laat gaat er vanzelf geen herinnering meer uit.`,
      actionUrl: `/admin/business/invoices/${k.invoiceId}`,
      entityType: "invoices",
      entityId: k.invoiceId,
    });
  }
  return kantoor.length > 0 ? nieuw.length : 0;
}

/**
 * The tone for reminder number N.
 *
 * Escalation is in the wording, not in the frequency. Sending the same sentence four times
 * is what makes a system feel like a debt collector; saying it differently, and then
 * stopping, is what a person would do.
 */
export function aanmaningToon(nummer: number): { onderwerp: (nr: string) => string; opening: string; slot: string } {
  if (nummer <= 1) {
    return {
      onderwerp: (nr) => `Herinnering: factuur ${nr} staat nog open`,
      opening: "Waarschijnlijk is het er even bij ingeschoten, maar deze factuur staat nog open.",
      slot: "Is er iets onduidelijk aan de factuur? Laat het gerust weten, dan kijken we ernaar.",
    };
  }
  if (nummer === 2) {
    return {
      onderwerp: (nr) => `Tweede herinnering: factuur ${nr}`,
      opening: "We hebben deze factuur eerder onder de aandacht gebracht; hij staat nog steeds open.",
      slot: "Mocht betaling nu niet uitkomen, laat het weten — dan maken we samen een afspraak.",
    };
  }
  return {
    onderwerp: (nr) => `Factuur ${nr} — graag even contact`,
    opening: "Deze factuur staat al geruime tijd open en eerdere herinneringen bleven onbeantwoord.",
    slot: "We nemen binnenkort persoonlijk contact op om dit samen op te lossen.",
  };
}

export const euro = (c: number) =>
  `€ ${(c / 100).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
