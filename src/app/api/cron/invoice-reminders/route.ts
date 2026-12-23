/**
 * GET /api/cron/invoice-reminders — chase overdue klant invoices.
 *
 * The last piece of the money chain, and deliberately built last: chasing an amount that
 * does not yet include surcharges, fees and passed-on costs is worse than not chasing,
 * because the klant pays the number you sent and the rest has to be argued for afterwards.
 *
 * `?dryRun=1` returns exactly who WOULD be chased without sending anything, so the sweep
 * can be inspected on production before the flag is ever flipped. INVOICE_REMINDERS_ENABLED=true
 * alone runs as the same trial; mail goes out with INVOICE_REMINDERS_SEND=true as well.
 *
 * Idempotent: the invoice is CLAIMED (lastReminderAt + reminderCount, one statement with
 * the same conditions as the selection) before a single mail goes out. A retried cron, a
 * manual hit and a double-fire all collapse into one reminder.
 *
 * After the last reminder, or when an invoice is late for months, a person takes over: the office
 * hears it once. A trial only names those invoices in its answer.
 *
 * Auth: Bearer CRON_SECRET.
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { OwnerMessageEmail } from "@/emails/OwnerMessageEmail";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import {
  aanmaningToon,
  claimAanmaning,
  euro,
  getAanmaningKandidaten,
  meldAanKantoor,
  nogOpen,
  telAanmaningNiet,
  type AanmaningKandidaat,
} from "@/lib/domain/invoice-reminders";
import { runReminders } from "@/lib/domain/reminder-run";
import { formatDutchDay } from "@/lib/dutch-time";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { recordEmailMessage } from "@/lib/integrations";
import { createNotification } from "@/lib/integrations/notifications";
import { db } from "@/lib/db/client";
import { clients } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_PER_RUN = 10;

function authorized(req: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!env.CRON_SECRET) return NextResponse.json({ error: "no_cron_secret" }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let kandidaten: AanmaningKandidaat[] = [];
  const answer = await runReminders({
    job: "INVOICE_REMINDERS",
    req,
    max: MAX_PER_RUN,
    find: async () => {
      kandidaten = await getAanmaningKandidaten(new Date());
      return {
        due: kandidaten.filter((k) => !k.handmatig && !k.teOud),
        tooOld: kandidaten.filter((k) => !k.handmatig && k.teOud).length,
      };
    },
    describe: async (k) => ({
      id: k.invoiceId,
      factuur: k.nummer,
      klant: k.klant,
      aan: await recipientsForClient(k.clientId, "invoice_sent"),
      bedrag: euro(k.openCents),
      dagenTeLaat: k.dagenTeLaat,
      eerdere: k.eerdereAanmaningen,
    }),
    send: maanAan,
  });
  const gemeld = "skipped" in answer ? 0 : await meldAanKantoor(kandidaten, MAX_PER_RUN);
  // Three times without an answer: they stay in the answer until somebody does something about them.
  return NextResponse.json({ ...answer, handmatigOppakken: kandidaten.filter((k) => k.handmatig).map((k) => k.nummer), gemeld });
}

/** The invoice itself, for with the mail. Without one the reminder still goes. */
async function pdfVan(invoiceId: string) {
  try {
    const { invoicePdf } = await import("@/lib/domain/invoice-pdf"); // Heavy.
    const pdf = await invoicePdf(invoiceId);
    return pdf && { filename: pdf.filename, content: Buffer.from(pdf.bytes).toString("base64"), contentType: "application/pdf" };
  } catch (err) {
    console.error("[invoice-reminders] no PDF:", err instanceof Error ? err.message : "unknown");
    return null;
  }
}

async function maanAan(k: AanmaningKandidaat): Promise<"sent" | "already" | "failed"> {
  // Claim FIRST. If a mail then fails we have chased once too few, never once too many —
  // the safe side of the trade when the other side is a klant getting two demands.
  if (!(await claimAanmaning(k.invoiceId))) return "already";

  // recipientsForClient, never client.email: billing mail has its own address and its
  // own role, and that is a hard rule in this codebase.
  const aan = await recipientsForClient(k.clientId, "invoice_sent");
  const pdf = await pdfVan(k.invoiceId);
  const nu = await nogOpen(k.invoiceId);
  if (!nu) {
    await telAanmaningNiet(k.invoiceId);
    return "already";
  }

  const nummer = k.eerdereAanmaningen + 1;
  const toon = aanmaningToon(nummer);
  const onderwerp = toon.onderwerp(k.nummer);
  const vervaldatum = formatDutchDay(k.vervaldatum, { day: "numeric", month: "long", year: "numeric" });
  const bedrag =
    nu.openCents === nu.totalCents
      ? `Factuur ${k.nummer} van ${euro(nu.openCents)} verviel op ${vervaldatum}`
      : `Van factuur ${k.nummer} staat nog ${euro(nu.openCents)} open, van het totaal van ${euro(nu.totalCents)}. Hij verviel op ${vervaldatum}`;
  const tekst =
    `${toon.opening}\n\n` +
    `${bedrag} — dat is ${k.dagenTeLaat} dagen geleden.${pdf ? " Je vindt de factuur als PDF bij deze mail." : ""}\n\n${toon.slot}`;

  const about = { template: "OwnerMessageEmail", eventKey: "invoice_reminder", entityType: "invoices", entityId: k.invoiceId };
  const mail =
    aan.length > 0 &&
    (await sendEmail({
      to: aan,
      subject: onderwerp,
      react: OwnerMessageEmail({ title: onderwerp, body: tekst }),
      ...(pdf ? { attachments: [pdf] } : {}),
      idempotencyKey: `invoice-reminder-${k.invoiceId}-${nummer}`,
      about,
    }));
  if (!mail || !mail.ok) {
    await telAanmaningNiet(k.invoiceId);
    return "failed";
  }
  for (const toEmail of aan) await recordEmailMessage({ ...about, providerMessageId: mail.id, toEmail });

  const [klant] = await db.select({ userId: clients.userId }).from(clients).where(eq(clients.id, k.clientId)).limit(1);
  if (klant?.userId) {
    await createNotification({
      userId: klant.userId,
      type: "invoice.reminder",
      title: onderwerp,
      body: `${euro(nu.openCents)} — ${k.dagenTeLaat} dagen over de vervaldatum.`,
      actionUrl: `/client/invoices/${k.invoiceId}`,
      entityType: "invoices",
      entityId: k.invoiceId,
    });
  }
  return "sent";
}
