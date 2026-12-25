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

import { recipientsForClient } from "@/lib/domain/client-recipients";
import { chase, euro, getAanmaningKandidaten, meldAanKantoor, type AanmaningKandidaat } from "@/lib/domain/invoice-reminders";
import { runReminders } from "@/lib/domain/reminder-run";
import { env } from "@/lib/env";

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
    send: (k) => chase(k),
  });
  const gemeld = "skipped" in answer ? 0 : await meldAanKantoor(kandidaten, MAX_PER_RUN);
  // Three times without an answer: they stay in the answer until somebody does something about them.
  return NextResponse.json({ ...answer, handmatigOppakken: kandidaten.filter((k) => k.handmatig).map((k) => k.nummer), gemeld });
}
