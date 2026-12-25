/**
 * Client deep-dive read-model — the klant-360 the assistant needs ("vertel me over klant X /
 * hoeveel besteden ze / welke chefs werken er"). Wraps the hardened getClientSummary
 * (client-history.ts): money from FINAL hours only, fill-rate over realized shifts — no
 * fabrication. Cents are converted to whole euros for the brain; client-type humanised.
 */
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";

import { chefsOfClient } from "@/lib/ai/read-model/ids";
import { moneyNote } from "@/lib/ai/read-model/kpi";
import { EMAIL_STATUS_NL } from "@/lib/ai/read-model/oversight";
import { db } from "@/lib/db/client";
import { clients, emailMessages } from "@/lib/db/schema";
import { getClientSummary } from "@/lib/domain/client-history";
import { CLIENT_NOTIFICATION_PREFS, recipientsForClient, resolveRecipients, type ClientEmailEvent } from "@/lib/domain/client-recipients";
import { hasActiveSubscription } from "@/lib/domain/push-subscriptions";
import { DEFINITIONS } from "@/lib/domain/report-definitions";
import { switchedOff } from "@/lib/domain/switches";
import { formatClientType } from "@/lib/labels";

export async function clientHistory(clientId: string) {
  const [client] = await db
    .select({
      id: clients.id,
      name: clients.companyName,
      city: clients.city,
      clientType: clients.clientType,
      status: clients.status,
      paymentTermsDays: clients.paymentTermsDays,
    })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  if (!client) return null;

  const [s, chefIds] = await Promise.all([getClientSummary(clientId), chefsOfClient(clientId)]);
  return {
    client: {
      id: client.id,
      name: client.name,
      city: client.city,
      clientType: formatClientType(client.clientType),
      status: client.status,
      paymentTermsDays: client.paymentTermsDays,
    },
    totalShifts: s.totalShifts,
    completedShifts: s.completedShifts,
    openShifts: s.openShifts,
    upcomingShifts: s.upcomingShifts,
    fillRate: s.fillRate,
    totalHoursWorked: s.totalHoursWorked,
    spendEur: Math.round(s.spendCents / 100),
    tariefmargeEur: Math.round(s.marginCents / 100),
    distinctChefs: s.distinctChefs,
    repeatChefs: s.repeatChefs,
    topChefs: s.topChefs.map((c) => ({ chefId: chefIds.get(c.name), ...c })),
    ratingsGiven: s.ratingsGiven,
    averageRatingGiven: s.averageRatingGiven,
    signoffAvgHours: s.signoffAvgHours,
    pendingSignoff: s.pendingSignoff,
    uitleg: `Alles sinds het begin in dit systeem. ${moneyNote} ${DEFINITIONS.filled}`,
  };
}

export type ClientHistory = NonNullable<Awaited<ReturnType<typeof clientHistory>>>;

/**
 * How the office can reach a klant — AVG-safe (returns booleans + a COUNT, never the
 * actual e-mail addresses or phone). Mirrors chefReachability (#170). "Krijgt klant X
 * mijn mails / hoe bereik ik ze?": portal account (bell), web push, e-mail (does a
 * generic mail resolve to at least one recipient via recipientsForClient — respecting
 * opt-outs), and whether a separate billing address is on file.
 */
/** The mails a client can get, as a person calls them. */
const CLIENT_MAILS: [ClientEmailEvent, string][] = [
  ...CLIENT_NOTIFICATION_PREFS.map(({ event, label }): [ClientEmailEvent, string] => [event, label]),
  ["hours_approved", "Uren goedgekeurd"],
  ["invoice_sent", "Factuur"],
];
const NOT_SENT = { switched_off: "de klant heeft deze mail zelf uitgezet", no_address: "er is geen e-mailadres" } as const;
const BACK_DAYS = 90;

/** Which mails do not go to this client and why, and what came back. Never an address. */
async function missedMails(clientId: string) {
  const answers = await Promise.all(CLIENT_MAILS.map(async ([event, mail]) => ({ mail, ...(await resolveRecipients(clientId, event)) })));
  const nietVerstuurd = answers.flatMap(({ mail, because }) =>
    because === "switched_off" || because === "no_address" ? [{ mail, waarom: NOT_SENT[because] as string }] : [],
  );
  for (const [key, mail] of [
    ["SHIFT_NEWS_CLIENT_ENABLED", "Nieuwe tijd, andere chef of afgezegde dienst"],
    ["INVOICE_REMINDERS_ENABLED", "Herinnering aan een factuur"],
  ] as const) {
    const off = switchedOff(key);
    if (off) nietVerstuurd.push({ mail, waarom: `staat uit voor alle klanten: "${off}"` });
  }

  const known = [...new Set(answers.flatMap(({ to }) => to))];
  const back =
    known.length === 0
      ? []
      : await db
          .select({ event: emailMessages.eventKey, status: emailMessages.status, at: emailMessages.createdAt })
          .from(emailMessages)
          .where(
            and(
              inArray(sql`lower(${emailMessages.toEmail})`, known),
              inArray(emailMessages.status, ["bounced", "complained", "failed", "suppressed"]),
              gt(emailMessages.createdAt, new Date(Date.now() - BACK_DAYS * 86_400_000)),
            ),
          )
          .orderBy(desc(emailMessages.createdAt), emailMessages.id)
          .limit(3);
  const names = new Map<string | null, string>(CLIENT_MAILS);
  const nietAangekomen = back.map(({ event, status, at }) => ({ mail: names.get(event) ?? "Andere mail", status: EMAIL_STATUS_NL[status], op: at }));
  return { nietVerstuurd, nietAangekomen };
}

export async function clientReachability(clientId: string) {
  const [client] = await db
    .select({
      name: clients.companyName,
      billingEmail: clients.billingEmail,
      userId: clients.userId,
    })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  if (!client) return null;

  const recipients = await recipientsForClient(clientId, "generic");
  const push = client.userId ? await hasActiveSubscription(client.userId) : false;

  return {
    client: { id: clientId, name: client.name },
    portalAccess: Boolean(client.userId), // portal account → in-app bell
    push,
    email: recipients.length > 0,
    emailRecipientCount: recipients.length, // COUNT only — never the addresses (AVG)
    hasBillingEmail: Boolean(client.billingEmail),
    ...(await missedMails(clientId)),
  };
}
